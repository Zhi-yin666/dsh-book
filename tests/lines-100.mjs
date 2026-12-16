// 线（1.0.0：任务线 + 因果线）回归测试。全部在临时目录跑，不碰真实本子。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-lines-'));
fs.mkdirSync(path.join(tmp, '.dsh-book'), { recursive: true });
process.chdir(tmp);

const store = await import('../lib/store.mjs');
const { apply } = await import('../lib/index.js');
const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

// --- store 层：任务线 ---
const t1 = store.lineUpsert({
  name: '失乐园-YSM裙子',
  kind: 'task',
  now: '参照图定稿，主人自己建模中',
  next: '等主人建模反馈',
  node: '三视图设计稿完成',
  ref: '工作本 18:47',
});
check('任务线写入成功', t1.ok !== false && t1.name === '失乐园-YSM裙子' && t1.kind === 'task', JSON.stringify(t1));
store.lineUpsert({ name: '失乐园-YSM裙子', node: '温柔版参照图定稿', ref: '工作本 19:54' });
const task = store.lineGet('失乐园-YSM裙子');
check('节点追加不覆盖、同线复用', task?.nodes?.length === 2 && task.nodes[1].text === '温柔版参照图定稿', JSON.stringify(task?.nodes));
check('任务线保留 now/next', task?.now === '参照图定稿，主人自己建模中' && task?.next === '等主人建模反馈', JSON.stringify([task?.now, task?.next]));

// --- 因果线 ---
store.lineUpsert({ name: '出图偏幼的因果', kind: 'cause', node: '提示词没写 adult，负面没压 child' });
store.lineUpsert({ name: '出图偏幼的因果', kind: 'cause', node: '角色脸偏幼' });
store.lineUpsert({ name: '出图偏幼的因果', kind: 'cause', node: '加 adult/mature + 负面 teen/child 后转正' });
const cause = store.lineGet('出图偏幼的因果');
check('因果线节点链完整', cause?.nodes?.length === 3 && cause.kind === 'cause', JSON.stringify(cause));

// --- 注入摘要 ---
const dig = store.lineDigest();
check('摘要带任务线', dig.includes('[任务线] 失乐园-YSM裙子') && dig.includes('现在') === false && dig.includes('参照图定稿'), dig);
check('摘要带任务线下一步', dig.includes('下一步：等主人建模反馈'), dig);
check('摘要带因果线箭头链', dig.includes('[因果线] 出图偏幼的因果') && dig.includes('→'), dig);
store.lineUpsert({ name: '已完成的线', kind: 'task', status: 'done', now: '已完成' });
check('done 的线不再注入', !store.lineDigest().includes('已完成的线'), store.lineDigest());

// --- 自动回忆能召回线 ---
const hits = store.recallSearch('出图偏幼 加 adult 转正');
check('自动回忆能召回线', hits.some((h) => h.kind === 'line' && h.title === '出图偏幼的因果'), JSON.stringify(hits.map((h) => [h.kind, h.title])));

// --- 工具层 & 注入段 ---
const defs = new Map();
const sections = [];
const ctx = {
  tools: { register: (d) => defs.set(d?.name, d) },
  get: (n) => (n === 'systemPrompt' ? { section: (s) => sections.push(s) } : null),
  on: () => {},
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);
check('book_line 是常驻（core）工具', defs.has('book_line'), [...defs.keys()].join(','));
const finProps = defs.get('book_finalize')?.parameters?.properties ?? {};
check('book_finalize 有 line 参数', !!finProps.line, Object.keys(finProps).join(','));
const tool = defs.get('book_line');
const openOut = await tool.execute({ action: 'open', name: '新任务线', now: '刚开始', next: '下一步', node: '第一个节点' });
const outAllowed = new Set(['ok', 'count', 'lines', 'error']);
const lineAllowed = new Set(['name', 'kind', 'status', 'now', 'next', 'created', 'updated', 'nodes']);
const nodeAllowed = new Set(['t', 'text', 'ref']);
check('book_line 输出只含声明字段', Object.keys(openOut).every((k) => outAllowed.has(k)) && (openOut.lines ?? []).every((l) => Object.keys(l).every((k) => lineAllowed.has(k)) && (l.nodes ?? []).every((n) => Object.keys(n).every((k) => nodeAllowed.has(k)))), JSON.stringify(openOut));
const addOut = await tool.execute({ action: 'attach', name: '新任务线', node: '第二个节点' });
check('attach 追加节点', addOut.ok === true && addOut.lines?.[0]?.nodes?.length === 2, JSON.stringify(addOut.lines?.[0]?.nodes));
const listOut = await tool.execute({ action: 'list' });
check('list 返回所有线', listOut.ok === true && listOut.count === 4, JSON.stringify(listOut.count));
const sec = sections.find((s) => s.name === 'book:lines');
check('注册了 book:lines 注入段', !!sec && sec.order === 201, sec ? String(sec.order) : 'missing');
check('线注入段有内容', sec && String(sec.text() ?? '').includes('新任务线'), sec ? String(sec.text()) : '');
check('注入段 order 唯一', new Set(sections.map((s) => s.order)).size === sections.length, JSON.stringify(sections.map((s) => [s.name, s.order])));

process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
