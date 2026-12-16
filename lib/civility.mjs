// dsh-book / lib/civility.mjs —— 文明存储
// 写入前按等级检查：词条带 level，超过阈值就拦（或打码）。
// 默认阈值 3：一二级放行，三级（脏话）及以上拦。
// 词表可覆盖：~/.dsh/book/civility.json（{ threshold, words: [{ word, level }] }）

import fs from 'node:fs';
import path from 'node:path';
import { resolveBookHome } from './home.mjs';

// 0.9.2：跟本子根目录走同一份解析（项目隔离时也不再读死全局路径）
const BOOK_HOME = resolveBookHome();

export const DEFAULT_THRESHOLD = 3;

// 默认词表：只放最明确的几类。宁可少拦，不误伤记忆的真实。
// 1 级：因为错误导致的问题（放行，示例性质）
// 2 级：反复错误导致的问题（放行，示例性质）
// 3 级：脏话（拦）
// 4 级：色情/极端（拦）
const DEFAULT_WORDS = [
  // 3 级：常见脏话（中英）
  { word: '操你', level: 3 },
  { word: '草你', level: 3 },
  { word: '傻逼', level: 3 },
  { word: '傻B', level: 3 },
  { word: '婊子', level: 3 },
  { word: '妈的', level: 3 },
  { word: '他妈', level: 3 },
  { word: 'TMD', level: 3 },
  { word: 'fuck', level: 3 },
  { word: 'shit', level: 3 },
  // 4 级：色情
  { word: '做爱', level: 4 },
  { word: '色情', level: 4 },
  { word: '裸照', level: 4 },
  { word: 'porn', level: 4 },
];

let cache = null;

function loadConfig() {
  if (cache) return cache;
  let cfg = { threshold: DEFAULT_THRESHOLD, words: DEFAULT_WORDS };
  try {
    const file = path.join(BOOK_HOME, 'civility.json');
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof raw.threshold === 'number') cfg.threshold = raw.threshold;
      if (Array.isArray(raw.words)) cfg.words = raw.words;
    }
  } catch {
    // 配置坏了就用默认，不拖累写入
  }
  cache = cfg;
  return cfg;
}

/** 清掉缓存（改了配置后调用） */
export function resetCivility() {
  cache = null;
}

/**
 * 检查一段文本。
 * @param {string} text
 * @returns {{ blocked: boolean, level: number, hits: {word:string, level:number}[], cleaned: string }}
 */
export function checkText(text) {
  const { threshold, words } = loadConfig();
  const s = String(text ?? '');
  const hits = [];
  let cleaned = s;
  for (const w of words) {
    if (!w || typeof w.word !== 'string' || !w.word) continue;
    if (s.includes(w.word)) {
      hits.push({ word: w.word, level: w.level });
      cleaned = cleaned.split(w.word).join('*'.repeat(w.word.length));
    }
  }
  const maxLevel = hits.reduce((m, h) => Math.max(m, h.level), 0);
  const blocked = maxLevel >= threshold;
  return { blocked, level: maxLevel, hits, cleaned: blocked ? cleaned : s };
}

/** 写入前调这个：超阈值就抛错，否则返回原文本 */
export function guard(text, field = '内容') {
  const r = checkText(text);
  if (r.blocked) {
    const words = r.hits.filter((h) => h.level >= 3).map((h) => h.word).join('、');
    // 0.9.2：报错里用实际阈值，别把配置改过的人误导回 3
    const { threshold } = loadConfig();
    const err = new Error(`${field}没写进去：命中 ${r.level} 级内容（${words}），阈值 ${threshold}`);
    err.code = 'CIVILITY_BLOCKED';
    err.level = r.level;
    err.hits = r.hits;
    throw err;
  }
  return text;
}
