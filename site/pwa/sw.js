/* PWA Service Worker —— 最小可装版（A 档）
 *
 * 策略表（设计见 docs/superpowers/specs/2026-11-28-pwa-minimal-design.md）：
 *   预缓存 + cache-first ：/assets/*（logo + PWA 图标）
 *   cache-first           ：/<日期>/app.<hash>.js|css（文件名带内容哈希 → 内容不可变）
 *   network-first         ：/、/<日期>/、/archive/、/manifest.json（在线永远最新，离线回落缓存）
 *   完全不碰              ：/img/*、/pic/*、/board/api*、/likes/*、POST、跨域、任何带 ?k= 的请求
 *
 * ⚠️ /img/ 是 Pages Function 代理（还带口令门）：
 *    缓存它 = 白吃 Functions 配额 + 把用户看到的内容钉死（改了图还出旧的）→ 一律不碰。
 */

/* ⚠️ 策略一变必须改这个版本号：旧缓存会在 activate 时被自动清掉。 */
const VERSION = 'v1';
/* ⚠️ **缓存名前缀**：activate 时只清**自己前缀**的旧版本缓存，
 *    不能「同源的全部缓存一律删掉」——
 *    同一个源上以后若挂了别的应用（别的 SW / 别的库），那种写法会把**人家的缓存也删了**。
 *    前缀一分开就只清自己的。 */
const CACHE_PREFIX = 'daily-image-site-pwa-';
const CACHE = `${CACHE_PREFIX}${VERSION}`;

/* 预缓存：站点级静态资源。刻意**不含** '/' —— 根页每天指向新一期，离线回落交给运行时缓存。 */
const PRECACHE = [
  '/assets/logo.jpg',
  '/assets/logo.webp',
  '/assets/pwa-192.png',
  '/assets/pwa-512.png',
  '/assets/apple-touch-icon.png',
];

/* 哈希命名的静态资源：文件名带内容哈希 → 内容永远不变 → 可以放心 cache-first。
   ⚠️ 哈希是 **base36**（build.mjs 的 hash() 用 toString(36).slice(0,8)）→
      字母表是 0-9a-z、长度 **1~8 位**（不是固定 8 位，也不是十六进制）。
      例：app.k113ki.js / manifest.1mawdzn.js —— 'k'、'z' 都不是十六进制字符。
   ⚠️ **不含** manifest.<hash>.js（717KB/期）—— 离线没有图就没意义。 */
const HASHED = /\/(?:app)\.[0-9a-z]{1,8}\.(?:js|css)$/;

/* network-first 的页面 */
const NETWORK_FIRST_PATHS = new Set(['/', '/archive/', '/manifest.json']);
const DATE_PAGE = /^\/\d{4}-\d{2}-\d{2}\/$/;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const results = await Promise.allSettled(PRECACHE.map((u) => cache.add(u)));
    const failed = results
      .map((r, i) => (r.status === 'rejected' ? PRECACHE[i] : null))
      .filter(Boolean);
    if (failed.length) console.warn('[pwa-sw] 预缓存失败：', failed.join(', '));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    /* ⚠️ **只清自己前缀的旧版本缓存**（第四轮审阅 F5）：
     *    原来写的是「同源的全部缓存一律删掉，只留自己那个」→
     *    同一个源上以后挂了别的应用（别的 SW / 别的库）时，
     *    **人家的缓存会被我们顺手删掉** —— 越权。
     *    改成按前缀筛：自己的旧版本照清（VERSION 升级时照样清得掉），
     *    别人的一律不碰。 */
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                  // 写操作一律直连
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // 跨域不管
  if (url.searchParams.has('k')) return;             // 带口令的请求不碰
  if (url.pathname.startsWith('/img/')) return;      // 图片代理：不缓存（吃配额 + 会钉死内容）
  if (url.pathname.startsWith('/pic/')) return;      // 单图页：运行时生成，不缓存
  if (url.pathname.startsWith('/board/api')) return; // 留言板接口
  if (url.pathname.startsWith('/likes/')) return;    // 点赞接口

  // /assets/ 整个目录 cache-first（不只 PRECACHE 那 5 项）——
  // 否则以后新增的资产（maskable 图标、og 图…）会静默掉出缓存，且没有任何测试会报警。
  if (url.pathname.startsWith('/assets/') || HASHED.test(url.pathname)) {
    event.respondWith(cacheFirst(req));
    return;
  }
  if (NETWORK_FIRST_PATHS.has(url.pathname) || DATE_PAGE.test(url.pathname)) {
    event.respondWith(networkFirst(req));
  }
  // 其余路径（board.html、feed.xml…）不处理，交给浏览器默认行为
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  // 写入刻意**不 await**（配额溢出不该把页面加载带崩），但要兜住 rejection，
  // 否则未捕获的 promise rejection 会在 SW 控制台报错。
  if (res && res.ok) cache.put(request, res.clone()).catch(() => {});
  return res;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request);
    if (res && res.ok) cache.put(request, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw err;
  }
}
