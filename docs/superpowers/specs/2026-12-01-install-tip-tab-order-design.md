# 设计：看片 tab 提前 + 首页「添加到桌面」提示与操作动画

日期：2026-12-01
分支：`feat/night-publish-gui`（母本：私有仓库，本地路径已脱敏）

用户提了两件事：

1. **看片 tab 移到听乐 tab 前面**
2. **首页加一个 iOS / 安卓「保存为桌面图标」的提示，方便快速打开特定版块，并提供操作动画**

---

## 一、看片 tab 提前

### 1.1 tab 顺序是怎么来的

前端不做任何排序：`site/app.js:311` 拿 `DATA.tabs` 直接按数组顺序渲染按钮
（`tabs.forEach` → `tabsEl.appendChild(btn)`）。而 `DATA.tabs` 就是 manifest 的 `tabs` 数组。

manifest 的 `tabs` 压入顺序（`tools/build.mjs`）：

| 位置 | 压入的内容 |
|---|---|
| L1558 | 三个照片 tab（见闻 / 见她 / 见笑），循环 `TABS[]` |
| L1822 | 见报（news） |
| L2023 | 榜单两个 tab（听乐 music / 看片 movie），循环 `rankTabs[]` |

所以「看片移到听乐前面」= 把 `rankTabs` 里的 movie 块挪到 music 块前面。

### 1.2 连带要一起改的地方（漏了就会自相矛盾）

| 文件 | 位置 | 改什么 | 为什么必须一起改 |
|---|---|---|---|
| `tools/build.mjs` | L2000-2020 | `rankTabs` 压入顺序换成 movie → music | 本体改动 |
| `tools/build-feed.mjs` | L29-36 | `FEED_CN_NAMES` 里 `music` / `movie` 换位 | 这张表的 key 顺序**就是** RSS 概览里出条数的顺序，护栏 `test-build-feed.mjs` 明确断言「FEED_CN_NAMES 的顺序跟页面 6 个 tab 一致」——不同步就红 |
| `tools/test-build-feed.mjs` | L87-90 | `EXPECTED_KEYS` / `EXPECTED_SUMMARY` 跟着换 | 这两行写死的就是旧顺序。**产品变更引起的期望值变更，断言强度不变**（仍然逐个比顺序） |
| `tools/build.mjs` | L2281 | 根页 `pageDesc`：`见闻 · 见她 · 见笑 · 见报 · 看片 · 听乐，每日一阅。` | meta description 里的栏目顺序 |
| `tools/build-feed.mjs` | L145 | channel description：`…见报热榜，看片与听乐榜单，每日一阅。` | 同上 |
| `tools/test-build-feed-mutate.mjs` | L156 | 变异体的 `from:` 锚点跟着换 | ⚠️ **2026-12-01 独立审阅补上的**：漏了它 → 脚本在第 6 个变异体就 exit 1（「锚点在原文件里找不到 —— 脚本过期了」）→ 后面 5 个变异根本没跑，**「证明护栏有牙齿」那道闸门整个失效** |

### 1.2.1 ⚠️ 「改了 tab 顺序」不能用 `--keep-manifest`（静默回退）

tab 栏的顺序**就存在 manifest 的 `tabs` 数组顺序**里 → 改 tab 顺序 = 改 manifest = **不是「只改前端」**。

以前是个**静默失败**：keep-manifest 的闸门只比图片（`diffImageTabs` 只看 `isMediaTab`，
而看片/听乐是 `type:'rank'` 的文本型 tab）→ 换序**不产生任何 diff** → 闸门放行 →
`manifest = keptManifest` 把新 manifest 整个换回线上旧版本 → **顺序被静默回退**：
构建成功、护栏全绿、用户看到的还是旧顺序，**没有任何线索指向原因**。

**改法**：keep-manifest 的闸门也比 tab 顺序 → 不一致就**拒绝构建**并说明「这不是只改前端」
（`tools/test-keep-manifest.mjs` 第 6 幕真跑一遍验这条）。

### 1.3 明确不动的

- `site/board.html` 的 `TAB_LABELS` —— 纯查表（`TAB_LABELS[p[0]]`），顺序无关
- 默认落点仍是「见笑」（`build.mjs` 的 `TABS[].default`）—— 换的是 tab 栏顺序，不是第一眼落点
- `tools/verify-news.mjs` —— 它不断言 tab 顺序，只查「有没有这个 tab、徽标数 > 0」

### 1.4 护栏

在 `tools/test-build-taxonomy.mjs`（真跑一次构建、直接读 manifest）加 **1 条**断言：

> manifest 的 tab key 顺序 = `jianwen, jianshe, jianxiao, news, movie, music`

选它是因为它验的是**产物**而不是源码文本 —— 真错了一定红。

---

## 二、首页「添加到桌面」提示 + 操作动画

