// 0.7.3 工具组生命周期测试
// 只读：不写任何真实数据（不调用任何 book_* 写工具）
import { apply } from '../lib/index.js';

const defs = new Map();
const handlers = {};
const ctx = {
  tools: {
    register: (d) => {
      defs.set(d?.name, d);
      // 假宿主：返回一个注销函数，模拟真实 API
      return () => defs.delete(d.name);
    },
  },
  get: () => null,
  on: (evt, fn) => { (handlers[evt] ??= []).push(fn); },
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);

const session = { id: 'ttl-test', header: { origin: 'main' } };
let seq = 0;
const emit = (type, data = {}) => {
  seq += 1;
  const ev = { type, data, seq, time: Date.now() };
  for (const h of handlers['session/event'] ?? []) h(session, ev);
};

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

// core 起步应有 6 个
check('起步 core = 6 个工具', defs.size === 6, [...defs.keys()].join(','));

// 展开 diary 组
const open = defs.get('book_tools_open');
const before = defs.size;
const r = await open.execute({ group: 'diary' });
check('展开 diary 成功', r.ok === true && r.opened.length === 3, JSON.stringify(r.opened));
check('展开后工具数 +3', defs.size === before + 3, `${before} -> ${defs.size}`);
check('展开后 diary 工具有了', defs.has('book_diary_read'));

// 走一轮，然后用一次 diary 工具 -> 应刷新使用轮次
emit('turn/start');
emit('tool/call', { name: 'book_diary_read' });
emit('turn/end');

// 再空走 2 轮（Ttl 默认 3：用完那次算第 1 轮，再过 2 轮不够 3，不该收）
emit('turn/start'); emit('turn/end');
emit('turn/start'); emit('turn/end');
check('3 轮内不收', defs.has('book_diary_read'), '仍应存在');

// 再空走一轮 -> 累计到 3，应收
emit('turn/start'); emit('turn/end');
check('超时后被收回', !defs.has('book_diary_read'), '应已注销');
check('收回后回落到 core 数', defs.size === 6, String(defs.size));

// 收回后还能再次展开（定义放回了 deferred）
const r2 = await open.execute({ group: 'diary' });
check('收回后可再次展开', r2.ok === true && r2.opened.length === 3, JSON.stringify(r2.opened));

console.log('当前工具:', [...defs.keys()].join(', '));
console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
