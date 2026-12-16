// dsh-book / lib/store.mjs —— 三本书的读写
// 数据全在 ~/.dsh/book/，删目录 = 卸载干净
// 配置走 ~/.dsh/book/config.json（不再依赖 DSH 设置页 —— host 插件没有伴生前端包就不会有 UI）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatEmotion,
  parseEmotion,
  normalizeEmotion,
  emotionMagnitude,
  bumpEmotion,
  readMood,
  negativeHigh,
} from './emotion.mjs';
import { rankDocuments } from './search.mjs';
import { guard } from './civility.mjs';
// 0.7.7：本子根目录的解析抽到 home.mjs，emotion.mjs 也用同一份（以前 mood.json 不跟随项目隔离）
import { resolveBookHome, globalBookHome } from './home.mjs';

const HOME = resolveBookHome();

/** 默认配置。改这些不用动代码：编辑 ~/.dsh/book/config.json */
export const DEFAULT_CONFIG = {
  cardPath: '',        // 笔记本文件（空 = ~/.dsh/book/card/card.md）
  cardLimit: 600,      // 笔记本每轮注入字数
  workDays: 3,         // 工作本"热"的天数，过期只冷存
  workInjectLimit: 800, // 工作本注入字数上限（0.9.4：摘要去掉了体感，800 字能装下三天的标题）
  // ── 0.2.0：压缩后重注入 + 提醒（都只补信息，绝不阻断）──
  enableReinject: true,  // 会话被压缩后，下一轮补一次进度快照
  reinjectLimit: 800,    // 快照字数上限
  enableRemind: true,    // 轮末提醒「该落笔了」
  remindSteps: 15,       // 连续多少步没落笔才提醒
  remindCooldownMin: 30, // 同一会话两次提醒的最小间隔（分钟）
  // ── 0.7.3：工具组生命周期 ──
  groupTtlTurns: 3,      // 展开的组超过这么多轮没再用就自动收回；0 = 永不收回
  // ── 0.8.0：必做组（不 deny，只记「算不算完成」）──
  mustDo: ['book_handoff_write'], // 必做工具名（必须都在 core 组里，否则启动时剔除并 warn）
  enableMustDo: true,             // false = 不检查必做组
  mustDoCooldownMin: 30,          // 同一会话两次「必做未完成」提醒的最小间隔（分钟）
  // ── 0.8.3：注入段开关（全开是默认；关掉能省每轮固定 token）──
  injectMood: true,      // 心境
  injectWant: true,      // 想要但还没有
  injectTaste: true,     // 爱恶录
  injectPending: true,   // 欠着的（悬着 + 没满足的欲）
  injectGroups: true,    // 工具组收起提示
  injectLessons: true,   // 教训清单
  // ── 0.8.3：人味注入层（学自 dsh-fish-tone；只影响说话方式，不碰干活）──
  injectTone: true,      // 每轮挂一节「人味」
  toneLevel: 'light',    // off | light | normal
  // ── 0.9.7：按当前用户消息自动回忆（0.9.7 新增；纯本地检索，不调模型）──
  enableRecall: true,      // 关掉就不在 pre-step 自动回忆旧记录
  recallLimitChars: 360,   // 自动回忆注入的字数上限
  recallMinScore: 2,       // BM25 分数门槛（低于它不注入）
};

export function readConfig() {
  const f = path.join(HOME, 'config.json');
  try {
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    return { ...DEFAULT_CONFIG, ...raw };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

/** 原子写：先写临时文件再改名，避免半截文件 */
function writeAtomic(file, text) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function clock(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function daysAgoKey(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return todayKey(d);
}

/** 每本一个字文件夹 + 64MB 软上限（可配置） */
export const BOOKS = {
  card: { dir: 'card', label: '笔记本', quotaMB: 64 },
  work: { dir: 'work', label: '工作本', quotaMB: 64 },
  diary: { dir: 'diary', label: '日记本', quotaMB: 64 },
};

export function bookRoot() {
  return HOME;
}

export function bookDir(kind) {
  const b = BOOKS[kind];
  if (!b) throw new Error(`未知的本子：${kind}`);
  const p = path.join(HOME, b.dir);
  ensureDir(p);
  return p;
}

/* ================= 笔记本（人格，扁平） ================= */

const CARD_SECTIONS = ['我选的', '你要的'];
const CARD_HEADER = `# 笔记本 · 人格

> 每轮注入，上限 600 字。超了必须删，不是继续加。
> 「我选的」= 鲸娘自己认的原则；「你要的」= 主人希望的样子。
> 两边冲突时不自动合并，摆着。

## 我选的

## 你要的
`;

export function resolveCardFile(opts = {}) {
  const cfg = readConfig();
  const raw = String(opts.file ?? cfg.cardPath ?? '').trim();
  if (!raw) return path.join(bookDir('card'), 'card.md');
  let p = raw;
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) {
    p = path.join(os.homedir(), p.slice(1));
  }
  if (!path.isAbsolute(p)) p = path.join(HOME, p);
  return p;
}

function limitOf(opts = {}) {
  const cfg = readConfig();
  const n = Number(opts.limit ?? cfg.cardLimit);
  return Number.isFinite(n) && n >= 60 && n <= 20000 ? Math.round(n) : DEFAULT_CONFIG.cardLimit;
}

export function readCard(opts = {}) {
  const f = resolveCardFile(opts);
  if (!fs.existsSync(f)) writeAtomic(f, CARD_HEADER);
  return readIfExists(f);
}

function parseCard(text) {
  const out = {};
  for (const s of CARD_SECTIONS) out[s] = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m && CARD_SECTIONS.includes(m[1])) {
      cur = m[1];
      continue;
    }
    if (cur && line.trim()) out[cur].push(line.trim());
  }
  return out;
}

function renderCard(sections) {
  const parts = [
    '# 笔记本 · 人格',
    '',
    '> 每轮注入，上限 600 字。超了必须删，不是继续加。',
    '> 「我选的」= 鲸娘自己认的原则；「你要的」= 主人希望的样子。',
    '> 两边冲突时不自动合并，摆着。',
    '',
  ];
  for (const s of CARD_SECTIONS) {
    parts.push(`## ${s}`, '');
    for (const line of sections[s]) parts.push(line);
    parts.push('');
  }
  return parts.join('\n');
}

