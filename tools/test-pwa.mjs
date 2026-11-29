#!/usr/bin/env node
/**
 * PWA 最小可装版的护栏（28 条断言：27 条编号 + 1 条「清单对账」）。
 *
 * 为什么必须有：PWA 的东西**装不上不会报错** —— 图标不对、manifest 缺字段、
 * sw.js 没注册，用户只看到「添加到主屏幕」没反应或者图标是默认的，
 * 线上没有任何报错。只能靠这里盯。
 *
 * 判据（每条独立、互不依赖）：
 *   1  manifest 存在且能解析
 *   1b manifest 顶层是一个**对象**（不是 null / 数组 / 字符串）
 *   2  display=standalone / start_url=/ / scope=/
 *   3  theme_color / background_color 与站内 theme-color 一致（启动不闪白）
 *   4  icons 有 192 与 512，且文件真实存在
 *   5  manifest 里没有 ?k=（口令不能进 SW 作用域相关 URL）
 *   6  sw.js 存在
 *   7  sw.js 对 /img/ 只有「不处理」，没有任何缓存
 *   8  sw.js 认得出哈希命名的 app.js/css、且不认 manifest.<hash>.js
 *   9  sw.js 对 POST / 跨域 / 带 ?k= 都是「不处理」
 *   10 build.mjs 里有**真实的** copyPwaFiles 调用点（词法级：注释/字符串里的不算）
 *   11 四处 head 各有 manifest link；三处 apple-touch-icon 指向 PNG
 *   12 拷贝通道对着临时目录真跑一次 → 两个文件都在、内容与源逐字一致
 *   13 /assets/ 走**前缀规则**（不是白名单）→ 将来新增的资产也会被 cache-first
 *      （白名单的话，新增资产会**静默**掉出缓存，没有任何测试会报警）
 *   14  **行为层**：把 sw.js 放进 vm 沙箱真跑一遍 → /img/ /pic/ POST 跨域 ?k= 全都不接走，
 *      该缓存的都接走。源码层的判据只认「代码长什么样」，这一层认「实际发生了什么」
 *      —— 宽泛缓存规则插在守卫**前面**时，源码层全绿但图**真的被缓存了**，只有这一层能抓。
 *      ⚠️ 样例 URL 必须用**生产真实形态**：图片代理只吐 .webp
 *      （functions/img/[[path]].js 的放行正则：/img/<日期>/<slug>/<hash>_<序号>.webp）。
 *      只用 .jpg 样例的话，一条「.webp 一律 cache-first」的规则能全绿通过，
 *      而线上真图**全部被缓存**（吃 Functions 配额 + 把内容钉死）。
 *   15  site/app.js 用**绝对路径** `/sw.js` 注册了 Service Worker（相对路径只覆盖日期目录）
 *      —— SW 注册是 PWA 的开关，注册不上没有任何报错，只靠这里盯。
 *   16  三张 PNG 的**实际像素**（读 PNG 文件头 + 顺着 chunk 走到 IEND）= 192 / 512 / 180
 *   17  manifest 声明的 icons.sizes 与文件**实际**像素一致（声明不算数）
 *   18  build.mjs 传给 copyPwaFiles 的目标**求值后**就是发布根（不是日期目录、不是它的子目录）
 *   19  拷贝通道对着 build.mjs 的**真实目标**真跑一次 → 文件落在发布根层、内容逐字一致
 *   20  copyPwaFiles 拒绝日期目录**及其子目录**当目标（配错要响，不能静默把 PWA 拷进会被删掉的目录）
 *   21  **清单对账**：跑过的断言与独立登记表（tools/pwa-guard-labels.mjs）逐条一致
 *      —— 防止某段被条件跳过 → 少跑却判绿；也防止「加断言忘了改常数」造成假红
 *      ⚠️ 第五轮起连**判据指纹**一起核（tools/pwa-guard-criteria.mjs）：
 *         只核标签不够 —— 把某条断言的**判据**改成恒真（cond || true），标签一个字没动
 *         → 对账照样过 → 护栏全绿而它**什么都不验了**（审阅实测 24/0 假绿）。
 *   22  site/_headers 存在 + 给 /sw.js 定「每次回源」+ 构建会把它拷到**产物根层**
 *      —— Pages 只从发布根读 _headers；放日期目录里 = 没放 → sw.js 继续被 CDN 缓存 4 小时
 *   23  site/app.js 的 SW 注册失败会打 console.warn（静默 ≠ 不可观测）
 *   24  sw.js 的 activate 只清**自己前缀**的缓存（不越权删同源别的应用的缓存）
 *   25  build.mjs 的**运行期复核**独立算发布根（不复用 resolvePublishedRoot）
 *      —— 复用的话两者会**一起错**，运行期这道闸等于没有
 *      —— **词法级**判定：先剥注释再按语法取 pwaRoot 的赋值表达式，断言它不调用 resolvePublishedRoot
 *         （纯文本比对两头都错：注释诱饵 → 假绿；语义等价的 path.resolve → 假红）
 *   26  `_headers` 的拷贝**目标**是发布根（不是日期目录 —— Pages 只从发布根读它）
 *      —— 放日期目录里 = 没放 → /sw.js 继续被 CDN 缓存 4 小时（F4 的问题原封不动回来）
 *
 * ⚠️ 读源码前**先剥注释**（tools/strip-comments.mjs）：这个仓库的注释里
 *    就写着「/img/」「manifest」这些关键词，不剥会把说明书当成代码。
 * ⚠️ 「构建时 PWA 到底被拷到哪儿」不能靠**护栏自己造变量**来判断 ——
 *    造出来的 publishedRoot 跟 build.mjs 里真实的绑定是两回事。
 *    → 见 tools/pwa-target.mjs：词法级找调用点 + 按 build.mjs 自己的代码求值。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { copyPwaFiles, PWA_FILES } from './pwa-files.mjs';
import { stripJsComments } from './strip-comments.mjs';
import { analyzeCopyTarget, extractCriteria } from './pwa-target.mjs';
import { RECONCILE_LABEL, reconcile, criterionHash } from './pwa-guard-labels.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let pass = 0;
let fail = 0;
let checks = 0;
/** 实际跑过的断言标签（按顺序）—— 断言 21 拿它跟独立登记表对账。 */
const ranLabels = [];
function check(name, cond, extra) {
  checks++;
  ranLabels.push(name);
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

const read = (rel) => {
  /* ⚠️ 读不到就返回空串 —— 让对应断言**红**，而不是抛异常把脚本搞崩。
     崩掉的套件不算「断言红」（跑批器会单独报「崩」），还会连带丢掉后面的断言和结尾统计。 */
  const p = path.join(ROOT, rel);
  try {
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  } catch (err) {
    return '';
  }
};
const exists = (rel) => {
  try { return fs.existsSync(path.join(ROOT, rel)); } catch (err) { return false; }
};

/* ── 1~5：manifest ───────────────────────────────────────────── */
let manifest = null;
let manifestErr = null;
try {
  manifest = JSON.parse(read('site/pwa/manifest.json'));
} catch (err) {
  manifestErr = String((err && err.message) || err);
}
check('1 manifest.json 存在且能解析', manifestErr === null, manifestErr);

const isPlainObject = manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest);
check('1b manifest 顶层是一个对象（不是 null / 数组 / 字符串）', isPlainObject,
  { type: manifest === null ? 'null' : Array.isArray(manifest) ? 'array' : typeof manifest });

