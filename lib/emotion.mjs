// lib/emotion.mjs —— 八维情绪（0.9.0，2026-12-02 升级）
//
// 原四维：喜 / 怒 / 哀 / 惧（主人 2026-10-27 定）
// 新增四维：羞 / 亲 / 挫 / 安 —— 社交场景里用得上的情绪
//
// 规则沿用：
//   1. 每维 0-10，写入时按事件增量累加；
//   2. 某维满了（=10），其他维的增量打五折；
//   3. 怒 / 哀 / 惧 任一满，额外再压「喜」的增量；
//   4. 每维随时间衰减，半衰期不同。
//
// 0.9.0 新增「情绪事件化」：bumpEmotion 带一句原因，mood.json 里留最近 5 条
// {time, delta, reason}，注入时能看见「为什么是这个心情」。
import fs from 'node:fs';
import path from 'node:path';
import { resolveBookHome } from './home.mjs';

/** 八维，顺序固定：喜 / 怒 / 哀 / 惧 / 羞 / 亲 / 挫 / 安 */
export const EMOTIONS = ['喜', '怒', '哀', '惧', '羞', '亲', '挫', '安'];
/** 每维上限 */
export const EMOTION_CAP = 10;
/** 半衰期（天） */
export const HALF_LIFE_DAYS = {
  喜: 90, 怒: 2, 哀: 14, 惧: 7,
  羞: 3,    // 不好意思，一阵就过去
  亲: 60,   // 亲近感，慢变量
  挫: 5,    // 挫败，比火气长一点
  安: 30,   // 安心，慢慢积累
};
/** 满了之后，别的维增量打几折 */
const SUPPRESS = 0.5;
/** 这一层「算入心境」的最小可见值 */
const VISIBLE = 0.5;
/** 事件最多留几条 */
const EVENT_KEEP = 5;

const BOOK_HOME = resolveBookHome();
const MOOD_FILE = () => path.join(BOOK_HOME, 'mood.json');
// 0.8.4：压制日志。情绪被「已满维打五折」这类规则压过时，留一行给自检看——不注入。
const SUPPRESS_LOG = () => path.join(BOOK_HOME, 'suppress-log.json');

const zero = () => {
  const o = {};
  for (const k of EMOTIONS) o[k] = 0;
  return o;
};

const round2 = (n) => Number(Number(n).toFixed(2));

/** 从任意形状里取出一组合法情绪（缺的补 0，超界夹到 0-10） */
export function normalizeEmotion(raw) {
  const out = zero();
  if (!raw || typeof raw !== 'object') return out;
  for (const k of EMOTIONS) {
    const n = Number(raw[k]);
    out[k] = Number.isFinite(n) && n > 0 ? Math.min(EMOTION_CAP, n) : 0;
  }
  return out;
}

/** 向量长度（0-20+）：情绪强度 */
export function emotionMagnitude(e) {
  return Math.sqrt(EMOTIONS.reduce((s, k) => s + (Number(e?.[k]) || 0) ** 2, 0));
}

/** 负面维度：教训/挫败类记录前，要看它们是不是已经高到「该停手」 */
export const NEGATIVE = ['怒', '哀', '惧', '挫'];

/**
 * 负面维度是否已经高过一半。
 * 0.9.3（主人 2026-12-04 定）：教训/挫败类记录时，若负面已高过一半，
 * 心境「不加也不减」——条目照写，但不再把负面往上推。
 */
export function negativeHigh(mood, threshold = EMOTION_CAP / 2) {
  const e = mood?.emotion ?? zero();
  return NEGATIVE.some((k) => (Number(e[k]) || 0) > threshold);
}

/** 把情绪写成一行 frontmatter：`喜0 怒0 哀4 惧2 羞0 亲0 挫0 安0` */
export function formatEmotion(e) {
  return EMOTIONS.map((k) => `${k}${Math.round(Number(e?.[k]) || 0)}`).join(' ');
}

/** 解析 `喜0 怒0 哀4 惧2` 这种（只认出现的维度，缺的补 0） */
export function parseEmotion(text) {
  const out = zero();
  if (!text) return out;
  const s = String(text);
  for (const k of EMOTIONS) {
    const m = s.match(new RegExp(`${k}\\s*[:：=]?\\s*(\\d+(?:\\.\\d+)?)`));
    if (m) out[k] = Math.min(EMOTION_CAP, Number(m[1]));
  }
  return out;
}

/** 读心境文件；坏了就当作一片平静 */
export function readMood() {
  try {
    const j = JSON.parse(fs.readFileSync(MOOD_FILE(), 'utf8'));
    const e = normalizeEmotion(j.emotion);
    const events = Array.isArray(j.events) ? j.events.slice(-EVENT_KEEP) : [];
    return {
      emotion: e,
      events,
      updated: typeof j.updated === 'string' ? j.updated : new Date().toISOString(),
    };
  } catch {
    return { emotion: zero(), events: [], updated: new Date().toISOString() };
  }
}

/** 单维衰减：v * 0.5^(天数 / 半衰期) */
function decayOne(v, days, halfLife) {
  if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(days) || days <= 0) return v > 0 ? v : 0;
  return v * Math.pow(0.5, days / halfLife);
}