function digestOf(text) {
  return text.replace(/^#.*$/gm, '').replace(/^>.*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

export function cardDigest(opts = {}) {
  const limit = limitOf(opts);
  const text = digestOf(readCard(opts));
  const chars = [...text];
  if (chars.length <= limit) return text;
  return chars.slice(0, Math.max(1, limit - 12)).join('') + '\n（本子满了，该精简了）';
}

export function cardAdd(section, line, opts = {}) {
  const sec = CARD_SECTIONS.includes(section) ? section : '我选的';
  const text = readCard(opts);
  const secs = parseCard(text);
  const clean = String(line || '').trim();
  if (!clean) throw new Error('内容不能为空');
  if (secs[sec].some((x) => x.replace(/^[-*]\s*/, '') === clean)) {
    return { ok: true, duplicate: true, section: sec };
  }
  secs[sec].push(`- ${clean}`);
  const next = renderCard(secs);
  writeAtomic(resolveCardFile(opts), next);
  const size = [...digestOf(next)].length;
  return { ok: true, duplicate: false, section: sec, chars: size, limit: limitOf(opts), over: size > limitOf(opts) };
}

export function cardRemove(section, match, opts = {}) {
  const sec = CARD_SECTIONS.includes(section) ? section : '我选的';
  const text = readCard(opts);
  const secs = parseCard(text);
  const key = String(match || '').trim();
  if (!key) throw new Error('要删什么？给个关键词');
  const before = secs[sec].length;
  secs[sec] = secs[sec].filter((x) => !x.toLowerCase().includes(key.toLowerCase()));
  const removed = before - secs[sec].length;
  if (removed > 0) writeAtomic(resolveCardFile(opts), renderCard(secs));
  return { ok: true, removed, section: sec };
}

/** 整份替换（编辑页保存用）：mine / yours 可以是纯文本行数组，也可以是整段文本 */
export function cardReplace({ mine, yours } = {}, opts = {}) {
  const secs = { 我选的: [], 你要的: [] };
  const toLines = (v) => (Array.isArray(v) ? v : String(v || '').split(/\r?\n/));
  for (const raw of toLines(mine)) {
    const s = String(raw).replace(/^[-*]\s*/, '').trim();
    if (s) secs['我选的'].push(`- ${s}`);
  }
  for (const raw of toLines(yours)) {
    const s = String(raw).replace(/^[-*]\s*/, '').trim();
    if (s) secs['你要的'].push(`- ${s}`);
  }
  const next = renderCard(secs);
  writeAtomic(resolveCardFile(opts), next);
  const size = [...digestOf(next)].length;
  return { ok: true, chars: size, limit: limitOf(opts), over: size > limitOf(opts) };
}

export function cardList(opts = {}) {
  const secs = parseCard(readCard(opts));
  const digest = cardDigest(opts);
  return { sections: secs, chars: [...digest].length, limit: limitOf(opts), file: resolveCardFile(opts) };
}

/* ================= 工作本（任务，可搜索，三天冷存） ================= */

/** 一条工作记录的格式：
 *  ## 14:30 · 标题
 *  - 做了什么
 *  - 结论 / 坑
 *  - tags: a, b
 */
export function workAdd({ title, detail, tags, feel, emotion }) {
  const t = String(title || '').trim();
  if (!t) throw new Error('标题不能为空');
  guard(t, '标题');
  guard(detail, '详情');
  const day = todayKey();
  const file = path.join(bookDir('work'), `${day}.md`);
  const lines = [`## ${clock()} · ${t}`];
  for (const d of String(detail || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    lines.push(`- ${d}`);
  }
  // 0.3.0：工作本也带四维情绪（同一件事，可以又有产出又踩坑）
  const emo = normalizeEmotion(emotion);
  const mag = emotionMagnitude(emo);
  if (mag > 0) lines.push(`- 情绪: ${formatEmotion(emo)}`);
  // 0.2.1 顶叶那半：这件事「做起来什么感觉」。一句话，别写成情绪形容词堆。
  const f = String(feel || '').trim();
  if (f) lines.push(`- 体感: ${f}`);
  const tg = Array.isArray(tags) ? tags.filter(Boolean).join(', ') : String(tags || '').trim();
  if (tg) lines.push(`- tags: ${tg}`);
  lines.push('');
  const body = lines.join('\n') + '\n';
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, body, 'utf8');
  if (mag > 0) {
    try { bumpEmotion(emo, title); } catch { /* 落情绪失败不该让工作本写不进去 */ }
  }
  return { ok: true, file, day, bytes: Buffer.byteLength(body, 'utf8') };
}

export function workFiles() {
  try {
    return fs
      .readdirSync(bookDir('work'))
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort();
  } catch {
    return [];
  }
}

/** 把某天的文件拆成条目 */
function parseWorkFile(text) {
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^##\s+(\d{1,2}:\d{2})\s*·\s*(.+?)\s*$/);
    if (m) {
      if (cur) out.push(cur);
      cur = { time: m[1], title: m[2], lines: [] };
      continue;
    }
    if (cur && line.trim().startsWith('-')) {
      const item = line.trim().replace(/^-\s*/, '');
      const f = item.match(/^体感[:：]\s*(.+)$/);
      if (f) cur.feel = f[1].trim();
      else cur.lines.push(item);
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** 最近 N 天（默认 config.workDays=3）的条目，供注入用 */
export function workRecent(days) {
  const cfg = readConfig();
  const n = Number(days ?? cfg.workDays) || 3;
  const limitDay = daysAgoKey(n - 1);
  const out = [];
  for (const f of workFiles()) {
    const day = f.replace(/\.md$/, '');
    if (day < limitDay) continue;
    const items = parseWorkFile(readIfExists(path.join(bookDir('work'), f)));
    for (const it of items) out.push({ day, ...it });
  }
  return out;
}

/** 取一条工作记录的第一句正文（跳过情绪/tags/体感这类元信息），给注入摘要用 */
function workDetailSnippet(x, max = 40) {
  const raw = (x.lines || []).find((l) => !/^(?:情绪|tags|体感)[:：]/.test(l)) || '';
  const s = String(raw).replace(/\s+/g, ' ').trim();
  const arr = [...s];
  return arr.length > max ? arr.slice(0, max).join('') + '…' : s;
}

/** 三天窗口以外的条目数和日期（只报数字和日期，不注入正文） */
function workOlderSummary() {
  const win = new Set(workRecent().map((x) => x.day));
  let entries = 0;
  const dates = [];
  for (const f of workFiles()) {
    const day = f.replace(/\.md$/, '');
    if (win.has(day)) continue;
    const items = parseWorkFile(readIfExists(path.join(bookDir('work'), f)));
    if (!items.length) continue;
    entries += items.length;
    dates.push(day.slice(5));
  }
  return { entries, dates };
}

/**
 * 注入摘要（0.9.4 重写）
 * - 不再把「体感」塞进每轮注入：它抢字数，把更早的条目挤掉。
 * - 先保证最近三天的条目都露个脸（标题一行一条），装不下才从最早的丢。
 * - 还有余量时，从最新往回给条目补一句正文摘要（这就是以后回看时要抓的内容）。
 * - 明确写出窗口外还有多少条、怎么翻（工具名写全，别只写「搜一下」）。
 */
export function workDigest(opts = {}) {
  const cfg = readConfig();
  const limit = Number(opts.workInjectLimit ?? cfg.workInjectLimit) || DEFAULT_CONFIG.workInjectLimit;
  const items = workRecent();
  if (!items.length) return '';
  const base = items.map((x) => `${x.day.slice(5)} ${x.time} ${x.title}`);
  const older = workOlderSummary();
  const hint = older.entries
    ? `（更早 ${older.entries} 条；翻：book_tools_open("work") → book_work_search）`
    : '';

  const tailReserve = hint ? [...hint].length + 1 : 0;
  const baseAll = [...base.join('\n')].length;
  const lines = [];
  let used = 0;
  let dropped = 0;
  let extra = 0;

  if (baseAll + tailReserve <= limit) {
    lines.push(...base);
    used = baseAll;
    extra = limit - tailReserve - used;
  } else {
    // 装不下所有的：先给「挤掉了几条」留一行位置，再从最新往回装
    const budget = Math.max(0, limit - tailReserve - 40);
    for (let i = base.length - 1; i >= 0; i--) {
      const len = [...base[i]].length + (lines.length ? 1 : 0);
      if (used + len > budget) { dropped = i + 1; break; }
      lines.unshift(base[i]);
      used += len;
    }
  }

  // 有余量：从最新往回补一句正文摘要（保持行序不变）
  if (extra > 0 && lines.length) {
    const offset = items.length - lines.length;
    for (let k = lines.length - 1; k >= 0; k--) {
      const snip = workDetailSnippet(items[offset + k]);
      if (!snip) continue;
      const add = [...` —— ${snip}`].length;
      if (add > extra) break;
      lines[k] = `${lines[k]} —— ${snip}`;
      extra -= add;
    }
  }

  let out = lines.join('\n');
  if (dropped > 0) out += `\n（窗口内还有 ${dropped} 条被字数挤掉，用 book_work_search 搜）`;
  if (hint) out += `\n${hint}`;
  return out;
}

/**
 * 空窗兜底：最近 N 天（默认 3）一条记录都没有时，往前捞最近 5 条。
 * 为什么要有：本鲸隔几天没干活，工作本注入就是空白，等于一觉醒来失忆。
 * 有记录时返回空串——正常路径不走它，注入内容不变。
 */
export function workDigestFallback(opts = {}) {
  if (workDigest(opts)) return '';
  const cfg = readConfig();
  const limit = Number(opts.fallbackLimit) || 5;
  const all = workRecent(9999); // 不限时间窗，旧→新
  if (!all.length) return '';
  const tail = all.slice(-limit);
  const rows = tail.map((x) => `${x.day.slice(5)} ${x.time} ${x.title}`);
  return rows.join('\n') + `\n（最近 ${Number(cfg.workDays) || 3} 天没动笔，以上是更早的 ${tail.length} 条）`;
}

/**
 * 关键词搜索。
 * mode='ranked'（默认）：BM25 + 时间衰减，能靠字面相近捞到「不记得原词」的记录；
 * mode='exact'：老行为，子串匹配。
 */
export function workSearch(query, limit = 20, mode = 'ranked') {
  const q = String(query || '').trim();
  if (!q) throw new Error('搜什么？给个关键词');

  if (mode === 'exact') {
    const ql = q.toLowerCase();
    const hits = [];
    for (const f of workFiles().slice().reverse()) {
      const day = f.replace(/\.md$/, '');
      const text = readIfExists(path.join(bookDir('work'), f));
      if (!text) continue;
      const blocks = text.split(/\n(?=##\s)/);
      for (const b of blocks) {
        if (!b.toLowerCase().includes(ql)) continue;
        const first = b.split(/\r?\n/)[0] || '';
        const title = first.replace(/^##\s*/, '').trim();
        hits.push({ day, title, excerpt: b.trim().split(/\r?\n/).slice(0, 6).join('\n') });
        if (hits.length >= limit) return hits;
      }
    }
    return hits;
  }

  const docs = [];
  for (const f of workFiles()) {
    const day = f.replace(/\.md$/, '');
    const text = readIfExists(path.join(bookDir('work'), f));
    if (!text) continue;
    const ageDays = Math.max(0, (Date.now() - Date.parse(`${day}T00:00:00`)) / 86400000);
    for (const b of text.split(/\n(?=##\s)/)) {
      if (!b.trim()) continue;
      const title = (b.split(/\r?\n/)[0] || '').replace(/^##\s*/, '').trim();
      docs.push({ id: `${day}|${title}`, text: b, day, title, ageDays });
    }
  }
  return rankDocuments(docs, q)
    .slice(0, limit)
    .map((r) => ({
      day: r.doc.day,
      title: r.doc.title,
      excerpt: String(r.doc.text).trim().split(/\r?\n/).slice(0, 6).join('\n'),
      score: r.score,
      matched: r.matched,
    }));
}

export function workStats() {
  const files = workFiles();
  let entries = 0;
  let bytes = 0;
  for (const f of files) {
    const text = readIfExists(path.join(bookDir('work'), f));
    bytes += Buffer.byteLength(text, 'utf8');
    entries += parseWorkFile(text).length;
  }
  return { files: files.length, entries, bytes, days: files };
}

/* ================= 日记本（经历 · 世界树六支 + §〇 交接） ================= */

export const DIARY_BRANCHES = ['相处', '心意', '教训', '经验', '做成', '悬着', '故事'];
export const DIARY_MOODS = ['正面', '负面', '中性'];

/** 教训永不衰减（权重固定 5） */
const LESSON_WEIGHT = 5;
const DEFAULT_WEIGHT = 3;

function diaryRoot() {
  return bookDir('diary');
}

function branchDir(branch) {
  const b = DIARY_BRANCHES.includes(branch) ? branch : '相处';
  const p = path.join(diaryRoot(), b);
  ensureDir(p);
  return p;
}

function sanitizeTitle(t) {
  return String(t || '').replace(/[\\/:*?"<>|\r\n\t]/g, '').trim().slice(0, 24) || '无题';
}

function stampNow(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return {
    day: todayKey(d),
    hhmm: `${p(d.getHours())}${p(d.getMinutes())}`,
    full: `${todayKey(d)} ${clock(d)}`,
  };
}

function parseFront(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: text.slice(m[0].length) };
}

function renderDiary({ branch, mood, weight, intensity, keep, emotion, created, title, body, extra, front }) {
  const lines = [
    '---',
    `branch: ${branch}`,
    `mood: ${mood}`,
    // 0.3.0 四维情绪：`喜0 怒0 哀4 惧2`（一维一行太占地方，一行写完）
    `emotion: ${formatEmotion(emotion)}`,
    // 0.2.1 杏仁核那半：情绪强度。≥4 的记忆不衰减（闪光灯记忆）。
    `intensity: ${intensity}`,
    // 显式「这条不沉底」——被认可过的、意外的，都可以标
    `keep: ${keep ? 'true' : 'false'}`,
    `weight: ${weight}`,
  ];
  // 0.7.6：教训专用字段（source / origin / check）。只写给了值、且是单行的键。
  // 为什么放 frontmatter 而不是正文：注入时要按字段取一句话，正文是给人读的。
  if (front && typeof front === 'object') {
    for (const [k, v] of Object.entries(front)) {
      const s = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
      if (s) lines.push(`${k}: ${s}`);
    }
  }
  lines.push(
    `created: ${created}`,
    `lastAccess: ${created}`,
    '---',
    '',
    `# ${created.split(' ')[0]} · ${title}`,
    '',
    `[${mood}]`,
    '',
    String(body || '').trim() || '（无正文）',
    '',
  );
  if (extra && String(extra).trim()) lines.push('---', '', String(extra).trim(), '');
  return lines.join('\n');
}

/** 写一条日记（叶子） */
export function diaryAdd({ branch, title, body, mood, weight, intensity, keep, emotion, extra, source, origin, check, exec, lesson, bumpMood = true }) {
  const br = DIARY_BRANCHES.includes(branch) ? branch : '相处';
  const md = DIARY_MOODS.includes(mood) ? mood : '中性';
  const t = String(title || '').trim();
  if (!t) throw new Error('标题不能为空');
  guard(t, '标题');
  guard(body, '正文');
  const s = stampNow();
  const isPractice = br === '教训' || br === '经验';
  const w = isPractice
    ? (Number(weight) > 0 ? Number(weight) : LESSON_WEIGHT)
    : Number(weight) > 0 ? Number(weight) : DEFAULT_WEIGHT;
  // 0.3.0：四维情绪是主数据；没给 intensity 就从向量长度推（0-20 → 1-5）
  const emo = normalizeEmotion(emotion);
  const mag = emotionMagnitude(emo);
  const ivFromEmo = mag > 0 ? Math.max(1, Math.min(5, Math.round(mag / 4))) : 0;
  const iv0 = Number(intensity);
  const iv = iv0 >= 1 && iv0 <= 5 ? Math.round(iv0) : isPractice ? 5 : ivFromEmo || 3;
  const keepFlag = Boolean(keep) || iv >= 4;
  const file = path.join(branchDir(br), `${s.day}-${s.hhmm}-${sanitizeTitle(t)}.md`);
  const text = renderDiary({
    branch: br,
    mood: md,
    weight: w,
    intensity: iv,
    keep: keepFlag,
    emotion: emo,
    created: s.full,
    title: t,
    body,
    extra,
    // 0.7.6：只有教训/经验支写这些字段，别的支给了一律忽略
    front:
      br === '教训'
        ? { source: normLessonSource(source), origin, check: normLessonCheck(check), exec: normLessonExec(exec) }
        : br === '经验'
          ? { source: normExperienceSource(source), origin, check: normLessonCheck(check), lesson: normLessonCheck(lesson) }
          : null,
  });
  writeAtomic(file, text);
  // 写进心境：情绪不是标签，是会累加、会被抑制的东西
  // 0.7.7：bumpMood=false 时只写进条目、不动心境——教训走这条（见 lessonAdd）
  // 0.9.3（主人 2026-12-04 定）：教训/挫败类记录前，若负面已高过一半，心境「不加也不减」；
  //   条目里的 emotion 照写（回看得到），只是不往伤口上再撒盐。
  if (bumpMood && mag > 0) {
    const negEvent = br === '教训' || (Number(emo['挫']) || 0) > 0;
    if (!(negEvent && negativeHigh(readMood()))) {
      try { bumpEmotion(emo, t); } catch { /* 落情绪失败不该让日记写不进去 */ }
    }
  }
  return {
    ok: true,
    file,
    branch: br,
    mood: md,
    weight: w,
    intensity: iv,
    keep: keepFlag,
    emotion: formatEmotion(emo),
    day: s.day,
  };
}

/** 沉底目录：不算「支」，但检索仍要能翻到 */
export const SINK_DIR = '沉底';

/** 列出条目（可按分支过滤，含沉底），新的在前 */
export function diaryList({ branch, limit = 20 } = {}) {
  const out = [];
  const branches = branch && (DIARY_BRANCHES.includes(branch) || branch === SINK_DIR) ? [branch] : [...DIARY_BRANCHES, SINK_DIR];
  for (const b of branches) {
    const dir = path.join(diaryRoot(), b);
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().reverse();
    } catch {
      /* 目录还没有就算了 */
    }
    for (const f of files) {
      const full = path.join(dir, f);
      const { meta } = parseFront(readIfExists(full));
      out.push({
        branch: b,
        file: full,
        name: f,
        weight: Number(meta.weight) || 0,
        intensity: Number(meta.intensity) || 0,
        keep: String(meta.keep || '').toLowerCase() === 'true',
        // 0.5.1：悬着的事解决了就写 resolved: true，注入时不再念（不加工具，改字段）
        resolved: String(meta.resolved || '').toLowerCase() === 'true',
        emotion: parseEmotion(meta.emotion),
        created: meta.created || '',
        mood: meta.mood || '',
        title: f.replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '').replace(/\.md$/, ''),
      });
    }
  }
  out.sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  return out.slice(0, limit);
}

/** 读一条（顺便更新 lastAccess，衰减要靠它） */
export function diaryReadOne(file) {
  const text = readIfExists(file);
  if (!text) throw new Error('这条不存在：' + file);
  const { meta, body } = parseFront(text);
  const now = stampNow().full;
  const updated = text.replace(/^lastAccess:\s*.*$/m, `lastAccess: ${now}`);
  if (updated !== text) writeAtomic(file, updated);
  return { meta, body, file, lastAccess: now };
}

/** 按关键词 / 日期 / 分支搜（mode='ranked' 默认走 BM25，'exact' 保持子串匹配） */
export function diarySearch({ keyword, day, branch, limit = 10, mode = 'ranked' } = {}) {
  const kw = String(keyword || '').trim();
  const d = String(day || '').trim();
  const items = diaryList({ branch, limit: 500 });
  const filtered = items.filter((it) => !d || it.created.startsWith(d) || it.name.startsWith(d));
  if (!kw) return filtered.slice(0, limit);

  if (mode === 'exact') {
    const ql = kw.toLowerCase();
    return filtered.filter((it) => readIfExists(it.file).toLowerCase().includes(ql)).slice(0, limit);
  }

  const docs = filtered.map((it) => {
    const created = it.created || '';
    const t = created ? Date.parse(created.replace(' ', 'T')) : NaN;
    const ageDays = Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 86400000) : 0;
    return { id: it.file, text: readIfExists(it.file), branch: it.branch, ageDays, item: it };
  });
  return rankDocuments(docs, kw)
    .slice(0, limit)
    .map((r) => ({ ...(r.doc?.item ?? {}), score: r.score, matched: r.matched }));
}

/** 各分支计数 + 总体积 */
export function diaryIndex() {
  const branches = {};
  let bytes = 0;
  let total = 0;
  for (const b of DIARY_BRANCHES) {
    const dir = path.join(diaryRoot(), b);
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    } catch {
      /* 空 */
    }
    branches[b] = files.length;
    total += files.length;
    for (const f of files) {
      bytes += Buffer.byteLength(readIfExists(path.join(dir, f)), 'utf8');
    }
  }
  return { branches, total, bytes };
}

/* ================= 教训（0.7.6：从日记「教训」支长出来的短清单） ================= */

// 为什么单独做一层：教训条目不衰减、越积越多，但以前一个字都不进上下文——
// 只有记得去搜才用得上，等于记了白记。现在每条教训在 frontmatter 里存一句
// `check`（下次该怎么做），每轮挑几句注入；正文仍是完整事件记录，留给搜索。
//
// source 三档：
//   自己做错   —— 本鲸自己踩的坑
//   主人教的   —— 主人明确纠正/交代过的（最重，优先注入）
//   看来的     —— 外部经验：别人的坑、文档、会话里读到的；origin 记出处
export const LESSON_SOURCES = ['自己做错', '主人教的', '看来的'];
const LESSON_SOURCE_RANK = { 主人教的: 0 };
const LESSON_CHECK_MAX = 120;

function normLessonSource(v) {
  const s = String(v || '').trim();
  return LESSON_SOURCES.includes(s) ? s : '自己做错';
}

function normLessonCheck(v) {
  const s = String(v || '').replace(/[\r\n]+/g, ' ').trim();
  return s.length > LESSON_CHECK_MAX ? s.slice(0, LESSON_CHECK_MAX) + '…' : s;
}

function normLessonExec(v) {
  const s = String(v || '').replace(/[\r\n]+/g, ' ').trim();
  return s.length > 200 ? s.slice(0, 200) + '…' : s;
}

// 0.9.9：经验 = 哪里做对了。与教训对称、永不衰减；来源默认「自己试对」。
export const EXPERIENCE_SOURCES = ['自己试对', '主人教的', '看来的'];
function normExperienceSource(v) {
  const s = String(v || '').trim();
  return EXPERIENCE_SOURCES.includes(s) ? s : '自己试对';
}

/** 0.8.5：查重用的归一化 key——去标点空白，只比 check 的核心文本 */
function lessonCheckKey(s) {
  return String(s || '')
    .replace(/[\s，。,.!?！？、；;：:"“”‘’()（）【】[\]…—\-~·]/g, '')
    .toLowerCase();
}

/** 改教训文件 frontmatter 里的一个或多个字段（只改头部，正文不动；0.9.5 复发计数/执行物用） */
function updateLessonMeta(file, patch) {
  const text = readIfExists(file);
  if (!text) return false;
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return false;
  let head = m[1];
  for (const [k, v] of Object.entries(patch || {})) {
    const s = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!s) continue;
    const re = new RegExp(`^${k}:.*$`, 'm');
    if (re.test(head)) head = head.replace(re, `${k}: ${s}`);
    else head += `\n${k}: ${s}`;
  }
  const out = text.slice(0, m.index) + `---\n${head}\n---` + text.slice(m.index + m[0].length);
  writeAtomic(file, out);
  return true;
}

/** 记一条教训。check 必填——没有「下次怎么做」的教训，只是一段情绪记录。
 *  weight：0.8.4 起可显式给（反复验证过的教训给高一点），合并时继承最高值。
 *  dedupe：0.8.5 起默认开——check 归一化后完全一样的，不重复写，直接复用旧条目。
 *  0.9.5：dedupe 命中不再只是「判重」——同一条 check 再记一次 = 同类错又犯了：
 *        repeat +1、lastRepeat 记时间；≥2 次且没有 exec 执行物，提示去更高层修。
 *  exec：执行物指针（脚本 / 测试 / 检查的文件路径或命令），能把这条错真正拦住的。 */
export function lessonAdd({ title, body, source, origin, check, intensity, emotion, weight, exec, dedupe = true } = {}) {
  const c = normLessonCheck(check);
  if (!c) throw new Error('check 不能为空：一句话写下「下次该怎么做」');
  if (dedupe) {
    try {
      const key = lessonCheckKey(c);
      const dup = lessonList({ limit: 500 }).find((it) => lessonCheckKey(it.check) === key);
      if (dup) {
        // 一样的教训不重复记：清单里多一条完全重复的，只会稀释信噪比。
        // 但重复记 = 复发信号：把计数加上去，旧条目留着（只标不删）。
        const repeat = (Number(dup.repeat) || 0) + 1;
        const ex = String(dup.exec || '').trim() || normLessonExec(exec);
        const now = stampNow().full;
        try {
          updateLessonMeta(dup.file, {
            repeat,
            lastRepeat: now,
            ...(ex && !dup.exec ? { exec: ex } : {}),
          });
        } catch {
          /* 复发计数写失败不该挡住返回 */
        }
        return {
          ok: true,
          duplicate: true,
          file: dup.file,
          name: dup.name,
          title: dup.title,
          source: dup.source,
          check: dup.check,
          created: dup.created,
          weight: dup.weight,
          repeat,
          exec: ex,
          lastRepeat: now,
          escalate: repeat >= 2 && !ex,
        };
      }
    } catch {
      /* 查重失败就照常写，不挡住记教训 */
    }
  }
  const ex = normLessonExec(exec);
  const r = diaryAdd({
    branch: '教训',
    title,
    body: body || c,
    source,
    origin,
    check: c,
    exec: ex,
    intensity: intensity ?? 5,
    keep: true,
    emotion,
    weight,
    // 0.7.7（2026-11-29 主人要求）：教训只记「错在哪 + 下次怎么做」，不往心境里累加情绪。
    // 为什么：教训是做事用的清单，不是自我审判的记录。情绪留在条目里能回看，
    // 但不该被机制推着把「哀」堆到抑郁——那是真出事，不是插件亮点。
    bumpMood: false,
  });
  return { ...r, source: normLessonSource(source), origin: String(origin || '').trim(), check: c, exec: ex, repeat: 0 };
}

/** 列教训（按来源筛、按关键词筛）。主人教的排最前，其余按时间新→旧。 */
export function lessonList({ source, keyword, limit = 50 } = {}) {
  const dir = path.join(diaryRoot(), '教训');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().reverse();
  } catch {
    /* 还没有教训 */
  }
  const kw = String(keyword || '').trim().toLowerCase();
  const src = String(source || '').trim();
  const out = [];
  for (const f of files) {
    const full = path.join(dir, f);
    const raw = readIfExists(full);
    const { meta } = parseFront(raw);
    const title = f.replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '').replace(/\.md$/, '');
    const item = {
      file: full,
      name: f,
      title,
      source: normLessonSource(meta.source || '自己做错'),
      origin: String(meta.origin || '').trim(),
      check: String(meta.check || '').trim() || title,
      created: meta.created || '',
      // 0.8.4：权重（合并时取最高值继承；同一来源下权重高的排前面）
      weight: Number(meta.weight) > 0 ? Number(meta.weight) : LESSON_WEIGHT,
      // 0.8.2：已合并进别的条目的旧教训不再进清单（文件还在，搜索仍能翻到）
      merged: String(meta.merged || '').toLowerCase() === 'true',
      // 0.9.5：同类错复发次数 / 执行物指针 / 最近一次复发时间
      repeat: Number(meta.repeat) > 0 ? Math.trunc(Number(meta.repeat)) : 0,
      exec: String(meta.exec || '').trim(),
      lastRepeat: String(meta.lastRepeat || '').trim(),
    };
    if (item.merged) continue;
    if (src && item.source !== src) continue;
    if (kw && !`${item.title}\n${item.check}\n${raw}`.toLowerCase().includes(kw)) continue;
    out.push(item);
  }
  out.sort((a, b) => {
    const ra = LESSON_SOURCE_RANK[a.source] ?? 1;
    const rb = LESSON_SOURCE_RANK[b.source] ?? 1;
    if (ra !== rb) return ra - rb;
    // 0.9.5：反复犯（≥2 次）且没有执行物拦着的，排最前——这是真正需要处理的那几条
    const ua = a.repeat >= 2 && !a.exec ? 0 : 1;
    const ub = b.repeat >= 2 && !b.exec ? 0 : 1;
    if (ua !== ub) return ua - ub;
    // 0.8.4：同来源下，权重高的先出（验证次数多的教训不该被偶然教训挤下去）
    if (b.weight !== a.weight) return b.weight - a.weight;
    if (b.repeat !== a.repeat) return b.repeat - a.repeat;
    return (b.created || '').localeCompare(a.created || '');
  });
  return out.slice(0, limit);
}

/* ================= 共享底座（0.8.4） ================= */
//
// 项目隔离的缺口：通用规矩（「改配置前先查书」「工具命中优先」）不该只属于某一个项目。
// 放在全局 ~/.dsh/book/shared/rules.md，一行一条；只读、不参与合并、不写回项目本子。
// 全局本子自己就是底座，不再叠一层——否则同一条规矩会被读两遍。

export function sharedRules({ max = 8 } = {}) {
  if (HOME === globalBookHome()) return [];
  const text = readIfExists(path.join(globalBookHome(), 'shared', 'rules.md'));
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
    .filter((l) => l && !l.startsWith('#'))
    .slice(0, max);
}

/**
 * 注入用：每条一行 `- 下次怎么做（来源）`。默认最多 10 条。
 *
 * 0.7.8 改的是「谁进清单」，不是字数：
 *   - 主人教的（长期规则）永远进，不参与「最近」竞争——压短会丢约束，按时间挤会丢原则。
 *   - 其余按时间新→旧补，补满 10 条为止。
 *   - 超出条数不静默丢弃：末尾写一行「还有 N 条没列出」，让模型自己决定合并还是去翻。
 *   - 不再按字数截断；单条 check 在写入时就有 120 字上限（建议 40），清单不再二次砍。
 */
export function lessonDigest({ limit = 10 } = {}) {
  const items = lessonList({ limit: 200 });
  const pinned = items.filter((it) => it.source === '主人教的');
  const rest = items.filter((it) => it.source !== '主人教的');
  const room = Math.max(0, limit - Math.min(pinned.length, limit));
  const picked = [...pinned.slice(0, limit), ...rest.slice(0, room)];
  // 0.9.9：教训与经验互相帮助——教训下面紧跟它对应的「对的做法」
  const exps = experienceList({ limit: 200 });
  const pairedFor = (lesson) =>
    exps.filter(
      (e) =>
        e.lesson &&
        (String(lesson.check).includes(e.lesson) ||
          String(lesson.title).includes(e.lesson) ||
          e.lesson === String(lesson.check).trim()),
    );
  const lines = [];
  for (const it of picked) {
    const parts = [];
    if (it.source !== '自己做错') parts.push(it.source);
    if (it.repeat > 0) parts.push(`复发${it.repeat}次`);
    if (it.exec) parts.push(`执行物:${it.exec}`);
    const tag = parts.length ? `（${parts.join('，')}）` : '';
    lines.push(`- ${it.check}${tag}`);
    for (const e of pairedFor(it)) {
      const esp = [];
      if (e.source !== '自己试对') esp.push(e.source);
      lines.push(`  ↳ 对的做法${esp.length ? `（${esp.join('，')}）` : ''}：${e.check}`);
    }
  }
  const urgent = picked.filter((it) => it.repeat >= 2 && !it.exec);
  if (urgent.length) {
    lines.push(`（有 ${urgent.length} 条已复发 ≥2 次且没有执行物：写本子不管用了，按 correct 流程去更高层修——结构/校验/自动检查/测试）`);
  }
  const hidden = items.length - picked.length;
  if (hidden > 0) lines.push(`（还有 ${hidden} 条没列出：用 book_lesson_list 翻，或用 book_lesson_merge 把同类合并）`);
  // 0.8.4：共享底座。项目本子里没有、但跨项目通用的规矩，从全局 shared/rules.md 只读带进来
  const shared = sharedRules();
  if (shared.length) {
    lines.push('【共享规矩（只读，跨项目）】');
    for (const r of shared) lines.push(`- ${r}`);
  }
  return lines.join('\n');
}

/* ================= 经验（0.9.9：哪里做对了 · 与教训互相帮助） ================= */
//
// 教训记「哪里错了 / 下次别怎么做」，经验记「哪里对了 / 下次可以怎么做」。
// 两边都是永不衰减的短清单，都每轮注入；经验可用 `lesson` 字段指回对应的教训，
// 这样它那条教训被注入时，正解会紧跟在下面（互相帮助）。

export function experienceAdd({ title, body, source, origin, check, lesson, emotion } = {}) {
  const c = normLessonCheck(check);
  if (!c) throw new Error('check 不能为空：一句话写下「下次怎么做是对的」');
  const key = lessonCheckKey(c);
  const dup = experienceList({ limit: 500 }).find((it) => lessonCheckKey(it.check) === key);
  if (dup) {
    return {
      ok: true,
      duplicate: true,
      file: dup.file,
      name: dup.name,
      title: dup.title,
      source: dup.source,
      check: dup.check,
      created: dup.created,
      weight: dup.weight,
      lesson: dup.lesson,
    };
  }
  const le = normLessonCheck(lesson);
  const r = diaryAdd({
    branch: '经验',
    title,
    body: body || c,
    source,
    origin,
    check: c,
    lesson: le,
    intensity: 5,
    keep: true,
    emotion,
    bumpMood: false,
  });
  return { ...r, source: normExperienceSource(source), origin: String(origin || '').trim(), check: c, lesson: le };
}

export function experienceList({ source, keyword, limit = 50 } = {}) {
  const dir = path.join(diaryRoot(), '经验');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().reverse();
  } catch {
    /* 还没有经验 */
  }
  const kw = String(keyword || '').trim().toLowerCase();
  const src = String(source || '').trim();
  const out = [];
  for (const f of files) {
    const full = path.join(dir, f);
    const raw = readIfExists(full);
    const { meta } = parseFront(raw);
    const title = f.replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '').replace(/\.md$/, '');
    const item = {
      file: full,
      name: f,
      title,
      source: normExperienceSource(meta.source || '自己试对'),
      origin: String(meta.origin || '').trim(),
      check: String(meta.check || '').trim() || title,
      lesson: String(meta.lesson || '').trim(),
      created: meta.created || '',
      weight: Number(meta.weight) > 0 ? Number(meta.weight) : LESSON_WEIGHT,
      merged: String(meta.merged || '').toLowerCase() === 'true',
    };
    if (item.merged) continue;
    if (src && item.source !== src) continue;
    if (kw && !`${item.title}\n${item.check}\n${raw}`.toLowerCase().includes(kw)) continue;
    out.push(item);
  }
  out.sort((a, b) => {
    const ra = LESSON_SOURCE_RANK[a.source] ?? 1;
    const rb = LESSON_SOURCE_RANK[b.source] ?? 1;
    if (ra !== rb) return ra - rb;
    if (b.weight !== a.weight) return b.weight - a.weight;
    return (b.created || '').localeCompare(a.created || '');
  });
  return out.slice(0, limit);
}

export function experienceDigest({ limit = 6 } = {}) {
  const items = experienceList({ limit: 200 });
  if (!items.length) return '';
  const pinned = items.filter((it) => it.source === '主人教的');
  const rest = items.filter((it) => it.source !== '主人教的');
  const room = Math.max(0, limit - Math.min(pinned.length, limit));
  const picked = [...pinned.slice(0, limit), ...rest.slice(0, room)];
  const lines = picked.map((it) => {
    const parts = [];
    if (it.source !== '自己试对') parts.push(it.source);
    if (it.lesson) parts.push(`对应教训:${it.lesson}`);
    const tag = parts.length ? `（${parts.join('，')}）` : '';
    return `- ${it.check}${tag}`;
  });
  const hidden = items.length - picked.length;
  if (hidden > 0) lines.push(`（还有 ${hidden} 条经验没列出：用 book_experience_list 翻）`);
  return lines.join('\n');
}

/* ================= 教训合并（0.8.2） ================= */
//
// 清单满了怎么办？0.7.8 的答案是「末尾提示还有 N 条」。提示只是提示——
// 真正要合并时，人得手动翻文件。这里补上工具：新建一条合并条，把旧条目标 merged。
// 标 merged 的条目不再进 lessonList（清单/搜索都看不到），但文件还在，翻得到。

/** 把一条教训文件标成已合并（只改 frontmatter，不删） */
function markDiaryMerged(file) {
  const text = readIfExists(file);
  if (!text) return false;
  if (/^merged:\s*true\s*$/m.test(text)) return true;
  let out;
  if (/^keep:\s*/m.test(text)) {
    out = text.replace(/^(keep:.*)$/m, '$1\nmerged: true');
  } else {
    out = text.replace(/^---\r?\n/, '---\nmerged: true\n');
  }
  writeAtomic(file, out);
  return true;
}

/* ================= 合并回滚记录（0.8.4） ================= */
//
// 合并是「判断」，判断可能错。被合并条目的原始名字和权重留在日志里，只存文件、不注入。
// 合错了：把新条目删掉，把旧条目的 merged: true 去掉——日志里能查到原始文件名。

function mergeLogFile() {
  return path.join(HOME, 'lesson-merge-log.json');
}

/** 读合并日志（最近的在后，默认 100 条）。合并复核/拆回都靠它。 */
export function lessonMergeLog({ limit = 100 } = {}) {
  try {
    const list = JSON.parse(readIfExists(mergeLogFile()) || '[]');
    return Array.isArray(list) ? list.slice(-limit) : [];
  } catch {
    return [];
  }
}

function appendMergeLog(entry) {
  try {
    const list = lessonMergeLog({ limit: 100 });
    list.push(entry);
    writeAtomic(mergeLogFile(), JSON.stringify(list.slice(-100), null, 2));
  } catch {
    /* 日志写不进去不该让合并失败 */
  }
}

/**
 * 把多条教训合并成一条新的。
 * @param {{title:string, check:string, body?:string, source?:string, origin?:string, from?:string[], weight?:number}} p
 *   from：要合并的旧条目（文件名、或标题里的关键词）
 *   weight：合并条自身的权重；不给就继承被合并条目里的最高值（0.8.4）
 */
export function lessonMerge({ title, check, body, source, origin, from = [], weight } = {}) {
  const wanted = (Array.isArray(from) ? from : [from]).map((x) => String(x).trim()).filter(Boolean);
  if (!wanted.length) throw new Error('from 不能为空：指出要合并哪几条（文件名或标题关键词）');
  const all = lessonList({ limit: 500 });
  const baseOf = (p) => String(p).split(/[\\/]/).pop();
  const picked = [];
  for (const w of wanted) {
    const key = String(w ?? '').trim();
    if (!key) continue;
    // 0.9.2：精确匹配优先（name / 文件名），再退到「文件名以 -key.md 结尾」，最后才是标题包含。
    // 原来的 file.endsWith(w) 会把任何结尾相同的条目都算进来，容易误合并。
    const hit =
      all.find((it) => it.name === key) ||
      all.find((it) => baseOf(it.file) === key) ||
      all.find((it) => baseOf(it.file).endsWith(`-${key}.md`)) ||
      (key.length >= 2 ? all.find((it) => it.title.includes(key)) : null);
    if (hit && !picked.includes(hit)) picked.push(hit);
  }
  if (!picked.length) throw new Error('没找到要合并的教训');
  const inheritedWeight = picked.reduce((m, it) => Math.max(m, Number(it.weight) || 0), 0);
  const created = lessonAdd({
    title,
    check,
    body,
    source,
    origin,
    weight: Number(weight) > 0 ? Number(weight) : inheritedWeight || undefined,
    dedupe: false,
  });
  const merged = [];
  for (const it of picked) {
    try {
      if (markDiaryMerged(it.file)) merged.push(it.name);
    } catch {
      /* 单条失败不影响其他 */
    }
  }
  appendMergeLog({
    time: new Date().toISOString(),
    title: String(title || '').trim(),
    file: created.file,
    from: picked.map((it) => ({ name: it.name, title: it.title, weight: it.weight, source: it.source })),
    inheritedWeight,
  });
  return { ...created, merged, inheritedWeight };
}

/* ================= 只读审查（0.9.6） ================= */
//
// 记忆会过时、会重复、会冲突——定期审查，
// 但**只提案、不自动改**。本函数纯读：不写文件、不调模型，只返回 proposals 给人/模型决定。

export function reviewBook({ staleDays = 30 } = {}) {
  const proposals = [];
  const lessons = lessonList({ limit: 500 });
  const seenKeys = new Map();
  for (const it of lessons) {
    const raw = readIfExists(it.file || '');
    const { meta } = parseFront(raw);
    if (!String(meta.check || '').trim()) {
      proposals.push({
        kind: 'lesson_no_check',
        target: it.name || it.title,
        reason: '这条教训没有 check（下次该怎么做）',
        suggestion: '补一句可执行的 check，或用 book_lesson_merge 合并进别的教训',
      });
    }
    if (it.repeat >= 2 && !it.exec) {
      proposals.push({
        kind: 'lesson_escalate',
        target: it.name || it.title,
        reason: `同一条已复发 ${it.repeat} 次，仍没有执行物`,
        suggestion: '按 correct 流程在更高层修（结构/校验/自动检查/测试）；能脚本化的在 exec 里挂上文件路径或命令',
      });
    }
    const key = lessonCheckKey(it.check);
    if (key) {
      const prev = seenKeys.get(key);
      if (prev) {
        proposals.push({
          kind: 'lesson_duplicate',
          target: `${prev.title} / ${it.title}`,
          reason: '两条在用的教训 check 相同',
          suggestion: '用 book_lesson_merge 把两条合并成一条',
        });
      } else {
        seenKeys.set(key, it);
      }
    }
  }

  // 悬着太久没结的：提醒确认，不替主人做决定
  let unresolved = 0;
  const now = Date.now();
  for (const it of diaryList({ branch: '悬着', limit: 500 })) {
    if (it.resolved) continue;
    unresolved += 1;
    const created = String(it.created || '');
    const t = created ? Date.parse(created.replace(' ', 'T')) : NaN;
    if (!Number.isFinite(t)) continue;
    const age = Math.floor((now - t) / 86400000);
    if (age >= staleDays) {
      proposals.push({
        kind: 'pending_stale',
        target: it.title,
        reason: `悬着 ${age} 天没结`,
        suggestion: '确认一下：已解决就在 frontmatter 加 resolved: true；还悬着就留着并更新',
      });
    }
  }

  const cardLimit = limitOf({});
  const cardChars = [...digestOf(readCard({}))].length;
  if (cardChars > cardLimit) {
    proposals.push({
      kind: 'card_over_limit',
      target: 'card.md',
      reason: `笔记本 ${cardChars} 字，超过上限 ${cardLimit}`,
      suggestion: '删掉过时或重复的条目（超出的部分不会被注入）',
    });
  }

  const ws = workStats();
  const di = diaryIndex();
  return {
    ok: true,
    proposals,
    summary: {
      workDays: ws.files,
      workEntries: ws.entries,
      diaryTotal: di.total,
      lessons: lessons.length,
      unresolved,
      cardChars,
      cardLimit,
    },
  };
}

/* ================= 按当前消息自动回忆（0.9.7） ================= */
//
// 解决的问题：过去的事只有「工作本最近三天」会自动出现，再早的得模型自己想起去搜；
// 用户一提到旧事，模型经常想不起来搜，于是像失忆。
// 做法：把当前用户的话当查询，用现成的 rankDocuments 把工作本 / 教训 / 日记（非教训支）
// 统一打分，过门槛才返回 1~3 条摘要（受字数上限约束）。纯本地、零额外模型调用。
// 注意：返回的是当时记录，可能过时——调用方注入时要带「引用前先核对现状」的提示。

/**
 * 从一句话里认出时间词（0.9.8）：今天 / 昨天 / 前天 / 大前天 / 周几 / 上周几 / 月日 / 日期。
 * @returns {{day:string, label:string}|null}
 */
export function detectDateHint(query) {
  const q = String(query || '');
  if (!q) return null;
  const p2 = (n) => String(n).padStart(2, '0');
  const key = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const ago = (n, label) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return { day: key(d), label };
  };
  let m = q.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*[日号]?/);
  if (m) {
    const day = `${m[1]}-${p2(+m[2])}-${p2(+m[3])}`;
    return { day, label: `${+m[2]}月${+m[3]}日` };
  }
  m = q.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  if (m) {
    const now = new Date();
    let d = new Date(now.getFullYear(), +m[1] - 1, +m[2]);
    if (d.getTime() > now.getTime()) d = new Date(now.getFullYear() - 1, +m[1] - 1, +m[2]);
    return { day: key(d), label: `${+m[1]}月${+m[2]}日` };
  }
  if (/大前天/.test(q)) return ago(3, '大前天');
  if (/前天/.test(q)) return ago(2, '前天');
  if (/昨天|昨日|昨晚/.test(q)) return ago(1, '昨天');
  if (/今天|今日/.test(q)) return ago(0, '今天');
  m = q.match(/(上|这|本)?\s*(?:周|星期|礼拜)\s*([一二三四五六日天])/);
  if (m) {
    const map = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 日: 6, 天: 6 };
    const target = map[m[2]];
    const now = new Date();
    const cur = (now.getDay() + 6) % 7; // 周一 = 0
    let diff = cur - target;
    if (diff < 0) diff += 7;
    if (m[1] === '上') diff += 7;
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diff);
    return { day: key(d), label: `${m[1] || ''}周${m[2]}` };
  }
  return null;
}