### 2.1 现状

站点已经有 PWA 底子（`site/pwa/manifest.json`、`site/pwa/sw.js`、192/512/apple-touch 三张 PNG、
构建期拷到产物根层、`site/app.js` 注册 `/sw.js`），但：

- 站内**没有任何安装引导** —— 用户不知道可以加到桌面
- **没处理过 `beforeinstallprompt`** —— 安卓 Chrome 的原生安装提示被白白丢掉
- **没检测过「已经装成 App」** —— 已经装了的人还在看安装教学

### 2.2 位置与结构

插在 `site/template.html` 的 `<header class="topbar">` 里、`<nav class="tabs">` **之后**
（品牌 → tab 栏 → 提示条，顺序跟视线一致）。

```
┌─────────────────────────────────────────────┐
│ [logo] 每日图片站          留言板 ›  全部日期 ›│  ← 顶栏
│ 见闻  见她  见笑  见报  看片  听乐             │  ← tab 栏（本次换序）
│ ┌─────────────────────────────────────────┐ │
│ │ 📱 把本站加到桌面，打开更快          ▾  │ │  ← 提示条（一行）
│ └─────────────────────────────────────────┘ │
└─────────────────────────────────────────────┘
   ┌───────────────────────────────────────┐
   │ [iPhone] [安卓]                       │  ← 面板（浮层）
   │  ┌──────┐   ① 点底部「分享」           │
   │  │ 手机 │   ② 下滑找到「添加到主屏幕」  │
   │  │ +手指│   ③ 点右上角「添加」          │
   │  └──────┘                              │
   │  直达链接  https://example.com/#看片 [复制] │
   │  [▶ 重播]                    [知道了]   │
   └───────────────────────────────────────┘
```

面板**在正常流里**（不浮在内容上）：

- ⚠️ **不能浮**：浮着的话它会挡住下面的内容（点不动），
  而且它挂在 sticky 的提示条下面时会**一直压着内容**，用户永远够不到下面那半屏。
  现在是「面板把内容顶下去」：什么都不挡，滚一下就过去了。
- 提示条 + 面板都排在 `<header>` 之后、`<main>` 之前：
  header 里已有 `.tab-ink { position:absolute; bottom:0 }`，它是相对 header 定位的 ——
  header 里多插一段，指示条会被顶到提示条底下（指示条跑到不该在的位置）。
- 提示条**不 sticky**（跟着页面滚走）。理由：sticky 的提示条 + 浮着的面板 = 面板永远压着内容；
  提示条本身 sticky 的话又得用 JS 算它跟顶栏的偏移（顶栏换行、字体放大都会错位）。
  提示条就在内容最上面，用户滚回顶部就能再点开 —— 够用。
- 面板 `max-height:76vh; overflow-y:auto`（小屏不会溢出），背景**不透明**（顶栏是半透明 + 毛玻璃，
  面板叠在上面必须压得住）。
- 面板是滚动容器 → 加 `overscroll-behavior-x: contain`（横向越界不许再往上传，
  跟 `.tabs`、`.chips` 同一套规矩；上传 = 根横向越界 = 浏览器回退 = 「右滑退出网页」）。
- ⚠️ 提示条里**不能有 `<button>` 套 `<button>`**（非法 HTML，浏览器会把外层拆开，
  结果箭头掉到第二行 —— 原型阶段真踩过）。切换按钮 / 「一键安装」按钮 / 箭头是三个平级元素。

### 2.3 行为

| 情况 | 表现 |
|---|---|
| **已经装成 App**（`matchMedia('(display-mode: standalone)')` 或 `navigator.standalone`） | 整块隐藏，**不写** localStorage（人家装好了就别再提示） |
| 本地没有「知道了」记录 | 首次访问**自动展开**面板，动画自动播一遍 |
| 点「知道了」 | 写 `localStorage['daily.install-tip.v1'] = 'done'`，收起面板；提示条保留一行，再点可重新打开 |
| 已有记录但又点开提示条 | 面板展开、动画重播（**不**清掉记录） |
| 安卓 Chrome 触发了 `beforeinstallprompt` | 提示条右侧多一个「一键安装」按钮，直接 `prompt()` —— 比任何动画都直接 |
| 微信内置浏览器（`/MicroMessenger/`） | 提示条文案换成「微信里加不了桌面图标，点右上角···在浏览器里打开」，步骤切到微信版 |

平台判定优先级：**微信 > iOS > 安卓 > 兜底（按 iOS 那套显示）**。

iPadOS 会伪装成 Macintosh，用 `Macintosh` + `maxTouchPoints > 1` 兜住。

### 2.4 步骤文案（按真实操作路径写）

