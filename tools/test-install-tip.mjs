#!/usr/bin/env node
/**
 * 护栏：「添加到桌面」提示与操作动画（2026-12-01 加）
 *
 * 用法：node tools/test-install-tip.mjs
 * 退出码：0 = 全过；1 = 有失败
 *
 * ── 为什么要有这道护栏 ────────────────────────────────────────────
 * 站内本来就有 PWA（manifest + sw.js + 图标），但**没有任何安装引导**。
 * 这一块是最容易「改了看不出来」的那种前端：
 *   · 提示条不显示 → 没人发现少了功能（不报错、不白屏）
 *   · 动画不播 → 页面照常，只是没有动效
 *   · 已装成 App 的人还在看安装教学 → 显得很蠢
 *   · 直达链接写成相对地址 → 复制出去别人点不开
 *   · 微信那一版的步骤是假的 → 用户照着做会卡住（微信里根本加不了图标）
 *
 * ── 这些断言盯的是「坏了看不出来」的地方 ───────────────────────
 *   1. 五个关键节点都在模板里（提示条 / 面板 / 关闭 / 重播 / 复制）
 *   2. 直达链接必须是**绝对地址**（{{SITE_URL}} 占位符，不是相对路径）
 *   3. 「已装成 App 就不显示」的两条判定都在（display-mode + navigator.standalone）
 *   4. localStorage 记忆在（关一次就不再自动展开）
 *   5. beforeinstallprompt 被接住了（安卓 Chrome 的一键安装入口）
 *   6. 动画的关键帧在，而且**是 CSS 关键帧**（不是 WAAPI ——
 *      微信 X5 内核对 Web Animations API 的支持很差，动画必须走 CSS）
 *   7. prefers-reduced-motion 有降级（不要动效时信息一个字不少）
 *   8. 菜单里是**真实项目**：Safari 有「添加到主屏幕」、微信有「在浏览器打开」
 *   9. 微信那一版是**两幕**（先跳出微信，再按浏览器那套走）
 *  10. 模板里没有 <button> 套 <button>（非法 HTML，浏览器会把外层拆开，
 *      结果箭头掉到第二行 —— 原型阶段真踩过）
 *
 * ── 真浏览器跑的那几条 ─────────────────────────────────────────
 *   · 首次访问自动展开面板
 *   · 点「知道了」→ 收起 + localStorage 写了记录
 *   · 再进（同一个 localStorage）→ 不再自动展开
 *   · 模拟 display-mode: standalone → 整块不显示
 *   · 直达链接跟着当前 tab 变
 *   · 微信 UA → 提示条文案换成「在浏览器打开」那一套
 *   · 动画真的在跑（不是写了个 class 就算数）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SITE = path.join(ROOT, 'site');

let pass = 0;
let fail = 0;
function check(label, cond, detail) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    console.log(`  ✗ ${label}${detail ? '  —— ' + detail : ''}`);
  }
}

const tplSrc = fs.readFileSync(path.join(SITE, 'template.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(SITE, 'app.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(SITE, 'app.css'), 'utf8');

/* ────────────────────── 1) 静态：模板的节点 ────────────────────── */

console.log('\n1) site/template.html：提示条与面板的节点');

