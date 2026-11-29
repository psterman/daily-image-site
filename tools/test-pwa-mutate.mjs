#!/usr/bin/env node
/**
 * 变异测试：证明 test-pwa.mjs 真的有牙齿。
 *
 * 规矩（跟 tools/test-share-page-mutate.mjs 一样）：
 *   ① 每条变异都要写明「应该红的断言」和「应该仍然绿的断言」；
 *   ② 变异点必须**恰好命中一次** —— 命中 0 次说明脚本过期了（源码改了），
 *      命中 2 次说明锚点不唯一 —— 直接 exit 1，别把「脚本坏了」混进「没抓到」；
 *   ③ **必须还原**：改的是**源文件本身**（护栏要读它），
 *      所以跑完必须逐字节还原并校验 sha256；
 *      中途被打断（Ctrl+C / 崩了 / 超时）也要还原 → finally + exit 兜底。
 *   ④ 期望红 / 期望绿都用**子串**匹配 —— 护栏的标签以后可能会改，
 *      不该因为改了措辞就把这套脚本报废。
 *   ⑤ ⚠️ 除了「该红」的变异，还有**「应当仍然全绿」**的变异
 *      （合法重构：const target = publishedRoot; / path.join(publishedRoot, '') /
 *      resolvePublishedRoot() / 字符串里的诱饵）。
 *      **假红和假绿一样致命** —— 假红会把人逼到「别动护栏，绕过它」，
 *      护栏一旦被绕过就等于没有。这类变异用 expectAllGreen 标：
 *      跑完必须**一条红的都没有**（护栏输出里 0 条 ✗）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { EXPECTED_TOTAL_LINES, countAssertionLines } from './pwa-guard-labels.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const GUARD = path.join(ROOT, 'tools', 'test-pwa.mjs');
const TARGETS = {
  manifest: path.join(ROOT, 'site', 'pwa', 'manifest.json'),
  sw: path.join(ROOT, 'site', 'pwa', 'sw.js'),
  pwaFiles: path.join(ROOT, 'tools', 'pwa-files.mjs'),
  build: path.join(ROOT, 'tools', 'build.mjs'),
  tpl: path.join(ROOT, 'site', 'template.html'),
  app: path.join(ROOT, 'site', 'app.js'),
  /* ⚠️ Cloudflare Pages 的 _headers（第四轮新增）—— 它决定 /sw.js 的缓存头，
     放不对位置 = Pages 读不到 = sw.js 继续被 CDN 缓存 4 小时。 */
  headers: path.join(ROOT, 'site', '_headers'),
  /* ⚠️ 护栏**自己**也是变异目标：
     · 删掉护栏里的一条断言 → 「清单对账」（断言 21）必须抓到；
     · 改坏登记表 → 对账也必须抓到。
     这两条守的是「护栏自己被改残了」这类洞 —— 自指盲区只能靠外部盯。 */
  guard: GUARD,
  guardLabels: path.join(ROOT, 'tools', 'pwa-guard-labels.mjs'),
  /* ⚠️ 第七轮新增：**分析器本身**（tools/pwa-target.mjs）也进变异目标 ——
   *   把它的「自评标志」改成恒真 → 护栏必须靠**自己算的期望值**抓住
   *   （第七轮审阅 Important 1：只锁判据文本 → 改分析器照样假绿）。 */
  pwaTarget: path.join(ROOT, 'tools', 'pwa-target.mjs'),
  /* ⚠️ 判据指纹表（第五轮新增）—— 它虽然不是变异目标，但**必须**进「跑前查脏」：
     它被改了却没重新生成 → 护栏的对账会红 → 那是**该红**（要你承认这次判据改动）。
     不进 TARGETS 的话，跑批发现不了「改了指纹表但没改判据」这种反向不一致。 */
  guardCriteria: path.join(ROOT, 'tools', 'pwa-guard-criteria.mjs'),
};
/* ⚠️ **二进制目标**单独一份：PNG 不能按 utf8 文本读写（decode 会丢字节 → 还原不回去），
 *    也不能用文本锚点替换（要换的是**整张图**）。
 *    → 用 Buffer 快照 + 整份拷贝，sha256 也按字节比。 */
const BIN_TARGETS = {
  pwa192: path.join(ROOT, 'site', 'assets', 'pwa-192.png'),
  pwa512: path.join(ROOT, 'site', 'assets', 'pwa-512.png'),
  appleIcon: path.join(ROOT, 'site', 'assets', 'apple-touch-icon.png'),
};

/* build.mjs 里的调用点锚点（改过一轮：现在多传了 ctx） */
const CALL = '  await copyPwaFiles(ROOT, publishedRoot, { publishedRoot, date });';
const BIND = '  const publishedRoot = resolvePublishedRoot();\n  const publishedDir = path.join(publishedRoot, date);';
/* 第二轮之后又加了一行 import（要 PWA_FILES 做运行期复核）+ import 名字可能被改成别名 */
const IMPORT_LINE = "import { copyPwaFiles, PWA_FILES } from './pwa-files.mjs';";

