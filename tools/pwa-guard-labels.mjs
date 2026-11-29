#!/usr/bin/env node
/**
 * 护栏断言的**独立登记表**。
 *
 * ── 为什么要有这个文件 ──────────────────────────────────────────
 * 以前护栏最后一条是「断言 21：跑满了预期的条数」，那个**常数写在护栏自己身上**
 * （const EXPECTED_CHECKS = 24）。两个洞：
 *
 *   ① **加断言忘改常数** → 护栏**假红**（明明产品没问题，护栏却红）——
 *      假红是最难查的一类问题：人会开始怀疑护栏，然后慢慢不再信它。
 *   ② **把断言 21 自己删掉** → 没人再核对条数 → **自指盲区**：
 *      护栏自己就是唯一能发现「护栏少跑了断言」的那条断言，删了它就没人管了。
 *
 * → 把登记表挪到**另一个文件**：
 *   · 护栏跑完时把「实际跑过的标签」和这份登记表逐条对账（断言 21）；
 *   · 少跑 / 多跑 / 重复 → 断言 21 变红，并说清是哪几条对不上；
 *   · 登记表是**独立**的 → 删掉护栏里的某条断言，登记表不会跟着少 → 对账变红。
 *   · 删掉「断言 21 自己」这一条，护栏内部已经没人能发现（自指盲区在数学上无法
 *     自闭）→ 由**外层**兜：变异套件会核对护栏报出的断言行数（见 countAssertionLines）。
 *
 * ⚠️ 改护栏里的断言**文字**时，要同步改这里的登记 —— 对不上会红（这是故意的：
 *    它提醒你「登记表和护栏不同步了」，而不是默默放过）。
 */

import crypto from 'node:crypto';
import { EXPECTED_CRITERIA } from './pwa-guard-criteria.mjs';

export { EXPECTED_CRITERIA };

/**
 * 「清单对账」那一条自己的标签 —— 导出成常量，避免护栏里和这张表写成两份
 * （写成两份就会出现「表里有、护栏里没有」的对不上）。
 */
export const RECONCILE_LABEL = '21 断言清单对账：跑过的断言与独立登记表逐条一致（防止某段被条件跳过 → 少跑却判绿）';

/**
 * 判据指纹的计算方式 —— **导出成函数**，避免护栏与这张表各写一份
 * （写成两份就会出现「算得不一样」的对不上）。
 *
 * ⚠️ 归一化换行：git 里存 LF、工作区可能是 CRLF（本仓 core.autocrlf=true）
 *    → 不归一化的话，Windows 上算出来的指纹跟别处不一样 → **假红**。
 */
export function criterionHash(criterion) {
  return crypto.createHash('sha256')
    .update(String(criterion).replace(/\r\n/g, '\n').trim(), 'utf8')
    .digest('hex');
}

/**
 * 护栏应当跑出的**全部断言标签**（顺序 = 护栏里的执行顺序）。
 * ⚠️ 这里列的是 check() 调用的标签；「21 断言清单对账」自己也在里面
 *    （它也走 check()，对账时把自己也算进去，两边一致）。
 */
export const EXPECTED_LABELS = [
  '1 manifest.json 存在且能解析',
  '1b manifest 顶层是一个对象（不是 null / 数组 / 字符串）',
  '2 manifest 的 display=standalone / start_url=/ / scope=/',
  '3 manifest 的 theme_color / background_color 与站内 theme-color 一致',
  '4 manifest 的 icons 有 192 与 512，且文件都在 site/assets/',
  '5 manifest 里没有 ?k=（口令不能进 SW 作用域相关 URL）',
  '6 site/pwa/sw.js 存在',
  '7 sw.js 对 /img/ 只有「不处理」，没有任何缓存',
  '8 sw.js 认得出哈希命名的 app.js/css、且不认 manifest.<hash>.js',
  '9 sw.js 对 POST / 跨域 / 带 ?k= 的请求都是「不处理」',
  '10 build.mjs 里有真实的 copyPwaFiles 调用点（词法级：注释/字符串里的不算）',
  '11a 四处 head 各有一行 <link rel="manifest" href="/manifest.json">',
  '11b 三处 apple-touch-icon 指向 PNG（格式逐字对）',
  '11c 三张 PNG 都在 site/assets/',
  '12 拷贝通道真跑一次：两个文件都在、内容与源逐字一致',
  '13 sw.js 的 /assets/ 走前缀规则（新增资产也会 cache-first，不是白名单）',
  '14 sw.js 行为级：/img/ /pic/ POST 跨域 ?k= 都不接走，且该缓存的都接走（vm 沙箱）',
  '15 site/app.js 用绝对路径 /sw.js 注册了 Service Worker（相对路径只覆盖日期目录）',
  '16 三张 PNG 的实际像素尺寸正确（读 PNG 头：192 / 512 / 180）',
  '17 manifest 声明的 icons.sizes 与文件实际像素一致（声明不算数）',
  '18 build.mjs 传给 copyPwaFiles 的目标求值后就是发布根（不是日期目录、不是它的子目录）',
  '19 拷贝通道对着 build.mjs 的真实目标真跑一次：两个文件落在发布根层、内容逐字一致',
  '20 copyPwaFiles 拒绝日期目录及其子目录当目标（配错要响，不能静默把 PWA 拷进会被删掉的目录）',
  /* ⚠️ **22~24 是第四轮（2026-11-29 审阅）后加的、25 是第五轮加的**，编号故意跳在 21 前面 ——
   *    「21 断言清单对账」必须**最后**跑（它要数前面所有条），
   *    而它自己的标签是既有标签（**不许改**）→ 新的几条只能用 22/23/24/25。
   *    执行顺序 = 这里的顺序（1..20 → 22 → 23 → 24 → 25 → 21）。 */
  '22 site/_headers 存在且给 /sw.js 定「每次回源」+ 构建会把它拷到产物根层',
  '23 site/app.js 的 SW 注册失败会打 console.warn（静默 ≠ 不可观测）',
  '24 sw.js 的 activate 只清自己前缀的缓存（不越权删同源别的应用）',
  '25 build.mjs 的运行期复核独立算发布根（不复用 resolvePublishedRoot，否则两者一起错）',
  /* ⚠️ 26 是第七轮（2026-11-29 最终审阅 Important 3）加的，编号同样跳在 21 前面 ——
   *    「21 断言清单对账」必须**最后**跑，而它自己的标签不许改 → 新的一条只能用 26。 */
  '26 _headers 的拷贝目标是发布根（不是日期目录 —— Pages 只从发布根读它）',
  RECONCILE_LABEL,
];