/** 按「距上次更新过了多久」把心境衰减到当下 */
export function decayMood(mood, now = new Date()) {
  const last = Date.parse(mood?.updated ?? '');
  const days = Number.isFinite(last) ? Math.max(0, (now.getTime() - last) / 86400000) : 0;
  const out = zero();
  for (const k of EMOTIONS) out[k] = round2(decayOne(mood?.emotion?.[k] ?? 0, days, HALF_LIFE_DAYS[k]));
  return { emotion: out, events: Array.isArray(mood?.events) ? mood.events : [], updated: now.toISOString(), days };
}

/**
 * 给心境加一次情绪，带一句原因。
 * @param {{[k:string]:number}} delta 想加的量（>0 才生效）
 * @param {string} [reason] 为什么会有这个情绪（一句话，≤60 字）
 * @param {Date} [now]
 * @returns {{before:object, inc:object, after:object, suppressed:boolean}}
 */
export function bumpEmotion(delta, reason = '', now = new Date()) {
  const cur = decayMood(readMood(), now);
  const before = { ...cur.emotion };
  const full = (k) => before[k] >= EMOTION_CAP - 1e-6;

  const inc = zero();
  let suppressed = false;
  let any = false;
  for (const k of EMOTIONS) {
    const d = Number(delta?.[k]) || 0;
    if (!(d > 0)) continue;
    any = true;
    let factor = 1;
    if (EMOTIONS.some((o) => o !== k && full(o))) {
      factor *= SUPPRESS;
      suppressed = true;
    }
    if (k === '喜' && ['怒', '哀', '惧'].some(full)) {
      factor *= SUPPRESS;
      suppressed = true;
    }
    inc[k] = round2(d * factor);
  }

  const after = zero();
  for (const k of EMOTIONS) after[k] = round2(Math.min(EMOTION_CAP, before[k] + inc[k]));

  const payload = { emotion: after, updated: now.toISOString(), events: cur.events };
  if (any) {
    const text = String(reason || '').trim().slice(0, 60);
    payload.events = [...cur.events, { time: now.toISOString(), delta: inc, reason: text }].slice(-EVENT_KEEP);
  }

  try {
    fs.mkdirSync(path.dirname(MOOD_FILE()), { recursive: true });
    fs.writeFileSync(MOOD_FILE(), JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    /* 写不进去就算了，情绪不该挡住干活 */
  }
  // 0.8.4：被压制过就留一行（只存文件，不注入）。用来查「防自循环」有没有吞掉真信号。
  if (suppressed) {
    try {
      let list = [];
      try {
        const raw = JSON.parse(fs.readFileSync(SUPPRESS_LOG(), 'utf8'));
        if (Array.isArray(raw)) list = raw;
      } catch {
        /* 没有或坏了就从空开始 */
      }
      list.push({
        time: now.toISOString(),
        reason: String(reason || '').trim().slice(0, 60),
        before,
        inc,
        after,
      });
      fs.mkdirSync(path.dirname(SUPPRESS_LOG()), { recursive: true });
      fs.writeFileSync(SUPPRESS_LOG(), JSON.stringify(list.slice(-50), null, 2), 'utf8');
    } catch {
      /* 日志写不进去不该让情绪失败 */
    }
  }
  return { before, inc, after, suppressed };
}

/** 读压制日志（最近的在后）。自检用，不注入。 */
export function readSuppressLog({ limit = 50 } = {}) {
  try {
    const list = JSON.parse(fs.readFileSync(SUPPRESS_LOG(), 'utf8'));
    return Array.isArray(list) ? list.slice(-limit) : [];
  } catch {
    return [];
  }
}

/** 把心境说成一句话（注进上下文用）；很轻就不说话 */
export function describeMood(mood) {
  const e = mood?.emotion ?? zero();
  const shown = EMOTIONS.filter((k) => (e[k] ?? 0) >= VISIBLE).map((k) => `${k} ${e[k].toFixed(1)}`);
  if (!shown.length) return '';
  // 0.9.3（主人 2026-12-04 定）：主调并列时，按最近一条情绪事件里「谁加得更多」决定。
  const ev = Array.isArray(mood?.events) ? mood.events[mood.events.length - 1] : null;
  const lastDelta = ev?.delta || {};
  let top = '喜';
  for (const k of EMOTIONS) {
    const cur = Number(e[k]) || 0;
    const best = Number(e[top]) || 0;
    if (cur > best + 1e-9) {
      top = k;
    } else if (Math.abs(cur - best) <= 1e-9) {
      const dk = Number(lastDelta[k]) || 0;
      const db = Number(lastDelta[top]) || 0;
      if (dk > db + 1e-9) top = k;
    }
  }
  const reason = recentReasons(mood);
  return `[${shown.join(' / ')}] 主调：${top}${reason ? '\n  最近：' + reason : ''}`;
}

/** 取最近两三条情绪事件的原因，拼成一行 */
export function recentReasons(mood, n = 2) {
  const list = Array.isArray(mood?.events) ? mood.events.slice(-n) : [];
  return list
    .filter((x) => x && x.reason)
    .map((x) => {
      const d = String(x.time || '').slice(5, 10);
      return d ? `${x.reason}（${d}）` : x.reason;
    })
    .join('；');
}