const MUTANTS = [
  {
    id: 'M1', file: 'manifest', name: 'manifest 的 display 字段被删了（装出来不是全屏）',
    from: '  "display": "standalone",\n',
    to: '',
    expectFail: ['2 manifest 的 display=standalone'],
    expectGreen: ['3 manifest 的 theme_color', '4 manifest 的 icons', '5 manifest 里没有 ?k='],
  },
  {
    id: 'M2', file: 'manifest', name: 'scope 被改窄（装完只能看到那一期）',
    from: '  "scope": "/",\n',
    to: '  "scope": "/2026-11-28/",\n',
    expectFail: ['2 manifest 的 display=standalone'],
    expectGreen: ['3 manifest 的 theme_color', '4 manifest 的 icons', '5 manifest 里没有 ?k='],
  },
  {
    id: 'M3', file: 'manifest', name: 'start_url 里塞了口令（sw.js?k=… 会拿到 302）',
    from: '  "start_url": "/",\n',
    to: '  "start_url": "/?k=secret",\n',
    /* ⚠️ 断言 2 是**捆绑判据**（display && start_url && scope）→ 改 start_url 必然让它一起红。 */
    expectFail: ['5 manifest 里没有 ?k=', '2 manifest 的 display=standalone'],
    expectGreen: ['4 manifest 的 icons'],
  },
  {
    id: 'M4', file: 'sw', name: 'sw.js 不再认哈希命名的 app.js/css（每次都要重新下）',
    from: 'const HASHED = /\\/(?:app)\\.[0-9a-z]{1,8}\\.(?:js|css)$/;',
    to: 'const HASHED = /\\/(?:app)\\.never-matches\\.(?:js|css)$/;',
    expectFail: ['8 sw.js 认得出哈希命名的 app.js/css', '14 sw.js 行为级'],
    expectGreen: ['7 sw.js 对 /img/', '9 sw.js 对 POST / 跨域 / 带 ?k='],
  },
  {
    id: 'M5', file: 'sw', name: 'sw.js 开始缓存 /img/ 图片代理（吃配额 + 会把内容钉死）',
    from: "  if (url.pathname.startsWith('/img/')) return;      // 图片代理：不缓存（吃配额 + 会钉死内容）",
    to: "  if (url.pathname.startsWith('/img/')) { event.respondWith(cacheFirst(req)); return; }",
    expectFail: ['7 sw.js 对 /img/ 只有「不处理」', '14 sw.js 行为级'],
    expectGreen: ['8 sw.js 认得出哈希命名的 app.js/css', '9 sw.js 对 POST / 跨域 / 带 ?k='],
  },
  {
    id: 'M6', file: 'build', name: 'build.mjs 不再拷 PWA 文件（产物里没有 manifest/sw.js）',
    from: CALL,
    to: '  // 变异：不拷了',
    expectFail: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M7', file: 'pwaFiles', name: '拷贝通道少拷一个文件（产物里只有 manifest，没有 sw.js）',
    from: "  { from: path.join('site', 'pwa', 'sw.js'), to: 'sw.js' },\n",
    to: '',
    expectFail: ['12 拷贝通道真跑一次'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点'],
  },
  {
    id: 'M8', file: 'tpl', name: '模板里的 manifest link 被删了（从首页装不上）',
    from: '<link rel="manifest" href="/manifest.json">',
    to: '<!-- 变异：manifest link 删了 -->',
    expectFail: ['11a 四处 head 各有一行'],
    expectGreen: ['11b 三处 apple-touch-icon', '12 拷贝通道真跑一次'],
  },
  {
    id: 'M9', file: 'tpl', name: 'apple-touch-icon 改回 JPEG（iOS 桌面图标会糊）',
    from: '<link rel="apple-touch-icon" href="{{ASSET_BASE}}/apple-touch-icon.png">',
    to: '<link rel="apple-touch-icon" href="{{ASSET_BASE}}/logo.jpg">',
    expectFail: ['11b 三处 apple-touch-icon 指向 PNG'],
    expectGreen: ['11a 四处 head 各有一行', '12 拷贝通道真跑一次'],
  },
  {
    id: 'M10', file: 'sw', name: '/assets/ 又改回精确白名单（将来新增的资产会静默掉出缓存）',
    from: "  if (url.pathname.startsWith('/assets/') || HASHED.test(url.pathname)) {",
    to: "  if (PRECACHE.includes(url.pathname) || HASHED.test(url.pathname)) {",
    expectFail: ['13 sw.js 的 /assets/ 走前缀规则', '14 sw.js 行为级'],
    expectGreen: ['8 sw.js 认得出哈希命名的 app.js/css', '7 sw.js 对 /img/ 只有「不处理」'],
  },
  {
    id: 'M11', file: 'sw', name: '「不处理」的守卫被写成 return cacheFirst(req)（护栏不能只判「有 return」）',
    from: "  if (url.pathname.startsWith('/img/')) return;      // 图片代理：不缓存（吃配额 + 会钉死内容）",
    to: "  if (url.pathname.startsWith('/img/')) return cacheFirst(req);",
    expectFail: ['7 sw.js 对 /img/ 只有「不处理」'],
    expectGreen: ['8 sw.js 认得出哈希命名的 app.js/css', '13 sw.js 的 /assets/ 走前缀规则', '14 sw.js 行为级'],
  },
  {
    id: 'M12', file: 'sw', name: '守卫**前面**插了一条宽泛缓存规则（.jpg 一律 cache-first）—— 源码层看不出来，行为层才抓得到',
    from: '  const req = event.request;',
    to: "  const req = event.request;\n  if (req.url.endsWith('.jpg')) { event.respondWith(cacheFirst(req)); return; }",
    expectFail: ['14 sw.js 行为级'],
    expectGreen: ['7 sw.js 对 /img/ 只有「不处理」', '8 sw.js 认得出哈希命名的 app.js/css', '9 sw.js 对 POST / 跨域 / 带 ?k='],
  },
  {
    id: 'M13', file: 'sw', name: '/img/ 守卫掏空（不 return）—— 会借邻条守卫的裸 return 过关（洞 A）',
    from: "  if (url.pathname.startsWith('/img/')) return;      // 图片代理：不缓存（吃配额 + 会钉死内容）",
    to: "  if (url.pathname.startsWith('/img/')) { console.log('[sw] skip img'); }",
    expectFail: ['7 sw.js 对 /img/ 只有「不处理」'],
    expectGreen: ['8 sw.js 认得出哈希命名的 app.js/css', '13 sw.js 的 /assets/ 走前缀规则', '9 sw.js 对 POST / 跨域 / 带 ?k=', '14 sw.js 行为级'],
  },
  {
    id: 'M14', file: 'sw', name: '/img/ 守卫里先出现字符串 \'return;\'，真正坏掉的 return 在后面（洞 B）',
    from: "  if (url.pathname.startsWith('/img/')) return;      // 图片代理：不缓存（吃配额 + 会钉死内容）",
    to: "  if (url.pathname.startsWith('/img/')) { console.log('return;'); return cacheFirst(req); }",
    expectFail: ['7 sw.js 对 /img/ 只有「不处理」'],
    expectGreen: ['8 sw.js 认得出哈希命名的 app.js/css', '13 sw.js 的 /assets/ 走前缀规则', '9 sw.js 对 POST / 跨域 / 带 ?k=', '14 sw.js 行为级'],
  },
  {
    id: 'M15', file: 'sw', name: '【组合变异】/img/ 守卫被改窄 + 后面插一条 .jpg 宽泛规则 —— 源码层看不出来，只有行为层抓得到',
    from: "  if (url.pathname.startsWith('/img/')) return;      // 图片代理：不缓存（吃配额 + 会钉死内容）\n  if (url.pathname.startsWith('/pic/')) return;      // 单图页：运行时生成，不缓存",
    to: "  if (url.pathname.startsWith('/img/') && url.searchParams.has('k')) return;   // 变异：守卫被改窄\n  if (url.pathname.endsWith('.jpg')) { event.respondWith(cacheFirst(req)); return; }   // 变异：宽泛规则插进来\n  if (url.pathname.startsWith('/pic/')) return;      // 单图页：运行时生成，不缓存",
    expectFail: ['14 sw.js 行为级'],
    expectGreen: ['7 sw.js 对 /img/ 只有「不处理」', '8 sw.js 认得出哈希命名的 app.js/css', '9 sw.js 对 POST / 跨域 / 带 ?k=', '13 sw.js 的 /assets/ 走前缀规则'],
  },
  {
    id: 'M16', file: 'app', name: 'site/app.js 里不注册 Service Worker 了（装得上但没有缓存/离线，线上没有任何报错）',
    /* ⚠️ 这串**必须跟上 app.js 的真实形态**：第四轮给注册失败加了 console.warn，
     *    那行从「一行」变成「两行」→ 这里不跟着改，变异就**落不了地**
     *    （套件会报「变异没落地」，那是红，不是绿）。 */
    from: "    navigator.serviceWorker.register('/sw.js')\n      .catch((err) => { console.warn('[pwa] Service Worker 注册失败：', err); });",
    to: '    // 变异：不注册 Service Worker 了',
    expectFail: ['15 site/app.js 用绝对路径 /sw.js 注册了 Service Worker'],
    expectGreen: ['12 拷贝通道真跑一次', '14 sw.js 行为级', '8 sw.js 认得出哈希命名的 app.js/css'],
  },
  {
    id: 'M17', file: 'manifest', name: 'manifest 的 theme_color 被改色（装机启动时闪白）',
    from: '  "theme_color": "#0b0b0f",\n',
    to: '  "theme_color": "#ffffff",\n',
    expectFail: ['3 manifest 的 theme_color'],
    expectGreen: ['2 manifest 的 display=standalone', '4 manifest 的 icons', '5 manifest 里没有 ?k='],
  },
  {
    id: 'M18', file: 'sw', name: '「非 GET 请求」的守卫被写成 return cacheFirst(req)（同 M11，但换一条守卫）',
    from: "  if (req.method !== 'GET') return;                  // 写操作一律直连",
    to: "  if (req.method !== 'GET') return cacheFirst(req);",
    expectFail: ['9 sw.js 对 POST / 跨域 / 带 ?k='],
    expectGreen: ['7 sw.js 对 /img/ 只有「不处理」', '8 sw.js 认得出哈希命名的 app.js/css', '14 sw.js 行为级'],
  },
  {
    id: 'M19', file: 'sw',
    name: '【.webp 专项】/img/ 守卫**前面**插了一条 .webp 宽泛缓存规则 —— 生产图片代理只吐 .webp，这条规则会把**真图**全缓存',
    from: "  if (url.pathname.startsWith('/img/')) return;      // 图片代理：不缓存（吃配额 + 会钉死内容）",
    to: "  if (url.pathname.endsWith('.webp')) { event.respondWith(cacheFirst(req)); return; }   // 变异：.webp 一律缓存\n  if (url.pathname.startsWith('/img/')) return;      // 图片代理：不缓存（吃配额 + 会钉死内容）",
    expectFail: ['14 sw.js 行为级'],
    expectGreen: ['7 sw.js 对 /img/ 只有「不处理」', '8 sw.js 认得出哈希命名的 app.js/css', '9 sw.js 对 POST / 跨域 / 带 ?k='],
  },
  {
    id: 'M20', file: 'build',
    name: '【拷贝目标专项】build.mjs 把 PWA 文件拷进**日期目录**（字面量里没有 publishedDir，旧护栏看不出来）—— 产物根层 404 = PWA 静默失效、根本装不上',
    from: CALL,
    to: '  await copyPwaFiles(ROOT, path.join(publishedRoot, date), { publishedRoot, date });',
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级', '7 sw.js 对 /img/ 只有「不处理」'],
  },
  {
    id: 'M21', binFile: 'pwa192', binFrom: 'pwa512',
    name: '【图标像素专项】pwa-192.png 被换成 512 那张（文件名对、manifest 声明对、实际像素错）',
    expectFail: ['16 三张 PNG 的实际像素尺寸正确', '17 manifest 声明的 icons.sizes'],
    expectGreen: ['11c 三张 PNG 都在 site/assets/', '4 manifest 的 icons', '12 拷贝通道真跑一次'],
  },
  {
    id: 'M22', file: 'manifest', content: 'null',
    name: '【条件跳过专项】manifest 内容是 JSON 的 null（parse 成功 → 顶层不是对象 → 断言 2~5 的数据全缺）',
    expectFail: ['1b manifest 顶层是一个对象', '2 manifest 的 display=standalone', '3 manifest 的 theme_color', '4 manifest 的 icons'],
    expectGreen: ['1 manifest.json 存在且能解析', '5 manifest 里没有 ?k=', '16 三张 PNG 的实际像素尺寸正确', '12 拷贝通道真跑一次'],
  },
  /* ── 第二轮审阅（4e1555a 之后的 Not ready）新增的变异 ───────────────── */
  {
    id: 'M23', file: 'build',
    name: '【诱饵调用专项】注释里放一个 copyPwaFiles 调用当诱饵，真实调用拷进 published/assets —— 按文本找「第一个调用点」会被骗',
    from: CALL,
    to: '  // 诱饵：await copyPwaFiles(ROOT, publishedRoot);\n  await copyPwaFiles(ROOT, path.join(publishedRoot, "assets"), { publishedRoot, date });',
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M24', file: 'build',
    name: '【诱饵调用专项·应当仍然全绿】字符串字面量里放一个 copyPwaFiles 调用（惰性代码，什么也没发生）—— 护栏不能把它当成真调用点',
    from: CALL,
    to: "  const decoy = 'await copyPwaFiles(ROOT, path.join(publishedRoot, date));';\n" + CALL,
    expectAllGreen: true,
    expectFail: [],
    expectGreen: [],
  },
  {
    id: 'M25', file: 'build',
    name: '【绑定重绑专项】publishedRoot 被重新绑到子目录（path.join(resolvePublishedRoot(), "site-" + date)）—— 护栏自己伪造 publishedRoot 就抓不到',
    from: BIND,
    to: '  const publishedRoot = path.join(resolvePublishedRoot(), "site-" + date);\n  const publishedDir = path.join(publishedRoot, date);',
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M26', binFile: 'pwa192', binTruncate: 100,
    name: '【PNG 完整性专项】pwa-192.png 被截断（IHDR 完整、后面的数据没了 → 根本不是一张能显示的图）',
    expectFail: ['16 三张 PNG 的实际像素尺寸正确', '17 manifest 声明的 icons.sizes'],
    expectGreen: ['11c 三张 PNG 都在 site/assets/', '4 manifest 的 icons', '12 拷贝通道真跑一次'],
  },
  {
    id: 'M27', binFile: 'pwa192', binToDir: true,
    name: '【PNG 崩溃专项】pwa-192.png 这个路径变成目录 —— 护栏必须**红**，不能崩（崩了就算假红）',
    expectFail: ['16 三张 PNG 的实际像素尺寸正确', '17 manifest 声明的 icons.sizes'],
    expectGreen: ['11c 三张 PNG 都在 site/assets/', '12 拷贝通道真跑一次'],
  },
  {
    id: 'M28', file: 'build',
    name: '【日期目录专项】拷贝目标 = published/<日期>/assets（父目录是日期目录，每次构建都会被 fs.rm 删掉）',
    from: CALL,
    to: '  await copyPwaFiles(ROOT, path.join(publishedRoot, date, "assets"), { publishedRoot, date });',
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M29', file: 'build',
    name: '【任意路径专项】拷贝目标写死成一个绝对字面量 —— 护栏不许往那个路径写文件（也不许不清理）',
    from: CALL,
    /* ⚠️ 路径**从 ROOT 算出来**，不写死 —— 写死会把本机的绝对路径带进公开仓。 */
    to: '  await copyPwaFiles(ROOT, ' + JSON.stringify(path.join(ROOT, '.exp', 'pwa-abs-evil')) + ', { publishedRoot, date });',
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M30', file: 'build',
    name: '【合法重构·应当仍然全绿】先把 publishedRoot 存进局部变量再传（const target = publishedRoot）—— 不能判假红',
    from: CALL,
    to: '  const pwaTarget = publishedRoot;\n  await copyPwaFiles(ROOT, pwaTarget, { publishedRoot, date });',
    expectAllGreen: true,
    expectFail: [],
    expectGreen: [],
  },
  {
    id: 'M31', file: 'build',
    name: '【合法重构·应当仍然全绿】目标写成 path.join(publishedRoot, "")（求值后还是发布根）—— 不能判假红',
    from: CALL,
    to: "  await copyPwaFiles(ROOT, path.join(publishedRoot, ''), { publishedRoot, date });",
    expectAllGreen: true,
    expectFail: [],
    expectGreen: [],
  },
  {
    id: 'M32', file: 'build',
    name: '【合法重构·应当仍然全绿】目标直接写 resolvePublishedRoot()（求值后就是发布根）—— 不能判假红',
    from: CALL,
    to: '  await copyPwaFiles(ROOT, resolvePublishedRoot(), { publishedRoot, date });',
    expectAllGreen: true,
    expectFail: [],
    expectGreen: [],
  },
  {
    id: 'M33', file: 'guard',
    name: '【自指盲区专项】把护栏里的一条断言删掉 —— 清单对账（断言 21）必须抓到（少跑却判绿 = 假绿）',
    from: "check('11c 三张 PNG 都在 site/assets/', missingPng.length === 0, missingPng);",
    to: '/* 变异：删掉这条断言 */',
    expectFail: ['21 断言清单对账'],
    expectGreen: ['16 三张 PNG 的实际像素尺寸正确'],
  },
  {
    id: 'M34', file: 'guardLabels',
    name: '【自指盲区专项】登记表少登记一条断言 —— 对账必须发现「多跑了一条」',
    from: "  '11c 三张 PNG 都在 site/assets/',\n",
    to: '',
    expectFail: ['21 断言清单对账'],
    expectGreen: ['11c 三张 PNG 都在 site/assets/'],
  },
  {
    id: 'M35', file: 'pwaFiles',
    name: '【日期拒绝专项】拷贝通道不再拒绝日期目录（配错就安静地写进会被删掉的目录）',
    from: '  if (dangers.length) {',
    to: '  if (false && dangers.length) {',
    expectFail: ['20 copyPwaFiles 拒绝日期目录及其子目录当目标'],
    expectGreen: ['12 拷贝通道真跑一次', '19 拷贝通道对着 build.mjs 的真实目标'],
  },
  /* ── 第三轮审阅（Important 2 / Minor 9）新增的变异 ───────────────── */
  {
    id: 'M36', file: 'build',
    name: '【别名导入专项】import 时把 copyPwaFiles 改名成 cp，真实调用拷进子目录 —— 只认字面量 `copyPwaFiles(` 的护栏会全盲',
    edits: [
      { from: IMPORT_LINE, to: "import { copyPwaFiles as cp, PWA_FILES } from './pwa-files.mjs';" },
      { from: CALL, to: '  await cp(ROOT, path.join(publishedRoot, "assets"), { publishedRoot, date });' },
    ],
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M37', file: 'build',
    name: '【可选调用专项】copyPwaFiles?.(...) 拷进子目录',
    from: CALL,
    to: '  await copyPwaFiles?.(ROOT, path.join(publishedRoot, "assets"), { publishedRoot, date });',
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M38', file: 'build',
    name: '【模板串插值专项】真调用藏在模板串的 ${…} 里',
    from: CALL,
    to: '  await `${copyPwaFiles(ROOT, path.join(publishedRoot, "assets"), { publishedRoot, date })}`;',
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M39', file: 'build',
    name: '【作用域遮蔽专项】runRetag 里的良性同名绑定在前、main() 里的恶性绑定在后 —— 求值取「第一个同名绑定」就绿了',
    edits: [
      {
        from: "  const publishedRoot = resolvePublishedRoot();\n  const srcDir = path.join(ROOT, 'published', date); // 旧 manifest 的唯一来源",
        to: "  const publishedRoot = resolvePublishedRoot();\n  const pwaTarget = publishedRoot; // 良性绑定（先出现）\n  const srcDir = path.join(ROOT, 'published', date); // 旧 manifest 的唯一来源",
      },
      {
        from: CALL,
        to: '  const pwaTarget = path.join(publishedRoot, "assets");\n  await copyPwaFiles(ROOT, pwaTarget, { publishedRoot, date });',
      },
    ],
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标', '19 拷贝通道对着 build.mjs 的真实目标'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M40', file: 'build',
    name: '【默认分支专项】resolvePublishedRoot 的**无 --out** 默认分支被改坏成 published/assets（默认构建会拷进子目录）',
    from: "  return args.out ? path.resolve(args.out) : path.join(ROOT, 'published');",
    to: "  return args.out ? path.resolve(args.out) : path.join(ROOT, 'published', 'assets');",
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标'],
    expectGreen: ['12 拷贝通道真跑一次', '14 sw.js 行为级', '10 build.mjs 里有真实的 copyPwaFiles 调用点'],
  },
  {
    id: 'M41', file: 'build',
    name: '【同名声明专项】再加一个 function resolvePublishedRoot —— JS 里**最后一个**声明赢，分析用的函数必须和运行时那个一致',
    from: 'async function main() {',
    to: "function resolvePublishedRoot() { return path.join(ROOT, 'published', 'assets'); }\nasync function main() {",
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标'],
    expectGreen: ['12 拷贝通道真跑一次', '14 sw.js 行为级', '10 build.mjs 里有真实的 copyPwaFiles 调用点'],
  },
  {
    id: 'M42', file: 'build',
    name: '【惰性代码专项·应当仍然全绿】字符串字面量里写着 const publishedRoot = ... —— 不是代码，不能被当成绑定（也不该假红）',
    from: 'async function main() {',
    to: 'async function main() {\n  const decoy = "const publishedRoot = \'/tmp/evil\';";',
    expectAllGreen: true,
    expectFail: [],
    expectGreen: [],
  },
  {
    id: 'M43', file: 'build',
    name: '【同后缀专项】调用换成了**别的**函数 mycopyPwaFiles —— 不能被当成拷贝通道的调用点（护栏必须报「没有真调用点」）',
    from: CALL,
    to: '  await mycopyPwaFiles(ROOT, publishedRoot, { publishedRoot, date });',
    expectFail: ['10 build.mjs 里有真实的 copyPwaFiles 调用点'],
    expectGreen: ['12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  /* ── 第四轮（2026-11-29 全分支审阅）新增的 3 组 ───────────────────── */
  {
    id: 'M44', file: 'headers', name: '【CDN 缓存专项】_headers 里的 /sw.js 规则被删了（Pages 默认缓存 .js 四小时 → 改完 sw.js 线上要等半天才生效）',
    from: '/sw.js\n  Cache-Control: public, max-age=0, must-revalidate\n',
    to: '（变异：/sw.js 的规则被删了）\n',
    expectFail: ['22 site/_headers 存在且给 /sw.js 定「每次回源」'],
    expectGreen: ['12 拷贝通道真跑一次', '14 sw.js 行为级', '15 site/app.js 用绝对路径 /sw.js 注册了 Service Worker'],
  },
  {
    id: 'M45', file: 'app', name: '【可观测性专项】SW 注册失败的 console.warn 被删了（静默 ≠ 不可观测：注册不上时页面一声不吭）',
    from: "      .catch((err) => { console.warn('[pwa] Service Worker 注册失败：', err); });",
    to: '      .catch(() => {});',
    expectFail: ['23 site/app.js 的 SW 注册失败会打 console.warn'],
    expectGreen: ['15 site/app.js 用绝对路径 /sw.js 注册了 Service Worker', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M46', file: 'sw', name: '【越权专项】activate 改回「同源的全部缓存一律删掉」（会顺手删掉同源别的应用的缓存）',
    from: '    const keys = await caches.keys();\n    await Promise.all(\n      keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k)),\n    );',
    to: '    const keys = await caches.keys();\n    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));',
    expectFail: ['24 sw.js 的 activate 只清自己前缀的缓存'],
    expectGreen: ['14 sw.js 行为级', '7 sw.js 对 /img/ 只有「不处理」', '13 sw.js 的 /assets/ 走前缀规则'],
  },
  /* ── 第五轮（2026-11-29 两份独立审阅）新增的 3 组 ───────────────────── */
  {
    id: 'M47', file: 'guard', name: '【护栏自指专项】把断言 18 的**判据**改成恒真（标签一个字没动 → 以前对账照样过 → 护栏全绿而它什么都不验了）',
    from: '  targetInfo.calls.length > 0\n    && targetInfo.publishRoot !== null\n',
    to: '  true\n    && targetInfo.publishRoot !== null\n',
    expectFail: ['21 断言清单对账'],
    expectGreen: ['18 build.mjs 传给 copyPwaFiles 的目标求值后就是发布根', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M48', file: 'build', name: '【独立性专项】运行期复核改回复用 resolvePublishedRoot()（被复核的函数被改坏时，复核会跟着一起错 → 永远说「在」）',
    from: "  const pwaRoot = args.out ? path.resolve(args.out) : path.join(ROOT, 'published');",
    to: '  const pwaRoot = resolvePublishedRoot();',
    expectFail: ['25 build.mjs 的运行期复核独立算发布根'],
    expectGreen: ['18 build.mjs 传给 copyPwaFiles 的目标求值后就是发布根', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M49', file: 'build', name: '【写法专项】resolvePublishedRoot 换成**另一种写法**（加了参数）且默认分支被改坏 —— 分析器必须按**语法**找，不能按字面量找（按字面量找时它会套一个伪造实现顶上 → 判据恒真 → 假绿）',
    from: 'function resolvePublishedRoot() {\n  return args.out ? path.resolve(args.out) : path.join(ROOT, \'published\');\n}',
    to: 'function resolvePublishedRoot(cfg = {}) {\n  return args.out ? path.resolve(args.out) : path.join(ROOT, \'published\', \'assets\');\n}',
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标求值后就是发布根'],
    expectGreen: ['12 拷贝通道真跑一次', '14 sw.js 行为级', '10 build.mjs 里有真实的 copyPwaFiles 调用点'],
  },
  /* ── 第七轮（2026-11-29 最终审阅）新增的 2 组 ───────────────────── */
  {
    id: 'M50', file: 'build', name: '【落点专项】_headers 拷进**日期目录**（Pages 只从发布根读 _headers → 放日期目录里等于没放 → /sw.js 继续被 CDN 缓存 4 小时，线上零报错）',
    from: "  await fs.copyFile(path.join(ROOT, 'site', '_headers'), path.join(publishedRoot, '_headers'));",
    to: "  await fs.copyFile(path.join(ROOT, 'site', '_headers'), path.join(publishedRoot, date, '_headers'));",
    expectFail: ['26 _headers 的拷贝目标是发布根'],
    expectGreen: ['22 site/_headers 存在且给 /sw.js 定「每次回源」', '12 拷贝通道真跑一次', '14 sw.js 行为级'],
  },
  {
    id: 'M51', name: '【分析器自评专项】把 build.mjs 的默认发布根改坏 **并且** 把分析器的「默认发布根对不对」标志改成恒真 —— 护栏必须靠**自己算的期望值**抓住它（两边一起坏 → 只信分析器自评就假绿；只坏一边是空变异，护栏本来就抓得住）',
    files: [
      { file: 'build', from: "  return args.out ? path.resolve(args.out) : path.join(ROOT, 'published');", to: "  return args.out ? path.resolve(args.out) : path.join(ROOT, 'published', 'assets');" },
      { file: 'pwaTarget', from: '  const defaultRootOk = defaultRoot !== null && String(defaultRoot) === String(expectedDefault);', to: '  const defaultRootOk = true;' },
    ],
    expectFail: ['18 build.mjs 传给 copyPwaFiles 的目标求值后就是发布根'],
    expectGreen: ['10 build.mjs 里有真实的 copyPwaFiles 调用点', '12 拷贝通道真跑一次', '14 sw.js 行为级', '21 断言清单对账'],
  },
];

function redLabels(out) {
  return String(out)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('✗ '))
    /* ⚠️ **只取标签部分**（截断 '  -> ' 之前的 JSON 诊断）。
       否则断言 21 的诊断里 `extra: ["11c 三张 PNG 都在 site/assets/"]` 会被
       当成「11c 这条红了」→ 子串匹配误判。 */
    .map((l) => l.slice(2).split('  -> ')[0]);
}
function isRed(out, needle) {
  return redLabels(out).some((l) => l.includes(needle));
}
function sha256(s) {
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}
function sha256Buf(b) {
  return crypto.createHash('sha256').update(b).digest('hex');
}

/* ── 还原保险 ─────────────────────────────────────────────── */
const original = new Map();
for (const [k, f] of Object.entries(TARGETS)) original.set(k, fs.readFileSync(f, 'utf8'));
const originalBin = new Map();
for (const [k, f] of Object.entries(BIN_TARGETS)) originalBin.set(k, fs.readFileSync(f));

/* ── 前置检查：目标文件必须与 **git HEAD** 一致 ─────────────────
 *
 * 为什么：上一次跑被**硬杀**（`taskkill /F`、关控制台、断电）会留下脏文件。
 * 那种脏文件会让本次跑出「锚点命中 0 次」这种**误导性**诊断 ——
 * 真正的问题是「上次被弄脏了」，不是「脚本过期了」。
 * → 先查出来、直接退出，并告诉人怎么救。
 *
 * ⚠️ 比对前**归一化换行**：本仓 `core.autocrlf=true`，git 里存的是 LF，
 *    新 checkout 出来可能是 CRLF → 不归一化就会永远报「脏」。
 */
function headText(rel) {
  return execFileSync('git', ['-C', ROOT, 'show', `HEAD:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .replace(/\r\n/g, '\n');
}
function headBytes(rel) {
  return execFileSync('git', ['-C', ROOT, 'show', `HEAD:${rel}`], { encoding: 'buffer', maxBuffer: 1 << 26 });
}
const dirtyTargets = [];
const missingTargets = [];
for (const [k, f] of Object.entries(TARGETS)) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  /* ⚠️ 目标文件**缺失 / 读不到**时不能崩 —— 上一次被硬杀正好可能停在这个状态
     （binToDir 变异把 PNG 路径换成了目录，还原时先删目录再写回；
     硬杀卡在中间 → 那个路径既不是目录也不是文件）。
     崩掉的诊断是一坨 ENOENT 原始栈，看不出「是上次硬杀留下的」→ 改成友好提示。 */
  let now;
  try {
    now = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  } catch (err) {
    missingTargets.push(k + '（读不到：' + String((err && err.code) || err) + '）');
    continue;
  }
  let head;
  try {
    head = headText(rel);
  } catch (err) {
    missingTargets.push(k + '（git HEAD 里没有这个文件）');
    continue;
  }
  if (sha256(head) !== sha256(now)) dirtyTargets.push(k);
}
for (const [k, f] of Object.entries(BIN_TARGETS)) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  let now;
  try {
    now = fs.readFileSync(f);
  } catch (err) {
    missingTargets.push(k + '（读不到：' + String((err && err.code) || err) + '）');
    continue;
  }
  if (sha256Buf(headBytes(rel)) !== sha256Buf(now)) dirtyTargets.push(k);
}
if (missingTargets.length) {
  console.log(`  ✗ 目标文件缺失或读不到：${missingTargets.join('、')}`);
  console.log('     —— 上一次可能被硬杀（taskkill /F / 关控制台 / 断电）停在了半路。');
  console.log('     先跑：git checkout -- site/pwa site/app.js site/template.html tools/build.mjs tools/pwa-files.mjs tools/test-pwa.mjs tools/pwa-guard-labels.mjs tools/pwa-target.mjs site/assets');
  process.exit(1);
}
if (dirtyTargets.length) {
  console.log(`  ✗ 目标文件与 git HEAD 不一致：${dirtyTargets.join('、')}`);
  console.log('     —— 上一次可能被硬杀（taskkill /F / 关控制台 / 断电）留下了脏文件。');
  console.log('     先跑：git checkout -- site/pwa site/app.js site/template.html tools/build.mjs tools/pwa-files.mjs tools/test-pwa.mjs tools/pwa-guard-labels.mjs tools/pwa-target.mjs site/assets');
  process.exit(1);
}

let restored = false;
function restoreAll() {
  if (restored) return;
  restored = true;
  for (const [k, f] of Object.entries(TARGETS)) {
    try { fs.writeFileSync(f, original.get(k), 'utf8'); } catch { /* 还原不了就靠下面的校验报错 */ }
  }
  for (const [k, f] of Object.entries(BIN_TARGETS)) {
    try {
      /* ⚠️ M27 会把 PNG 路径换成**目录** —— 直接 writeFileSync 会 EISDIR，
         而且异常被吞掉 → 后面每条变异都带着脏 PNG 跑（假红假绿都从这来）。
         → 先把目录删掉，再写回原文件。 */
      if (fs.existsSync(f) && fs.lstatSync(f).isDirectory()) fs.rmSync(f, { recursive: true, force: true });
      fs.writeFileSync(f, originalBin.get(k));
    } catch { /* 同上 */ }
  }
}
process.on('exit', restoreAll);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { restoreAll(); process.exit(1); });
}

/* ── 基线：护栏在**未变异**的树上必须报出全部断言行 ─────────────────
 * 这一条兜的是「自指盲区」：护栏里把「清单对账」那段代码删掉时，
 * 护栏自己报不出问题（没人核对条数了）→ 由**外层**（这里）发现行数不够。
 * ⚠️ 为什么不在每条变异后查行数：像 M33「删掉护栏里的一条断言」这种变异，
 *    行数**本来就会少一行**（少的那条正是被删的断言）—— 那是正确检出，不是脚本坏了。 */
{
  const r = spawnSync(process.execPath, [GUARD], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (!/通过 \d+ \/ 失败 \d+/.test(out)) {
    console.log('  ✗ 基线：护栏在未变异的树上就没跑完（输出里没有统计行）');
    process.exit(1);
  }
  const lines = countAssertionLines(out);
  if (lines !== EXPECTED_TOTAL_LINES) {
    console.log(`  ✗ 基线：护栏只报了 ${lines} 行断言（应该 ${EXPECTED_TOTAL_LINES} 行）—— 有人把某段断言删了？`);
    process.exit(1);
  }
  console.log(`  ✓ 基线：护栏在未变异的树上报出 ${lines} 行断言`);
}

let caught = 0;
let broken = 0;
let stayedGreen = 0;
const failed = [];

/**
 * 落地一条变异。
 * 七种形态：
 *   · 文本锚点替换（from → to）：文本目标，锚点必须**恰好命中一次**；
 *   · 整份内容替换（content）：文本目标，整个文件被换掉（无锚点概念）；
 *   · **多处替换**（edits）：一条变异要改好几处（比如「改 import + 改调用」），
 *     每处都要**恰好命中一次**；
 *   · **跨文件复合变异**（files）：一条变异要同时改**好几个文件**
 *     （比如「build.mjs 的默认发布根改坏」+「分析器的自评标志改成恒真」）；
 *   · 整份拷贝（binFrom → binFile）：二进制目标（PNG），按字节拷；
 *   · 截断（binTruncate）：二进制目标，只保留前 N 字节；
 *   · 变成目录（binToDir）：二进制目标的路径变成目录（测「读文件炸了」那条路）。
 * @returns {{ok: boolean, why?: string}}
 */
function applyMutant(m) {
  if (m.binToDir) {
    const dst = BIN_TARGETS[m.binFile];
    fs.rmSync(dst, { force: true });
    fs.mkdirSync(dst, { recursive: true });
    return { ok: true };
  }
  if (m.binFile) {
    const dst = BIN_TARGETS[m.binFile];
    if (m.binTruncate) {
      fs.writeFileSync(dst, originalBin.get(m.binFile).subarray(0, m.binTruncate));
      return { ok: true };
    }
    const src = BIN_TARGETS[m.binFrom];
    fs.writeFileSync(dst, fs.readFileSync(src));
    return { ok: true };
  }
  /* ⚠️ **跨文件复合变异**：一条变异同时改好几个文件。
   *   为什么要它：第七轮审阅 Important 1 演示的那个洞是**两边一起坏** ——
   *   「build.mjs 的默认分支改坏」+「分析器的自评标志改成恒真」→ 只信分析器自评就会假绿。
   *   只改其中一边是**空变异**（另一边还老实 → 判据照样抓得住 → 护栏不红 → 抓不到）。
   *   → 每处锚点必须**恰好命中一次**；任何一处不命中 → **一处都不落盘**
   *     （半截变异跑出来的红是假的 —— 半截 = 只有一边坏 → 护栏可能照样绿）。 */
  if (m.files) {
    const staged = [];
    for (const e of m.files) {
      const key = e.file;
      if (!TARGETS[key]) return { ok: false, why: `未知目标：${key}` };
      const src = original.get(key);
      const hits = src.split(e.from).length - 1;
      if (hits !== 1) {
        return { ok: false, why: `锚点在 ${key} 命中 ${hits} 次（应该恰好 1 次）：${JSON.stringify(e.from.slice(0, 50))}` };
      }
      const next = src.replace(e.from, () => e.to);
      if (next === src) return { ok: false, why: `变异没落地（${key}）` };
      staged.push({ path: TARGETS[key], text: next });
    }
    for (const s of staged) fs.writeFileSync(s.path, s.text, 'utf8');
    return { ok: true };
  }
  const f = TARGETS[m.file];
  if (m.content !== undefined) {
    fs.writeFileSync(f, m.content, 'utf8');
    return { ok: true };
  }
  /* 多处替换：每一处都基于**上一处的结果**往下改（顺序敏感） */
  if (m.edits) {
    let text = original.get(m.file);
    for (const e of m.edits) {
      const hits = text.split(e.from).length - 1;
      if (hits !== 1) return { ok: false, why: `锚点命中 ${hits} 次（应该恰好 1 次）：${JSON.stringify(e.from.slice(0, 50))}` };
      text = text.replace(e.from, () => e.to);
    }
    if (text === original.get(m.file)) return { ok: false, why: '变异没落地' };
    fs.writeFileSync(f, text, 'utf8');
    return { ok: true };
  }
  const src = original.get(m.file);
  const hits = src.split(m.from).length - 1;
  if (hits !== 1) return { ok: false, why: `锚点命中 ${hits} 次（应该恰好 1 次；源码改了？）` };
  /* ⚠️ 必须用函数形式的 replace —— 字符串形式会把 to 里的 `$` 当特殊模式。 */
  const next = src.replace(m.from, () => m.to);
  if (next === src) return { ok: false, why: '变异没落地' };
  fs.writeFileSync(f, next, 'utf8');
  return { ok: true };
}

try {
  for (const m of MUTANTS) {
    const applied = applyMutant(m);
    if (!applied.ok) {
      console.log(`  ✗ ${m.id} ${m.name} —— ${applied.why}`);
      broken++;
      failed.push(m.id);
      restoreAll();
      restored = false;
      continue;
    }

    let r;
    try {
      r = spawnSync(process.execPath, [GUARD], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
    } finally {
      restoreAll();     // 每条跑完立刻还原
      restored = false; // 允许下一条继续变异
    }
    const out = `${r.stdout || ''}${r.stderr || ''}`;

    /* 护栏自己崩了 = 假红，不算「抓到」。 */
    if (/SyntaxError|Cannot find module|ReferenceError|TypeError/.test(out)) {
      console.log(`  ✗ ${m.id} ${m.name} —— 变异把护栏自己搞崩了（假红，不算抓到）`);
      broken++;
      failed.push(m.id);
      continue;
    }

    /* ⚠️ 护栏必须**跑完**：输出里要有统计行（`通过 N / 失败 M`）。
       没有统计行 = 它中途退出了 → 下面的 expectGreen 会**真空变绿**
       （没跑到的断言当然不会红）。仓库的纪律是「干净地红：
       exit≠0 + 有统计行 + stderr 没有调用栈」。 */
    if (!/通过 \d+ \/ 失败 \d+/.test(out)) {
      console.log(`  ✗ ${m.id} ${m.name} —— 护栏没跑完（输出里没有统计行），这条不算抓到`);
      broken++;
      failed.push(m.id);
      continue;
    }

    /* ⚠️ 护栏必须报出**全部**断言行 —— 但只在「这条变异没删断言」时成立。
       像 M33（故意删掉护栏里的一条断言）行数**本来就会少一行**，
       那是正确检出 → 交给下面的 expectFail 判定，不在这里拦。 */
    const lines = countAssertionLines(out);
    const linesShort = lines < EXPECTED_TOTAL_LINES;

    if (m.expectAllGreen) {
      /* 「合法重构」：必须一条红的都没有（假红和假绿一样致命），而且行数一条不少。 */
      const reds = redLabels(out);
      if (linesShort) {
        console.log(`  ✗ ${m.id} ${m.name} —— 护栏只报了 ${lines} 行断言（应该 ${EXPECTED_TOTAL_LINES} 行），少跑了某段`);
        broken++;
        failed.push(m.id);
        continue;
      }
      if (reds.length === 0) {
        stayedGreen++;
        console.log(`  ✓ ${m.id} ${m.name} —— 守住了（护栏没有假红）`);
      } else {
        console.log(`  ✗ ${m.id} ${m.name} —— 被误判红了：${reds.map((l) => l.slice(0, 60)).join(' / ')}`);
        failed.push(m.id);
      }
      continue;
    }

    const missed = m.expectFail.filter((label) => !isRed(out, label));
    const broke = m.expectGreen.filter((label) => isRed(out, label));

    if (missed.length === 0 && broke.length === 0) {
      caught++;
      console.log(`  ✓ ${m.id} ${m.name} —— 被抓住`);
    } else if (missed.length === 0) {
      console.log(`  ✗ ${m.id} ${m.name} —— 抓到了，但把不该红的弄红了：${broke.join('、')}`);
      failed.push(m.id);
    } else {
      console.log(`  ✗ ${m.id} ${m.name} —— 没抓到（应该红的没红：${missed.join('、')}）`);
      failed.push(m.id);
    }
  }
} finally {
  restoreAll();
}

/* ── 还原校验：源文件必须与 **git HEAD** 逐字节一样 ───────────────
 * ⚠️ **不是**跟「本次启动时的快照」比 —— 那快照若本身就是上次硬杀留下的脏文件，
 *    比了也白比（脚本会以为一切正常）。跟 git HEAD 比才是真话。 */
const bad = [];
for (const [k, f] of Object.entries(TARGETS)) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  const now = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  if (sha256(headText(rel)) !== sha256(now)) bad.push(k);
  /* ⚠️ 还要跟**本次启动时的快照**逐字比 —— 上面那条把 CRLF 归一化了，
     纯换行符的损坏（CRLF↔LF）它看不见。 */
  if (sha256(original.get(k)) !== sha256(fs.readFileSync(f, 'utf8'))) bad.push(k + '（与启动快照不逐字一致）');
}
for (const [k, f] of Object.entries(BIN_TARGETS)) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  if (sha256Buf(headBytes(rel)) !== sha256Buf(fs.readFileSync(f))) bad.push(k);
  if (sha256Buf(originalBin.get(k)) !== sha256Buf(fs.readFileSync(f))) bad.push(k + '（与启动快照不逐字一致）');
}
if (bad.length) {
  console.log('  ✗ 源文件没还原干净：' + bad.join('、') + ' —— 手动 git checkout 一下');
  process.exit(1);
}

const total = MUTANTS.length;
console.log(`\n变异测试：${caught + stayedGreen}/${total} 符合预期`
  + `（${caught} 组被抓住、${stayedGreen} 组「应当仍然全绿」也守住了）`
  + (broken ? `，${broken} 条脚本坏了` : ''));
if (failed.length) console.log('没过的：' + failed.join('、'));
process.exit(caught + stayedGreen === total && broken === 0 ? 0 : 1);