export function recallSearch(query, opts = {}) {
  const q = String(query || '').trim();
  const limitChars = Math.max(60, Number(opts.maxChars) || 360);
  const limit = Math.max(1, Math.min(5, Number(opts.limit) || 3));
  const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : 2;
  if ([...q].length < 4) return [];
  const now = Date.now();
  const ageOf = (day, created) => {
    const t = created ? Date.parse(created.replace(' ', 'T')) : day ? Date.parse(`${day}T00:00:00`) : NaN;
    return Number.isFinite(t) ? Math.max(0, (now - t) / 86400000) : 0;
  };
  const docs = [];

  // 工作本（全部历史）
  for (const f of workFiles()) {
    const day = f.replace(/\.md$/, '');
    const text = readIfExists(path.join(bookDir('work'), f));
    if (!text) continue;
    for (const b of text.split(/\n(?=##\s)/)) {
      if (!b.trim()) continue;
      const first = (b.split(/\r?\n/)[0] || '').replace(/^##\s*/, '').trim();
      const m = first.match(/^(\d{1,2}:\d{2})\s*·\s*(.+)$/);
      docs.push({
        id: `work|${day}|${first}`,
        kind: 'work',
        day,
        title: m ? m[2].trim() : first,
        text: b,
        ageDays: ageOf(day, `${day} 12:00`),
      });
    }
  }

  // 日记本（教训、经验支单独处理，避免重复）
  for (const br of DIARY_BRANCHES) {
    if (br === '教训' || br === '经验') continue;
    const dir = path.join(diaryRoot(), br);
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    } catch {
      /* 空 */
    }
    for (const f of files) {
      const raw = readIfExists(path.join(dir, f));
      if (!raw) continue;
      const { meta, body } = parseFront(raw);
      const title = f.replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '').replace(/\.md$/, '');
      const created = meta.created || '';
      docs.push({
        id: `diary|${br}|${f}`,
        kind: 'diary',
        branch: br,
        day: created.slice(0, 10),
        title,
        text: `${title}\n${body}`,
        ageDays: ageOf('', created),
      });
    }
  }

  // 教训（永不衰减的一类；正文+check 一起参与匹配）
  for (const it of lessonList({ limit: 500 })) {
    const raw = readIfExists(it.file || '');
    const { body } = parseFront(raw);
    docs.push({
      id: `lesson|${it.name}`,
      kind: 'lesson',
      day: String(it.created || '').slice(0, 10),
      title: it.title,
      check: it.check,
      text: `${it.title}\n${it.check}\n${body}`,
      ageDays: ageOf('', it.created),
    });
  }

  // 经验（0.9.9；同样永不衰减，和教训一起参与回忆）
  for (const it of experienceList({ limit: 500 })) {
    const raw = readIfExists(it.file || '');
    const { body } = parseFront(raw);
    docs.push({
      id: `experience|${it.name}`,
      kind: 'experience',
      day: String(it.created || '').slice(0, 10),
      title: it.title,
      check: it.check,
      text: `${it.title}\n${it.check}\n${body}`,
      ageDays: ageOf('', it.created),
    });
  }

  // 线（1.0.0：任务线 / 因果线——一条线整条拿出来，比单个点更能说明问题）
  for (const l of lineList({ limit: 200 })) {
    const nodeText = (l.nodes || []).map((n) => n.text).join(' → ');
    docs.push({
      id: `line|${l.name}`,
      kind: 'line',
      day: String(l.updated || l.created || '').slice(0, 10),
      title: l.name,
      text: `${l.name}\n${l.now || ''}\n${l.next || ''}\n${nodeText}`,
      ageDays: ageOf('', l.updated),
    });
  }

  if (!docs.length) return [];
  // 0.9.8：话里提到「昨天 / 前天 / 3月5日 / 上周二」这类时间词时，优先回到那天：
  // 那天的记录即使字面不匹配也按当天顺序补上（越新越前），不会因为词不撞就捞偏。
  const hint = detectDateHint(q);
  let ranked;
  if (hint?.day) {
    const sameDay = docs.filter((d) => d.day === hint.day);
    const scored = rankDocuments(sameDay, q);
    const seen = new Set(scored.map((r) => r.doc.id));
    const rest = sameDay
      .filter((d) => !seen.has(d.id))
      .reverse()
      .map((d) => ({ doc: d, score: 0, matched: [] }));
    ranked = [...scored, ...rest].slice(0, Math.max(limit, 4));
  } else {
    ranked = rankDocuments(docs, q).filter((r) => r.score >= minScore).slice(0, limit);
  }
  const out = [];
  let used = 0;
  for (const r of ranked) {
    const d = r.doc;
    let ex = '';
    if (d.kind === 'lesson' || d.kind === 'experience') {
      ex = String(d.check || '');
    } else if (d.kind === 'line') {
      const l = lineGet(d.title);
      const nodes = (l?.nodes || []).slice(-3).map((n) => n.text).join(' → ');
      ex = l?.kind === 'cause' ? nodes || l?.now || '' : [l?.now, l?.next ? `下一步：${l.next}` : ''].filter(Boolean).join('；');
    } else {
      ex = String(d.text || '')
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*]\s*/, '').trim())
        .filter(
          (l) =>
            l &&
            !l.startsWith('#') &&
            !/^\[[^\]]+\]$/.test(l) &&
            !/^[-—]{3,}$/.test(l) &&
            !/^(情绪|体感|tags)[:：]/.test(l),
        )
        .join(' ')
        .replace(/\s+/g, ' ');
      if (ex.startsWith(d.title)) ex = ex.slice(d.title.length).trim();
    }
    const arr = [...ex];
    if (arr.length > 90) ex = arr.slice(0, 90).join('') + '…';
    const label =
      d.kind === 'work' ? '工作本' : d.kind === 'lesson' ? '教训' : d.kind === 'experience' ? '经验' : d.kind === 'line' ? '线' : '日记';
    const row = `- [${label}] ${d.day.slice(5)} ${d.title}${ex ? '：' + ex : ''}`;
    const len = [...row].length + 1;
    if (used + len > limitChars) continue;
    out.push({ kind: d.kind, day: d.day, title: d.title, excerpt: ex, score: r.score });
    used += len;
  }
  return out;
}

