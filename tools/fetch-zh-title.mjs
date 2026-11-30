#!/usr/bin/env node
/**
 * TVmaze 剧名 → **中文剧名 + 中文简介**（走 TMDB，需要免费 API key）。
 *
 * ── 为什么是 TMDB（2026-11-30 逐个实测过）──────────────────────────
 *   · TVmaze 的 show 对象带 `externals.imdb`（IMDb id）→ TMDB 能用
 *     `/3/find/{imdbId}?external_source=imdb_id` **精确**定位同一部剧，
 *     不会像关键词搜索那样张冠李戴；
 *   · 再带 `language=zh-CN` 就能拿到 TMDB 的**官方中文译名**与**中文简介**。
 *
 *   别家免 key 的源实测都不行（所以没走）：
 *   · 豆瓣 subject_suggest：12 个剧名只中 2 个（很多新剧豆瓣还没收录，
 *     而且它是模糊匹配，"Trinity" 会配到宗教条目）；
 *   · 维基 langlinks：5 个"命中"里 3 个是错配（Trinity → 三位一體、
 *     Il Capo Perfetto → Netflix原創節目列表、The Boy Who Stole Billions
 *     → 山姆·班克曼-弗里德）—— **搜不准比没有更糟**；
 *   · TMDB 免 key：直接 401。
 *
 * ── 没有 key 怎么办 ────────────────────────────────────────────────
 *   **整条通道跳过**：保留原英文名，构建照常成功，什么都不报错。
 *   key 从环境变量读：`TMDB_API_KEY`（推荐放 `.env.local`，已 gitignore）。
 *
 * ── 缓存 ────────────────────────────────────────────────────────────
 *   `tools/.tmdb-title-cache.json`（imdb id → {zh, en, overview, at}）。
 *   同一个剧第二次构建**不再请求** —— 省额度，也抗网络抖动。
 *   缓存是「剧名翻译」，几乎不变 → 不过期。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TMDB_BASE = String(process.env.TMDB_BASE || 'https://api.themoviedb.org').replace(/\/+$/, '');

/**
 * 默认缓存文件 = **tools/.tmdb-title-cache.json**。
 *
 * 做成纯函数而不是直接写常量：护栏要把缓存重定向到临时目录
 * （`TMDB_CACHE_FILE`），这时常量已经不是默认路径了 ——
 * 「默认路径对不对」这条判据就没法验。拆成纯函数才能两边都验。
 */
export function defaultCacheFile() {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), '.tmdb-title-cache.json');
}

/* 缓存文件默认在 tools/ 下；护栏用 TMDB_CACHE_FILE 指到临时目录，
   免得测试的假数据污染真缓存。 */
export const TMDB_CACHE_FILE = process.env.TMDB_CACHE_FILE
  ? path.resolve(process.env.TMDB_CACHE_FILE)
  : defaultCacheFile();

/**
 * TMDB 的凭据：优先 `TMDB_API_KEY`，没有就用 `TMDB_API_READ_TOKEN`。
 *
 * ⚠️ **TMDB 有两种凭据，鉴权方式不一样，不能混用**（2026-11-30 实测）：
 *   · **v3 的 API Key**（32 位十六进制）→ 必须放 `?api_key=...`
 *     —— 把 v4 token 塞进 api_key 会 **401 Invalid API key**；
 *   · **v4 的 Read Access Token**（JWT，形如 `xxx.yyy.zzz`）→ 必须放
 *     `Authorization: Bearer ...`；放 `?api_key=` 同样 401。
 *   两种都收进来，用**形状**自动认（见 isV4Token）——省得每次都要记该填哪个。
 */
export function tmdbApiKey() {
  return String(process.env.TMDB_API_KEY || process.env.TMDB_API_READ_TOKEN || '').trim();
}

/** 是不是 v4 的 Read Access Token（JWT：三段 base64url）？ */
export function isV4Token(key) {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(String(key == null ? '' : key).trim());
}

/* ── 缓存 ──────────────────────────────────────────────────────────── */

export function loadCache(file = TMDB_CACHE_FILE) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

export function saveCache(cache, file = TMDB_CACHE_FILE) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache, null, 0), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/* ── 解析（纯函数，好测）───────────────────────────────────────────── */

/**
 * 从 TMDB `/3/find` 的响应里取中文剧名与中文简介。
 *
 * ⚠️ **怎么判断「真的有中文译名」**：TMDB 在该剧没有 zh-CN 译名时会把
 *   `name` 回落成原名 → 那时 `name === original_name` → 不算中文译名。
 *   （靠这条判断，不用额外再拉一次 /translations —— 那个响应又大又慢。）
 *
 * @returns {{zh: string, en: string, overview: string}|null}
 */
