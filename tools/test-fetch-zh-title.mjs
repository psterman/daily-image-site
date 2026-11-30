#!/usr/bin/env node
/**
 * 中文剧名通道（TVmaze → TMDB）的单元测试（**离线** —— 一行外网都不碰）
 *
 * 用法：node tools/test-fetch-zh-title.mjs
 * 退出码：0 = 全过；1 = 有失败
 *
 * 为什么必须离线：这条通道依赖 TMDB 的在线接口。护栏要是每次都联网，
 * 「今天 TMDB 抽风」和「今天代码坏了」根本分不开 —— 所以网络行为一律用
 * 打桩的 fetchImpl，绝不出网。
 *
 * 这条通道的**关键不变量**（被破坏就是线上事故）：
 *   ① **没有 TMDB key 时整条通道跳过** —— 保留原英文名，构建照常成功。
 *   ② **没有中文译名时，三个字段与改动前一字不差** —— 不许偷偷改语义。
 *   ③ **中文译名来自官方中文名** —— `name === original_name` 不算译名。
 *   ④ **查不到不报错** —— 网络/解析失败一律保留原名，绝不让构建挂掉。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ⚠️ **必须在 import 之前**把缓存文件指到临时目录 ——
   TMDB_CACHE_FILE 是模块加载时算出来的常量，晚一步就晚了；
   而且 saveCache 会真的写盘（不指走的话，测试的假数据会污染真缓存）。 */
const CACHE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-zh-guard-'));
const CACHE_FILE = path.join(CACHE_DIR, 'cache.json');
process.env.TMDB_CACHE_FILE = CACHE_FILE;

const mod = await import(new URL('./fetch-zh-title.mjs', import.meta.url).href);
const {
  parseTmdbFind,
  resolveZhTitles,
  tmdbApiKey,
  isV4Token,
  loadCache,
  saveCache,
  defaultCacheFile,
  TMDB_BASE,
  TMDB_CACHE_FILE,
} = mod;

/* ─────────────────────────── 测试骨架 ─────────────────────────── */

let pass = 0;
let fail = 0;

