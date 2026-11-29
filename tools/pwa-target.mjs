#!/usr/bin/env node
/**
 * 找 build.mjs 里**真实**的 `copyPwaFiles(...)` 调用点，并求值它的目标目录。
 *
 * ── 为什么要有这个模块 ──────────────────────────────────────────
 * 护栏要回答一个问题：**构建时 PWA 文件到底被拷到哪儿？**
 * 「哪一行出现过 copyPwaFiles」是不够的：
 *   · 注释里写一句 `// copyPwaFiles(ROOT, publishedRoot)` 就能骗过按文本找的判据；
 *   · 字符串字面量里写一句 `'copyPwaFiles(ROOT, publishedRoot)'` 同样能骗；
 *   · 只看**实参文本**也不够 —— `path.join(publishedRoot, 'assets')` 同样含 publishedRoot，
 *     但那是把 PWA 拷进子目录 = 产物根层 404 = **PWA 静默失效、根本装不上**。
 *
 * → 必须**词法级**地认出真正的调用点（跳过注释/字符串/正则），
 *   然后把实参**求值**，看它到底指向哪儿。
 *
 * ── 求值用的是 build.mjs 自己的代码，不是护栏伪造的变量 ──────────
 * 沙箱里注入的是 build.mjs 里**真实的** `resolvePublishedRoot()` 函数，
 * 以及 `publishedRoot` 的**真实绑定表达式**（`const publishedRoot = resolvePublishedRoot();`）。
 * 如果护栏自己伪造一个 `publishedRoot = '/tmp/fake'`，那断言只能证明「实参文本是那个标识符」，
 * 证不了「publishedRoot 在 build.mjs 里真的指向发布根」——
 *   有人把 `publishedRoot` 重新绑到子目录（`path.join(resolvePublishedRoot(), 'site-' + date)`），
 *   护栏照样全绿，而真构建把 PWA 拷进子目录 → 同样静默失效。
 *
 * ── 六道防线（每一道都在堵同一类洞）──────────────────────────
 *   ① **遮罩**：注释 / 字符串 / 模板串文本 / 正则字面量全部遮成空格（偏移不变）
 *      → 找调用点、找绑定都只在**代码状态**上做（诱饵看不见）。
 *      ⚠️ 模板串的 `${...}` 插值**保留为代码** —— 那里面的调用是真调用。
 *   ② **认别名**：从 import 语句里找出**所有**本地名（`as cp`），
 *      外加命名空间导入的成员访问（`P.copyPwaFiles`）、
 *      可选调用（`copyPwaFiles?.()`）、`.call/.apply`。
 *      → 只认字面量 `copyPwaFiles(` 的话，一次正常的重命名就能让护栏全盲。
 *   ③ **作用域**：同名标识符在**不同函数**里含义可以不同。
 *      只取「文件里第一个能求值的同名绑定」会求值到**别的函数**的绑定 → 假绿。
 *      → 只认**调用点所在那个顶层函数**里的绑定（+ 模块级绑定）。
 *   ④ **两种模式**：`resolvePublishedRoot()` 有 `--out` / 无 `--out` 两个分支，
 *      两个分支都必须指向同一个「发布根」语义 → 两条都要求值。
 *   ⑤ **最后一个声明赢**：JS 里同名 `function` 声明是**最后一个**覆盖前面的。
 *   ⑥ **绑定求值失败 = 红**，不是崩、不是跳过。
 *
 * ⚠️ 本模块是**静态层**。真正的兜底在 build.mjs 里：拷完立刻用
 *    `resolvePublishedRoot()` **独立复核**文件是否落在发布根层，不在就**构建失败**。
 *    静态层再强也只是「提前发现」，运行期那道才是「一定不漏」。
 */
import vm from 'node:vm';
import path from 'node:path';

const IDENT = /[A-Za-z0-9_$]/;

/* ══ 1. 遮罩：把非代码部分遮成空格（保留偏移与换行）═════════════
 *
 * 为什么要遮罩：注释和字符串里的同名文本会被当成调用点 / 绑定。
 * 以前用「全文正则」找，就栽在这上面（`// const publishedRoot = '/tmp/evil';`）。
 *
 * ⚠️ 模板串的 `${...}` 插值**必须保留为代码** —— 那里面的调用是真调用。
 */