/** 护栏应当报出的断言行数（= 登记表条数；对账那行也算在里面）。 */
export const EXPECTED_TOTAL_LINES = EXPECTED_LABELS.length;

/**
 * 对账：实际跑过的标签 vs 登记表，**外加判据指纹**。
 *
 * ⚠️ **判据指纹这一段是第五轮加的**（Important 3 · m7「判据可被改成 true」）：
 *   只核标签 → 把某条断言的**判据**改成恒真，标签一个字没动 → 对账照样过
 *   → 护栏全绿而它什么都不验了。现在连判据一起核。
 *
 * @param {string[]} ranLabels 护栏运行时实际跑过的标签（按顺序）
 * @param {{label: string, hash: string}[]} [ranCriteria] 实际跑过的判据指纹
 * @returns {{ok: boolean, missing: string[], extra: string[], dup: string[], critBad: string[], critExtra: string[], why: string}}
 */
export function reconcile(ranLabels, ranCriteria) {
  const ran = Array.isArray(ranLabels) ? ranLabels : [];
  const missing = EXPECTED_LABELS.filter((l) => !ran.includes(l));
  const extra = ran.filter((l) => !EXPECTED_LABELS.includes(l));
  const seen = new Set();
  const dup = [];
  for (const l of ran) {
    if (seen.has(l)) dup.push(l);
    seen.add(l);
  }
  const parts = [];
  if (missing.length) parts.push('少跑了 ' + missing.length + ' 条：' + missing.join(' / '));
  if (extra.length) parts.push('多跑了 ' + extra.length + ' 条：' + extra.join(' / '));
  if (dup.length) parts.push('重复跑了 ' + dup.length + ' 条：' + [...new Set(dup)].join(' / '));

  /* 判据指纹对账：登记表登记了每条判据的 sha256 → 现算一遍比对 */
  const critMap = new Map();
  for (const c of (Array.isArray(ranCriteria) ? ranCriteria : [])) critMap.set(c.label, c.hash);
  const critBad = [];
  for (const label of Object.keys(EXPECTED_CRITERIA)) {
    const got = critMap.get(label);
    if (got === undefined) critBad.push(label + '（护栏里没找到这条断言）');
    else if (got !== EXPECTED_CRITERIA[label]) critBad.push(label + '（判据被改过）');
  }
  const critExtra = [...critMap.keys()].filter((l) => !(l in EXPECTED_CRITERIA));
  if (critBad.length) parts.push('判据对不上 ' + critBad.length + ' 条：' + critBad.join(' / '));
  if (critExtra.length) parts.push('判据多了 ' + critExtra.length + ' 条：' + critExtra.join(' / '));

  return {
    ok: parts.length === 0,
    missing, extra, dup: [...new Set(dup)],
    critBad, critExtra,
    why: parts.join('；'),
  };
}

/**
 * 数一段护栏输出里报了几条断言（✓ / ✗ 开头的行）。
 * ⚠️ 护栏**自己崩了**的时候行数会少 → 外层（变异套件）据此判「护栏没跑完」。
 *
 * @param {string} out 护栏的 stdout+stderr
 */
export function countAssertionLines(out) {
  return String(out || '')
    .split(/\r?\n/)
    .filter((l) => /^\s*[✓✗]\s/.test(l)).length;
}
