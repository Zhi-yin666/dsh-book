// 0.7.5：book:groups 注入段的内容测试
// 只读，不写任何真实数据
import { apply } from '../lib/index.js';

const defs = new Map();
const sections = [];
const ctx = {
  tools: { register: (d) => { defs.set(d?.name, d); return () => defs.delete(d.name); } },
  get: (name) => (name === 'systemPrompt' ? { section: (s) => sections.push(s) } : null),
  on: () => {},
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);

const checks = [];
const check = (n, ok, x = '') => checks.push([n, !!ok, x]);

const sec = sections.find((s) => s.name === 'book:groups');
check('注册了 book:groups 段', !!sec);
check('order 是 208', sec?.order === 208, String(sec?.order));

const t0 = String(sec?.text?.() ?? '');
check('初始注入有内容', t0.length > 0, t0);
check('初始列出 7 组', /还有 7 组收起中/.test(t0), t0);
check('提示了展开方法', /book_tools_open/.test(t0), t0);

// 展开 diary 之后应少一组
await defs.get('book_tools_open').execute({ group: 'diary' });
const t1 = String(sec?.text?.() ?? '');
check('展开一组后变成 6 组', /还有 6 组收起中/.test(t1), t1);
check('diary 不再出现在列表里', !/：diary、|、diary|：diary（/.test(t1), t1);

// 全部展开后应为空
for (const g of ['lesson', 'work', 'want', 'taste', 'style', 'maintenance']) {
  await defs.get('book_tools_open').execute({ group: g });
}
const t2 = String(sec?.text?.() ?? '');
check('全展开后整段不出现', t2 === '', JSON.stringify(t2));

console.log('--- 初始注入 ---');
console.log(t0);
console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