function check(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${extra ? '  -> ' + extra : ''}`);
  }
}

function eq(name, actual, expected) {
  check(
    name,
    JSON.stringify(actual) === JSON.stringify(expected),
    `实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`,
  );
}

/* ─────────────────────────── 打桩 ─────────────────────────── */

/**
 * 打桩 fetch。responder(url, 第几次调用) → { ok?, status?, json }
 * 抛异常就当网络炸了（用来验「查不到不报错」）。
 * ⚠️ calls 记的是 `{ url, headers }` —— **headers 也要看**：
 *    v4 的 Read Access Token 是走 Authorization 头鉴权的，不在 URL 里。
 */
function stubFetch(responder) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), headers: (init && init.headers) || {} });
    const r = responder(String(url), calls.length) || {};
    if (r.throw) throw new Error(r.throw);
    return {
      ok: r.ok !== false,
      status: r.status || (r.ok === false ? 500 : 200),
      json: async () => r.json,
    };
  };
  f.calls = calls;
  return f;
}

/** TMDB /3/find 的标准响应（tv_results） */
const tmdbTv = (name, originalName, overview = '') => ({
  tv_results: [
    {
      id: 1,
      name,
      original_name: originalName,
      overview,
    },
  ],
});

/** 一条 TVmaze show */
const show = (id, name, imdb) => ({
  id,
  name,
  externals: imdb ? { imdb } : {},
});

/* ─────────────────────────── 1) parseTmdbFind ─────────────────────────── */

console.log('\n1) parseTmdbFind：怎么判断「真的有中文译名」');
{
  const hit = parseTmdbFind(tmdbTv('中文剧名', 'English Show', '中文简介'));
  eq('有中文译名 → 返回 zh/en/overview', hit, { zh: '中文剧名', en: 'English Show', overview: '中文简介' });

  eq(
    'name === original_name → 不算中文译名（TMDB 回落成了原名）',
    parseTmdbFind(tmdbTv('English Show', 'English Show')),
    null,
  );
  eq('tv_results 是空数组 → null', parseTmdbFind({ tv_results: [] }), null);
  eq('没有 tv_results 字段 → null', parseTmdbFind({ movie_results: [{ name: 'x' }] }), null);
  eq('name 为空串 → null', parseTmdbFind({ tv_results: [{ name: '   ', original_name: 'X' }] }), null);
  eq('original_name 缺失 → null（没法判断是不是原名）', parseTmdbFind({ tv_results: [{ name: '中文剧名' }] }), null);
  eq('overview 缺失 → 空串（不是 undefined）', parseTmdbFind(tmdbTv('中文剧名', 'English Show')).overview, '');
  eq('非对象 → null', parseTmdbFind(null), null);
  eq('字符串 → null', parseTmdbFind('nope'), null);
  eq('数组 → null', parseTmdbFind([]), null);
}

/* ─────────────────────────── 2) resolveZhTitles ─────────────────────────── */

console.log('\n2) resolveZhTitles：没 key 整条跳过');
{
  const f = stubFetch(() => ({ json: tmdbTv('中文剧名', 'English Show') }));
  const out = await resolveZhTitles([show(1, 'English Show', 'tt123')], {
    apiKey: '',
    fetchImpl: f,
    delayMs: 0,
  });
  eq('没 key → 返回空 Map', out.size, 0);
  eq('没 key → 一个请求都不发', f.calls.length, 0);
}

console.log('\n3) resolveZhTitles：命中 / 请求格式');
{
  const f = stubFetch(() => ({ json: tmdbTv('中文剧名', 'English Show', '中文简介') }));
  const out = await resolveZhTitles([show(1, 'English Show', 'tt1234567')], {
    apiKey: 'KEY123',
    fetchImpl: f,
    delayMs: 0,
    cache: {},
  });
  eq('命中 → Map 里有这一条', out.size, 1);
  eq('命中 → 译文对', out.get(1), { zh: '中文剧名', en: 'English Show', overview: '中文简介' });
  eq('只发了一个请求', f.calls.length, 1);
  const u = f.calls[0].url;
  check('URL 用 /3/find/{imdb}', u.includes('/3/find/tt1234567'), u);
  check('URL 带 external_source=imdb_id（精确匹配，不是关键词搜）', u.includes('external_source=imdb_id'), u);
  check('URL 带 language=zh-CN', u.includes('language=zh-CN'), u);
  check('URL 带 api_key', u.includes('api_key=KEY123'), u);
  check('v3 的 key 不走 Authorization 头', !f.calls[0].headers.Authorization, JSON.stringify(f.calls[0].headers));
}

console.log('\n3b) 两种凭据两种鉴权（2026-11-30 实测：混用会 401）');
{
  /* v4 的 Read Access Token = JWT；v3 的 API Key = 32 位十六进制 */
  const V4 = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJhYmMifQ.c2ln-bmF0dXJl';
  check('isV4Token：JWT → 是 v4', isV4Token(V4) === true, V4.slice(0, 12));
  check('isV4Token：32 位十六进制 → 不是 v4', isV4Token('2054871012e979ce91c47ec72c9b1d1c') === false);
  check('isV4Token：普通字符串 → 不是 v4', isV4Token('KEY123') === false);
  check('isV4Token：空 → 不是 v4', isV4Token('') === false);
  check('isV4Token：null → 不是 v4', isV4Token(null) === false);

  /* v4 token → Authorization 头，URL 里**不能**有 api_key */
  const fv4 = stubFetch(() => ({ json: tmdbTv('中文剧名', 'English Show') }));
  await resolveZhTitles([show(1, 'English Show', 'tt1')], {
    apiKey: V4, fetchImpl: fv4, delayMs: 0, cache: {},
  });
  eq('v4：发了一个请求', fv4.calls.length, 1);
  check('v4：URL 里没有 api_key（塞进去会 401）', !fv4.calls[0].url.includes('api_key='), fv4.calls[0].url);
  check('v4：URL 里仍有 external_source=imdb_id', fv4.calls[0].url.includes('external_source=imdb_id'), fv4.calls[0].url);
  check('v4：URL 里仍有 language=zh-CN', fv4.calls[0].url.includes('language=zh-CN'), fv4.calls[0].url);
  eq('v4：走 Authorization: Bearer 头', fv4.calls[0].headers.Authorization, `Bearer ${V4}`);

  /* v3 key → query param，头里不能有 Authorization */
  const fv3 = stubFetch(() => ({ json: tmdbTv('中文剧名', 'English Show') }));
  await resolveZhTitles([show(1, 'English Show', 'tt1')], {
    apiKey: '2054871012e979ce91c47ec72c9b1d1c', fetchImpl: fv3, delayMs: 0, cache: {},
  });
  check('v3：URL 里有 api_key', fv3.calls[0].url.includes('api_key=2054871012e979ce91c47ec72c9b1d1c'), fv3.calls[0].url);
  check('v3：没有 Authorization 头', !fv3.calls[0].headers.Authorization, JSON.stringify(fv3.calls[0].headers));
}

console.log('\n4) resolveZhTitles：查不到 / 异常 一律保留原名');
{
  const f1 = stubFetch(() => ({ json: tmdbTv('English Show', 'English Show') }));
  const out1 = await resolveZhTitles([show(1, 'English Show', 'tt1')], {
    apiKey: 'K', fetchImpl: f1, delayMs: 0, cache: {},
  });
  eq('没有中文译名 → 不在 Map 里（调用方据此保留原名）', out1.size, 0);

  const f2 = stubFetch(() => ({ ok: false, status: 401 }));
  const out2 = await resolveZhTitles([show(1, 'English Show', 'tt2')], {
    apiKey: 'K', fetchImpl: f2, delayMs: 0, cache: {},
  });
  eq('HTTP 非 2xx → 空 Map，不抛', out2.size, 0);

  const f3 = stubFetch(() => ({ throw: 'ECONNRESET' }));
  let threw = false;
  let out3;
  try {
    out3 = await resolveZhTitles([show(1, 'English Show', 'tt3')], {
      apiKey: 'K', fetchImpl: f3, delayMs: 0, cache: {},
    });
  } catch {
    threw = true;
  }
  check('网络炸了 → 不抛（构建不能挂）', !threw);
  eq('网络炸了 → 空 Map', out3 ? out3.size : -1, 0);
}

console.log('\n5) resolveZhTitles：没有 IMDb id / 去重 / 多剧共用 IMDb');
{
  const f1 = stubFetch(() => ({ json: tmdbTv('中文剧名', 'English Show') }));
  await resolveZhTitles([show(1, 'No Imdb', null)], {
    apiKey: 'K', fetchImpl: f1, delayMs: 0, cache: {},
  });
  eq('没有 externals.imdb → 不发请求', f1.calls.length, 0);

  const f2 = stubFetch(() => ({ json: tmdbTv('中文剧名', 'English Show') }));
  const out2 = await resolveZhTitles(
    [show(1, 'Same A', 'tt777'), show(2, 'Same B', 'tt777')],
    { apiKey: 'K', fetchImpl: f2, delayMs: 0, cache: {} },
  );
  eq('两个 show 共用同一个 IMDb → 只发一个请求', f2.calls.length, 1);
  eq('两个 show 共用同一个 IMDb → 两个都拿到译文（不能漏一个）', out2.size, 2);
  check('两个 show 共用同一个 IMDb → 译文一致', out2.get(1) && out2.get(2) && out2.get(1).zh === out2.get(2).zh, JSON.stringify([out2.get(1), out2.get(2)]));
}

/* ─────────────────────────── 6) 缓存 ─────────────────────────── */

console.log('\n6) 缓存：同一个剧第二次构建不再请求');
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-zh-cache-'));
  const cacheFile = path.join(tmpDir, 'cache.json');
  try {
    const f1 = stubFetch(() => ({ json: tmdbTv('中文剧名', 'English Show', '中文简介') }));
    const out1 = await resolveZhTitles([show(1, 'English Show', 'tt999')], {
      apiKey: 'K', fetchImpl: f1, delayMs: 0, cacheFile,
    });
    eq('第一次 → 拿到译文', out1.size, 1);
    eq('第一次 → 发了请求', f1.calls.length, 1);
    check('第一次 → 缓存落盘', fs.existsSync(cacheFile), cacheFile);

    const saved = loadCache(cacheFile);
    check('缓存里有这个 IMDb 的条目', !!(saved.tt999 && saved.tt999.zh), JSON.stringify(saved));
    eq('缓存里存的是中文名', saved.tt999 && saved.tt999.zh, '中文剧名');

    /* 第二次：同一个缓存文件 → 不该再发请求 */
    const f2 = stubFetch(() => ({ json: tmdbTv('中文剧名', 'English Show', '中文简介') }));
    const out2 = await resolveZhTitles([show(1, 'English Show', 'tt999')], {
      apiKey: 'K', fetchImpl: f2, delayMs: 0, cacheFile,
    });
    eq('第二次 → 一个请求都不发（缓存命中）', f2.calls.length, 0);
    eq('第二次 → 译文照样拿得到', out2.get(1), { zh: '中文剧名', en: 'English Show', overview: '中文简介' });

    /* 缓存文件是坏的 → 当空缓存，不炸 */
    fs.writeFileSync(cacheFile, '{ 这不是 json', 'utf8');
    eq('缓存文件坏了 → 当空缓存', Object.keys(loadCache(cacheFile)).length, 0);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 删不掉也不影响判定 */ }
  }
}

/* ─────────────────────────── 7) 配置与常量 ─────────────────────────── */

console.log('\n7) 配置与常量');
{
  eq('tmdbApiKey：读 env', tmdbApiKey.call(null), String(process.env.TMDB_API_KEY || '').trim());
  check('tmdbApiKey：TMDB_API_KEY 没有时退回 TMDB_API_READ_TOKEN（两种凭据都收）', (() => {
    const a = process.env.TMDB_API_KEY;
    const b = process.env.TMDB_API_READ_TOKEN;
    if (b === undefined) return true;          // 没设这个变量 → 测不了，跳过
    delete process.env.TMDB_API_KEY;
    const got = tmdbApiKey();
    if (a === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = a;
    return got === b;
  })(), '退回没生效');
  check('TMDB_BASE 默认是 TMDB 官网', String(TMDB_BASE).startsWith('https://api.themoviedb.org'), TMDB_BASE);
  check('TMDB_BASE 没有尾部斜杠', !String(TMDB_BASE).endsWith('/'), TMDB_BASE);
  check('缓存文件默认在 tools/ 下（不是工作区根）', defaultCacheFile().includes('tools'), defaultCacheFile());
  check('缓存文件名是 .tmdb-title-cache.json', String(defaultCacheFile()).endsWith('.tmdb-title-cache.json'), defaultCacheFile());

  /* 护栏必须**不碰真缓存** —— 缓存文件被 TMDB_CACHE_FILE 指到了临时目录 */
  eq('护栏把缓存重定向到临时目录（不碰真缓存）', TMDB_CACHE_FILE, CACHE_FILE);
  check('临时缓存在系统临时目录里（不在仓库里）', CACHE_FILE.startsWith(os.tmpdir()), CACHE_FILE);

  /* saveCache 写不出的时候不能抛（磁盘满 / 权限） */
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-zh-nope-'));
  const blocker = path.join(tmpDir, 'blocker');
  fs.writeFileSync(blocker, '我是个文件', 'utf8');
  eq(
    'saveCache 写失败 → 返回 false，不抛',
    saveCache({ a: 1 }, path.join(blocker, 'sub', 'cache.json')),
    false,
  );
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 删不掉也不影响判定 */ }
}

/* 收尾：汇总 */
try { fs.rmSync(CACHE_DIR, { recursive: true, force: true }); } catch { /* 删不掉也不影响判定 */ }
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