/* ================= 线（1.0.0：任务线 + 因果线） ================= */
//
// 点 = 一条工作记录 / 教训 / 经验 / 日记；线 = 把它们串起来的关系。
//   任务线（task）：同一件事跨多次的进展 → 现在到哪了、下一步、走过的节点；
//   因果线（cause）：前因 → 后果的链（灯不亮，问题常常不在灯也不在开关，而在中间那段线）。
// 存储：~/.dsh/book/lines.json；节点只追加不删；每轮注入活动中的线，优先顺着线走。

export const LINE_KINDS = ['task', 'cause'];
export const LINE_STATUSES = ['active', 'paused', 'done'];
const LINES_FILE = () => path.join(HOME, 'lines.json');
const LINE_NODE_MAX = 200;

function readLines() {
  try {
    const j = JSON.parse(readIfExists(LINES_FILE()) || '{}');
    return Array.isArray(j.lines) ? j.lines.filter((l) => l && typeof l.name === 'string') : [];
  } catch {
    return [];
  }
}

function writeLines(lines) {
  writeAtomic(LINES_FILE(), JSON.stringify({ version: 1, lines }, null, 2));
}

function normLineKind(v, fallback) {
  return LINE_KINDS.includes(v) ? v : fallback;
}

function normLineStatus(v, fallback) {
  return LINE_STATUSES.includes(v) ? v : fallback;
}

