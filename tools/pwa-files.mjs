#!/usr/bin/env node
/**
 * PWA 的两个站点级文件（manifest + service worker）拷进产物根层。
 *
 * 为什么单独一个模块：
 *   · build.mjs 是脚本（import 进来会执行整个构建）→ 护栏没法直接调它；
 *   · 「产物里到底有没有这两个文件」必须**真跑一次**才算数 ——
 *     光在 build.mjs 里检查字符串「有没有那两行」会假绿（拷错目录照样绿）。
 *   → 把拷贝抽成一个纯函数模块：build.mjs 调它，护栏也调它（对着临时目录跑）。
 *
 * ⚠️ 必须落在 published 的**根层**：published/<日期>/ 每次构建会被整目录删掉
 *    （build.mjs 里 fs.rm(publishedDir, {recursive:true})），放日期目录里等于每次都丢。
 */
import fs from 'node:fs/promises';   // ⚠️ 必须是 fs/promises：node:fs 的 copyFile 要 callback，不返回 Promise
import path from 'node:path';

/** 源文件 → 产物根层的文件名。一一对应，别写成通配。 */
export const PWA_FILES = [
  { from: path.join('site', 'pwa', 'manifest.json'), to: 'manifest.json' },
  { from: path.join('site', 'pwa', 'sw.js'), to: 'sw.js' },
];

/** 日期形态的目录名（YYYY-MM-DD）。 */
const DATE_DIR = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 把 PWA 文件拷到产物根层。
 *
 * ⚠️ **目标必须就是发布根** —— 拷到子目录等于没拷：
 *    published/<日期>/ 每次构建会被整目录删掉（build.mjs 里 fs.rm(publishedDir,{recursive:true})），
 *    文件活不过下一次构建 → 浏览器 404 → **PWA 静默失效、根本装不上**，线上零报错。
 *    所以这里**直接拒绝**：错配要响，不要安静地写进一个会被删掉的目录。
 *
 * ⚠️ **怎么判「拷错目录了」**：
 *   ① ctx 给了发布根 → 目标必须**就是**它（不是它的子目录、不是别的目录）。
 *      这一条最准：调用方说「发布根是 X」，目标却不是 X → 立刻拒。
 *   ② ctx 给了日期 → 目标不能落在 `<发布根>/<日期>` 这棵子树里
 *      （每次构建都会被 fs.rm 整目录删掉）。
 *   ③ 没给 ctx（兜底）→ 只能看目标**自己**的名字是不是 YYYY-MM-DD。
 *      ⚠️ 兜底**故意不做**「父目录是日期」这一层 —— 那会误伤合法的 `--out`
 *         （比如 `--out D:\work\2026-11-28\out`：它的父目录恰好叫日期，但那个目录
 *         不是会被删掉的那棵）。要精确保护就**把 ctx 传进来**。
 *
 * @param {string} root 工程根（含 site/ 的那个目录）
 * @param {string} target 拷贝目标（应该是发布根本身）
 * @param {{publishedRoot?: string, date?: string}} [ctx] 真实发布根 + 本次日期（精确判据）
 * @returns {Promise<string[]>} 实际写出的文件名
 */
export async function copyPwaFiles(root, target, ctx = {}) {
  const t = path.resolve(target);
  const pub = ctx.publishedRoot ? path.resolve(ctx.publishedRoot) : t;
  const dangers = [];

  if (ctx.publishedRoot && t !== pub) {
    dangers.push('目标不是发布根本身（发布根是 ' + pub + '，目标是 ' + t + '）');
  }
  if (ctx.date) {
    const danger = path.resolve(path.join(pub, ctx.date));
    if (t === danger || t.startsWith(danger + path.sep)) {
      dangers.push('目标落在日期目录 ' + ctx.date + ' 或它的子目录里');
    }
  } else if (DATE_DIR.test(path.basename(t))) {
    dangers.push('目标本身是日期目录');
  }

  if (dangers.length) {
    throw new Error(
      `copyPwaFiles: 目标不能是日期目录或其子目录（${dangers.join('；')}）`
      + `—— 每次构建会被 fs.rm 整目录删掉 → PWA 静默失效、根本装不上：${target}`,
    );
  }
  const written = [];
  for (const f of PWA_FILES) {
    await fs.copyFile(path.join(root, f.from), path.join(t, f.to));
    written.push(f.to);
  }
  return written;
}
