#!/usr/bin/env node
/**
 * PWA 的**行为层**护栏：真跑一次构建，看 PWA 文件到底落在哪儿。
 *
 * ── 为什么静态护栏不够 ─────────────────────────────────────────
 * `tools/test-pwa.mjs` 是**静态 + 沙箱**判据（源码长什么样 + 求值结果）。
 * 它再强也只是「提前发现」——总会有它看不见的写法：
 *   · 别名导入（`import { copyPwaFiles as cp }`）
 *   · 可选调用（`copyPwaFiles?.(...)`）
 *   · 命名空间成员（`P.copyPwaFiles(...)`）
 *   · `.call/.apply`
 *   · 模板串插值里的真调用
 *   · 同名标识符的作用域遮蔽
 * 这些每一种都能让静态层「看不见真正的拷贝目标」→
 * 产物根层没有 manifest.json / sw.js → 浏览器 404 → **PWA 静默失效、根本装不上**，线上零报错。
 *
 * → 所以必须有**行为层**这一道：**真的把构建跑一遍**，看文件落在哪儿。
 *   这一道对上面所有写法**一视同仁**：不管调用写成什么样，
 *   结果只有一个 —— 文件在产物根层，或者**构建当场失败**。
 *
 * ── 三条断言 ───────────────────────────────────────────────────
 *   ① 真构建成功 → manifest.json 与 sw.js 在**产物根层**（不在日期目录、不在子目录）
 *   ② 拷贝目标改成子目录（ctx 照旧）→ **构建必须失败**（拷贝通道自己挡掉）
 *   ③ 拷贝目标改成子目录**且 ctx 一起撒谎** → **构建必须失败**（运行期复核挡掉）
 *      ⚠️ ③ 防的是「有人把那道运行期复核删了 / 把 ctx 也改成假的」——删了就没人再兜底了。
 *
 * ⚠️ 慢：一次构建约 **60 秒**（要走完整个流水线，拷贝那一步在最后）。
 *    所以它是**独立套件**，不进变异套件（35 组 × 60 秒 = 35 分钟，没人等得了）。
 *
 * ⚠️ 构建用 `--out <系统临时目录>` + `--no-rss` + `--no-convert`：
 *    · `--out` → 产物落临时目录，**不碰工程里的 published/**（部署面）；
 *    · `--no-rss` → 不去抓 67 个 RSS 源（几分钟 + 网络偶发失败）；
 *    · `--no-convert` → 不做图片转码。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUILD = path.join(ROOT, 'tools', 'build.mjs');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

/* ── 找一个可用的期号（published/<日期>/ 是构建的源目录）────────────── */
function pickDate() {
  const pub = path.join(ROOT, 'published');
  if (!fs.existsSync(pub)) return null;
  const dates = fs.readdirSync(pub)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(pub, d)))
    .sort();
  return dates.length ? dates[dates.length - 1] : null;
}

const DATE = pickDate();
if (!DATE) {
  console.log('  · 跳过：工程里没有 published/<日期>/ 源目录（构建跑不起来）');
  console.log('\n通过 0 / 失败 0（跳过）');
  process.exit(0);
}

/* ── 跑一次真构建 ──────────────────────────────────────────────── */
function runBuild(label) {
  const out = path.join(os.tmpdir(), 'pwa-build-' + label + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  const r = spawnSync(process.execPath, [
    BUILD, '--date', DATE, '--no-convert', '--no-rss', '--out', out,
  ], { cwd: ROOT, encoding: 'utf8', timeout: 900000 });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  return { out, code: r.status, text };
}

/* ── 还原保险 ─────────────────────────────────────────────────── */
const CALL = '  await copyPwaFiles(ROOT, publishedRoot, { publishedRoot, date });';
const origBuild = fs.readFileSync(BUILD, 'utf8');
/** ⚠️ **每次都要真写回去** —— 以前这里有个 `restored` 标志，
 *    「先还原一次 → 再改坏 → finally 再还原」的第二步会被标志挡成空操作
 *    → **篡改后的 build.mjs 被留在工作区里**（实测踩过）。
 *    → 不要标志，无脑写回。 */
function restore() {
  try { fs.writeFileSync(BUILD, origBuild, 'utf8'); } catch { /* 还原不了就靠最后的校验报错 */ }
}
process.on('exit', restore);

/** 改一处调用点，跑构建，把 build.mjs 还原。 */
function withMutatedBuild(to, fn) {
  restore();
  const hits = origBuild.split(CALL).length - 1;
  if (hits !== 1) return { mutErr: '锚点命中 ' + hits + ' 次（应该恰好 1 次）' };
  try {
    fs.writeFileSync(BUILD, origBuild.replace(CALL, () => to), 'utf8');
    return fn();
  } finally {
    restore();
  }
}

/* ── ① 真构建：文件必须在产物根层 ─────────────────────────────── */
const b1 = runBuild('ok');
const m1 = path.join(b1.out, 'manifest.json');
const s1 = path.join(b1.out, 'sw.js');
const dateDir = path.join(b1.out, DATE);
check('① 真构建成功，且 manifest.json / sw.js 落在**产物根层**',
  b1.code === 0 && fs.existsSync(m1) && fs.existsSync(s1)
    && !fs.existsSync(path.join(dateDir, 'manifest.json')),
  {
    exit: b1.code,
    out: b1.out,
    manifest: fs.existsSync(m1),
    sw: fs.existsSync(s1),
    inDateDir: fs.existsSync(path.join(dateDir, 'manifest.json')),
    tail: b1.text.split(/\r?\n/).filter((l) => /Error|错误|失败/.test(l)).slice(-2).join(' | ').slice(0, 200),
  });

/* ── ② 拷贝目标改成子目录 → 构建必须失败（拷贝通道自己挡掉）───────── */
{
  const r = withMutatedBuild(
    '  await copyPwaFiles(ROOT, path.join(publishedRoot, "assets"), { publishedRoot, date });',
    () => runBuild('bad1'),
  );
  check('② 拷贝目标改成子目录（ctx 照旧）时，**构建必须失败**（不能安静地拷到会被删掉的目录）',
    !r.mutErr && r.code !== 0 && /目标不是发布根本身|目标落在日期目录/.test(r.text),
    {
      mutErr: r.mutErr,
      exit: r.code,
      tail: r.text.split(/\r?\n/).filter((l) => /Error|PWA/.test(l)).slice(-2).join(' | ').slice(0, 240),
    });
}

/* ── ③ 连 ctx 一起撒谎 → 运行期复核必须挡掉 ─────────────────────── */
{
  const r = withMutatedBuild(
    '  await copyPwaFiles(ROOT, path.join(publishedRoot, "assets"), { publishedRoot: path.join(publishedRoot, "assets"), date });',
    () => runBuild('bad2'),
  );
  check('③ 连 ctx 一起撒谎时，**运行期复核必须挡掉**（拷完立刻用 resolvePublishedRoot() 独立复核落点）',
    !r.mutErr && r.code !== 0 && /PWA 文件没落在发布根层/.test(r.text),
    {
      mutErr: r.mutErr,
      exit: r.code,
      tail: r.text.split(/\r?\n/).filter((l) => /Error|PWA/.test(l)).slice(-2).join(' | ').slice(0, 240),
    });
}

/* ── 还原校验 ─────────────────────────────────────────────────── */
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
check('④ build.mjs 还原干净', sha(origBuild) === sha(fs.readFileSync(BUILD)), {});

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