export function parseTmdbFind(json) {
  if (!json || typeof json !== 'object') return null;
  const tv = Array.isArray(json.tv_results) ? json.tv_results[0] : null;
  if (!tv || typeof tv !== 'object') return null;
  const zh = String(tv.name || '').trim();
  const en = String(tv.original_name || '').trim();
  if (!zh) return null;
  /* name === original_name → 没有中文译名（TMDB 回落成了原名）→ 不算命中 */
  if (!en || zh === en) return null;
  const overview = String(tv.overview || '').trim();
  return { zh, en, overview };
}

/* ── 取映射 ────────────────────────────────────────────────────────── */

/**
 * 给一批 TVmaze show 找中文剧名。
 *
 * @param {Array<{id:any, name:string, externals?:{imdb?:string|null}}>} shows
 * @param {{apiKey?:string, cache?:object, cacheFile?:string, fetchImpl?:Function, base?:string, delayMs?:number}} opts
 * @returns {Promise<Map<number, {zh:string, en:string, overview:string}>>}
 *   key = TVmaze 的 show.id；查不到的不在 Map 里（调用方据此保留原名）
 */
export async function resolveZhTitles(shows, opts = {}) {
  const out = new Map();
  const apiKey = String(opts.apiKey ?? tmdbApiKey()).trim();
  if (!apiKey) return out;                       // 没 key → 整条通道跳过
  const cache = opts.cache || loadCache(opts.cacheFile);
  const base = String(opts.base || TMDB_BASE).replace(/\/+$/, '');
  const doFetch = opts.fetchImpl || fetch;
  /* 请求间隔（默认 120ms，别把 TMDB 打到限流）；护栏里传 0 提速 */
  const delayMs = Number(opts.delayMs ?? 120) || 0;

  /* ① 先看缓存 —— 同一个剧第二次构建不再请求
   *
   * ⚠️ 按 **IMDb id** 去重（不是按 show.id）—— 两个不同的 TVmaze 剧可能共用
   *    同一个 IMDb id（翻拍 / 季间改名）。去重后要把译文**回填给所有**
   *    持有这个 IMDb id 的 show，否则其中一部会漏掉中文名。
   */
  const pending = [];                             // [{imdb, showIds:[...]}]
  const byImdb = new Map();                       // imdb → 待查条目下标
  for (const s of shows || []) {
    if (!s || s.id == null) continue;
    const imdb = s.externals && s.externals.imdb ? String(s.externals.imdb).trim() : '';
    if (!imdb) continue;                          // 没有 IMDb id → TMDB 定位不了
    const hit = cache[imdb];
    if (hit && hit.zh) {
      out.set(s.id, { zh: hit.zh, en: hit.en || '', overview: hit.overview || '' });
      continue;
    }
    const at = byImdb.get(imdb);
    if (at !== undefined) {
      pending[at].showIds.push(s.id);
      continue;
    }
    byImdb.set(imdb, pending.length);
    pending.push({ imdb, showIds: [s.id] });
  }
  if (!pending.length) return out;

  /* ② 没缓存的 → 现查（串行 + 间隔，别把 TMDB 打到限流） */
  const changed = [];
  /* 凭据分两种，鉴权方式不同（见 tmdbApiKey 的注释）——
     v3 的 key 走 ?api_key=，v4 的 token 走 Authorization: Bearer。 */
  const v4 = isV4Token(apiKey);
  for (const p of pending) {
    try {
      const url = v4
        ? `${base}/3/find/${encodeURIComponent(p.imdb)}` +
          `?external_source=imdb_id&language=zh-CN`
        : `${base}/3/find/${encodeURIComponent(p.imdb)}` +
          `?external_source=imdb_id&language=zh-CN&api_key=${encodeURIComponent(apiKey)}`;
      const headers = {
        Accept: 'application/json',
        'User-Agent': 'daily-image-site/1.0 (build-time fetcher)',
      };
      if (v4) headers.Authorization = `Bearer ${apiKey}`;
      const r = await doFetch(url, {
        headers,
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) continue;
      const j = await r.json();
      const hit = parseTmdbFind(j);
      if (hit) {
        /* 同一个 IMDb id 可能对应好几个 show → 全部回填 */
        for (const showId of p.showIds) out.set(showId, hit);
        cache[p.imdb] = { ...hit, at: new Date().toISOString() };
        changed.push(p.imdb);
      }
    } catch {
      /* 查不到就查不到 —— 保留原名，不影响构建 */
    }
    if (delayMs) await new Promise((res) => setTimeout(res, delayMs));
  }
  if (changed.length) saveCache(cache, opts.cacheFile);
  return out;
}