/* ⚠️ 2~5 **无条件跑**（不再塞进 `if (manifest)` 里）——
   以前包在 if 里：manifest 解析成 null 时这 4 条**整块被跳过**，
   输出还是「通过 13 / 失败 0」+ 退出码 0 —— **少跑 4 条却判绿**。
   现在缺数据就红（mf 是空对象 → 每条判据自己失败）。 */
const mf = isPlainObject ? manifest : {};

check('2 manifest 的 display=standalone / start_url=/ / scope=/',
  mf.display === 'standalone' && mf.start_url === '/' && mf.scope === '/',
  { display: mf.display, start_url: mf.start_url, scope: mf.scope });

const themeMatch = read('site/template.html').match(/<meta name="theme-color" content="([^"]+)"/);
const theme = themeMatch ? themeMatch[1] : null;
check('3 manifest 的 theme_color / background_color 与站内 theme-color 一致',
  theme !== null && mf.theme_color === theme && mf.background_color === theme,
  { theme, theme_color: mf.theme_color, background_color: mf.background_color });

const icons = Array.isArray(mf.icons) ? mf.icons : [];
const sizes = icons.map((i) => i.sizes);
/* ⚠️ manifest 的 src 是**站点 URL**（/assets/…），而图标源文件在 **site/assets/** ——
   build.mjs 把 site/assets 整个拷到 published/assets（URL 才变成 /assets/…）。
   直接拿 src 去 exists() 会去找工程根的 assets/（那里只有 shortcut.ico）→ **假红**
   （断言标签写的是「文件都在 site/assets/」，实现却查别处 → 假红最难查）。 */
