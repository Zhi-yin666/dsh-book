// lib/relation.mjs —— 关系值（0.9.0，2026-12-02）
//
// 和情绪分开：情绪是「此刻的心情」，关系是「和主人之间的累积」。
// 由模型自己评估——基于「自己这轮说了什么」，不统计用户行为。
// 范围 0-100，默认 50；每次变化记一句原因，最多留 5 条。
import fs from 'node:fs';
import path from 'node:path';
import { resolveBookHome } from './home.mjs';

const BOOK_HOME = resolveBookHome();
const RELATION_FILE = () => path.join(BOOK_HOME, 'relation.json');

const DEFAULT_VALUE = 50;
const KEEP = 5;

const clamp = (n) => Math.max(0, Math.min(100, Number(n) || 0));
const round1 = (n) => Number(Number(n).toFixed(1));

export function readRelation() {
  try {
    const j = JSON.parse(fs.readFileSync(RELATION_FILE(), 'utf8'));
    return {
      value: Number.isFinite(Number(j.value)) ? clamp(j.value) : DEFAULT_VALUE,
      events: Array.isArray(j.events) ? j.events.slice(-KEEP) : [],
      updated: typeof j.updated === 'string' ? j.updated : new Date().toISOString(),
    };
  } catch {
    return { value: DEFAULT_VALUE, events: [], updated: new Date().toISOString() };
  }
}

/**
 * 调整关系值。
 * @param {number} delta 变化量（可正可负，建议 -3..3）
 * @param {string} [reason] 为什么（一句话，≤60 字）
 * @param {Date} [now]
 */
export function bumpRelation(delta, reason = '', now = new Date()) {
  const cur = readRelation();
  const d = Number(delta) || 0;
  const after = clamp(cur.value + d);
  const events = d === 0
    ? cur.events
    : [...cur.events, { time: now.toISOString(), delta: round1(d), reason: String(reason || '').trim().slice(0, 60) }].slice(-KEEP);
  const payload = { value: after, updated: now.toISOString(), events };
  try {
    fs.mkdirSync(path.dirname(RELATION_FILE()), { recursive: true });
    fs.writeFileSync(RELATION_FILE(), JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    /* 写不进去不影响干活 */
  }
  return { before: cur.value, after, delta: d };
}

/** 说成一句话（注进上下文用） */
export function describeRelation(rel = readRelation()) {
  const last = Array.isArray(rel.events) && rel.events.length ? rel.events[rel.events.length - 1] : null;
  const tail = last?.reason ? ` 最近：${last.reason}` : '';
  return `亲近度 ${rel.value.toFixed(0)}${tail}`;
}