export function maskNonCode(src) {
  const n = src.length;
  const out = new Array(n).fill(null);
  const mask = (a, b) => { for (let k = a; k < b; k++) if (out[k] === null) out[k] = src[k] === '\n' ? '\n' : ' '; };
  const keep = (a, b) => { for (let k = a; k < b; k++) out[k] = src[k]; };

  /**
   * 扫一段**代码**。stop 为 null 表示扫到文件尾；
   * 否则扫到 stop 字符（且不在任何括号内）为止。
   * @returns {number} 结束位置
   */
  function scanCode(i, stop) {
    let depth = 0;
    let prev = '';
    while (i < n) {
      const c = src[i];
      const c2 = src[i + 1];
      if (c === '/' && c2 === '/') { const s = i; while (i < n && src[i] !== '\n') i++; mask(s, i); continue; }
      if (c === '/' && c2 === '*') { const s = i; const e = src.indexOf('*/', i + 2); i = e === -1 ? n : e + 2; mask(s, i); continue; }
      if (c === '"' || c === "'") {
        const s = i; const q = c; i++;
        while (i < n) { if (src[i] === '\\') { i += 2; continue; } if (src[i] === q) { i++; break; } i++; }
        mask(s, i); prev = q; continue;
      }
      if (c === '`') { const s = i; i = scanTemplate(i); mask(s, i); prev = '`'; continue; }
      if (c === '/' && !/[A-Za-z0-9_$)\]]/.test(prev)) {
        const s = i; i++; let inClass = false; let closed = false;
        while (i < n) {
          const ch = src[i];
          if (ch === '\\') { i += 2; continue; }
          if (ch === '\n') break;
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) { i++; closed = true; break; }
          i++;
        }
        if (closed) { mask(s, i); prev = '/'; continue; }
        i = s + 1;
      }
      if (stop && c === stop && depth === 0) { keep(i, i + 1); return i + 1; }
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      keep(i, i + 1);
      if (!/\s/.test(c)) prev = c;
      i++;
    }
    return i;
  }

  /** 扫模板串：文本遮掉，`${...}` 里的代码保留。 */
  function scanTemplate(i) {
    i++;                                   // 跳过 `
    while (i < n) {
      if (src[i] === '\\') { mask(i, i + 2); i += 2; continue; }
      if (src[i] === '`') { mask(i, i + 1); return i + 1; }
      if (src[i] === '$' && src[i + 1] === '{') {
        mask(i, i + 2);                    // `${` 本身不是代码
        i = scanCode(i + 2, '}');          // 插值里的代码保留
        continue;
      }
      mask(i, i + 1);
      i++;
    }
    return i;
  }

  scanCode(0, null);
  for (let k = 0; k < n; k++) if (out[k] === null) out[k] = src[k];
  return out.join('');
}

/* ══ 2. 找出「本地名」：哪些标识符指向 copyPwaFiles ══════════════
 *
 * 为什么要认别名：`import { copyPwaFiles as cp } from './pwa-files.mjs'`
 * 是一次**完全正常**的重命名 —— 护栏只认字面量 `copyPwaFiles(` 的话，
 * 这次重命名就能让护栏对真正的拷贝目标**完全失明**。
 *
 * ⚠️ **import 语句要从原文里取**：模块路径是**字符串字面量**，
 *    在遮罩后的源码里它已经被抹成空格了（拿原文的路径去比对才找得到）。
 *    遮罩只用来确认「`import` 这个词确实出现在代码状态里」。
 */
export function findLocalNames(src, exportedName, modulePath) {
  const names = new Set([exportedName]);        // 兜底：函数自己就叫这个名字
  const namespaces = new Set();

  const mask = maskNonCode(src);
  const importRe = /\bimport\b/g;
  let m;
  while ((m = importRe.exec(mask))) {
    /* 找这条 import 语句的结尾（原文里第一个 ';'） */
    const semi = src.indexOf(';', m.index);
    if (semi < 0) break;
    const stmt = src.slice(m.index, semi + 1);
    importRe.lastIndex = semi + 1;

    const parsed = parseImportClause(stmt);
    if (!parsed || parsed.path !== modulePath) continue;
    for (const n of parsed.names) {
      if (n.imported === exportedName) names.add(n.local);
    }
    for (const ns of parsed.namespaces) namespaces.add(ns);
  }
  return { names: [...names], namespaces: [...namespaces] };
}

