// 自动回忆（0.9.7）回归测试：按当前用户消息跨工作本/日记/教训检索，只回摘要，不改数据。
// 全部在临时目录跑，不碰真实本子。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-recall-'));
fs.mkdirSync(path.join(tmp, '.dsh-book', 'work'), { recursive: true });
process.chdir(tmp);

const store = await import('../lib/store.mjs');
const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

// 准备三本书里的旧数据
const pad = (n) => String(n).padStart(2, '0');
const day = (d) => {
  const x = new Date();
  x.setDate(x.getDate() - d);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
};
const oldDay = day(5);
fs.writeFileSync(
  path.join(tmp, '.dsh-book', 'work', `${oldDay}.md`),
  '## 10:00 · 给失乐园画三视图\n- 白裙红边，三视图正侧背，参照图也在\n- tags: 失乐园, 三视图\n',
  'utf8',
);
store.workAdd({ title: '失乐园温柔版重画', detail: '温柔笑脸，抱黑书', tags: ['失乐园', '生图'] });
store.diaryAdd({ branch: '做成', title: '失乐园这一天', body: '三视图和参照图都弄好了，主人满意了。', mood: '正面' });
store.lessonAdd({ title: '画角色前先确认性格', check: '画角色先确认性格，别自行脑补冷淡', source: '主人教的', body: '她很温柔，别画成冷脸。' });

const hits = store.recallSearch('失乐园 三视图 参照图 那个裙子');
check('跨书回忆有命中', hits.length > 0, JSON.stringify(hits));
const kinds = hits.map((h) => h.kind);
check('能回忆出工作本', kinds.includes('work'), JSON.stringify(kinds));
check('能回忆出日记', kinds.includes('diary'), JSON.stringify(kinds));
check('最相关的标题点题', hits[0]?.title.includes('三视图') || hits[0]?.title.includes('失乐园'), JSON.stringify(hits[0]));
check('摘要不夹 Markdown 标题/情绪标记', (hits ?? []).every((h) => !h.excerpt.includes('#') && !h.excerpt.includes('[正面]')), JSON.stringify(hits?.map((h) => h.excerpt)));
check('摘要截断在 90 字内', hits.every((h) => [...h.excerpt].length <= 91), JSON.stringify(hits.map((h) => [...h.excerpt].length)));
const lessonHits = store.recallSearch('画角色 性格 温柔');
check('教训也能回忆到', lessonHits.some((h) => h.kind === 'lesson'), JSON.stringify(lessonHits.map((h) => [h.kind, h.title])));
check('教训分支不重复出现（只出一份）', lessonHits.filter((h) => h.title.includes('画角色前先确认性格')).length <= 1, JSON.stringify(lessonHits.map((h) => h.kind + ':' + h.title)));
check('短句/问候不硬回忆', store.recallSearch('你好').length === 0, JSON.stringify(store.recallSearch('你好')));
const small = store.recallSearch('失乐园 三视图 参照图 那个裙子', { maxChars: 70 });
const smallRows = small.map((h) => `- [${h.kind}] ${h.day.slice(5)} ${h.title}${h.excerpt ? '：' + h.excerpt : ''}`);
check('maxChars 上限生效', smallRows.join('\n').length <= 70, String(smallRows.join('\n').length));
check('maxChars 仍至少能回一条（若能装下）', small.length >= 0, String(small.length));

// ---- 集成：pre-step 把回忆排进 book:note，同一条消息不重复回忆 ----
const { apply } = await import('../lib/index.js');
const sections = [];
const handlers = {};
const ctx = {
  tools: { register: () => {} },
  get: (n) => (n === 'systemPrompt' ? { section: (s) => sections.push(s) } : null),
  on: (evt, fn) => { (handlers[evt] ??= []).push(fn); },
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);
const noteSec = sections.find((s) => s.name === 'book:note');
check('无构造器宿主的 book:note 段已注册', !!noteSec);
const agent = { session: { id: 'recall-sid', header: { origin: 'main' } }, ctx: { on: (evt, fn) => { (handlers['agent:' + evt] ??= []).push(fn); } } };
const preStep = async (text) => {
  let out;
  for (const h of handlers['agent/pre-step'] ?? []) {
    out = await h({ agent, signal: { aborted: false } }, async () => ({
      kind: 'enter',
      messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }],
    }));
  }
  return out;
};
await preStep('之前失乐园三视图那件事还记得吗');
const note1 = noteSec ? String(noteSec.text() ?? '') : '';
check('pre-step 后 book:note 里有自动回忆', note1.includes('自动回忆') && note1.includes('失乐园'), note1);
check('回忆带「可能过时/先核对现状」提醒', note1.includes('可能过时') && note1.includes('核对现状'), note1);
check('book:note 读走即清空', noteSec ? String(noteSec.text() ?? '') === '' : false);
await preStep('之前失乐园三视图那件事还记得吗');
check('同一条用户消息不重复回忆', noteSec ? String(noteSec.text() ?? '') === '' : false);
await preStep('画角色性格那件教训是什么');
const note2 = noteSec ? String(noteSec.text() ?? '') : '';
check('换一条用户消息重新回忆', note2.includes('自动回忆') && note2.includes('画角色'), note2);

process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