const NEED_IDS = [
  'installTip', 'installTipPanel', 'installTipBar',
  'itClose', 'itReplay', 'itCopy', 'itUrl', 'itChips', 'itSteps', 'itMenu', 'itStage',
];
const tplIds = [...tplSrc.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const missingIds = NEED_IDS.filter((id) => !tplIds.includes(id));
check('提示条/面板的关键节点都在', missingIds.length === 0, `缺：${missingIds.join('、')}`);

const dupIds = tplIds.filter((x, i) => tplIds.indexOf(x) !== i);
check('模板里没有重复的 id', dupIds.length === 0, `重复：${[...new Set(dupIds)].join('、')}`);

check(
  '直达链接用的是 {{SITE_URL}} 占位符（绝对地址，相对地址分享出去别人点不开）',
  /id="itUrl"[^>]*data-site="\{\{SITE_URL\}\}"/.test(tplSrc),
  'data-site 不是 {{SITE_URL}}'
);

check(
  '提示条放在 <header> 外面（header 里的 .tab-ink 是 bottom:0 相对 header 定位的，插进去会把指示条顶歪）',
  /<\/header>[\s\S]*class="install-tip"/.test(tplSrc) &&
    !/<nav class="tabs"[\s\S]*?<button class="install-tip/i.test(tplSrc.split('</header>')[0] || '')
);

/* 嵌套 button 是非法 HTML：浏览器会把外层按钮拆开，里面那个跑到外面去 */
const btnBlock = (tplSrc.split('class="install-tip"')[1] || '').split('</div>\n\n<main')[0] || '';
const nestedBtn = /<button[^>]*>(?:(?!<\/button>)[\s\S])*<button/i.test(btnBlock);
check('提示条里没有 <button> 套 <button>（非法 HTML，浏览器会把外层拆开）', !nestedBtn);

/* ────────────────────── 2) 静态：app.js 的逻辑 ────────────────────── */

console.log('\n2) site/app.js：判定与状态');

check(
  '有「已装成 App 就不显示」的判定',
  /display-mode:\s*standalone/.test(appSrc) && /navigator\.standalone/.test(appSrc),
  '缺 display-mode 或 navigator.standalone'
);
check(
  '有 localStorage 记忆（关一次就不再自动展开）',
  /daily\.install-tip\.v1/.test(appSrc) && /localStorage\.setItem/.test(appSrc)
);
check(
  '接住了 beforeinstallprompt（安卓 Chrome 的一键安装入口）',
  /beforeinstallprompt/.test(appSrc)
);
check(
  '直达链接是绝对地址（站点根 + /# + tab key）',
  /SITE \+ '\/#' \+/.test(appSrc) || /'\/#' \+/.test(appSrc),
  '没有用站点根拼绝对地址'
);
check(
  '直达链接用的是构建期注入的站点地址，不是 location.origin',
  /getAttribute\('data-site'\)/.test(appSrc),
  '没用模板里的 data-site'
);

/* ────────────────────── 3) 静态：菜单与幕次（真实步骤） ────────────────────── */

console.log('\n3) site/app.js：菜单项目和幕次');

check(
  'Safari 分享菜单里有「添加到主屏幕」',
  /text:\s*'添加到主屏幕'/.test(appSrc)
);
check(
  'Chrome 的 ⋮ 菜单里有「添加到主屏幕」或「安装应用」',
  /text:\s*'添加到主屏幕'/.test(appSrc) && /新建标签页/.test(appSrc),
  '菜单项不像是真的 Chrome 菜单'
);
check(
  '微信菜单里有「在浏览器打开」（微信里加不了桌面图标，必须先跳出去）',
  /text:\s*'在浏览器打开'/.test(appSrc)
);
check(
  '菜单里要闪的那一项是「添加到主屏幕」（微信菜单里的「添加到桌面」在安卓上只是快捷方式，不能带 hl）',
  /text:\s*'添加到主屏幕',\s*hl:\s*true/.test(appSrc) &&
    !/text:\s*'添加到桌面',\s*hl:\s*true/.test(appSrc)
);

const wechatScenes = (appSrc.match(/ui:\s*'wechat'[\s\S]{0,400}?steps:\s*\[([\s\S]*?)\]/) || [])[1] || '';
check(
  '微信那一版是**两幕**（··· → 在浏览器打开 → 浏览器里分享 → 添加到主屏幕）',
  /ui:\s*'wechat'/.test(appSrc) && /ui:\s*b,/.test(appSrc),
  '微信只有一幕 —— 用户在微信里照着做会卡住'
);
check('微信第一幕的步骤是「点右上角 ···」', /点右上角/.test(wechatScenes));

/* ────────────────────── 4) 静态：动画是 CSS 关键帧 ────────────────────── */

console.log('\n4) site/app.css：动画与降级');

for (const kf of ['it-finger-pos', 'it-finger-tap', 'it-menu', 'it-hl', 'it-finish-phone', 'it-finish-icon']) {
  check(`有 @keyframes ${kf}`, cssSrc.includes(`@keyframes ${kf}`) || cssSrc.includes(`@-webkit-keyframes ${kf}`));
}
check(
  '动画走的是 CSS 关键帧，不是 Web Animations API（微信 X5 内核对 WAAPI 支持很差）',
  !/\.animate\(/.test(appSrc),
  'app.js 里用了 element.animate()'
);
check(
  '有 prefers-reduced-motion 降级（不要动效时信息一个字不少）',
  /@media \(prefers-reduced-motion: reduce\)/.test(cssSrc)
);
check(
  '降级里菜单是摊开的、步骤是正常色（不是直接不显示）',
  /\.it-stage \.it-menu \{ opacity: 1 !important/.test(cssSrc) &&
    /\.it-stage \.it-step \{ color: var\(--text\) !important/.test(cssSrc)
);

/* ────────────────────── 5) 真浏览器 ────────────────────── */

console.log('\n5) 真浏览器：展开 / 记忆 / 已安装 / 直达链接');

/** 渲染一个假的页面：模板 + 假 manifest。 */
function renderPage() {
  const manifest = {
    date: '2026-12-01',
    defaultTab: 'jianxiao',
    siteUrl: 'https://example.com',
    tabs: [
      { key: 'jianwen', label: '见闻', count: 30, accent: '#4a8cff', items: [] },
      { key: 'jianshe', label: '见她', count: 72, accent: '#ff6b9d', items: [] },
      { key: 'jianxiao', label: '见笑', count: 80, accent: '#ffb020', items: [] },
      { key: 'news', label: '见报', count: 417, accent: '#3ddc97', type: 'headlines', items: [] },
      { key: 'movie', label: '看片', count: 408, accent: '#fb923c', type: 'rank', items: [] },
      { key: 'music', label: '听乐', count: 550, accent: '#a78bfa', type: 'rank', items: [] },
    ],
  };
  const m = JSON.stringify(manifest).replace(/</g, '\\u003c');
  return tplSrc
    .replace(/{{PAGE_TITLE}}/g, '每日图片站')
    .replace(/{{PAGE_DESC}}/g, '测试')
    .replace(/{{OG_IMAGE}}/g, 'https://example.com/og.jpg')
    .replace(/{{OG_IMAGE_W}}/g, '1200')
    .replace(/{{OG_IMAGE_H}}/g, '630')
    .replace(/{{OG_URL}}/g, 'https://example.com/')
    .replace(/{{TITLE}}/g, '每日图片站')
    .replace(/{{ASSET_BASE}}/g, 'assets')
    .replace(/{{CSS}}/g, '/app.css')
    .replace(/{{JS}}/g, '/app.js')
    .replace(/{{MANIFEST}}/g, '/manifest.js')
    .replace(/{{DATE}}/g, '2026年12月1日')
    .replace(/{{HOME}}/g, '/archive/')
    .replace(/{{SITE_URL}}/g, 'https://example.com')
    .replace(
      '<script src="/manifest.js" defer></script>',
      `<script>window.__DAILY_MANIFEST__=${m};</script>`
    );
}

const page = renderPage();
const server = http.createServer((req, res) => {
  const u = (req.url || '/').split('?')[0];
  if (u === '/' || u === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page);
    return;
  }
  if (u === '/app.css') {
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
    res.end(cssSrc);
    return;
  }
  if (u === '/app.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(appSrc);
    return;
  }
  if (u.startsWith('/assets/')) {
    const p = path.join(SITE, u.replace(/^\//, ''));
    if (fs.existsSync(p)) {
      res.writeHead(200);
      res.end(fs.readFileSync(p));
      return;
    }
  }
  if (u === '/likes/api') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"counts":{},"comments":{}}');
    return;
  }
  if (u === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    res.end('/* fake */');
    return;
  }
  res.writeHead(404).end('404');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;

const browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] });

try {
  /* ── 5a) 首次访问 ── */
  {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.goto(base);
    await p.waitForTimeout(600);

    check('页面没有 JS 报错', errors.length === 0, errors.slice(0, 2).join(' | '));

    const boxVisible = await p.locator('#installTip').isVisible();
    check('提示条出现了', boxVisible);

    const panelVisible = await p.locator('#installTipPanel').isVisible();
    check('首次访问自动展开教学面板', panelVisible);

    const chipCount = await p.locator('#itChips button').count();
    check('直达版块的 chip 数量 = tab 数（6）', chipCount === 6, `实际 ${chipCount}`);

    /* 动画真的在跑：抓一个正在运行的 CSS 动画名 */
    const anims = await p.evaluate(() =>
      document.getAnimations().map((a) => a.animationName).filter(Boolean)
    );
    check(
      '动画真的在跑（有 it- 开头的 CSS 动画）',
      anims.some((n) => String(n).startsWith('it-')),
      `实际：${JSON.stringify(anims.slice(0, 6))}`
    );

    /* 步骤文案 */
    const stepTexts = await p.locator('.it-step-tx').allInnerTexts();
    check('步骤文案不是空的', stepTexts.length > 0 && stepTexts.every((t) => t.trim().length > 0),
      JSON.stringify(stepTexts));

    /* 菜单里真的有「添加到主屏幕」 */
    const menuTexts = await p.locator('.it-menu-item').allInnerTexts();
    check(
      '菜单里有「添加到主屏幕」',
      menuTexts.some((t) => t.includes('添加到主屏幕')),
      JSON.stringify(menuTexts)
    );

    /* 直达链接 */
    const url0 = await p.locator('#itUrl').innerText();
    check(
      '直达链接是绝对地址',
      url0.startsWith('https://example.com/#'),
      url0
    );

    /* 点 chip → 切 tab + 链接跟着变 */
    await p.locator('#itChips button', { hasText: '看片' }).click();
    await p.waitForTimeout(300);
    const url1 = await p.locator('#itUrl').innerText();
    check('点「看片」chip 后直达链接变成 #movie', url1.endsWith('#movie'), url1);
    const hash = await p.evaluate(() => location.hash);
    check('点「看片」chip 后地址栏的 hash 也变了', hash === '#movie', hash);

    /* 点「知道了」→ 收起 + 记住 */
    await p.locator('#itClose').click();
    await p.waitForTimeout(200);
    const closed = await p.locator('#installTipPanel').isVisible();
    check('点「知道了」后面板收起', !closed);
    const stored = await p.evaluate(() => {
      try { return localStorage.getItem('daily.install-tip.v1'); } catch (e) { return null; }
    });
    check('点「知道了」记住了（localStorage 写了 done）', stored === 'done', String(stored));

    /* 再进一次 → 不自动展开 */
    await p.reload();
    await p.waitForTimeout(600);
    const reopened = await p.locator('#installTipPanel').isVisible();
    check('再访问不再自动展开（记住了）', !reopened);
    const barStill = await p.locator('#installTip').isVisible();
    check('但提示条还在（还能再点开）', barStill);

    /* 手动再点开 */
    await p.locator('#installTipBar').click();
    await p.waitForTimeout(300);
    check('点提示条能重新展开', await p.locator('#installTipPanel').isVisible());

    await ctx.close();
  }

  /* ── 5b) 已装成 App ── */
  {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    /* 模拟独立模式（装成 App 之后就是这个） */
    await ctx.addInitScript(() => {
      const orig = window.matchMedia.bind(window);
      window.matchMedia = (q) => {
        if (/display-mode:\s*standalone/.test(q)) {
          return {
            matches: true, media: q, onchange: null,
            addListener() {}, removeListener() {},
            addEventListener() {}, removeEventListener() {},
            dispatchEvent() { return false; },
          };
        }
        return orig(q);
      };
    });
    const p = await ctx.newPage();
    await p.goto(base);
    await p.waitForTimeout(500);
    const hidden = await p.locator('#installTip').isVisible();
    check('已经装成 App（display-mode: standalone）→ 整块不显示', !hidden);
    await ctx.close();
  }

  /* ── 5c) 微信里打开 ── */
  {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
        '(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40(0x18002823) NetType/WIFI Language/zh_CN',
    });
    const p = await ctx.newPage();
    await p.goto(base);
    await p.waitForTimeout(500);
    const barText = await p.locator('#installTipTxt').innerText();
    check(
      '微信里打开 → 提示条说的是「在浏览器打开」（微信里加不了桌面图标）',
      barText.includes('在浏览器打开'),
      barText
    );
    const menuTexts = await p.locator('.it-menu-item').allInnerTexts();
    check(
      '微信那一版的菜单里有「在浏览器打开」',
      menuTexts.some((t) => t.includes('在浏览器打开')),
      JSON.stringify(menuTexts)
    );
    const steps = await p.locator('.it-step-tx').allInnerTexts();
    check(
      '微信那一版的第一步是「点右上角 ···」',
      steps.length > 0 && steps[0].includes('···'),
      JSON.stringify(steps)
    );
    await ctx.close();
  }

  /* ── 5d) 安卓 ── */
  {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent:
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) ' +
        'Chrome/120.0.0.0 Mobile Safari/537.36',
    });
    const p = await ctx.newPage();
    await p.goto(base);
    await p.waitForTimeout(500);
    const steps = await p.locator('.it-step-tx').allInnerTexts();
    check(
      '安卓那一版的第一步是「点右上角 ⋮」',
      steps.length > 0 && steps[0].includes('⋮'),
      JSON.stringify(steps)
    );
    await ctx.close();
  }

  /* ── 5e) 微信的第二幕：手指的起手位置必须有值 ────────────────
     2026-12-01 独立审阅抓出来的真缺陷：
     安卓微信的第二幕类名是 `it-tap-dots it-enter-dots`，
     而 CSS 里**少了一组** `.it-enter-dots.it-tap-dots`
     → var(--fx0) 取不到值 → left/top 退回 auto
     → 手指从元素静态位置升起，轨迹是乱的。
     这条断言盯的是「每一幕的四个落点变量都得有值」，
     不管是哪个平台、哪一幕。 */
  for (const w of [
    {
      name: 'iOS',
      ua:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
        '(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40(0x18002823) NetType/WIFI Language/zh_CN',
    },
    {
      name: '安卓',
      ua:
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) ' +
        'Chrome/120.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.40',
    },
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent: w.ua,
    });
    const p = await ctx.newPage();
    await p.goto(base);
    // 首次访问会自动展开；万一没展开（localStorage 记过）就点一下提示条
    if (!(await p.locator('#installTipPanel').isVisible().catch(() => false))) {
      await p.locator('#installTipBar').click().catch(() => {});
    }
    // 等第二幕（第一幕 4 秒）
    let cls = '';
    try {
      await p.waitForFunction(
        () => (document.getElementById('itStage')?.className || '').indexOf('it-enter-dots') >= 0,
        null,
        { timeout: 9000 }
      );
      cls = await p.evaluate(() => document.getElementById('itStage').className);
    } catch {
      /* 没等到就留着空字符串，断言会红 */
    }
    check(
      `微信（${w.name}）有第二幕（从 ⋮ 移过去那一幕）`,
      cls.indexOf('it-enter-dots') >= 0,
      cls
    );
    const vars = await p.evaluate(() => {
      const el = document.getElementById('itStage');
      if (!el) return null;
      const cs = getComputedStyle(el);
      const g = (n) => (cs.getPropertyValue(n) || '').trim();
      return { fx0: g('--fx0'), fy0: g('--fy0'), fx1: g('--fx1'), fy1: g('--fy1') };
    });
    check(
      `微信（${w.name}）第二幕的手指落点变量都有值（--fx0/--fy0/--fx1/--fy1）`,
      !!(vars && vars.fx0 && vars.fy0 && vars.fx1 && vars.fy1),
      JSON.stringify(vars)
    );
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}

console.log(`\n═══ ${pass} 通过 / ${fail} 失败 ═══`);
process.exit(fail === 0 ? 0 : 1);