**读者多半是从微信里点进来的** —— 而**微信内置浏览器不能添加到主屏幕**，
必须先「··· → 在浏览器打开」跳到系统浏览器。教一个在微信里根本不存在的操作，
用户照着做只会卡住。所以微信那一版是**两幕**，步数连着排（1~5）。

| 平台 | 步骤 |
|---|---|
| iPhone | ① 点底部「分享」按钮 → ② 下滑找到「添加到主屏幕」 → ③ 点右上角「添加」，桌面就有图标了 |
| 安卓 | ① 点右上角「⋮」菜单 → ② 选「添加到主屏幕」或「安装应用」 → ③ 点「安装」，桌面就有图标了 |
| 微信里（第一幕） | ① 点右上角「···」→ ② 下滑选「在浏览器打开」 |
| 微信里（第二幕） | ③ 在 Safari / Chrome 里点「分享」/「⋮」→ ④ 选「添加到主屏幕」→ ⑤ 点「添加」/「安装」，桌面就有图标了 |

菜单里展示的是各浏览器的**真实项目**（不是编的）：

| 菜单 | 项目 |
|---|---|
| Safari 分享面板 | 拷贝 / **添加到主屏幕** / 发送 |
| Chrome ⋮ | 新建标签页 / 历史记录 / 下载内容 / **添加到主屏幕** / 查找标签页 |
| 微信 ··· | 发送给朋友 / 收藏 / 翻译 / **在浏览器打开** / 添加到桌面 |

⚠️ 微信菜单里**高亮的是「在浏览器打开」，不是「添加到桌面」** ——
后者在安卓微信里只是个微信快捷方式（点开还是跳回微信里的 webview），
装出来的东西不能全屏、收不到更新。

### 2.5 动画：场景引擎（纯 CSS 关键帧 + JS 编排，零图片资源、零新依赖）

**架构：一套 CSS 关键帧 + JS 编排「幕次」。**

- 关键帧只管**动作**：抬手 → 点击 → 菜单滑出 → 高亮脉冲 → 菜单收起 → 手机缩成桌面图标
- 「幕」的内容（点哪个按钮、菜单里有哪些项、步骤文案、手指从哪来到哪去）由 **JS 换**
- 所以微信能演两幕而不用再写一套并行动画；以后加平台只要加一段数据

关键帧用**百分比**而不是绝对秒：一幕 4 秒，收尾 1.8 秒，JS 靠 `setTimeout` 在幕之间切换
（class 一换，动画从头跑）。

具体：

- **手机示意图**：内联 SVG（viewBox 120×220，1:1 映射）画一个手机外框 + 页面内容行；
  上面盖三组**浏览器外观**（`.it-ui-ios` / `.it-ui-android` / `.it-ui-wechat`），一次只显示一组
  - iOS：Safari 地址栏 + 底部工具栏，分享按钮在右下
  - 安卓：Chrome 顶栏，⋮ 在右上
  - 微信：深色标题栏「网页」，··· 在右上
- **手指**：24px 圆形 + 阴影的 div。落点用 CSS 变量 `--fx0/--fy0`（起点）→ `--fx1/--fy1`（目标）：
  - 第一幕从目标下方 20px 升起
  - 微信第二幕从上一幕的 ⋮ 移到浏览器按钮（`--fx0` 换成 dots 的位置）
  - ⚠️ **每个 (enter, tap) 组合都必须有自己的一组 `--fx0/--fy0`**：
    安卓微信第二幕是「原地再点一下 ⋮」（`it-enter-dots it-tap-dots`），
    跟 iOS 第二幕「从 ⋮ 滑到分享键」（`it-enter-dots it-tap-share`）**不是同一组**，
    复用就会算错落点。少定义一组 → `var(--fx0)` 取不到值 → `left/top` 退回 `auto`
    → **手指从元素静态位置升起，轨迹是乱的**（2026-12-01 独立审阅用 Playwright 实测出来的）。
- **菜单**：JS 按当前幕渲染真实项目；高亮项脉冲两次
- **收尾**：手机缩小 + 淡出 → 底下的「桌面」（点阵壁纸）露出来 → 站点图标落在正中间
  - 桌面是**叠在手机底下**（z-index 1 vs 2），不是排在手机下面 ——
    排在下面的话中间会空一大块
- **「重播」按钮**：摘掉 class → 强制 reflow → 加回来（重置 CSS 动画的通用手法）
- `@media (prefers-reduced-motion: reduce)` → **不播动画**：菜单直接摊开、高亮项带底色、
  所有步骤正常显示、桌面上的图标直接摆好。**信息一个字不少，只是没有动效**
- ⚠️ 动画走 **CSS 关键帧**，不用 Web Animations API（`element.animate()`）——
  微信 X5 内核对 WAAPI 的支持很差

为什么不用真机截图 GIF：要额外素材、要剪 GIF、体积大、放大就糊；自绘 SVG 跟站内深色主题一致，
任意分辨率都清晰，而且**改文案不用重新出图**。