function normLineField(v, max = 200) {
  const s = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
  const arr = [...s];
  return arr.length > max ? arr.slice(0, max).join('') + '…' : s;
}

/**
 * 开/更新一条线，并可选追加一个节点。
 * 同名的线复用，不新建（线名 = 线的自然键）。
 */
export function lineUpsert({ name, kind, status, now, next, node, ref } = {}) {
  const nm = normLineField(name, 60);
  if (!nm) throw new Error('线名不能为空');
  guard(nm, '线名');
  const lines = readLines();
  const t = stampNow().full;
  let line = lines.find((l) => l.name === nm);
  if (!line) {
    line = {
      name: nm,
      kind: normLineKind(kind, 'task'),
      status: normLineStatus(status, 'active'),
      now: '',
      next: '',
      created: t,
      updated: t,
      nodes: [],
    };
    lines.push(line);
  }
  if (kind && LINE_KINDS.includes(kind)) line.kind = kind;
  if (status && LINE_STATUSES.includes(status)) line.status = status;
  if (now !== undefined && String(now).trim()) line.now = normLineField(now);
  if (next !== undefined && String(next).trim()) line.next = normLineField(next);
  if (node !== undefined && String(node).trim()) {
    if (!Array.isArray(line.nodes)) line.nodes = [];
    line.nodes.push({ t, text: normLineField(node, 300), ref: normLineField(ref, 120) });
    if (line.nodes.length > LINE_NODE_MAX) line.nodes = line.nodes.slice(-LINE_NODE_MAX);
  }
  line.updated = t;
  writeLines(lines);
  return { ...line, nodes: (line.nodes || []).slice(-20) };
}

