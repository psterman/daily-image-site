#!/usr/bin/env node
/**
 * 生成「护栏判据指纹表」：tools/pwa-guard-criteria.mjs
 *
 * 为什么要它（第五轮审阅 Important 3 · m7）：
 *   护栏的对账以前只核**标签** → 把某条断言的**判据**改成恒真，标签一个字没动
 *   → 对账照样过 → 护栏全绿而它什么都不验了（审阅实测：24/0 假绿）。
 *   → 这张表登记每条判据的 sha256，护栏运行时现算一遍 → 对不上就红。
 *
 * ⚠️ **什么时候要重跑**：
 *   改了 tools/test-pwa.mjs 里任何一条 check() 的**判据**（第二个实参）之后。
 *   只改**标签**不用重跑；只改**注释**不用重跑（注释不在判据里）。
 *   改了却没重跑 → 对账那条会红，并说清「哪条判据对不上」→ 那是**该红**，
 *   不是误报（它正是要你「有意识地承认这次改动」）。
 *
 * 用法：node tools/gen-guard-criteria.mjs [--check]
 *   --check 只核对不写（CI/提交前用：不一致就 exit 1）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractCriteria } from './pwa-target.mjs';
import { criterionHash, RECONCILE_LABEL } from './pwa-guard-labels.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GUARD = path.join(ROOT, 'tools', 'test-pwa.mjs');
const OUT = path.join(ROOT, 'tools', 'pwa-guard-criteria.mjs');
const CHECK_ONLY = process.argv.includes('--check');

const src = fs.readFileSync(GUARD, 'utf8');
const list = extractCriteria(src);
if (!list.length) {
  console.log('✗ 一条 check() 都没抽出来 —— 护栏的写法变了？');
  process.exit(1);
}
const map = {};
/* ⚠️ `RECONCILE_LABEL` 是**常量名**不是字面量 → 标签要还原成真正的标签文本，
 *   否则改个常量名（纯装饰性重构）指纹表就对不上 → 断言 21 假红（第七轮审阅 Minor 2）。 */
for (const c of list) {
  const label = c.label === 'RECONCILE_LABEL' ? RECONCILE_LABEL : c.label;
  map[label] = criterionHash(c.criterion);
}
const entries = Object.entries(map);

const body = [
  '/* ⚠️ **本文件是生成的 —— 别手改！**',
  ' *',
  ' * 改护栏（tools/test-pwa.mjs）里的**判据**之后，必须重新生成：',
  ' *   node tools/gen-guard-criteria.mjs',
  ' *',
  ' * 为什么要有这张表（第五轮审阅 Important 3 · m7「判据可被改成 true」）：',
  ' *   以前对账只核**标签** —— 把某条断言的**判据**改成恒真（`cond || true`），',
  ' *   标签一个字没动 → 对账照样过 → 护栏全绿而它**什么都不验了**。',
  ' *   审阅实测：把断言 18+19 的判据改成恒真 + build.mjs 的拷贝目标改子目录',
  ' *   → **通过 24 / 失败 0**（假绿）。',
  ' *   → 这张表登记每条判据的 sha256，护栏运行时现算一遍 → 对不上就红。',
  ' *',
  ' * ⚠️ **残留边界**（明写，别假装没有）：',
  ' *   同时改「护栏的判据」+「这张表」→ 两边一致 → 绿。',
  ' *   那一对改动是**两个文件**的可见改动 → 靠 git review / 独立审阅抓，',
  ' *   护栏自己抓不到（自指盲区，数学上无法自闭）。',
  ' */',
  '',
  '/* eslint-disable */',
  'export const EXPECTED_CRITERIA = {',
  ...entries.map(([label, hash]) => '  ' + JSON.stringify(label) + ': ' + JSON.stringify(hash) + ','),
  '};',
  '',
].join('\n');

if (CHECK_ONLY) {
  const cur = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (cur === body) {
    console.log(`✓ 判据指纹表与护栏一致（${list.length} 条）`);
    process.exit(0);
  }
  console.log(`✗ 判据指纹表与护栏**不一致**（${list.length} 条）—— 改了判据？跑 node tools/gen-guard-criteria.mjs`);
  process.exit(1);
}

fs.writeFileSync(OUT, body, 'utf8');
console.log(`✓ 已生成 ${path.relative(ROOT, OUT)}（${list.length} 条判据指纹）`);