/**
 * 解析一条 import 语句（原文）。
 * @returns {null | {path: string, names: Array<{imported: string, local: string}>, namespaces: string[]}}
 */
function parseImportClause(stmt) {
  const m = stmt.match(/^import\s+([\s\S]*?)\s+from\s+(['"])([^'"]+)\2\s*;$/);
  if (!m) return null;
  const clause = m[1].trim();
  const path = m[3];
  const names = [];
  const namespaces = [];

  const nsMatch = clause.match(/^\*\s+as\s+([A-Za-z0-9_$]+)$/);
  if (nsMatch) { namespaces.push(nsMatch[1]); return { path, names, namespaces }; }

  const braces = clause.match(/\{([\s\S]*)\}/);
  if (!braces) return { path, names, namespaces };
  for (const part of braces[1].split(',')) {
    const t = part.trim();
    if (!t) continue;
    const asMatch = t.match(/^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/);
    if (asMatch) names.push({ imported: asMatch[1], local: asMatch[2] });
    else if (/^[A-Za-z0-9_$]+$/.test(t)) names.push({ imported: t, local: t });
  }
  return { path, names, namespaces };
}

/* ══ 3. 顶层函数作用域 ══════════════════════════════════════════
 *
 * 为什么要作用域：同名标识符在**不同函数**里含义可以不同。
 * 「取文件里第一个能求值的同名绑定」会求值到**别的函数**的绑定 → 假绿。
 * 真实例子：`runRetag()` 里 `const pwaTarget = publishedRoot`（良性），
 * `main()` 里块作用域 `const pwaTarget = path.join(publishedRoot,'assets')`（致命）——
 * 取前者就绿了，而真构建拷进子目录。
 *
 * 本工程风格：顶层函数都在**第 0 列**，函数体缩进 2 空格。
 */
export function topLevelScopes(mask) {
  const scopes = [];
  const headerRe = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)|^(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?\(/gm;
  let m;
  while ((m = headerRe.exec(mask))) {
    scopes.push({ name: m[1] || m[2], start: m.index });
  }
  for (let i = 0; i < scopes.length; i++) {
    scopes[i].end = i + 1 < scopes.length ? scopes[i + 1].start : mask.length;
  }
  return scopes;
}

/** 某个位置属于哪个作用域；不在任何函数里 → null（模块级）。 */
export function scopeAt(scopes, pos) {
  for (const s of scopes) if (pos >= s.start && pos < s.end) return s;
  return null;
}

/* ══ 4. 找绑定 ══════════════════════════════════════════════════
 *
 * ⚠️ 在**遮罩后**的源码上找 → 字符串字面量里的 `const publishedRoot = '...'`
 *    不会被当成真绑定（以前会 → bindErr 假红）。
 * ⚠️ 表达式的**原文**从原始源码按**同样的偏移**取（偏移在遮罩时没变）。
 */
export function findBindingSites(src, name) {
  const mask = maskNonCode(src);
  const scopes = topLevelScopes(mask);
  const sites = [];
  const re = new RegExp('(?:^|[^\\w$.])(?:const|let|var)\\s+' + name + '\\s*=\\s*', 'g');
  let m;
  while ((m = re.exec(mask))) {
    const start = m.index + m[0].length;
    // 表达式终点：括号配平后的第一个 ';'
    let depth = 0;
    let k = start;
    while (k < mask.length) {
      const ch = mask[k];
      if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth--;
      else if (ch === ';' && depth === 0) break;
      k++;
    }
    const expr = src.slice(start, k).trim();
    const sc = scopeAt(scopes, start);
    sites.push({ expr, start, scope: sc ? sc.name : null, scopeStart: sc ? sc.start : -1, scopeEnd: sc ? sc.end : -1 });
  }
  return sites;
}

/* ══ 5. 找调用点 ══════════════════════════════════════════════════
 *
 * 覆盖的写法：
 *   · `copyPwaFiles(ROOT, target)`
 *   · `copyPwaFiles?.(ROOT, target)`          （可选调用）
 *   · `cp(ROOT, target)`                       （import 时起了别名）
 *   · `P.copyPwaFiles(ROOT, target)`            （命名空间导入）
 *   · `copyPwaFiles.call(null, ROOT, target)`   （.call/.apply）
 * ⚠️ **不能**把 `mycopyPwaFiles(` / `obj.copyPwaFiles(` 当成调用点
 *    → 正则里用 `(?<![\w$.])` 把「前面是标识符字符或点」的情况排除。
 */
export function findCalls(src, localNames, namespaceNames) {
  const mask = maskNonCode(src);
  const calls = [];
  const seen = new Set();
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /** 从开括号后面取出实参文本（配平括号）。 */
  function argsFrom(openIdx) {
    let j = openIdx + 1;
    let depth = 1;
    const start = j;
    while (j < mask.length && depth > 0) {
      const ch = mask[j];
      if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth--;
      j++;
    }
    return { text: src.slice(start, j - 1), end: j };
  }

  function add(index, args, kind) {
    const key = index + ':' + kind;
    if (seen.has(key)) return;
    seen.add(key);
    calls.push({ index, argsText: args, kind });
  }

  // ① 直接调用 / 可选调用：NAME(  /  NAME?.(
  for (const name of localNames) {
    const re = new RegExp('(?<![\\w$.])' + esc(name) + '\\s*(\\?\\.)?\\s*\\(', 'g');
    let m;
    while ((m = re.exec(mask))) {
      const openIdx = mask.indexOf('(', m.index + m[0].length - 1);
      const a = argsFrom(openIdx);
      add(m.index, a.text, 'call');
    }
  }
  // ② .call / .apply：NAME.call( / NAME.apply(
  for (const name of localNames) {
    const re = new RegExp('(?<![\\w$.])' + esc(name) + '\\s*\\.\\s*(call|apply)\\s*\\(', 'g');
    let m;
    while ((m = re.exec(mask))) {
      const openIdx = mask.indexOf('(', m.index + m[0].length - 1);
      const a = argsFrom(openIdx);
      add(m.index, adjustCallApply(a.text, m[1]), 'call/' + m[1]);
    }
  }
  // ③ 命名空间成员：NS.copyPwaFiles(  /  NS?.copyPwaFiles?.(
  for (const ns of namespaceNames) {
    const re = new RegExp('(?<![\\w$.])' + esc(ns) + '\\s*(?:\\?\\.)?\\s*\\.\\s*copyPwaFiles\\s*(\\?\\.)?\\s*\\(', 'g');
    let m;
    while ((m = re.exec(mask))) {
      const openIdx = mask.indexOf('(', m.index + m[0].length - 1);
      const a = argsFrom(openIdx);
      add(m.index, a.text, 'ns-call');
    }
    const re2 = new RegExp('(?<![\\w$.])' + esc(ns) + '\\s*(?:\\?\\.)?\\s*\\.\\s*copyPwaFiles\\s*\\.\\s*(call|apply)\\s*\\(', 'g');
    while ((m = re2.exec(mask))) {
      const openIdx = mask.indexOf('(', m.index + m[0].length - 1);
      const a = argsFrom(openIdx);
      add(m.index, adjustCallApply(a.text, m[1]), 'ns-call/' + m[1]);
    }
  }
  return calls;
}

/**
 * `.call(thisArg, ...args)` → 去掉 thisArg；`.apply(thisArg, [a, b])` → 展开数组。
 */
function adjustCallApply(argsText, kind) {
  const parts = splitTopLevelArgs(argsText);
  if (kind === 'call') return parts.slice(1).join(', ');
  if (kind === 'apply') {
    const arr = parts[1] || '';
    const inner = arr.trim().replace(/^\[/, '').replace(/\]$/, '');
    return splitTopLevelArgs(inner).join(', ');
  }
  return argsText;
}

/**
 * 顶层逗号切分（括号配平）。
 * ⚠️ 为什么：第二实参可能是 `path.join(publishedRoot, date)` —— 里面也有逗号，
 *    按逗号硬切会把 `path.join(publishedRoot` 和 `date)` 切成两半。
 */
export function splitTopLevelArgs(text) {
  const out = [];
  let d = 0;
  let cur = '';
  let q = null;
  for (const ch of text) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; cur += ch; continue; }
    if ('([{'.includes(ch)) d++;
    else if (')]}'.includes(ch)) d--;
    if (ch === ',' && d === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * 沙箱里**预先给好**的标识符 —— 求值时不该再去源码里找它们的绑定。
 * （找不到就当「未定义」处理 → 判红，而不是无限递归。）
 */
const PREDEFINED = new Set([
  'path', 'fs', 'ROOT', 'args', 'date', 'publishedDir', 'publishedRoot', 'srcRoot', 'outDir',
  'console', 'process', 'require', 'module', 'exports', '__dirname', '__filename',
  'Buffer', 'URL', 'URLSearchParams', 'JSON', 'Math', 'Object', 'Array', 'String', 'Number',
  'Boolean', 'Promise', 'Map', 'Set', 'Date', 'RegExp', 'Error', 'Symbol', 'BigInt',
  'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI',
]);

/**
 * 在沙箱里求值一个表达式；失败返回 { ok: false, err }。
 * ⚠️ 用 runInContext（复用同一个 context）—— runInNewContext 每次都新建 context，
 *    之前定义的全局（publishedRoot 等）就**丢了**。
 */
export function evalIn(sandbox, expr) {
  try {
    return { ok: true, value: vm.runInContext('(' + expr + ')', sandbox) };
  } catch (err) {
    return { ok: false, err: String((err && err.message) || err) };
  }
}

/**
 * 求值一个表达式，**遇到未定义的标识符就去源码里把它的绑定找出来**再求值。
 *
 * ⚠️ **作用域感知**：只在「调用点所在的那个顶层函数」里找绑定（外加模块级绑定）。
 *    取「文件里第一个同名绑定」会求值到别的函数的绑定 → 假绿。
 * ⚠️ 求值失败**不抛出去** —— 判据要把它变成「红」，而不是让护栏崩（崩 = 假红，不算）。
 *
 * @param {object} sandbox 已经 contextify 过的沙箱
 * @param {string} src build.mjs 源码
 * @param {string} expr 要求值的表达式
 * @param {{scopeName: string|null, scopeStart: number, scopeEnd: number}} scope 调用点所在作用域
 * @param {number} depth 递归深度上限
 */
export function evalWithDeps(sandbox, src, expr, scope, depth = 0) {
  const res = evalIn(sandbox, expr);
  if (res.ok) return res;
  if (depth >= 6) return res;

  const m = /^([A-Za-z_$][\w$]*) is not defined$/.exec(res.err || '');
  if (!m) return res;
  const name = m[1];
  if (PREDEFINED.has(name)) return res;

  const sites = bindingSitesInScope(src, name, scope);
  if (!sites.length) return res;

  let last = res;
  for (const site of sites) {
    const r = evalWithDeps(sandbox, src, site.expr, scope, depth + 1);
    if (r.ok) {
      sandbox[name] = r.value;
      return evalIn(sandbox, expr);
    }
    last = r;
  }
  return last;
}

/**
 * 取「作用域内」的绑定。
 * ⚠️ 模块级绑定（在任何函数之外的）对所有作用域可见 → 也算。
 */
function bindingSitesInScope(src, name, scope) {
  const all = findBindingSites(src, name);
  if (!scope) return all.filter((s) => s.scope === null);
  return all.filter((s) => s.scope === null || s.scope === scope.scopeName);
}

/**
 * 从护栏源码里抽出**每条 check() 的标签与判据文本**。
 *
 * ⚠️ 为什么需要（第五轮审阅 Important 3 · m7「判据可被改成 true」）：
 *   以前对账只核**标签** —— 把某条断言的**判据**改成恒真（`cond || true`），
 *   标签一个字没动 → 对账照样过 → 护栏全绿而它**什么都不验了**。
 *   审阅实测：把断言 18+19 的判据改成恒真 + build.mjs 目标改子目录
 *   → **通过 24 / 失败 0**（假绿）。
 * → 所以对账要连**判据**一起核：登记表登记每条判据的指纹（sha256），
 *   护栏运行时现算一遍 → 对不上就是「判据被改过」。
 *
 * @param {string} src 护栏源码
 * @returns {{label: string, criterion: string}[]}
 */
export function extractCriteria(src) {
  const mask = maskNonCode(src);
  const out = [];
  const re = /(?<![\w$.])check\s*\(/g;
  let m;
  while ((m = re.exec(mask))) {
    const open = m.index + m[0].length - 1;      // '(' 的位置
    let d = 0;
    let end = -1;
    for (let i = open; i < mask.length; i++) {
      const c = mask[i];
      if (c === '(') d++;
      else if (c === ')') { d--; if (d === 0) { end = i; break; } }
    }
    if (end < 0) continue;
    /* ⚠️ **跳过函数定义本身**（`function check(name, cond, extra) {`）——
     *   它长得像一次 check() 调用 → 以前被当成一条断言（标签 "name"、判据 "cond"）
     *   → 指纹表里多一条**依赖护栏内部形参名**的记录 → 改个形参名就假红
     *   （第七轮审阅 Minor 2 实测：critBad:["name（护栏里没找到这条断言）"]）。 */
    const before = mask.slice(Math.max(0, m.index - 24), m.index);
    if (/\bfunction\s+$/.test(before)) continue;
    const args = splitTopLevelArgs(src.slice(open + 1, end));
    if (args.length < 2) continue;
    const label = String(args[0]).trim().replace(/^['"`]/, '').replace(/['"`]$/, '');
    out.push({ label, criterion: String(args[1]).trim() });
  }
  return out;
}

/**
 * 在源码里**语义地**找出某个函数的定义原文（顶层 `function` 声明 或 `const/let/var = 箭头函数`）。
 *
 * ⚠️ **为什么要语义地找**（第五轮审阅 Important 1）：
 *   原来用的是 `src.lastIndexOf('function resolvePublishedRoot()')` —— **字面量**匹配：
 *     · `function resolvePublishedRoot(cfg = {})` → 认不出
 *     · `const resolvePublishedRoot = (a) => {…}` → 认不出
 *     · 加个空格 / 换成 generator / 搬到别的模块 → 都认不出
 *   审阅实测 8 种语义等价写法里 **6 种**失效。
 *   而认不出时的**兜底更致命**：套一个**伪造实现**
 *   `function resolvePublishedRoot() { return path.join(ROOT, "published"); }`
 *   → 「默认发布根必须 = ROOT/published」这条判据**恒真** → **假绿**。
 *
 * → 所以：① 遮罩后按**语法**找（注释/字符串里的不算）② 认不出就**如实说认不出**，
 *   由调用方判红，**绝不兜底成假的**。
 *
 * @param {string} src 源码
 * @param {string} name 函数名
 * @returns {string|null} 函数的原文；找不到返回 null
 */
export function findFunctionSource(src, name) {
  const mask = maskNonCode(src);
  const cands = [];
  const push = (declStart, braceAt) => {
    const end = matchBrace(mask, braceAt);
    if (end > 0) cands.push({ start: declStart, end });
  };
  /* (a) function 声明：function NAME(...) { … } */
  const fnRe = new RegExp(
    '(?<![\\w$.])(?:export\\s+)?(?:async\\s+)?function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{', 'g');
  let m;
  while ((m = fnRe.exec(mask))) {
    const braceAt = mask.indexOf('{', m.index);
    if (braceAt >= 0) push(m.index, braceAt);
  }
  /* (b) const/let/var = 箭头函数（块体）：const NAME = (…) => { … } */
  const arrowRe = new RegExp(
    '(?<![\\w$.])(?:export\\s+)?(?:const|let|var)\\s+' + name
    + '\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z0-9_$]+)\\s*=>\\s*\\{', 'g');
  while ((m = arrowRe.exec(mask))) {
    const braceAt = mask.indexOf('{', m.index);
    if (braceAt >= 0) push(m.index, braceAt);
  }
  if (!cands.length) return null;
  /* ⚠️ **最后一个声明赢**（JS 语义：同名 function 声明后者覆盖前者） */
  cands.sort((a, b) => a.start - b.start);
  const pick = cands[cands.length - 1];
  return src.slice(pick.start, pick.end + 1);
}

/** 括号配平：返回与 mask[openAt] 那个 '{' 配对的 '}' 的下标；配不上返回 -1。 */
function matchBrace(mask, openAt) {
  let d = 0;
  for (let i = openAt; i < mask.length; i++) {
    const c = mask[i];
    if (c === '{') d++;
    else if (c === '}') { d--; if (d === 0) return i; }
  }
  return -1;
}

/**
 * 按 build.mjs 的**真实代码**搭一个求值沙箱。
 *
 * 注入的是：
 *   · build.mjs 里真实的 `resolvePublishedRoot()` 函数体（原文抠出来）；
 *   · build.mjs 里 `publishedRoot` 的**真实绑定表达式**（求值后定义成 publishedRoot）；
 *   · 若干常见标识符（path / ROOT / args / date / publishedDir），
 *     免得合法写法（`path.join(publishedRoot, '')`、`resolvePublishedRoot()`）被误判假红。
 *
 * ⚠️ 多个绑定**值必须一致** —— build.mjs 里 publishedRoot 有两处定义
 *    （main() 里那处才是拷贝调用点所在作用域）。有人只改其中一处 →
 *    两个值不一致 → 判红（这正是「把 publishedRoot 重绑到子目录」那种绕过的克星）。
 * ⚠️ **最后一个声明赢**：JS 里同名 `function` 声明是最后一个覆盖前面的。
 * ⚠️ **认不出 resolvePublishedRoot 就如实报认不出**（第五轮审阅 Important 1）——
 *    以前是套一个**伪造实现**顶上去 → 「默认发布根必须 = ROOT/published」**恒真** → 假绿。
 *    现在：fnFound=false → 调用方判红（**「无法验证」不等于「通过」**）。
 */
export function makeBuildSandbox(src, opts) {
  const fnSrc = findFunctionSource(src, 'resolvePublishedRoot');
  const fnFound = fnSrc !== null;

  const sandbox = {
    path,
    ROOT: opts.rootDir,
    args: { out: opts.outDir },
    date: opts.date,
    publishedDir: path.join(opts.outDir || path.join(opts.rootDir, 'published'), opts.date),
    console: { log() {}, warn() {}, error() {} },
  };
  vm.createContext(sandbox);
  let fnErr = null;
  if (fnFound) {
    try {
      vm.runInContext(fnSrc, sandbox);
    } catch (err) {
      fnErr = String((err && err.message) || err);
    }
  } else {
    fnErr = '在 build.mjs 里找不到 resolvePublishedRoot 的定义（可能改了写法或搬到别的模块）';
  }

  let bindErr = null;
  const bindValues = [];
  for (const site of findBindingSites(src, 'publishedRoot')) {
    try {
      vm.runInContext('var publishedRoot = (' + site.expr + ');', sandbox);
      bindValues.push(String(vm.runInContext('publishedRoot', sandbox)));
    } catch (err) {
      bindErr = String((err && err.message) || err);
    }
  }
  if (!bindErr && bindValues.length > 1) {
    const uniq = [...new Set(bindValues)];
    if (uniq.length > 1) {
      bindErr = 'publishedRoot 的多个绑定值不一致：' + uniq.join(' | ');
    }
  }
  return { sandbox, bindErr, bindValues, fnFound, fnErr };
}

/**
 * 一次性算出「构建时 PWA 会被拷到哪儿」。
 *
 * @param {string} buildSrc build.mjs 源码
 * @param {{rootDir: string, outDir: string|null, date: string}} opts
 */
export function analyzeCopyTarget(buildSrc, opts) {
  const { names, namespaces } = findLocalNames(buildSrc, 'copyPwaFiles', './pwa-files.mjs');
  const rawCalls = findCalls(buildSrc, names, namespaces);
  const mask = maskNonCode(buildSrc);
  const scopes = topLevelScopes(mask);

  /* ── 两种模式：`--out` 与**默认**（无 --out）──────────────────
   * ⚠️ 以前只求值了 `args.out` 存在的那一支 → `resolvePublishedRoot()`
   *    的**默认分支**从未被求值 → 把它改坏（`published/assets`）护栏照样全绿。
   *    → 两条都算，两条都要对得上发布根。 */
  const modes = [
    { label: 'with-out', outDir: opts.outDir },
    { label: 'default', outDir: null },
  ];
  const perMode = [];
  for (const m of modes) {
    const { sandbox, bindErr, bindValues, fnFound, fnErr } = makeBuildSandbox(buildSrc, {
      rootDir: opts.rootDir,
      outDir: m.outDir,
      date: opts.date,
    });
    const pubRes = evalIn(sandbox, 'resolvePublishedRoot()');
    const publishRoot = pubRes.ok ? pubRes.value : null;
    const publishRootErr = pubRes.ok ? null : pubRes.err;

    const calls = rawCalls.map((c) => {
      const args = splitTopLevelArgs(c.argsText);
      const targetExpr = args[1];
      const sc = scopeAt(scopes, c.index);
      const scope = sc ? { scopeName: sc.name, scopeStart: sc.start, scopeEnd: sc.end } : { scopeName: null, scopeStart: -1, scopeEnd: -1 };
      if (targetExpr === undefined) {
        return { index: c.index, args, targetExpr: null, target: null, err: '调用点少于两个实参', eq: false, kind: c.kind, scope: sc ? sc.name : null };
      }
      const res = evalWithDeps(sandbox, buildSrc, targetExpr, scope);
      const target = res.ok ? res.value : null;
      const eq = res.ok && publishRoot !== null && String(target) === String(publishRoot);
      return {
        index: c.index, args, targetExpr, target,
        err: res.ok ? null : res.err,
        eq, kind: c.kind, scope: sc ? sc.name : null,
        /* ⚠️ 目标是个**裸标识符**时，它在作用域内的**每一个**绑定都必须指向发布根。
           *   （同名变量在别的函数里含义不同是合法的 —— 别的函数不在作用域内；
           *     同一个函数里有两个同名绑定，其中一个指向子目录 → 运行时可能命中它 → 判红。） */
        shadowRisk: res.ok && /^[A-Za-z_$][\w$]*$/.test(targetExpr.trim())
          ? shadowCheck(buildSrc, targetExpr.trim(), scope, sandbox, publishRoot)
          : null,
      };
    });
    perMode.push({ label: m.label, sandbox, bindErr, bindValues, fnFound, fnErr, publishRoot, publishRootErr, calls });
  }

  const primary = perMode[0];
  const calls = primary.calls.map((c, i) => {
    const other = perMode[1].calls[i];
    const eqBoth = c.eq && !!(other && other.eq);
    const shadowRisk = c.shadowRisk || (other && other.shadowRisk) || null;
    return { ...c, eq: eqBoth, eqOut: c.eq, eqDefault: !!(other && other.eq), shadowRisk };
  });

  /* ⚠️ **默认发布根必须是 <ROOT>/published**。
   * 为什么要这条：`resolvePublishedRoot()` 的默认分支（没有 --out 时）以前**从未被求值**
   * （沙箱恒置 args.out 为真）→ 把它改坏成 `published/assets`，护栏照样全绿，
   * 而**默认构建**（用户不传 --out 的那种）会把 PWA 拷进子目录 → 产物根层 404。
   * 同名 `function` 声明「最后一个赢」的情况也一并被这条兜住：
   * 分析用的函数必须和运行时那个一致，而运行时的那个必须给出约定路径。 */
  const expectedDefault = path.join(opts.rootDir, 'published');
  const defaultRoot = perMode[1].publishRoot;
  const defaultRootOk = defaultRoot !== null && String(defaultRoot) === String(expectedDefault);

  return {
    publishRoot: primary.publishRoot,
    publishRootErr: primary.publishRootErr,
    bindErr: primary.bindErr,
    bindValues: primary.bindValues,
    /* ⚠️ **认不出 resolvePublishedRoot 就如实报出来**（第五轮审阅 Important 1）：
     *   以前是套一个伪造实现顶上去 → 「默认发布根」判据恒真 → 假绿。
     *   现在认不出 → publishRoot 为 null、defaultRootOk 为 false → 判红。 */
    fnFound: primary.fnFound,
    fnErr: primary.fnErr,
    calls,
    defaultRoot,
    expectedDefault,
    defaultRootOk,
    modes: perMode.map((m) => ({
      label: m.label, publishRoot: m.publishRoot, publishRootErr: m.publishRootErr,
      bindErr: m.bindErr, fnFound: m.fnFound, fnErr: m.fnErr,
    })),
    localNames: names,
    namespaces,
  };
}

/**
 * 裸标识符目标的「同名绑定」体检：作用域内的每一个绑定都要指向发布根。
 * @returns {null | {name: string, bad: string[]}}
 */
function shadowCheck(src, name, scope, sandbox, publishRoot) {
  const sites = bindingSitesInScope(src, name, scope);
  const bad = [];
  for (const site of sites) {
    const r = evalIn(sandbox, '(' + site.expr + ')');
    if (!r.ok) { bad.push(name + ' = ' + site.expr + '（求值失败：' + r.err + '）'); continue; }
    if (publishRoot === null || String(r.value) !== String(publishRoot)) {
      bad.push(name + ' = ' + site.expr + '（求值得到 ' + String(r.value) + '）');
    }
  }
  return bad.length ? { name, bad } : null;
}
