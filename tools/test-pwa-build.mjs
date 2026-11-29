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
 *    所以它是**独立套件**，不进变异套件（51 组 × 60 秒 = 51 分钟，没人等得了）。
 *
 * ⚠️ 构建用 `--out <系统临时目录>` + `--no-rss` + `--no-convert`：
 *    · `--out` → 产物落临时目录，**不碰工程里的 published/**（部署面）；
 *    · `--no-rss` → 不去抓 67 个 RSS 源（几分钟 + 网络偶发失败）；
 *    · `--no-convert` → 不做图片转码。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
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

/* ── 开工前：tools/build.mjs 必须与 git HEAD **逐字**一致 ────────────
 *
 * ⚠️ **为什么这道必须有**（第四轮审阅 F2，本套件自己踩到过）：
 *   这套件会**原地篡改** tools/build.mjs 再还原。
 *   如果上一次被**硬杀**（taskkill /F / 关控制台 / 断电 / 被宿主中断），
 *   `process.on('exit')` 的还原**不会执行** → build.mjs 留在**变异态**。
 *   那时如果还从**工作区**读基线（`origBuild` = 工作区内容），
 *   就会把**变异态当成基线** → 还原永远写回变异态 →
 *   ②③「构建必须失败」从此**恒绿**（假绿），而且仓库被**静默污染**。
 *   —— 审阅时实测踩到：后台构建被硬杀后 build.mjs 真的留在变异态。
 *
 * → 所以开工前先验干净；不干净就 **exit 1 拒跑**：
 *   **宁可不跑，也不能假绿**（跑了会给出「通过」的假象）。
 *
 * 手法与 tools/test-pwa-mutate.mjs 的前置检查一致：**跟 git HEAD 比**。
 * ⚠️ 比对前**归一化换行**：本仓 core.autocrlf=true，git 里存 LF，工作区可能是 CRLF。
 */
const BUILD_REL = 'tools/build.mjs';
const normText = (s) => s.replace(/\r\n/g, '\n');
let headBuild = null;
try {
  headBuild = normText(execFileSync('git', ['-C', ROOT, 'show', `HEAD:${BUILD_REL}`],
    { encoding: 'utf8', maxBuffer: 1 << 26 }));
} catch {
  console.log('  · 跳过：读不到 git HEAD 的 ' + BUILD_REL + '（这里不是 git 仓？）');
  console.log('\n通过 0 / 失败 0（跳过）');
  process.exit(2);   // ⚠️ 跳过 = exit 2（跑批约定：跳过不算通过）
}
let nowBuild = null;
try {
  nowBuild = normText(fs.readFileSync(BUILD, 'utf8'));
} catch (err) {
  console.log(`  ✗ ${BUILD_REL} 读不到：${String((err && err.code) || err)}`);
  console.log('     —— 上一次可能被硬杀（taskkill /F / 关控制台 / 断电）停在了半路。');
  console.log('     先跑：git checkout -- ' + BUILD_REL);
  process.exit(1);
}
if (nowBuild !== headBuild) {
  console.log(`  ✗ ${BUILD_REL} 与 git HEAD 不一致（工作区是脏的）`);
  console.log('     —— 上一次可能被硬杀（taskkill /F / 关控制台 / 断电）留下了变异态的 build.mjs。');
  console.log('     ⚠️ 若不清就继续跑：这套件会把**脏内容当成基线**，还原永远写回脏内容 →');
  console.log('        ②③「构建必须失败」从此恒绿（**假绿**），而且仓库被静默污染。');
  console.log('     先跑：git checkout -- ' + BUILD_REL);
  process.exit(1);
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
  /* ⚠️ **跳过必须 exit 2**（第五轮审阅 Important 2）：
   *   跑批的约定是「exit 2 = 显式跳过，**不算通过**」（tools/run-all-tests.mjs）。
   *   原来这里 exit 0 → 跑批把它记成「OK / 绿」→
   *   **一条断言都没跑**却显示全绿（公开副本就是这种情况：它的 published/ 没有日期目录）。
   *   → 跳过就明说跳过，别混进「绿」里。 */
  process.exit(2);
}

/* ── 跑一次真构建 ──────────────────────────────────────────────── */
function runBuild(label) {
  const out = path.join(os.tmpdir(), 'pwa-build-' + label + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  const r = spawnSync(process.execPath, [
    /* ⚠️ **`--no-rss-images` 是必需的**（第七轮审阅 Important 4）：
     *   `--no-rss` 只跳过 **RSS 内容抓取**，**挡不住「见报配图」流水线** ——
     *   newsItems 仍会从本地 srcRoot/headlines/ 灌进来 → 流水线照跑 →
     *   它把 R2_LOCAL/<日期>/rss/ **裁成本轮产出**（孤儿清理）→
     *   **已发布 manifest 引用、但本轮没重新产出的缩略图被删掉**（实测删了 140 个）。
     *   → 加这个开关，配图流水线整个不跑 → 套件**不再写真实 R2_LOCAL**。 */
    BUILD, '--date', DATE, '--no-convert', '--no-rss', '--no-rss-images', '--out', out,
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
/* ⚠️ **信号处理器也得挂**（第七轮审阅 Important 5）：
 *   只挂 'exit' 的话，被**硬杀**（taskkill /F、断电、宿主中断、SIGKILL）时
 *   exit 钩子**不会执行** → **篡改态的 build.mjs 被留在母本工作区**
 *   （而「开工前查脏」只保护**下一次**运行的开头，不保护这一次）。
 *   → 与变异套件（tools/test-pwa-mutate.mjs）一致：exit + SIGINT + SIGTERM + SIGHUP 都挂。
 *   ⚠️ SIGKILL 拦不住（内核直接杀进程）—— 那种只能靠「开工前查脏」兜。 */
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    restore();
    process.exit(1);
  });
}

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

/* ── ⑤ Cloudflare Pages 的 _headers 也要落在产物根层（第四轮审阅 F4）────
 *
 * ⚠️ Pages **只从发布根目录**读 _headers → 放日期目录里 = Pages 读不到 =
 *    /sw.js 继续被 CDN 缓存 4 小时 → 改完 sw.js 线上要等 4~24 小时才生效。
 *    这是**行为层**才能验的（静态层只能验「构建代码里有没有那行 copyFile」）。
 */
{
  const h5 = path.join(b1.out, '_headers');
  let srcHeaders = '';
  try { srcHeaders = fs.readFileSync(path.join(ROOT, 'site', '_headers'), 'utf8'); } catch { /* 读不到就判红 */ }
  const got = fs.existsSync(h5) ? fs.readFileSync(h5, 'utf8') : null;
  check('⑤ _headers 也落在产物根层（Pages 只从发布根读它，放日期目录里等于没放）',
    got !== null && got.trim() === srcHeaders.trim(),
    { exists: got !== null, exit: b1.code });
}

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
  check('③ 连 ctx 一起撒谎时，**运行期复核必须挡掉**（拷完立刻独立算出发布根再复核落点，不复用 resolvePublishedRoot）',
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