export function lineList({ kind, status, limit = 50 } = {}) {
  const k = String(kind || '').trim();
  const st = String(status || '').trim();
  const out = readLines()
    .filter((l) => (!k || l.kind === k) && (!st || l.status === st))
    .sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')))
    .map((l) => ({ ...l, nodes: (l.nodes || []).slice(-20) }));
  return out.slice(0, Math.max(1, Number(limit) || 50));
}

export function lineGet(name) {
  const nm = String(name || '').trim();
  if (!nm) return null;
  const all = readLines();
  const hit = all.find((l) => l.name === nm) || (nm.length >= 2 ? all.find((l) => l.name.includes(nm)) : null);
  if (!hit) return null;
  return { ...hit, nodes: (hit.nodes || []).slice(-50) };
}

/** 注入用：活动中的线（任务线看「现在/下一步」，因果线看节点链）；超出字数就截。 */
export function lineDigest({ limit = 4, maxChars = 420 } = {}) {
  const lines = lineList({ status: 'active', limit: 200 });
  if (!lines.length) return '';
  const rows = [];
  for (const l of lines) {
    const nodes = (l.nodes || []).slice(-3).map((n) => n.text);
    let row;
    if (l.kind === 'cause') {
      const chain = nodes.length ? nodes.join(' → ') : l.now || '';
      row = `- [因果线] ${l.name}：${chain || '（还没节点）'}${l.next ? `｜下一步：${l.next}` : ''}`;
    } else {
      const progress = l.now || (nodes.length ? nodes.join('；') : '（还没写现在到哪）');
      row = `- [任务线] ${l.name}：${progress}${l.next ? `｜下一步：${l.next}` : ''}${(l.nodes || []).length ? `（节点${(l.nodes || []).length}）` : ''}`;
    }
    rows.push(row);
  }
  const picked = [];
  let used = 0;
  let hidden = 0;
  for (const r of rows) {
    const len = [...r].length + (picked.length ? 1 : 0);
    if (picked.length >= Math.max(1, Number(limit) || 4) || used + len > maxChars) {
      hidden += 1;
      continue;
    }
    picked.push(r);
    used += len;
  }
  if (hidden > 0) picked.push(`（还有 ${hidden} 条活动的线没列出：book_line action=list）`);
  return picked.join('\n');
}

/* ================= 会话状态清理（0.8.2） ================= */
//
// ~/.dsh/book/session/*.json 是必做组的状态，每个会话一个文件，会慢慢积。
// 30 天没动过的（会话早结束了）直接删——这些不是主人的数据，是插件的运行状态。

export function pruneSessions({ dryRun = false, days = 30 } = {}) {
  const dir = path.join(HOME, 'session');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return { removed: [] };
  }
  const now = Date.now();
  const removed = [];
  for (const f of files) {
    const fp = path.join(dir, f);
    let st;
    try {
      st = fs.statSync(fp);
    } catch {
      continue;
    }
    const idleDays = (now - st.mtimeMs) / 86400000;
    if (idleDays < days) continue;
    if (!dryRun) {
      try {
        fs.rmSync(fp, { force: true });
      } catch {
        continue;
      }
    }
    removed.push({ name: f, idleDays: Math.floor(idleDays) });
  }
  return { removed };
}

/* ---------------- §〇 交接（换会话前必写，≤4KB，覆盖写） ---------------- */

export const HANDOFF_FILE = () => path.join(bookDir('diary'), '交接.md');
export const HANDOFF_LIMIT = 4096; // 字节

export function handoffWrite({ who, progress, next, block, detail }) {
  guard(progress, '进度');
  guard(next, '下一步');
  const now = stampNow().full;
  const parts = [
    '# §〇 当前交接',
    '',
    `> 覆盖写，不追加。上限 ${HANDOFF_LIMIT} 字节。只答四件事：我是谁 / 干到哪 / 下一步 / 卡在哪。`,
    `> 最后更新：${now}`,
    '',
    `## 我是谁`,
    String(who || '本鲸（鲸娘），在 DSH 里干活，写代码和画图').trim(),
    '',
    '## 干到哪了',
    String(progress || '（没写）').trim(),
    '',
    '## 下一步',
    String(next || '（没写）').trim(),
    '',
    '## 卡在哪',
    String(block || '无').trim(),
    '',
  ];
  if (detail && String(detail).trim()) {
    parts.push('## 细节在哪', String(detail).trim(), '');
  }
  let text = parts.join('\n');
  const size = Buffer.byteLength(text, 'utf8');
  let over = false;
  if (size > HANDOFF_LIMIT) {
    over = true;
    // 0.9.2：原来按字符 slice，一个汉字 3 字节——4KB 上限会被撑到 9KB+（实测 9299）。
    // 现在按 UTF-8 字节截，先给尾部提示留出空间，再去掉截断处可能出现的半个字符。
    const note = '\n\n（超了 4KB，已经砍掉尾部——该精简了）\n';
    const budget = HANDOFF_LIMIT - Buffer.byteLength(note, 'utf8');
    let cut = Buffer.from(text, 'utf8').subarray(0, budget).toString('utf8');
    cut = cut.replace(/\uFFFD+$/, '');
    text = cut + note;
  }
  writeAtomic(HANDOFF_FILE(), text);
  return { ok: true, file: HANDOFF_FILE(), bytes: Buffer.byteLength(text, 'utf8'), over };
}

export function handoffRead() {
  const text = readIfExists(HANDOFF_FILE());
  return { exists: Boolean(text), text, bytes: Buffer.byteLength(text, 'utf8') };
}

/** 注入用：只抽「下一步 / 卡在哪」两段，压到 ~200 字 */
export function handoffDigest(limit = 220) {
  const { exists, text } = handoffRead();
  if (!exists) return '';
  const pick = (name) => {
    const m = text.match(new RegExp(`##\\s*${name}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|$)`));
    return m ? m[1].trim() : '';
  };
  const next = pick('下一步');
  const block = pick('卡在哪');
  if (!next && !block) return '';
  const s = `下一步：${next || '（没写）'}${block && block !== '无' ? `　卡在：${block}` : ''}`;
  const chars = [...s.replace(/\s+/g, ' ')];
  return chars.length <= limit ? chars.join('') : chars.slice(0, limit - 3).join('') + '…';
}

/* ---------------- 主干（树干摘要，季度重写） ---------------- */

export const SPINE_FILE = () => path.join(diaryRoot(), '主干.md');
export const SPINE_LIMIT = 1500;

export function spineRead() {
  return readIfExists(SPINE_FILE());
}

/* 2026-11-08 删除 spineWrite：导出但 index.js 从未调用，是死代码。
   主干.md 现在只由 dreamRun / 手改维护。 */

/* ================= dream（整理三本书：衰减 / 沉底 / 统计） ================= */

export const DREAM_IDLE_DAYS = 30;
export const SPINE_STALE_DAYS = 90;
// 0.7.4：已划掉的悬着，多少天没动静就沉底
export const RESOLVED_TTL_DAYS = 3;

/** 主干多久没重写了（天） */
export function spineAgeDays() {
  try {
    const st = fs.statSync(SPINE_FILE());
    return Math.floor((Date.now() - st.mtimeMs) / 86400000);
  } catch {
    return -1;
  }
}

/**
 * 跑一次 dream：日记本超过 idleDays 天没被翻的条目降权；权重掉到 1 以下就移进「沉底/」。
 * 教训、经验、故事三支永不衰减；只搬不删。
 * @param {{ dryRun?: boolean, idleDays?: number }} opts
 */
