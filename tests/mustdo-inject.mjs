// 必做组提醒的注入测试（0.8.0）——不碰真实数据。
// 模拟：一轮有写入、但必做没完成 → turn/end 应安排提醒；
// 必做已完成 → 不再提醒。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-mustdo-inj-'));
fs.mkdirSync(path.join(tmp, '.dsh-book'), { recursive: true });
process.chdir(tmp);

const { apply } = await import('../lib/index.js');
const mustdo = await import('../lib/mustdo.mjs');

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

const handlers = {};
const sections = [];
const defs = new Map();
const ctx = {
  tools: { register: (d) => { defs.set(d?.name, d); return () => defs.delete(d.name); } },
  get: (n) => (n === 'systemPrompt' ? { section: (s) => sections.push(s) } : null),
  on: (evt, fn) => { (handlers[evt] ??= []).push(fn); },
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);

const agent = {
  session: { id: 'inj-sid', header: { origin: 'main' } },
  ctx: { on: (evt, fn) => { (handlers['agent:' + evt] ??= []).push(fn); } },
};

let seq = 0;
const emit = (type, data) => {
  seq += 1;
  const ev = { type, data, seq, time: Date.now() };
  for (const h of handlers['session/event'] ?? []) h(agent.session, ev);
  for (const h of handlers['agent:session/event'] ?? []) h(agent.session, ev);
};
const preStep = async () => {
  let out;
  for (const h of handlers['agent/pre-step'] ?? []) {
    out = await h({ agent, signal: { aborted: false } }, async () => ({
      kind: 'enter',
      messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }],
    }));
  }
  return out;
};
await preStep(); // 第一次 pre-step 把 agent.ctx 的 session/event 挂上

const note = sections.find((s) => s.name === 'book:note');
check('注册了 book:note 兜底段', !!note);

// 第一轮：有写入（用 book_finalize——0.8.1 前它不在 WRITE_TOOLS 里，会漏判），必做未完成
emit('turn/start');
emit('tool/call', { name: 'book_finalize' });
emit('turn/end');
const text1 = note ? String(note.text() ?? '') : '';
check('必做未完成 → 有提醒', text1.includes('收尾必做'), text1);

// 第二轮：先把必做标记完成，再跑一轮有写入的
mustdo.markMustDo('inj-sid', 'book_handoff_write', true);
emit('turn/start');
emit('tool/call', { name: 'book_work_add' });
emit('turn/end');
const text2 = note ? String(note.text() ?? '') : '';
check('必做已完成 → 不再提醒', !text2.includes('收尾必做'), JSON.stringify(text2));

// 第三轮：新会话 + book_lesson_add 写入，验证写工具名单补全
const agent2 = { session: { id: 'inj-sid-2', header: { origin: 'main' } } };
const emit2 = (type, data) => {
  seq += 1;
  const ev = { type, data, seq, time: Date.now() };
  for (const h of handlers['session/event'] ?? []) h(agent2.session, ev);
};
emit2('turn/start');
emit2('tool/call', { name: 'book_lesson_add' });
emit2('turn/end');
const text3 = note ? String(note.text() ?? '') : '';
check('book_lesson_add 也算写入 → 有提醒', text3.includes('收尾必做'), text3);

// 第四轮（0.9.4）：新会话 + 只写 taste（附属记录）→ 不算内容写入，不催必做
const agent3 = { session: { id: 'inj-sid-3', header: { origin: 'main' } } };
const emit3 = (type, data) => {
  seq += 1;
  const ev = { type, data, seq, time: Date.now() };
  for (const h of handlers['session/event'] ?? []) h(agent3.session, ev);
};
emit3('turn/start');
emit3('tool/call', { name: 'book_taste_add' });
emit3('turn/end');
const text4 = note ? String(note.text() ?? '') : '';
check('只写 taste_add 不算内容写入 → 不提醒', !text4.includes('收尾必做'), text4);

// 清理
process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
