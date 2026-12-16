// 经验（0.9.9）回归测试：经验与教训对称、永不衰减、互相帮助（对应经验跟在教训下）。
// 全部在临时目录跑，不碰真实本子。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-experience-'));
fs.mkdirSync(path.join(tmp, '.dsh-book', 'diary', '教训'), { recursive: true });
process.chdir(tmp);

const store = await import('../lib/store.mjs');
const { apply } = await import('../lib/index.js');

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

// --- store 层 ---
const r1 = store.experienceAdd({
  title: '显存卡住先查进程',
  check: '显存不释放先跑 Get-Counter 查 pid',
  source: '自己试对',
  body: '任务管理器看不到 WSL 占的，Get-Counter 能按 pid 列出。',
});
check('经验写入成功', r1.ok === true && r1.branch === '经验', JSON.stringify(r1));
const dup = store.experienceAdd({ title: '重复', check: '显存不释放先跑 Get-Counter 查 pid' });
check('同 check 经验不重复新建', dup.duplicate === true, JSON.stringify(dup));
store.experienceAdd({ title: '出图先定年龄段', check: '画角色先确认年龄与性格再写词', source: '主人教的', origin: '2026-12-15' });
const list = store.experienceList();
check('两条经验读得回', list.length === 2, JSON.stringify(list.map((x) => x.title)));
check('主人教的排在前面', list[0]?.source === '主人教的', JSON.stringify(list[0]));
check('经验分支在 DIARY_BRANCHES 里', store.DIARY_BRANCHES.includes('经验'), JSON.stringify(store.DIARY_BRANCHES));
check('经验权重固定 5', list.every((x) => x.weight === 5), JSON.stringify(list.map((x) => x.weight)));

// 教训 + 经验互相帮助：经验用 lesson 指回教训
store.lessonAdd({ title: '显存没释放别干等', check: '显存不释放先查 pid 再决定杀谁', source: '自己做错' });
store.experienceAdd({
  title: '查显存用 Get-Counter',
  check: '显存问题先跑 Get-Counter 看 pid 占用',
  source: '自己试对',
  lesson: '显存不释放',
});
const lessonDig = store.lessonDigest();
check('教训清单里出现「对的做法」', lessonDig.includes('↳ 对的做法') && lessonDig.includes('Get-Counter 看 pid'), lessonDig);
const expDig = store.experienceDigest();
check('经验清单单独可注入', expDig.includes('Get-Counter 看 pid') && expDig.includes('对应教训:显存不释放'), expDig);
check('经验清单标主人教的来源', expDig.includes('（主人教的）'), expDig);

// 回忆也能召回经验
const hits = store.recallSearch('显存不释放 Get-Counter 查 pid');
check('自动回忆能召回经验', hits.some((h) => h.kind === 'experience'), JSON.stringify(hits.map((h) => [h.kind, h.title])));
check('自动回忆也能召回教训', hits.some((h) => h.kind === 'lesson'), JSON.stringify(hits.map((h) => [h.kind, h.title])));

// --- 工具层 × 注入段 ---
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
const fin = defs.get('book_finalize');
const expProps = fin?.parameters?.properties?.experience?.properties ?? {};
check('finalize 有 experience 参数', ['title', 'check', 'source', 'origin', 'lesson'].every((k) => expProps[k]), Object.keys(expProps).join(','));
const expSec = sections.find((s) => s.name === 'book:experience');
check('注册了 book:experience 注入段', !!expSec, sections.map((s) => s.name).join(','));
check('经验注入段有内容', expSec && String(expSec.text() ?? '').includes('Get-Counter 看 pid'), expSec ? String(expSec.text()) : '');
check('注入段 order 唯一', new Set(sections.map((s) => s.order)).size === sections.length, JSON.stringify(sections.map((s) => [s.name, s.order])));

await defs.get('book_tools_open').execute({ group: 'lesson' });
const addTool = defs.get('book_experience_add');
const listTool = defs.get('book_experience_list');
check('lesson 组里注册了经验工具', typeof addTool?.execute === 'function' && typeof listTool?.execute === 'function');
const addOut = await addTool.execute({ title: '新的经验', check: '新的做法', source: '看来的' });
const addAllowed = new Set(['ok', 'file', 'day', 'source', 'duplicate', 'lesson', 'error']);
check('book_experience_add 只回声明字段', Object.keys(addOut).every((k) => addAllowed.has(k)), JSON.stringify(addOut));
const listOut = await listTool.execute({});
const itemAllowed = new Set(['title', 'check', 'source', 'origin', 'lesson', 'created']);
check('book_experience_list 只回声明字段', (listOut.items ?? []).every((it) => Object.keys(it).every((k) => itemAllowed.has(k))), JSON.stringify(listOut.items?.[0]));
check('经验列表工具回显条数', listOut.ok === true && listOut.count === 4, JSON.stringify(listOut.count));

// 经验分支不该被 dream 降权/沉底：dreamRun 后经验文件还在原处
const expFile = list.find((x) => x.title === '显存卡住先查进程')?.file;
store.dreamRun({ idleDays: 0 });
check('dream 不动经验（仍在经验目录）', expFile && fs.existsSync(expFile) && expFile.includes(`${path.sep}经验${path.sep}`), String(expFile));

process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
