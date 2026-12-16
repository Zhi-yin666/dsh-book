// 必做组「状态认定」测试（0.8.0）——不碰真实数据。
// 覆盖：状态读写 / 半通过 / 落盘隔离 / 配置校验（非 core 剔除）/ 工具集成（成功、没写交接）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-mustdo-'));
fs.mkdirSync(path.join(tmp, '.dsh-book'), { recursive: true });
process.chdir(tmp);

const mustdo = await import('../lib/mustdo.mjs');
const { apply } = await import('../lib/index.js');

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

// ---- store 层：状态读写 ----
const sid = 'test-session-1';
check('初始未完成', mustdo.pendingMustDo(sid, ['book_handoff_write']).length === 1);
mustdo.markMustDo(sid, 'book_handoff_write', true);
check('计入后完成', mustdo.pendingMustDo(sid, ['book_handoff_write']).length === 0);
check('done 计数为 1', mustdo.readMustDo(sid).checks.book_handoff_write.done === 1);

mustdo.markMustDo(sid, 'book_handoff_write', false, '半通过');
const c = mustdo.readMustDo(sid).checks.book_handoff_write;
check('不计入只加 incomplete', c.done === 1 && c.incomplete === 1, JSON.stringify(c));
check('另一个会话读不到这条', mustdo.pendingMustDo('other-sid', ['book_handoff_write']).length === 1);

// ---- 配置校验：必做工具必须在 core ----
const warns = [];
const defs = new Map();
const ctx = {
  tools: { register: (d) => defs.set(d?.name, d) },
  get: () => null,
  on: () => {},
  effect: () => {},
  logger: { info() {}, warn: (m) => warns.push(String(m)), error() {}, debug() {} },
};
fs.writeFileSync(
  path.join(tmp, '.dsh-book', 'config.json'),
  JSON.stringify({ mustDo: ['book_handoff_write', 'book_lesson_add'] }),
  'utf8',
);
apply(ctx);
check('非 core 的必做被剔除并 warn', warns.some((w) => w.includes('book_lesson_add')), warns.join(' | '));

// ---- 工具集成：交接写成功 = 计入 ----
const hw = defs.get('book_handoff_write');
check('book_handoff_write 在 core', !!hw);
const sid2 = 'test-session-2';
const r = await hw.execute({ progress: '干到哪', next: '下一步' }, { agent: { session: { id: sid2 } } });
check('交接写入成功', r.ok === true, JSON.stringify(r));
check('成功后必做计入', mustdo.pendingMustDo(sid2, ['book_handoff_write']).length === 0);

// ---- 工具集成：finalize 调了但没写交接 = 半通过 ----
const fin = defs.get('book_finalize');
const sid3 = 'test-session-3';
await fin.execute({ work: { title: '只写工作本' } }, { agent: { session: { id: sid3 } } });
check('调了收尾但没写交接 → 不计入', mustdo.pendingMustDo(sid3, ['book_handoff_write']).length === 1);
await fin.execute({ handoff: { progress: 'x', next: 'y' } }, { agent: { session: { id: sid3 } } });
check('收尾里写了交接 → 计入', mustdo.pendingMustDo(sid3, ['book_handoff_write']).length === 0);

// ---- 清理 ----
process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c2) => c2[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