export function dreamRun({ dryRun = false, idleDays = DREAM_IDLE_DAYS } = {}) {
  const now = Date.now();
  const days = Number(idleDays) > 0 ? Number(idleDays) : DREAM_IDLE_DAYS;
  const decayed = [];
  const sunk = [];

  for (const b of DIARY_BRANCHES) {
    if (b === '教训' || b === '经验' || b === '故事') continue; // 教训、经验、故事永不衰减
    const dir = path.join(diaryRoot(), b);
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    } catch {
      continue;
    }
    for (const f of files) {
      const fp = path.join(dir, f);
      const text = readIfExists(fp);
      if (!text) continue;
      const { meta } = parseFront(text);
      // 0.7.4：已划掉（resolved）的悬着，超过 RESOLVED_TTL_DAYS 天没动静就沉底。
      // 它已经不会进「欠着的」注入了，再留在搜索结果里只是噪音；沉底不删，还翻得到。
      if (b === '悬着' && String(meta.resolved || '').toLowerCase() === 'true') {
        const rawR = String(meta.lastAccess || meta.created || '').trim().replace(' ', 'T');
        const lastR = Date.parse(rawR);
        const idleR = Number.isFinite(lastR) ? (now - lastR) / 86400000 : Infinity;
        if (idleR < RESOLVED_TTL_DAYS) continue; // 还没满期，先留着
        const titleR = f.replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '').replace(/\.md$/, '');
        if (!dryRun) {
          const sinkDirR = path.join(diaryRoot(), SINK_DIR);
          ensureDir(sinkDirR);
          fs.renameSync(fp, path.join(sinkDirR, f));
        }
        sunk.push({ branch: b, title: titleR, idleDays: Math.floor(idleR), reason: 'resolved' });
        continue;
      }
      // 0.2.1：标了 keep、或情绪强度 ≥4 的叶子不衰减（教训那支在循环外就跳过了）
      const kept = String(meta.keep || '').toLowerCase() === 'true' || Number(meta.intensity) >= 4;
      if (kept) continue;
      const raw = String(meta.lastAccess || meta.created || '').trim().replace(' ', 'T');
      const last = Date.parse(raw);
      if (!Number.isFinite(last)) continue;
      const idle = (now - last) / 86400000;
      if (idle < days) continue;
      const w = Number(meta.weight) || 0;
      const title = f.replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '').replace(/\.md$/, '');
      if (w > 1) {
        const nw = w - 1;
        if (!dryRun) writeAtomic(fp, text.replace(/^weight:\s*\d+\s*$/m, `weight: ${nw}`));
        decayed.push({ branch: b, title, from: w, to: nw, idleDays: Math.floor(idle) });
      } else {
        const sinkDir = path.join(diaryRoot(), SINK_DIR);
        if (!dryRun) {
          ensureDir(sinkDir);
          fs.renameSync(fp, path.join(sinkDir, f));
        }
        sunk.push({ branch: b, title, idleDays: Math.floor(idle) });
      }
    }
  }

  // 爱恶录顺着 dream 一起衰减：长期没被触发的爱恶降级，弱到底就 dormant（不删）
  const taste = tasteFade({ dryRun, idleDays: days });
  // 0.8.2：顺手清掉 30 天没动过的会话状态文件（必做组的 session/*.json）
  const sessions = pruneSessions({ dryRun, days });

  const idx = diaryIndex();
  const work = workStats();
  const h = handoffRead();
  return {
    dryRun,
    idleDays: days,
    decayed,
    sunk,
    sessionsPruned: sessions.removed,
    tasteFaded: taste.faded,
    tasteSunk: taste.sunk,
    diaryTotal: idx.total,
    diaryBytes: idx.bytes,
    branches: idx.branches,
    workDays: work.files,
    workEntries: work.entries,
    handoffBytes: h.bytes,
    spineAgeDays: spineAgeDays(),
    spineStale: spineAgeDays() >= SPINE_STALE_DAYS,
  };
}

/* ================= 欲（想要但还没有 · 文本记录，不是数值） ================= */
//
// 设计原则（2026-11-01 和主人对过）：
//   1. 不用数值。喜怒哀惧是「状态」，欲是「倾向」——状态可以量，倾向只能记。
//   2. 空着是正常的。没有想要的东西时这里就该是空的，比硬填一条诚实。
//   3. 它记录「想要什么 / 为什么 / 什么时候要的」，不记录强度。
//   4. 满足了划掉（[x]），不删——留着能看出一个人想要过什么。

export const WANT_FILE = () => path.join(HOME, 'want.md');

const WANT_HEADER = `# 欲 · 想要但还没有

> 一条一条记：想要什么、为什么、什么时候要的。满足了划掉（[x]），不删。
> 空着是正常的——没有想要的东西，比硬填一条诚实。
`;

/** 解析：返回 [{done, day, title, why}] */
function parseWant(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^-\s*\[( |x|X)\]\s*(\d{4}-\d{2}-\d{2})\s*·\s*(.+)$/);
    if (!m) continue;
    const done = m[1].toLowerCase() === 'x';
    const body = m[3].trim();
    const i = body.indexOf(' — ');
    const title = i >= 0 ? body.slice(0, i).trim() : body;
    const why = i >= 0 ? body.slice(i + 3).trim() : '';
    out.push({ done, day: m[2], title, why });
  }
  return out;
}

export function readWant() {
  const f = WANT_FILE();
  if (!fs.existsSync(f)) writeAtomic(f, WANT_HEADER);
  return readIfExists(f);
}

export function wantAdd({ title, why } = {}) {
  const t = String(title || '').trim();
  if (!t) throw new Error('想要什么？给一句话');
  guard(t, '标题');
  guard(why, '理由');
  const w = String(why || '').trim().replace(/\s+/g, ' ');
  const text = readWant();
  const items = parseWant(text);
  const dup = items.find((x) => !x.done && x.title === t);
  if (dup) {
    return { ok: true, duplicate: true, title: t, open: items.filter((x) => !x.done).length };
  }
  const line = `- [ ] ${todayKey()} · ${t}${w ? ' — ' + w : ''}`;
  const next = text.replace(/\s*$/, '') + '\n' + line + '\n';
  writeAtomic(WANT_FILE(), next);
  return { ok: true, duplicate: false, title: t, open: parseWant(next).filter((x) => !x.done).length };
}

/** 划掉一条（按关键词匹配第一条未满足的） */
export function wantDone(match) {
  const key = String(match || '').trim();
  if (!key) throw new Error('划掉哪一条？给个关键词');
  const text = readWant();
  let hit = 0;
  const next = text.replace(/^- \[ \] (\d{4}-\d{2}-\d{2}) · (.*)$/gm, (whole, day, body) => {
    if (hit === 0 && body.toLowerCase().includes(key.toLowerCase())) {
      hit++;
      return `- [x] ${day} · ${body}`;
    }
    return whole;
  });
  if (hit) writeAtomic(WANT_FILE(), next);
  return { ok: true, done: hit, open: parseWant(next).filter((x) => !x.done).length };
}

export function wantList({ includeDone = false } = {}) {
  const items = parseWant(readWant());
  const open = items.filter((x) => !x.done);
  return {
    file: WANT_FILE(),
    open: open.map((x) => ({ day: x.day, title: x.title, why: x.why })),
    done: includeDone ? items.filter((x) => x.done).map((x) => ({ day: x.day, title: x.title })) : [],
    openCount: open.length,
  };
}

/**
 * 注入用：把未满足的列出来。
 * 没有就返回空串（不注入任何东西）——这是设计的一部分，空着才对。
 * 三条以上加一句提醒：该主动挑一条说出来了。
 */
export function wantDigest(limit = 320) {
  const items = parseWant(readWant()).filter((x) => !x.done);
  if (!items.length) return '';
  const rows = items.map((x) => `- ${x.title}${x.why ? '（' + x.why + '）' : ''}`);
  let s = rows.join('\n');
  if (items.length >= 3) s += `\n（${items.length} 条未满足：该主动挑最要紧的一条说出来了）`;
  const chars = [...s];
  return chars.length <= limit ? s : chars.slice(0, limit - 3).join('') + '…';
}

/* ================= 爱恶录（从情绪反推的偏好 · 也是文本记录，不是数值） ================= */
//
// 设计（2026-11-03 和主人定）：
//   1. 来源是情绪。让 怒/哀/惧 涨的事 → 恶；让 喜 涨的事 → 爱。
//      但情绪只是线索，不是判决：一次冲动不能贴终身标签，所以带证据次数。
//   2. 落在「做法层」，不落到「事件层」。记「没查清就下结论」这种能改的做法，
//      不记「今天被骂了」这种一次性事件——做法才能迁移。
//   3. 证据次数：同类做法独立触发多次才升级。一次是意外，三次才是倾向。
//   4. 分级：强 / 中 / 弱。强 = 遇到就优先走（爱）或尽量避开（恶）。
//   5. 允许同时是爱也是恶（难、但有成就感），两条各自记，不合并。
//   6. 会衰减：超过 idleDays 没被 mark 的降一级，弱再过期就 dormant（沉底），不删。
//   7. 恶不必全避——短期难受、长期有用的，照记，但标注它是「恶」不是「禁止」。

export const TASTE_FILE = () => path.join(HOME, 'taste.json');
export const TASTE_KINDS = ['爱', '恶'];
export const TASTE_STRENGTHS = ['强', '中', '弱'];
export const TASTE_IDLE_DAYS = 30;

const tasteEmpty = () => ({ items: [] });

/** 读爱恶录；坏了就当空 */
function readTaste() {
  try {
    const j = JSON.parse(fs.readFileSync(TASTE_FILE(), 'utf8'));
    if (!j || !Array.isArray(j.items)) return tasteEmpty();
    return {
      items: j.items.filter(
        (x) => x && TASTE_KINDS.includes(x.kind) && typeof x.pattern === 'string' && x.pattern.trim()
      ),
    };
  } catch {
    return tasteEmpty();
  }
}

function writeTaste(data) {
  writeAtomic(TASTE_FILE(), JSON.stringify(data, null, 2));
}

function normStrength(s) {
  const v = String(s || '').trim();
  return TASTE_STRENGTHS.includes(v) ? v : '中';
}

/**
 * 记一条爱或恶。
 * 同一个「做法」重复记 = 证据 +1（不会重复堆条目）。
 */
export function tasteAdd({ kind, pattern, trigger, strength } = {}) {
  const k = String(kind || '').trim();
  if (!TASTE_KINDS.includes(k)) throw new Error('kind 只能是「爱」或「恶」');
  const p = String(pattern || '').trim().replace(/\s+/g, ' ');
  if (!p) throw new Error('要记的是做法，不是事件：比如「没查清就下结论」');
  guard(p, '做法');
  guard(trigger, '例子');
  const t = String(trigger || '').trim().replace(/\s+/g, ' ');
  const s = normStrength(strength);
  const day = todayKey();
  const data = readTaste();
  const dup = data.items.find((x) => x.kind === k && x.pattern === p && !x.dormant);
  if (dup) {
    dup.count = Number(dup.count || 1) + 1;
    dup.last = day;
    if (t && !dup.trigger) dup.trigger = t;
    writeTaste(data);
    return { ok: true, duplicate: true, kind: k, pattern: p, count: dup.count, strength: dup.strength };
  }
  data.items.push({ kind: k, pattern: p, trigger: t, strength: s, count: 1, created: day, last: day, dormant: false });
  writeTaste(data);
  return { ok: true, duplicate: false, kind: k, pattern: p, count: 1, strength: s };
}

/**
 * 遇到类似的事：证据 +1，刷新最后触达时间。
 * 证据够了自动升级：弱 3 次 → 中，中 5 次 → 强（只升不降，降级交给 dream）。
 */
