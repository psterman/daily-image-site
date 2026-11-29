/* ⚠️ **本文件是生成的 —— 别手改！**
 *
 * 改护栏（tools/test-pwa.mjs）里的**判据**之后，必须重新生成：
 *   node tools/gen-guard-criteria.mjs
 *
 * 为什么要有这张表（第五轮审阅 Important 3 · m7「判据可被改成 true」）：
 *   以前对账只核**标签** —— 把某条断言的**判据**改成恒真（`cond || true`），
 *   标签一个字没动 → 对账照样过 → 护栏全绿而它**什么都不验了**。
 *   审阅实测：把断言 18+19 的判据改成恒真 + build.mjs 的拷贝目标改子目录
 *   → **通过 24 / 失败 0**（假绿）。
 *   → 这张表登记每条判据的 sha256，护栏运行时现算一遍 → 对不上就红。
 *
 * ⚠️ **残留边界**（明写，别假装没有）：
 *   同时改「护栏的判据」+「这张表」→ 两边一致 → 绿。
 *   那一对改动是**两个文件**的可见改动 → 靠 git review / 独立审阅抓，
 *   护栏自己抓不到（自指盲区，数学上无法自闭）。
 */

/* eslint-disable */
export const EXPECTED_CRITERIA = {
  "1 manifest.json 存在且能解析": "d202454f09eb1569eff48893dadd30061bd14f35be1d12c4830f12956ec1fcd4",
  "1b manifest 顶层是一个对象（不是 null / 数组 / 字符串）": "a1bb872ccd5ec5c9664f62494311507bc6b9a43653b48cdce854fea752c39be5",
  "2 manifest 的 display=standalone / start_url=/ / scope=/": "e6ef3612a740265ab70759c4d0b299b0a08216476040c9d6c05d1fa7e0c18ad7",
  "3 manifest 的 theme_color / background_color 与站内 theme-color 一致": "8fde55b75d2db180af11e22b06ea3d823b1541ce10a2cc36812d43cddf8fb7d9",
  "4 manifest 的 icons 有 192 与 512，且文件都在 site/assets/": "0f716ffc2b2fc40a18dca70eea6e088f0b9cb721a0bc98d51efbe4177e24b88a",
  "5 manifest 里没有 ?k=（口令不能进 SW 作用域相关 URL）": "2521ed98ef7d3dbefe3e423a3d862ae27faa5e3d75eda3a2ecfc589ac0beda0b",
  "6 site/pwa/sw.js 存在": "d04ce4d720360e7302838afda1bcaae9d5d9bba373b0eb05139f219b1fca9569",
  "7 sw.js 对 /img/ 只有「不处理」，没有任何缓存": "cefd83cc096dd0ce24b9f664290b3dea573fa09720dd08968287ce72a146c201",
  "8 sw.js 认得出哈希命名的 app.js/css、且不认 manifest.<hash>.js": "968666a4bc06091c9153404c2824b0ed7b152dce11aced605bfb6054de05c0fd",
  "9 sw.js 对 POST / 跨域 / 带 ?k= 的请求都是「不处理」": "3f611995035aa49942083d28baa68b4ff7048d7eb23a2f0e82331117f9aeefdc",
  "10 build.mjs 里有真实的 copyPwaFiles 调用点（词法级：注释/字符串里的不算）": "48ee00c8aafedd1e5732d81a85046293973e9fcc979bd97a5b02b48fe9a07137",
  "11a 四处 head 各有一行 <link rel=\"manifest\" href=\"/manifest.json\">": "0971e9d0f6678c21e5fe0f7c7c789f8fe8f1bac7527ff46a25f0cb337cb79a2f",
  "11b 三处 apple-touch-icon 指向 PNG（格式逐字对）": "c14d13315ecbd97bfd36a68267411e93ef1b8be39b5d112fc2b0fa9ff24dc70b",
  "11c 三张 PNG 都在 site/assets/": "db17ed6cfa1c40789e71bcf6fbd14f7429def0e25bd69908fa66a5b024d8e089",
  "12 拷贝通道真跑一次：两个文件都在、内容与源逐字一致": "e7ab14fa003a768ea9aaa910a7921d137d8ac2e36bee257518fcdde5cd0518ed",
  "13 sw.js 的 /assets/ 走前缀规则（新增资产也会 cache-first，不是白名单）": "e352375b36e66acf408f0754caab90dffd40cbd6d55de9c30e5a1b393d55ab81",
  "14 sw.js 行为级：/img/ /pic/ POST 跨域 ?k= 都不接走，且该缓存的都接走（vm 沙箱）": "ec1bb288780af5439f0276757330ef0fce52597592060f675b53ae8d9dc75c81",
  "15 site/app.js 用绝对路径 /sw.js 注册了 Service Worker（相对路径只覆盖日期目录）": "eda443398d871c0a5d7677f8905fc18db4b2ffeabe61b276eb43ce66ac63544e",
  "16 三张 PNG 的实际像素尺寸正确（读 PNG 头：192 / 512 / 180）": "e1ffadbc55507ef1603c01c64c105b4860960cf47bdea481cb168a672fb8aa54",
  "17 manifest 声明的 icons.sizes 与文件实际像素一致（声明不算数）": "c12ff3384cec6d1d7134ac2642177df700b7551d87efb3818dde002eda3fb7bc",
  "18 build.mjs 传给 copyPwaFiles 的目标求值后就是发布根（不是日期目录、不是它的子目录）": "d02bc30c044143834a5cde2f150f48215e853d6311c5ff1b8baab6707bf12e0d",
  "19 拷贝通道对着 build.mjs 的真实目标真跑一次：两个文件落在发布根层、内容逐字一致": "a69ad3e446c607f590c6197aa37f437219d81baae6a35d80d7728f358b046e3b",
  "20 copyPwaFiles 拒绝日期目录及其子目录当目标（配错要响，不能静默把 PWA 拷进会被删掉的目录）": "9c8304aa26735deb040fdc1a75721c32e10e2f328a212dfcb6e3d705febc357c",
  "22 site/_headers 存在且给 /sw.js 定「每次回源」+ 构建会把它拷到产物根层": "eceb407e51b066a76ec1f2829b76b7f2040aed1d3bc7cf983a37611ca6cbf65c",
  "23 site/app.js 的 SW 注册失败会打 console.warn（静默 ≠ 不可观测）": "84416441065bf667ebe2ed42c5b16b1d4cac7100bfb42143cbc1b3d8e6c415bf",
  "24 sw.js 的 activate 只清自己前缀的缓存（不越权删同源别的应用）": "97b02ae5144ea3e58f9cd38eedcb190ea9406d19c17cff4e54edc8cb34fc2a96",
  "25 build.mjs 的运行期复核独立算发布根（不复用 resolvePublishedRoot，否则两者一起错）": "21d13a4a0e9d83bdf8899c7fb00c08e857115464a92715a1f7b66e5100d82553",
  "26 _headers 的拷贝目标是发布根（不是日期目录 —— Pages 只从发布根读它）": "0a192cbe61e8b3457c7e43f0613010c736becf5f36578a2bc16c5db2b0c77a4a",
  "21 断言清单对账：跑过的断言与独立登记表逐条一致（防止某段被条件跳过 → 少跑却判绿）": "97a6810f8e988ac0a2f298e0b3bfc0d7afb01ce60f5dc28026e57af41f07e860",
};