const missing = icons.map((i) => String(i.src || '').replace(/^\//, '')).filter((rel) => !exists(path.join('site', rel)));
check('4 manifest 的 icons 有 192 与 512，且文件都在 site/assets/',
  sizes.includes('192x192') && sizes.includes('512x512') && missing.length === 0,
  { sizes, missing });

check('5 manifest 里没有 ?k=（口令不能进 SW 作用域相关 URL）',
  !read('site/pwa/manifest.json').includes('?k='));

/* ── 6~9：sw.js ──────────────────────────────────────────────── */
const swExists = exists('site/pwa/sw.js');
check('6 site/pwa/sw.js 存在', swExists);
/* ⚠️ 读出来放在块外 —— 断言 13 也要用它（块级作用域里的 const 出不来）。
   文件不在时读出空串 → 断言 7/8/9/13 照样跑、照样红（而不是被整段跳过）。 */
const sw = swExists ? stripJsComments(read('site/pwa/sw.js')) : '';
const swLines = sw.split('\n');

/**
 * 「不处理」= 从守卫行起往后看，到**这条守卫自己的**第一个 return 语句为止，那一段里
 * 只有一个**裸 return**（`return;`）。
 *
 * ⚠️ **不能只判「这一行里有 return 这个词」** —— `return cacheFirst(req);` 也会被放过，
 *    而那正是护栏要守的红线（把图片代理接进缓存 = 白吃 Functions 配额 + 把内容钉死）。
 * ⚠️ **只看语句级的 return**（`/(^|[;{}()])\s*(return[^;]*;)/`）：字符串里的 'return;'
 *    不算 —— 否则 `console.log('return;'); return cacheFirst(req);` 能骗过判据（洞 B）。
 * ⚠️ **遇到下一条守卫就停**（那行含 `if (`）：否则守卫掏空、不 return 时，会**借邻条**
 *    的裸 return 过关（洞 A）。
 * ⚠️ **裸 return 的写法要严**：`/^return\s*;$/` 才算裸。
 *    `return cacheFirst(req);`、`return(caches.match(req));`（return 后**无空格**）
 *    都不是裸 return —— 后者黑名单 `cache\.` 也匹配不到（是 `caches.`）。
 * ⚠️ **黑名单看 return 之前的整段**：同一行里 return 前面的 cacheFirst(...) 也算坏。
 */
function isPassThrough(lines, idx) {
  const seg = lines.slice(idx, idx + 3);
  const before = [];
  for (let k = 0; k < seg.length; k++) {
    const l = seg[k];
    if (k > 0 && /\bif\s*\(/.test(l)) return false;        // 下一条守卫 → 它的 return 不算本守卫的
    const m = l.match(/(^|[;{}()])\s*(return[^;]*;)/);       // 语句级 return（不被字符串骗）
    if (m) {
      const head = l.slice(0, m.index + (m[1] ? m[1].length : 0));
      if (/respondWith|cacheFirst|networkFirst|cache[.s]/.test(before.join('\n') + head + m[2])) return false;
      return /^return\s*;$/.test(m[2].trim());
    }
    before.push(l);
  }
  return false;
}

// 7：/img/ 只允许出现在「不处理」的分支里
const imgIdx = swLines.map((l, i) => (l.includes('/img/') ? i : -1)).filter((i) => i >= 0);
check('7 sw.js 对 /img/ 只有「不处理」，没有任何缓存',
  imgIdx.length > 0 && imgIdx.every((i) => isPassThrough(swLines, i)),
  imgIdx.map((i) => swLines[i]));

// 8：抽出 sw.js 里的正则字面量，真跑一下看它认不认得
const regexes = [];
for (const line of swLines) {
  const m = line.match(/^\s*const\s+\w+\s*=\s*(\/.*\/)\s*;?\s*$/);
  if (!m) continue;
  /* ⚠️ **掐掉两端的斜杠** —— 那是正则字面量的**分隔符**，不是模式的一部分。
     直接 new RegExp('/…/ ') 会变成「要求匹配两个斜杠」→ 永远不中，
     于是断言 8 在**好的版本上也红**（这种假红最难查：看起来像护栏太严）。
     掐掉后模式是 \/(?:app)\.[0-9a-z]{1,8}\.(?:js|css)$ —— 正好对上 app.<hash>.js。 */
  try { regexes.push(new RegExp(m[1].slice(1, -1))); } catch { /* 不是合法正则，跳过 */ }
}
const recognizesApp = regexes.some((r) => r.test('/2026-11-28/app.k113ki.js'));
const ignoresManifest = !regexes.some((r) => r.test('/2026-11-28/manifest.1mawdzn.js'));
check('8 sw.js 认得出哈希命名的 app.js/css、且不认 manifest.<hash>.js',
  recognizesApp && ignoresManifest, { regexCount: regexes.length });

// 9：POST / 跨域 / 带 ?k= 的请求必须是「不处理」
const mustNotHandle = [
  { label: '非 GET 请求', re: /method\s*!==\s*['"]GET['"]/ },
  { label: '跨域请求', re: /origin\s*!==\s*self\.location\.origin/ },
  { label: '带 ?k= 的请求', re: /searchParams\.has\(\s*['"]k['"]\s*\)/ },
];
const bad = [];
for (const m of mustNotHandle) {
  const idx = swLines.findIndex((l) => m.re.test(l));
  if (idx < 0 || !isPassThrough(swLines, idx)) bad.push(m.label);
}
check('9 sw.js 对 POST / 跨域 / 带 ?k= 的请求都是「不处理」', bad.length === 0, bad);

/* ── 10：build.mjs 里有**真实的**拷贝调用点 ─────────────────────
 *
 * ⚠️ 这一条只管「**有没有**」—— 目标对不对交给断言 18（求值）。
 *    「有没有」也必须词法级地找：注释里写一句
 *    `// await copyPwaFiles(ROOT, path.join(publishedRoot, date));`
 *    或者字符串字面量里写一句，都不算真调用点。
 *    （以前按「源码文本里第一个 copyPwaFiles(」找 → 诱饵能骗过去。）
 */
const buildSrc = read('tools/build.mjs');

/* ⚠️ 沙箱指向一个**假的**发布根（系统临时目录），所以真拷也不会碰 published/。 */
const FAKE_PUB = path.join(os.tmpdir(), 'pwa-fake-published');
const FAKE_DATE = '2026-11-28';
const FAKE_ROOT = path.join(os.tmpdir(), 'pwa-fake-root');

const targetInfo = analyzeCopyTarget(buildSrc, {
  rootDir: FAKE_ROOT,
  outDir: FAKE_PUB,
  date: FAKE_DATE,
});

check('10 build.mjs 里有真实的 copyPwaFiles 调用点（词法级：注释/字符串里的不算）',
  targetInfo.calls.length > 0,
  {
    calls: targetInfo.calls.length,
    publishRoot: targetInfo.publishRoot,
    bindErr: targetInfo.bindErr,
    targets: targetInfo.calls.map((c) => c.args[1]),
  });

/* ── 11：四处 head ───────────────────────────────────────────── */
const manifestLink = '<link rel="manifest" href="/manifest.json">';
const headFiles = ['site/template.html', 'site/board.html', 'tools/build.mjs', 'functions/pic/[[path]].js'];
const missingLink = headFiles.filter((f) => !read(f).includes(manifestLink));
check('11a 四处 head 各有一行 <link rel="manifest" href="/manifest.json">',
  missingLink.length === 0, missingLink);

const iconRules = [
  { file: 'site/template.html', re: /<link rel="apple-touch-icon" href="\{\{ASSET_BASE\}\}\/apple-touch-icon\.png">/ },
  { file: 'site/board.html', re: /<link rel="apple-touch-icon" href="\/assets\/apple-touch-icon\.png">/ },
  { file: 'tools/build.mjs', re: /<link rel="apple-touch-icon" href="\.\.\/assets\/apple-touch-icon\.png">/ },
];
const badIcon = iconRules.filter((r) => !r.re.test(read(r.file))).map((r) => r.file);
check('11b 三处 apple-touch-icon 指向 PNG（格式逐字对）', badIcon.length === 0, badIcon);

const pngFiles = ['apple-touch-icon.png', 'pwa-192.png', 'pwa-512.png'];
const missingPng = pngFiles.filter((f) => !exists(path.join('site', 'assets', f)));
check('11c 三张 PNG 都在 site/assets/', missingPng.length === 0, missingPng);

/* ── 12：拷贝通道对着临时目录真跑一次 ────────────────────────── */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-check-'));
try {
  /* ⚠️ 拷贝要**兜住异常** —— 源文件缺失时 copyPwaFiles 会抛 ENOENT，
     直接抛出去 = 脚本崩 = 跑批器报「崩」而不是「红」，还会连带丢掉断言 12/13
     和结尾的统计行。兜住之后：断言 12 记红，其余断言照跑。 */
  let written = [];
  let sameManifest = false;
  let sameSw = false;
  let copyError = null;
  try {
    written = await copyPwaFiles(ROOT, tmp);
    sameManifest = fs.existsSync(path.join(tmp, 'manifest.json'))
      && fs.readFileSync(path.join(tmp, 'manifest.json'), 'utf8') === read('site/pwa/manifest.json');
    sameSw = fs.existsSync(path.join(tmp, 'sw.js'))
      && fs.readFileSync(path.join(tmp, 'sw.js'), 'utf8') === read('site/pwa/sw.js');
  } catch (err) {
    copyError = String((err && err.message) || err);
  }
  check('12 拷贝通道真跑一次：两个文件都在、内容与源逐字一致',
    copyError === null && PWA_FILES.length === 2 && written.length === 2 && sameManifest && sameSw,
    { declared: PWA_FILES.length, written, sameManifest, sameSw, copyError });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

/* ── 13：/assets/ 必须走前缀规则，不能是白名单 ────────────────── */
check('13 sw.js 的 /assets/ 走前缀规则（新增资产也会 cache-first，不是白名单）',
  /startsWith\(\s*['"]\/assets\/['"]\s*\)/.test(sw) && !/PRECACHE\.includes\(/.test(sw),
  { hasPrefixRule: /startsWith\(\s*['"]\/assets\/['"]\s*\)/.test(sw), hasWhitelist: /PRECACHE\.includes\(/.test(sw) });

/* ── 14：行为层判据 —— 把 sw.js 放进 vm 沙箱跑真行为 ──────────────────
 *
 * 为什么还要这一层：断言 7/9 判的是「代码长什么样」（字符串判据），而红线真正关心的是
 * 「/img/ 到底有没有被 SW 接走」。字符串判据抓不到这一种坏法：
 *
 *     if (url.pathname.endsWith('.webp')) { event.respondWith(cacheFirst(req)); return; }  // 插在守卫**前面**
 *
 * —— /img/ 那一行仍然是「裸 return」，字符串判据全绿，但 /img/ 的图**真的被缓存了**
 *    （吃 Functions 配额 + 把用户看到的内容钉死）。只有真跑一遍才知道。
 *
 * ⚠️ 样例必须用**生产真实形态**：图片代理（functions/img/[[path]].js）只放行 .webp，
 *    URL 形如 /img/<日期>/<slug>/<10位hex>_<3位数字>.webp（缩略图多一个 _t）。
 *    样例要是只有 .jpg，这条「.webp 一律 cache-first」的规则就**抓不到**。
 *
 * 沙箱里 fetch / caches 全是假的，只回答一个问题：这个请求有没有被 event.respondWith() 接走。
 */
const SW_ORIGIN = 'https://example.com';
const SW_MUST_NOT = [
  { label: 'GET /img/ 图片代理（原图 .webp）', method: 'GET', url: `${SW_ORIGIN}/img/2026-11-28/jianwen/b29abc584c_001.webp` },
  { label: 'GET /img/ 图片代理（缩略图 _t.webp）', method: 'GET', url: `${SW_ORIGIN}/img/2026-11-28/jianwen/b29abc584c_001_t.webp` },
  { label: 'GET /img/ 图片代理（另一个分类 .webp）', method: 'GET', url: `${SW_ORIGIN}/img/2026-11-28/jianshe/d41d8cd98f_012.webp` },
  { label: 'GET /img/ 图片代理（.jpg 形态）', method: 'GET', url: `${SW_ORIGIN}/img/2026-11-28/pic-1.jpg` },
  { label: 'GET /pic/ 单图页', method: 'GET', url: `${SW_ORIGIN}/pic/abc123` },
  { label: 'GET /board/api 留言板接口', method: 'GET', url: `${SW_ORIGIN}/board/api/list` },
  { label: 'GET /likes/ 点赞接口', method: 'GET', url: `${SW_ORIGIN}/likes/1` },
  { label: 'POST 根页（写操作）', method: 'POST', url: `${SW_ORIGIN}/` },
  { label: 'GET 跨域', method: 'GET', url: 'https://cdn.example.com/assets/logo.jpg' },
  { label: 'GET 跨域图片（.webp）', method: 'GET', url: 'https://cdn.example.com/img/x.webp' },
  { label: 'GET 跨域图片（.jpg）', method: 'GET', url: 'https://cdn.example.com/img/x.jpg' },
  { label: 'GET 根页带 ?k= 口令', method: 'GET', url: `${SW_ORIGIN}/?k=secret` },
  { label: 'GET 日期页带 ?k= 口令', method: 'GET', url: `${SW_ORIGIN}/2026-11-28/?k=secret` },
  { label: 'GET 资产带 ?k= 口令', method: 'GET', url: `${SW_ORIGIN}/assets/logo.jpg?k=secret` },
];
const SW_MUST = [
  { label: 'GET /assets/logo.jpg（cache-first）', method: 'GET', url: `${SW_ORIGIN}/assets/logo.jpg` },
  { label: 'GET /assets/logo.webp（cache-first）', method: 'GET', url: `${SW_ORIGIN}/assets/logo.webp` },
  { label: 'GET /assets/og-cover.png（不在 PRECACHE 里 → 证明是前缀规则）', method: 'GET', url: `${SW_ORIGIN}/assets/og-cover.png` },
  { label: 'GET 哈希 app.js（cache-first）', method: 'GET', url: `${SW_ORIGIN}/2026-11-28/app.k113ki.js` },
  { label: 'GET 哈希 app.css（cache-first）', method: 'GET', url: `${SW_ORIGIN}/2026-11-28/app.k113ki.css` },
  { label: 'GET /（network-first）', method: 'GET', url: `${SW_ORIGIN}/` },
  { label: 'GET 日期页（network-first）', method: 'GET', url: `${SW_ORIGIN}/2026-11-28/` },
  { label: 'GET /archive/（network-first）', method: 'GET', url: `${SW_ORIGIN}/archive/` },
  { label: 'GET /manifest.json（network-first）', method: 'GET', url: `${SW_ORIGIN}/manifest.json` },
];

function buildSwSandbox(code) {
  const handlers = {};
  class MockResponse {
    constructor(body) { this.body = body; this.ok = true; this.status = 200; }
    clone() { return new MockResponse(this.body); }
  }
  const cache = {
    async match() { return null; },
    async add() {},
    async put() {},
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    URL,
    Response: MockResponse,
    caches: {
      async open() { return cache; },
      async keys() { return []; },
      async delete() { return true; },
    },
    fetch: async () => new MockResponse('mock'),
    self: {
      location: { origin: SW_ORIGIN },
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'sw.js' });
  return handlers;
}

async function dispatchSw(handlers, c) {
  const req = { method: c.method || 'GET', url: c.url, headers: { get: () => null } };
  let handled = false;
  let pending = null;
  const event = {
    request: req,
    respondWith(p) { handled = true; pending = p; },
    waitUntil(p) { if (p && typeof p.catch === 'function') p.catch(() => {}); },
  };
  try {
    for (const h of handlers.fetch || []) await h(event);
    if (pending) { try { await pending; } catch { /* 取不到资源不参与判定 */ } }
  } catch (err) {
    return { handled, err: String((err && err.message) || err) };
  }
  return { handled, err: null };
}

const swBehavior = [];
{
  let handlers = null;
  let envErr = null;
  try {
    handlers = buildSwSandbox(read('site/pwa/sw.js'));
  } catch (err) {
    envErr = String((err && err.message) || err);
  }
  for (const c of SW_MUST_NOT.concat(SW_MUST)) {
    const wantHandled = SW_MUST.indexOf(c) >= 0;
    if (!handlers) {
      swBehavior.push({ label: c.label, ok: false, why: 'sw.js 跑不起来：' + envErr });
      continue;
    }
    const r = await dispatchSw(handlers, c);
    const ok = r.err === null && r.handled === wantHandled;
    swBehavior.push({
      label: c.label,
      ok,
      why: r.err || (r.handled === wantHandled ? '' : (wantHandled ? '没有被 respondWith 接走' : '被 respondWith 接走了')),
    });
  }
}
const swBad = swBehavior.filter((r) => !r.ok);
check('14 sw.js 行为级：/img/ /pic/ POST 跨域 ?k= 都不接走，且该缓存的都接走（vm 沙箱）',
  swBad.length === 0, swBad);

/* ── 15：site/app.js 用绝对路径注册了 Service Worker ──────────────────
 *
 * 为什么需要：SW 注册是 PWA 的**开关** —— 注册不上，用户看到的是「能装但没缓存、
 * 离线打不开」，而且**没有任何报错**。这条规则以前没人测过：
 * 谁把 site/app.js 末尾那段删了，护栏照样全绿。
 */
const appJs = read('site/app.js');
const regArgs = [...appJs.matchAll(/serviceWorker\.register\(\s*['"]([^'"]*)['"]\s*\)/g)].map((m) => m[1]);
const hasFeatureGuard = /['"]serviceWorker['"]\s+in\s+navigator/.test(appJs);
check('15 site/app.js 用绝对路径 /sw.js 注册了 Service Worker（相对路径只覆盖日期目录）',
  regArgs.includes('/sw.js') && regArgs.every((a) => a.startsWith('/')) && hasFeatureGuard,
  { regArgs, hasFeatureGuard });

/* ── 16/17：PNG 的**真实像素**（读文件头，不信文件名也不信 manifest 的声明） ──
 *
 * 为什么要读：设计文档 §4.5 明写「生成后必须校验实际像素尺寸」，但以前只在
 * Task 1 的一次性 shell 命令里做过，**没进永久护栏**。
 * 后果：把 512 那张图**冒充** 192 那张（文件名对、manifest 声明对、实际像素错），
 * 护栏全绿，装出来的图标是缩过的糊图。
 *
 * ⚠️ **只读 IHDR 是不够的**：把 PNG 截断（IHDR 完整、后面的数据没了），
 *    头部的像素尺寸照样读得出来 → 护栏全绿，但那个文件**根本不是一张能显示的图**。
 *    → 顺着 chunk 走一遍，必须正好走到 IEND 结束（截断在这里露馅）。
 * ⚠️ **读文件本身也可能炸**（路径变成目录 → EISDIR；权限不足…）——
 *    一炸护栏就崩，崩掉的套件不算「断言红」→ 必须兜住，返回 null（=红）。
 */
function pngRealSize(rel) {
  const p = path.join(ROOT, rel);
  let buf;
  try {
    if (!fs.existsSync(p)) return null;
    if (!fs.statSync(p).isFile()) return null;        // 路径变成了目录 → 不是 PNG
    buf = fs.readFileSync(p);
  } catch (err) {
    return null;                                       // 读不出来（EISDIR 等）→ 红，不是崩
  }
  try {
    // 最小合法 PNG = 8 签名 + 25 IHDR + 12 IEND
    if (buf.length < 45) return null;
    if (buf.readUInt32BE(0) !== 0x89504e47) return null;          // PNG 签名
    if (buf.toString('latin1', 12, 16) !== 'IHDR') return null;     // 第一个 chunk 必须是 IHDR
    let off = 8;
    let sawIend = false;
    while (off + 8 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.toString('latin1', off + 4, off + 8);
      const next = off + 12 + len;            // length(4) + type(4) + data(len) + crc(4)
      if (next > buf.length) return null;     // chunk 越界 → 文件被截断
      if (type === 'IEND') { sawIend = true; off = next; break; }
      off = next;
    }
    if (!sawIend) return null;                // 没走到 IEND → 截断
    if (off !== buf.length) return null;      // IEND 之后还有字节 → 不是完整 PNG
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } catch (err) {
    return null;
  }
}
const PNG_EXPECT = [
  { rel: path.join('site', 'assets', 'pwa-192.png'), w: 192, h: 192 },
  { rel: path.join('site', 'assets', 'pwa-512.png'), w: 512, h: 512 },
  { rel: path.join('site', 'assets', 'apple-touch-icon.png'), w: 180, h: 180 },
];
const pngBad = PNG_EXPECT.map((e) => {
  const s = pngRealSize(e.rel);
  return { file: e.rel, want: e.w + 'x' + e.h, got: s ? s.width + 'x' + s.height : '不是 PNG / 读不出' };
}).filter((x) => x.want !== x.got);
check('16 三张 PNG 的实际像素尺寸正确（读 PNG 头：192 / 512 / 180）', pngBad.length === 0, pngBad);

const iconRealBad = [];
for (const it of icons) {
  const rel = String(it.src || '').replace(/^\//, '');
  const s = pngRealSize(path.join('site', rel));
  const got = s ? s.width + 'x' + s.height : '不是 PNG / 读不出';
  if (got !== String(it.sizes || '')) iconRealBad.push({ src: it.src, sizes: it.sizes, got });
}
check('17 manifest 声明的 icons.sizes 与文件实际像素一致（声明不算数）',
  icons.length > 0 && iconRealBad.length === 0, iconRealBad);

/* ── 18：拷贝目标求值后必须落在**发布根层** ────────────────────────
 *
 * 以前的洞（I1）：断言 10 只查**源码文本里第一个** `copyPwaFiles(`（注释/字符串里的
 * 诱饵也算）+ 断言 18/19 用**护栏自造**的沙箱变量 `publishedRoot`
 * → 断言跟 build.mjs 的**真实绑定**脱钩。三种绕过全绿（通过 24 / 失败 0）：
 *   B1a 注释里放诱饵调用，真实调用拷去 published/assets
 *   B1b 字符串字面量里放诱饵调用
 *   B1c 把 publishedRoot 重绑成 path.join(resolvePublishedRoot(), 'site-' + date)
 * 真实后果：产物根层没有 manifest.json / sw.js → 浏览器 404 → **PWA 静默失效**。
 *
 * 现在（tools/pwa-target.mjs）：
 *   · **词法级**找出所有真调用点（注释/字符串/正则里的不算）；
 *   · 按 **build.mjs 自己的代码**求值（真实 resolvePublishedRoot + 真实 publishedRoot
 *     绑定表达式；绑定值不一致 → 直接判红）；
 *   · 每个调用点的目标都必须 **=== 发布根**（不是日期目录、不是它的子目录）。
 */
const badCalls = targetInfo.calls.filter((c) => !c.eq);
/* ⚠️ **护栏自己算期望值**，不信分析器的自评标志（第七轮审阅 Important 1）：
 *   分析器自己报 `defaultRootOk`（「默认发布根对不对」）—— 那个标志在**分析器内部**：
 *   有人把 `const defaultRootOk = …` 改成 `= true`，再把 resolvePublishedRoot 的默认分支改坏
 *   → 分析器报「一切正常」→ 护栏 28/0 全绿，而**默认发布根其实已经算错了**。
 *   → 这里拿**护栏自己知道**的假沙箱根（FAKE_ROOT）算出期望值，
 *     再和分析器**报出来的** publishRoot 比 —— 分析器骗不了自己。 */
const defaultMode = (targetInfo.modes || []).find((m) => m.label === 'default');
const expectedDefaultRoot = path.join(FAKE_ROOT, 'published');
const defaultRootReportedOk = !!defaultMode && defaultMode.publishRoot === expectedDefaultRoot;
/* ⚠️ **同名遮蔽**体检：目标是裸标识符时，它在**调用点所在作用域**内的每一个绑定
   都必须指向发布根。同一函数里有两个同名绑定、其中一个指向子目录 → 运行时可能命中它
   → 判红。（别的函数里的同名变量不在作用域内 → 不算，也不该算。） */
const shadowBad = targetInfo.calls.filter((c) => c.shadowRisk);
check('18 build.mjs 传给 copyPwaFiles 的目标求值后就是发布根（不是日期目录、不是它的子目录）',
  targetInfo.calls.length > 0
    && targetInfo.publishRoot !== null
    && defaultRootReportedOk
    && targetInfo.publishRootErr === null
    && targetInfo.bindErr === null
    && targetInfo.defaultRootOk
    && badCalls.length === 0
    && shadowBad.length === 0,
  {
    calls: targetInfo.calls.length,
    publishRoot: targetInfo.publishRoot,
    publishRootErr: targetInfo.publishRootErr,
    bindErr: targetInfo.bindErr,
    bindValues: targetInfo.bindValues,
    /* ⚠️ 护栏自己算的期望值 vs 分析器报出来的值（不信分析器的自评标志） */
    defaultRootReportedOk,
    expectedDefaultRoot,
    defaultModePublishRoot: defaultMode ? defaultMode.publishRoot : null,
    /* ⚠️ 认不出 resolvePublishedRoot 时**要看得见**（第五轮审阅 Important 1）：
     *   以前分析器会套一个**伪造实现**顶上去 → 判据恒真 → 假绿；
     *   现在认不出就是认不出（判红），诊断里必须写清楚「为什么认不出」。 */
    fnFound: targetInfo.fnFound,
    fnErr: targetInfo.fnErr,
    localNames: targetInfo.localNames,
    namespaces: targetInfo.namespaces,
    modes: targetInfo.modes,
    defaultRoot: targetInfo.defaultRoot,
    expectedDefault: targetInfo.expectedDefault,
    defaultRootOk: targetInfo.defaultRootOk,
    bad: badCalls.map((c) => ({ args: c.args, targetExpr: c.targetExpr, target: c.target, err: c.err, eqOut: c.eqOut, eqDefault: c.eqDefault })),
    shadow: shadowBad.map((c) => ({ targetExpr: c.targetExpr, scope: c.scope, risk: c.shadowRisk })),
  });

/* ── 19：拿**真实求值出来的目标**真拷一次 ────────────────────────────
 *
 * ⚠️ **目标必须落在沙箱的假发布根里**才允许真拷 ——
 *    以前护栏自己传自己的 tmp（跟 build.mjs 脱钩），后来改成「直接用求值结果」，
 *    如果求值结果是绝对字面量（有人把目标写死成 `C:\somewhere`），
 *    护栏就会**往任意路径写文件、还不清理**。
 *    → 先校验目标在沙箱内；不在就**拒绝拷**并判红（不写一个字节）。
 */
const sandboxPub = path.resolve(FAKE_PUB);
const evalTargets = targetInfo.calls.map((c) => c.target).filter((t) => typeof t === 'string');
const copyTarget = evalTargets.length ? evalTargets[0] : null;
const targetInSandbox = copyTarget !== null
  && (path.resolve(copyTarget) === sandboxPub
    || path.resolve(copyTarget).startsWith(sandboxPub + path.sep));

const copyState = {
  copied: false, atRoot: false, inDateDir: false, sameManifest: false, sameSw: false,
  err: null, refused: false, target: copyTarget, inSandbox: targetInSandbox,
};
try {
  if (copyTarget === null) {
    copyState.err = '没求出拷贝目标';
  } else if (!targetInSandbox) {
    copyState.refused = true;
    copyState.err = '拷贝目标不在沙箱发布根内，拒绝写入（免得往任意路径丢文件）：' + copyTarget;
  } else {
    /* ⚠️ 目标目录要**先建出来** —— copyFile 不会自己建目录（不存在就 ENOENT）。
       只在系统临时目录底下建，绝不碰工程里的 published/。
       ⚠️ ctx 跟 build.mjs 里传的一致：{ publishedRoot, date } ——
          拷贝通道据此精确判断「目标是不是掉进了 <发布根>/<日期> 这棵会被删掉的子树」。 */
    fs.mkdirSync(copyTarget, { recursive: true });
    const written = await copyPwaFiles(ROOT, copyTarget, { publishedRoot: FAKE_PUB, date: FAKE_DATE });
    copyState.copied = Array.isArray(written) && written.length === 2;
    const m1 = path.join(sandboxPub, 'manifest.json');
    const s1 = path.join(sandboxPub, 'sw.js');
    copyState.atRoot = fs.existsSync(m1) && fs.existsSync(s1);
    copyState.inDateDir = fs.existsSync(path.join(sandboxPub, FAKE_DATE, 'manifest.json'));
    copyState.sameManifest = fs.existsSync(m1) && fs.readFileSync(m1, 'utf8') === read('site/pwa/manifest.json');
    copyState.sameSw = fs.existsSync(s1) && fs.readFileSync(s1, 'utf8') === read('site/pwa/sw.js');
  }
} catch (err) {
  copyState.err = String((err && err.message) || err);
} finally {
  /* 只清沙箱自己（FAKE_PUB）；目标在沙箱外时我们根本没写过东西。 */
  fs.rmSync(FAKE_PUB, { recursive: true, force: true });
}
check('19 拷贝通道对着 build.mjs 的真实目标真跑一次：两个文件落在发布根层、内容逐字一致',
  copyState.copied && copyState.atRoot && !copyState.inDateDir
    && copyState.sameManifest && copyState.sameSw && copyState.err === null,
  copyState);

/* ── 20：拷贝通道必须**拒绝**日期目录（含它的子目录）──────────────────
 *
 * 为什么：拷错目录的代价是「静默失效」—— 没有任何报错，只有用户看到装不上。
 * 所以错配要**响**：拷贝通道自己挡掉（构建直接失败），而不是把文件安静地
 * 拷进一个每次构建都会被 fs.rm 删掉的目录。
 *
 * ⚠️ 以前只看 basename → `published/2026-11-28/assets` 照收（洞）。
 *    现在两种判据都要在：
 *      ① 精确判据（ctx 给了真实发布根 + 日期）：目标落在 <发布根>/<日期> 这棵子树里；
 *      ② 兜底判据（没给 ctx）：目标自身、或目标的父目录是 YYYY-MM-DD。
 *    还要验**合法写法不被误伤**：目标 = 发布根本身 → 必须放过。
 */
const refuseCases = [
  {
    label: '日期目录本身（ctx 精确判据）',
    target: path.join(FAKE_PUB, FAKE_DATE),
    ctx: { publishedRoot: FAKE_PUB, date: FAKE_DATE },
    wantThrow: true,
  },
  {
    label: '日期目录的子目录（ctx 精确判据）',
    target: path.join(FAKE_PUB, FAKE_DATE, 'assets'),
    ctx: { publishedRoot: FAKE_PUB, date: FAKE_DATE },
    wantThrow: true,
  },
  {
    label: '日期目录本身（无 ctx 的兜底判据）',
    target: path.join(FAKE_PUB, FAKE_DATE),
    ctx: undefined,
    wantThrow: true,
  },
  {
    /* ⚠️ 兜底判据**只看得见目标自己那一层** —— 「父目录是日期」这一层**故意不做**：
       那会误伤合法的 `--out`（`--out D:\work\2026-11-28\out`：父目录恰好叫日期，
       但那不是会被删掉的那棵子树）。
       → 上面两条「ctx 精确判据」才是真正的防线（build.mjs 一直传 ctx）。 */
    label: '兜底判据（无 ctx）：目标自身不是日期 → 放过（要精确保护就传 ctx）',
    target: path.join(FAKE_PUB, FAKE_DATE, 'assets'),
    ctx: undefined,
    wantThrow: false,
  },
  {
    label: '合法写法：目标就是发布根（不能误伤）',
    target: FAKE_PUB,
    ctx: { publishedRoot: FAKE_PUB, date: FAKE_DATE },
    wantThrow: false,
  },
  {
    /* ⚠️ --out 指到一个**父目录恰好叫日期**的目录（--out D:\work\2026-11-28\out）。
       被删掉的是 <发布根>/<日期>，而发布根自己就是 <...>\out → 目标安全 → 必须放过。
       以前「扫路径里任意一段日期」的粗暴判据会在这里误伤（把构建直接搞挂）。 */
    label: '合法写法：--out 指到别处、它自己的父目录恰好叫日期（不能误伤）',
    target: path.join(FAKE_PUB, FAKE_DATE, 'out'),
    ctx: { publishedRoot: path.join(FAKE_PUB, FAKE_DATE, 'out'), date: FAKE_DATE },
    wantThrow: false,
  },
];
const refuse = { ok: true, cases: [] };
for (const c of refuseCases) {
  let threw = false;
  let msg = '';
  try {
    /* ⚠️ 合法写法那两条要**先建目录** —— copyFile 不会自己建目录，
       不建就 ENOENT，会被误判成「抛了异常」（其实抛的是别的错）。 */
    if (!c.wantThrow) fs.mkdirSync(c.target, { recursive: true });
    await copyPwaFiles(ROOT, c.target, c.ctx);
  } catch (err) {
    threw = true;
    msg = String((err && err.message) || err);
  }
  const ok = threw === c.wantThrow && (!threw || /日期|date/i.test(msg));
  refuse.cases.push({ label: c.label, target: c.target, wantThrow: c.wantThrow, threw, ok, msg: msg.slice(0, 160) });
  if (!ok) refuse.ok = false;
}
try { fs.rmSync(FAKE_PUB, { recursive: true, force: true }); } catch { /* 清不掉也不影响判定 */ }
check('20 copyPwaFiles 拒绝日期目录及其子目录当目标（配错要响，不能静默把 PWA 拷进会被删掉的目录）',
  refuse.ok, refuse);

/* ── 22：Cloudflare Pages 的 _headers（第四轮审阅 F4）────────────────────
 *
 * 为什么必须有：Pages 默认把 **.js 当静态资产缓存 4 小时**
 *   （实测线上 /sw.js → `Cache-Control: public, max-age=14400, must-revalidate`，
 *   而 /manifest.json 和 / 都是 `max-age=0`）。
 *   而 SW 的更新机制是「浏览器定期重新拉 sw.js，比字节变了才换新」→
 *   CDN 缓存 4 小时意味着**改完 sw.js 线上要等 4~24 小时才生效，且不可预测**。
 *   设计文档里 sw.js 的**唯一**升级手段是「改 VERSION 字符串」——
 *   连新版本都要等半天才到客户端，那这手段基本没用。
 * → 用 Pages 的 _headers 文件显式给 /sw.js 定「每次回源重新验证」。
 *
 * ⚠️ _headers **只从发布根目录读** → 放日期目录里等于没放 → 构建必须拷到根层。
 * ⚠️ 这条**不走** PWA_FILES 那条拷贝通道（那条的既有断言写死了「两个文件」），
 *    所以构建里是单独一行 copyFile，这里也**另外**盯住它。
 */
let headersText = '';
let headersExist = false;
try {
  headersText = read('site/_headers');
  headersExist = true;
} catch { headersExist = false; }
const headersHasSwRule = /^ *\/sw\.js *$/m.test(headersText);
const headersNoCache = /^ *Cache-Control: *(public, *max-age=0|no-cache)/im.test(headersText);
const buildCopiesHeaders = /copyFile\( *path\.join\(ROOT, *'site', *'_headers'\)/.test(buildSrc);
check('22 site/_headers 存在且给 /sw.js 定「每次回源」+ 构建会把它拷到产物根层',
  headersExist && headersHasSwRule && headersNoCache && buildCopiesHeaders,
  { headersExist, headersHasSwRule, headersNoCache, buildCopiesHeaders });

/* ── 23：SW 注册失败要**打一行 warn**（静默 ≠ 不可观测）──────────────────
 *
 * 第四轮审阅 F3：原来 `.catch(() => {})` 把失败**完全吞掉** →
 * 万一 /sw.js 没部署上、被中间件拦了、或注册抛错，
 * **页面上一声不吭、控制台也一声不吭**，唯一症状是「装不上 PWA」，排查时完全瞎。
 * → 失败时打一行 console.warn：对用户零影响（页面照常），
 *   但排障时一眼能看出「注册失败」还是「注册了但没生效」。
 */
const swWarnOnFail = /serviceWorker\.register\([\s\S]{0,400}?\.catch\([\s\S]{0,400}?console\.warn/.test(appJs);
check('23 site/app.js 的 SW 注册失败会打 console.warn（静默 ≠ 不可观测）',
  swWarnOnFail, { swWarnOnFail });

/* ── 24：sw.js 的 activate 只清**自己前缀**的缓存（不越权删同源别的应用）──
 *
 * 第四轮审阅 F5：原来写的是「同源的全部缓存一律删掉，只留自己那个」→
 * 同一个源上以后挂了别的应用（别的 SW / 别的库）时，
 * **人家的缓存会被我们顺手删掉** —— 越权，而且极难排查。
 * → 改成按前缀筛：自己的旧版本照清（VERSION 升级时照样清得掉），别人的一律不碰。
 */
const swHasPrefix = /const CACHE_PREFIX *=/.test(sw);
const swCleanupScoped = /keys\.filter\( *\(k\) *=> *k\.startsWith\(CACHE_PREFIX\)/.test(sw);
const swCleanupNotGlobal = !/keys\.filter\( *\(k\) *=> *k *!== *CACHE *\)/.test(sw);
check('24 sw.js 的 activate 只清自己前缀的缓存（不越权删同源别的应用）',
  swHasPrefix && swCleanupScoped && swCleanupNotGlobal,
  { swHasPrefix, swCleanupScoped, swCleanupNotGlobal });

/* ── 25：build.mjs 的**运行期复核必须独立**算发布根 ─────────────────────
 *
 * 第五轮审阅 Important 1：运行期复核的意义是「**独立**复核」。
 *   如果它跟被复核的函数用**同一个** resolvePublishedRoot() →
 *   有人把那个函数改坏（默认分支返回 published/assets）→
 *   拷贝去了子目录、复核也跟着去看子目录 → 复核永远说「在」→
 *   **PWA 落在发布根之外也照样构建成功**（审阅端到端坐实过这个）。
 * → 复核必须**自己算**发布根：有 --out 就是 path.resolve(args.out)，否则 ROOT/published。
 */
/* ⚠️ **词法级**判定，**不能**用「原始文本正则」（第七轮审阅 Important 2 实测两头都错）：
 *   · 假绿：把闸门改回 `resolvePublishedRoot ()`（多个空格），再在**注释**里放一份「独立版」原文
 *     → 纯文本比对照样命中注释 → 护栏 28/0 全绿，而闸门其实已经跟被复核的函数绑死了
 *     （闸门跟着一起错 → PWA 落在发布根之外也照样构建成功）。
 *   · 假红：把 `path.join(ROOT, 'published')` 换成语义等价的 `path.resolve(ROOT, 'published')`
 *     → 纯文本比对判红 —— 而套件自己写着「合法重构不能判假红」。
 *   → 做法：先**剥注释**（字符串保留），再**按语法**取出 pwaRoot 的赋值表达式，
 *     断言这个表达式**不调用** resolvePublishedRoot（有没有空格、有没有换行都不管）。 */
const buildNoComments = stripJsComments(buildSrc);
const pwaRootAssign = /\bconst\s+pwaRoot\s*=\s*([\s\S]*?);/.exec(buildNoComments);
const runtimeGateFound = !!pwaRootAssign;
const runtimeGateExpr = runtimeGateFound ? pwaRootAssign[1].trim() : '';
const runtimeGateIndependent = runtimeGateFound && !/resolvePublishedRoot\s*\(/.test(runtimeGateExpr);
const runtimeGateNotReuse = !/\bconst\s+pwaRoot\s*=\s*resolvePublishedRoot\s*\(/.test(buildNoComments);
check('25 build.mjs 的运行期复核独立算发布根（不复用 resolvePublishedRoot，否则两者一起错）',
  runtimeGateIndependent && runtimeGateNotReuse,
  { runtimeGateFound, runtimeGateExpr: runtimeGateExpr.slice(0, 120), runtimeGateNotReuse });

/* ── 26：`_headers` 的拷贝**目标**必须是发布根（第七轮审阅 Important 3）────────
 *
 * 原来的断言 22 只验「源码里有这行 copyFile」→ 把**目标**改成日期目录也照样绿：
 *   await fs.copyFile(path.join(ROOT, 'site', '_headers'), path.join(publishedRoot, date, '_headers'));
 * → `_headers` 落到日期目录 = Pages 读不到（它**只从发布根读**）→ /sw.js 继续被 CDN 缓存 4 小时
 *   → **第四轮 F4 想解决的问题原封不动地回来**，而且线上零报错。
 *   当时只有慢速的行为层套件能抓到（不在变异套件里、还不能在母本跑）→ 实际防护很薄。
 * → 这条**独立成新断言**（不动既有断言 22 的标签与判据）。
 */
const headersCopyCall = /copyFile\(\s*path\.join\(\s*ROOT\s*,\s*'site'\s*,\s*'_headers'\s*\)\s*,\s*([\s\S]*?)\)\s*;/.exec(buildNoComments);
const headersCopyTarget = headersCopyCall ? headersCopyCall[1].trim() : '';
const headersTargetIsRoot = /^path\.join\(\s*publishedRoot\s*,\s*'_headers'\s*\)$/.test(headersCopyTarget);
check('26 _headers 的拷贝目标是发布根（不是日期目录 —— Pages 只从发布根读它）',
  !!headersCopyCall && headersTargetIsRoot,
  { found: !!headersCopyCall, target: headersCopyTarget.slice(0, 120), headersTargetIsRoot });

/* ── 21：断言清单对账（防止某段被条件跳过 → 少跑却判绿）──────────────
 *
 * 以前的洞：护栏最后一条是「跑满了预期的条数」，那个**常数写在护栏自己身上**。
 *   ① 加断言忘改常数 → 护栏**假红**（产品没问题，护栏却红）；
 *   ② 把这条断言自己删掉 → 没人再核对 → **自指盲区**。
 * → 登记表挪到独立文件（tools/pwa-guard-labels.mjs）：
 *   少跑 / 多跑 / 重复 → 这条变红，并说清是哪几条对不上。
/* ⚠️ check() 的实参在调用前求值 → 对账时要把**本条自己**也算进去。
 *
 * ⚠️ **判据指纹**（第五轮审阅 Important 3 · m7）：
 *   光核标签不够 —— 把某条断言的**判据**改成恒真，标签一个字没动 → 对账照样过
 *   → 护栏全绿而它什么都不验了（审阅实测 24/0 假绿）。
 *   → 这里把**本护栏源码**里每条 check() 的判据现算一遍指纹，交给对账一起核。
 *   改了判据却没重新生成 tools/pwa-guard-criteria.mjs → 这条红（**该红**，不是误报：
 *   它要的是「有意识地承认这次判据改动」）。
 */
const selfSrc = fs.readFileSync(path.join(__dirname, 'test-pwa.mjs'), 'utf8');
/* ⚠️ `RECONCILE_LABEL` 是**常量名**不是字面量 → 它的「标签」要还原成真正的标签文本。
 *   否则改个常量名（纯装饰性重构）就会让指纹表对不上 → 断言 21 **假红**
 *   （第七轮审阅 Minor 2 实测）。 */
const ranCriteria = extractCriteria(selfSrc).map((c) => ({
  label: c.label === 'RECONCILE_LABEL' ? RECONCILE_LABEL : c.label,
  hash: criterionHash(c.criterion),
}));
const rec = reconcile(ranLabels.concat([RECONCILE_LABEL]), ranCriteria);
check(RECONCILE_LABEL, rec.ok, rec);

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail) process.exit(1);