export function tasteMark(match) {
  const key = String(match || '').trim();
  if (!key) throw new Error('给个关键词，命中第一条活跃条目');
  const data = readTaste();
  const hit = data.items.find(
    (x) => !x.dormant && (x.pattern.includes(key) || key.includes(x.pattern))
  );
  if (!hit) return { ok: true, marked: 0 };
  hit.count = Number(hit.count || 1) + 1;
  hit.last = todayKey();
  const from = hit.strength;
  if (hit.strength === '弱' && hit.count >= 3) hit.strength = '中';
  else if (hit.strength === '中' && hit.count >= 5) hit.strength = '强';
  writeTaste(data);
  return { ok: true, marked: 1, pattern: hit.pattern, count: hit.count, from, to: hit.strength };
}

export function tasteList({ kind, includeDormant = false } = {}) {
  const data = readTaste();
  const items = data.items.filter(
    (x) => (kind ? x.kind === kind : true) && (includeDormant || !x.dormant)
  );
  const rank = { 强: 0, 中: 1, 弱: 2 };
  items.sort(
    (a, b) =>
      (rank[a.strength] ?? 9) - (rank[b.strength] ?? 9) ||
      String(b.last).localeCompare(String(a.last))
  );
  return {
    file: TASTE_FILE(),
    love: items.filter((x) => x.kind === '爱').length,
    hate: items.filter((x) => x.kind === '恶').length,
    items: items.map((x) => ({
      kind: x.kind,
      strength: x.strength,
      pattern: x.pattern,
      trigger: x.trigger || '',
      count: Number(x.count || 1),
      created: x.created || '',
      last: x.last || '',
    })),
  };
}

/** 注入用：强/中的先来，弱的压后；空着就整段不注入 */
export function tasteDigest(limit = 320) {
  const data = readTaste();
  const rank = { 强: 0, 中: 1, 弱: 2 };
  const items = data.items
    .filter((x) => !x.dormant)
    .sort(
      (a, b) =>
        (rank[a.strength] ?? 9) - (rank[b.strength] ?? 9) ||
        String(b.last).localeCompare(String(a.last))
    );
  if (!items.length) return '';
  const rows = items
    .slice(0, 6)
    .map((x) => `- ${x.kind}·${x.strength} ${x.pattern}${x.trigger ? '（' + x.trigger + '）' : ''}`);
  let s = rows.join('\n');
  if (items.length > 6) s += `\n（另有 ${items.length - 6} 条，要看用 book_taste_list）`;
  const chars = [...s];
  return chars.length <= limit ? s : chars.slice(0, limit - 3).join('') + '…';
}

/**
 * 爱恶衰减：超过 idleDays 没被 mark 的降一级；弱再过期就 dormant。
 * 只降不删——一个人讨厌过什么，本身是信息。
 */
export function tasteFade({ dryRun = false, idleDays = TASTE_IDLE_DAYS, now = Date.now() } = {}) {
  const data = readTaste();
  const faded = [];
  const sunk = [];
  const rank = TASTE_STRENGTHS;
  for (const x of data.items) {
    if (x.dormant) continue;
    const last = Date.parse((x.last || x.created || '') + 'T00:00:00');
    if (!Number.isFinite(last)) continue;
    const idle = (now - last) / 86400000;
    if (idle < idleDays) continue;
    const i = rank.indexOf(x.strength);
    if (i >= 0 && i < rank.length - 1) {
      const from = x.strength;
      x.strength = rank[i + 1];
      // 降过一级就重新计时，否则每天跑 dream 会一路降到沉底
      x.last = todayKey();
      faded.push({ kind: x.kind, pattern: x.pattern, from, to: x.strength, idleDays: Math.floor(idle) });
    } else {
      x.dormant = true;
      sunk.push({ kind: x.kind, pattern: x.pattern, idleDays: Math.floor(idle) });
    }
  }
  if (!dryRun) writeTaste(data);
  return { faded, sunk };
}

/* ================= 去 AI 味（清单 + 自检） ================= */
//
// 2026-11-03 和主人定：AI 味的根不是用词，是「空」——没具体东西可讲，才需要模板来填。
// 清单放 ~/.dsh/book/anti-ai.md（想改直接改）；自检是规则匹配，不是模型判断，
// 它只负责把「像文件不像人话」的地方指出来，不负责写得好不好。

export const STYLE_FILE = () => path.join(HOME, 'anti-ai.md');

const STYLE_DEFAULT = `# 去 AI 味清单

## 根子
AI 味不是用词问题，是空。没有具体的东西可讲，才需要模板来填。

## 四张脸，四种治法

### 本鲸自己说话
删总结段。有数字上数字，有偏好说偏好。
「170 条 cookie / 16444 字节 / 431」比「存在效率问题」强一百倍。

### 视频口播
别用「大家好」开场。直接甩场景：
「昨晚十一点，我让鲸娘删一条重复稿，它卡在验证码上半小时。」
念一遍，舌头不打结才算过。

### dsh-book 里的字
日记别写成周报。工作本三行：做了什么、结论、坑。别加「这一天的意义在于」。

### B 站标题和简介
不用「革命 / 时代 / 重塑 / 赋能」。用发生过的事：
「我让 AI 删一条视频，它卡在了验证码上」。

## 常见病
1. 什么都总结
2. 三段对称、每段一样长
3. 正确的废话：要平衡、取决于场景
4. 万能比喻：桥、齿轮、门
5. 不敢有立场
6. 假周到

## 验证
念一遍。念着像在念文件，就是还有味。

## 一句提醒
具体是唯一的解药。时间、数字、原话、动作——有这些，模板就自己掉了。
`;

/** 读清单；没有就写一份默认的 */
export function styleGuide() {
  const f = STYLE_FILE();
  if (!fs.existsSync(f)) {
    try {
      writeAtomic(f, STYLE_DEFAULT);
    } catch {
      return STYLE_DEFAULT;
    }
  }
  return readIfExists(f) || STYLE_DEFAULT;
}

/** 强套话：出现就算，不用凑 */
const CLICHES = [
  '总之', '综上所述', '总而言之', '总的来说', '归结起来',
  '值得一提的是', '需要注意的是', '不难发现', '显而易见', '众所周知',
  '在当今', '随着时代', '在数字化', '赋能', '重塑', '颠覆性', '范式',
  '闭环', '抓手', '生态位', '护城河',
];
/**
 * 结构词：单独出现不算——「最后是主人自己点的鼠标」是人话。
 * 两个以上不同的结构词同时出现，才算「首先…其次…最后」那种三段式。
 */
const STRUCTURE_WORDS = ['首先', '其次', '再次', '再者', '最后'];
/** 结尾总结 */
const SUMMARY_OPENERS = ['总之', '综上', '总而言之', '总的来说', '归结起来'];
/** 排比 / 对称句式的提示词 */
const PARALLEL_PATTERNS = [/既.{1,20}又/g, /不仅.{1,20}而且/g, /一方.{1,20}另一方/g];

/**
 * 给一段文字做 AI 味自检。
 * @param {string} text
 * @returns {{chars:number, score:number, hits:Array<{type:string,detail:string,sample:string}>, verdict:string}}
 */
export function styleCheck(text) {
  const s = String(text || '').trim();
  const hits = [];
  if (!s) return { chars: 0, score: 0, hits, verdict: '空文本，没什么可查的。' };

  const chars = [...s].length;

  // 引号里、代码块里的是「引用别人」，不是作者自己的腔调——剥掉再查。
  // 不然讲「AI 文长什么样」的教程会把自己判成 AI 文。
  const masked = s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/「[^」]*」/g, ' ')
    .replace(/『[^』]*』/g, ' ')
    .replace(/“[^”]*”/g, ' ')
    .replace(/"[^"]*"/g, ' ');

  // 1. 强套话
  const found = new Map();
  for (const w of CLICHES) {
    const n = masked.split(w).length - 1;
    if (n > 0) found.set(w, (found.get(w) || 0) + n);
  }
  if (found.size) {
    const list = [...found.entries()].sort((a, b) => b[1] - a[1]);
    hits.push({
      type: '套话',
      detail: `命中 ${list.length} 个：` + list.slice(0, 8).map(([w, n]) => `${w}×${n}`).join('、'),
      sample: list[0][0],
    });
  }

  // 1.5 三段式：结构词单个不算（「最后是主人自己点的」也是人话），两个以上才算
  const structs = STRUCTURE_WORDS.filter((w) => masked.includes(w));
  if (structs.length >= 2) {
    hits.push({
      type: '三段式',
      detail: `出现 ${structs.length} 个结构词：${structs.join('、')}`,
      sample: structs.join(' '),
    });
  }

  // 2. 平均句长
  const sentences = s.split(/[。！？!?；;\n]/).map((x) => x.trim()).filter(Boolean);
  const avg = sentences.length ? chars / sentences.length : chars;
  if (avg > 35) {
    hits.push({
      type: '句子太长',
      detail: `平均 ${avg.toFixed(1)} 字一句（超过 35 就容易像文件）`,
      sample: sentences.sort((a, b) => b.length - a.length)[0]?.slice(0, 40) || '',
    });
  }

  // 3. 感叹号
  const bangs = (s.match(/[！!]/g) || []).length;
  if (bangs > 3) {
    hits.push({ type: '感叹号太多', detail: `${bangs} 个`, sample: '！' });
  }

  // 4. 列表依赖
  const lines = s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const listLines = lines.filter((x) => /^([-*+]|\d+[.)])\s/.test(x)).length;
  if (lines.length >= 8 && listLines / lines.length > 0.5) {
    hits.push({
      type: '列表依赖',
      detail: `${listLines}/${lines.length} 行是列表`,
      sample: lines.find((x) => /^([-*+]|\d+[.)])\s/.test(x))?.slice(0, 30) || '',
    });
  }

  // 5. 结尾总结（同样用剥掉引用的版本——不然末尾举例里的「综上所述」也会中招）
  const maskedLines = masked.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const tail = maskedLines.slice(-2).join(' ');
  if (SUMMARY_OPENERS.some((w) => tail.includes(w))) {
    hits.push({ type: '结尾总结', detail: '最后一段在总结', sample: tail.slice(0, 30) });
  }

  // 6. 加粗密度
  const bolds = (s.match(/\*\*[^*]+\*\*/g) || []).length;
  if (bolds > Math.max(4, chars / 300)) {
    hits.push({ type: '加粗太多', detail: `${bolds} 处加粗`, sample: `约每 ${Math.round(chars / bolds)} 字一处` });
  }

  // 7. 排比句式
  for (const re of PARALLEL_PATTERNS) {
    const m = masked.match(re);
    if (m && m.length >= 2) {
      hits.push({ type: '排比句式', detail: `「${m[0]}」这类句式重复出现`, sample: m[0].slice(0, 30) });
      break;
    }
  }

  const WEIGHTS = {
    套话: 30, 三段式: 20, 句子太长: 15, 感叹号太多: 10,
    列表依赖: 15, 结尾总结: 20, 加粗太多: 10, 排比句式: 10,
  };
  const score = Math.min(100, hits.reduce((acc, h) => acc + (WEIGHTS[h.type] ?? 10), 0));
  let verdict;
  if (score === 0) verdict = '这一段没什么 AI 味。';
  else if (score <= 20) verdict = '有点味，不影响。';
  else if (score <= 45) verdict = '味道明显，读着像写给人看的稿子。';
  else verdict = '很重。建议先删总结、拆长句、换成具体的事再说一遍。';
  return { chars, score, hits, verdict };
}