### 2.6 直达版块（用户点名要的那半）

关键事实：**前端点 tab 的时候已经在写 hash 了** —— `site/app.js` 的 `activateTab` 里
`history.replaceState(null, '', '#' + key)`。所以「先切到看片 → 再添加到主屏幕」这条路径
**本来就通**（iOS Safari 的「添加到主屏幕」保存的是当前页面 URL，带 hash）。

这个功能要做的只有两件事：

1. **点破**：面板里写清楚「在『看片』这一页做『添加到主屏幕』，图标就直接进看片」
2. **可操作**：
   - 面板顶部一排 6 个 tab 小 chip，点一下就切到那个 tab（链接跟着变）
   - 一行「直达链接」= `{{SITE_URL}}/#<当前 tab key>` + 「复制」按钮
     - 绝对地址（`{{SITE_URL}}` 占位符 `renderPage` 已经支持，根页/日期页都拿得到）
     - 复制走 `navigator.clipboard`，失败回退 `textarea + execCommand('copy')`
       （微信内置浏览器 / 老 Safari 上前者不可用）

安卓 Chrome 装出来的是完整 PWA（`start_url` 取 manifest 的 `/`），只有**一个**图标、进首页；
iOS Safari 的「添加到主屏幕」保存当前 URL，所以**可以在不同版块各加一个图标**。
文案里要说清这个差别，别让用户以为安卓也能一次加一堆。

### 2.7 改动文件清单

| 文件 | 改什么 |
|---|---|
| `site/template.html` | 提示条 + 面板 + SVG 手机骨架 + `{{SITE_URL}}` 直达链接落点 |
| `site/app.css` | 提示条 / 面板 / 手机图 / 手指 / 菜单 / `@keyframes` / `prefers-reduced-motion` 降级 |
| `site/app.js` | 新增 `initInstallTip()`（独立函数，**不改动现有任何逻辑**） |
| `tools/build.mjs` | tab 压入顺序 + 根页 `pageDesc` |
| `tools/build-feed.mjs` | `FEED_CN_NAMES` 顺序 + channel description |
| `tools/test-build-feed.mjs` | `EXPECTED_KEYS` / `EXPECTED_SUMMARY` 跟着换 |
| `tools/test-build-taxonomy.mjs` | 加 tab 顺序断言 |
| `tools/test-install-tip.mjs` | **新建**护栏 |

### 2.8 护栏（最小够用）

新建 `tools/test-install-tip.mjs`，仿 `test-news-ui.mjs` 的形态（Node 起静态服务器 + Playwright 真跑）：

**静态断言（约 8 条）**
- template.html 里有提示条 / 面板 / 关闭 / 重播 / 复制 五个关键节点
- 直达链接用的是 `{{SITE_URL}}` 占位符（**必须是绝对地址**，相对地址在分享出去时是废的）
- app.js 里有「已安装就不显示」的两条判定（`display-mode` + `navigator.standalone`）
- app.js 里有 localStorage 记忆
- app.js 里有 `beforeinstallprompt` 的处理
- app.css 里有 `@keyframes` 动画
- app.css 里有 `prefers-reduced-motion` 降级

**真浏览器断言（约 4~6 条）**
- 首次访问自动展开面板
- 点「知道了」→ 收起 + localStorage 写了记录
- 再进（同一 localStorage）→ 不自动展开
- 模拟 `display-mode: standalone` → 整块不显示
- 直达链接随当前 tab 变（切到看片 → 链接变成 `#movie`）

**明确不做**：不给 `tools/test-pwa.mjs` 加任何断言 ——
它的 29 条判据有 sha256 指纹登记（`tools/pwa-guard-criteria.mjs`），
动它就要连带重生成指纹，没必要。

### 2.9 构建与上线

- 只改前端 → 构建**必须**带 `--keep-manifest --no-convert`
  （`node tools/build.mjs --date <日期> --no-convert --keep-manifest`）：
  内容一字不改 → manifest 文件名不变 → 真正变的只有 app.js / app.css
- 先在 `--out` 临时目录做**实验构建** + 本地预览验收，**不碰 `published/`**
  （`published/` 是部署面，在那儿做实验会被夜间发布一起推上线）
- 正式构建进 `published/` 之前，**发布不可逆 → 单独问用户授权**

---

## 三、不在本次范围

- 不改 PWA manifest / sw.js（现有最小可装版够用）
- 不做「多版块多图标」的一键生成（iOS 可以手动多加几个，不值得做复杂功能）
- 不做安卓 PWA 的 `shortcuts`（manifest 的 shortcuts 在 iOS 上不生效，两边行为不一致反而误导）
- 不动 `site/board.html` / `tools/verify-news.mjs`
