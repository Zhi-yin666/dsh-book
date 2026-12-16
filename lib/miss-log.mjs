// lib/miss-log.mjs —— 漏用 / 用错日志（0.8.5）
//
// 定义按主人 2026-12-06 的说法：
//   · 漏用 = 必须用到的工具没用到（mustDo 名单里的工具，这轮有写入却没调）；
//   · 用错 = 从主人的话里抓（"没用对""忘了用"这类说法）。
//
// 每条带「场景指纹」：本轮调用过的工具名（最多 8 个）。用来观察漏用是不是集中在某类任务，
// 还是纯随机——不做结论，只留证据。
import fs from 'node:fs';
import path from 'node:path';
import { resolveBookHome } from './home.mjs';

const HOME = resolveBookHome();
const FILE = () => path.join(HOME, 'miss-log.json');
const KEEP = 100;

/** 记一条漏用/用错。写不进去返回 false，不抛错。 */
export function addMiss({ kind = 'miss', tool = '', scenario = [], detail = '' } = {}) {
  try {
    let list = [];
    try {
      const raw = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
      if (Array.isArray(raw)) list = raw;
    } catch {
      /* 没有或坏了就从空开始 */
    }
    list.push({
      time: new Date().toISOString(),
      kind: String(kind),
      tool: String(tool || ''),
      scenario: Array.isArray(scenario) ? scenario.slice(0, 8) : [],
      detail: String(detail || '').slice(0, 200),
    });
    fs.mkdirSync(path.dirname(FILE()), { recursive: true });
    fs.writeFileSync(FILE(), JSON.stringify(list.slice(-KEEP), null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 读日志（最近的在后）。自检用，不注入。 */
export function readMissLog({ limit = 50 } = {}) {
  try {
    const list = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return Array.isArray(list) ? list.slice(-limit) : [];
  } catch {
    return [];
  }
}

/** 用错的关键词（从主人的话里抓）。宁可多记一条，也不漏掉一句「你有没用对」。 */
export const MISUSE_WORDS = ['没用对', '用错了', '用错', '怎么没用', '漏了', '忘了用', '没用上', '没用那个', '搞错了', '弄错了'];

/** 在一段用户消息里找用错的线索，返回命中的那个词或空串。 */
export function findMisuse(text) {
  const s = String(text || '');
  for (const w of MISUSE_WORDS) if (s.includes(w)) return w;
  return '';
}
