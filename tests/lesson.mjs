// 教训机制测试（0.7.6）——**不碰真实数据**。
// 做法：先 chdir 到临时目录、造一个空的 .dsh-book/，再动态 import store。
// 项目隔离（resolveBookHome 从 cwd 往上找 .dsh-book）会把 HOME 指到这个临时目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-lesson-'));
fs.mkdirSync(path.join(tmp, '.dsh-book', 'diary', '教训'), { recursive: true });
process.chdir(tmp);

const store = await import('../lib/store.mjs');
const { apply } = await import('../lib/index.js');

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

// ---- store 层：写入 / 来源 / 清单 ----
store.lessonAdd({ title: '测试一', check: '动作要小', source: '自己做错' });
store.lessonAdd({ title: '测试二', check: '外部经验也要进清单', source: '看来的', origin: '某文档' });
store.lessonAdd({ title: '测试三', check: '主人说的先照做', source: '主人教的' });

const list = store.lessonList();
check('三条都记下了', list.length === 3, JSON.stringify(list.map((x) => x.title)));
check('主人教的排最前', list[0]?.source === '主人教的');
check('来源和出处能读回', list.some((x) => x.source === '看来的' && x.origin === '某文档'));
check('默认来源是「自己做错」', list.filter((x) => x.source === '自己做错').length === 1);

const digest = store.lessonDigest();
check(
  '清单三条 check 都在',
  ['动作要小', '外部经验也要进清单', '主人说的先照做'].every((s) => digest.includes(s)),
  digest,
);
const digestLines = digest.split('\n').filter((l) => l.startsWith('- '));
check('清单条数不超过 10', digestLines.length <= 10, String(digestLines.length));
check('只有 3 条时没有「没列出」提示', !digest.includes('没列出'), digest);

let threw = false;
try {
  store.lessonAdd({ title: '没写做法', check: '' });
} catch {
  threw = true;
}
check('check 为空会拒绝写入', threw);

// ---- 集成层：工具组 / 注入段 / finalize 参数 ----
const defs = new Map();
const sections = [];
const sectionDefs = [];
const ctx = {
  tools: { register: (d) => defs.set(d?.name, d) },
  get: (n) => (n === 'systemPrompt' ? { section: (s) => { sections.push(s.name); sectionDefs.push(s); } } : null),
  on: () => {},
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);

check('教训工具不在 core（要展开 lesson 组才注册）', !defs.has('book_lesson_add') && !defs.has('book_lesson_list'));
check('book:lessons 注入段已注册', sections.includes('book:lessons'));
const sec = sectionDefs.find((s) => s.name === 'book:lessons');
const text = sec ? String(sec.text() ?? '') : '';
check('注入段带出教训句', text.includes('动作要小'), text.slice(0, 120));
check('注入段为空时返回空串（这里非空）', !!text);

const fin = defs.get('book_finalize');
const lp = fin?.parameters?.properties?.lesson?.properties ?? {};
check('finalize 的 lesson 有 source/origin/check', ['source', 'origin', 'check'].every((k) => lp[k]));
check('source 枚举三档', Array.isArray(lp.source?.enum) && lp.source.enum.length === 3);

// ---- 工具 execute 的输出必须只含 schema 声明过的字段 ----
// 2026-11-28 真机踩到：lessonList 多带了 file/name，宿主判 invalid output 把整条结果拒了。
// 测试只测注册不测输出，所以没抓到——补上。
await defs.get('book_tools_open').execute({ group: 'lesson' });
const listTool = defs.get('book_lesson_list');
check('展开 lesson 后 book_lesson_list 已注册', typeof listTool?.execute === 'function');
const r = await listTool.execute({});
const allowed = new Set(['title', 'check', 'source', 'origin', 'created', 'repeat', 'exec', 'lastRepeat']);
check('book_lesson_list 返回条数正确', r.ok === true && r.count === 3, JSON.stringify(r.count));
check(
  'book_lesson_list 每条只有声明字段',
  (r.items ?? []).every((it) => Object.keys(it).every((k) => allowed.has(k))),
  JSON.stringify(r.items?.[0]),
);

// book_lesson_add 同理：lessonAdd 的返回值带 branch/weight 等，直接 return 会被宿主拒
const addTool = defs.get('book_lesson_add');
const ra = await addTool.execute({ title: '测试四', check: '测试四的做法', source: '看来的' });
const addAllowed = new Set(['ok', 'file', 'day', 'source', 'duplicate', 'repeat', 'exec', 'escalate', 'error']);
check('book_lesson_add 只回声明字段', Object.keys(ra).every((k) => addAllowed.has(k)), JSON.stringify(ra));
check('book_lesson_add 写入成功且回显来源', ra.ok === true && ra.source === '看来的');

// ---- 0.7.7：教训不累加心境，普通日记照旧（对照） ----
// 2026-11-29 主人要求：教训只记问题，不该被机制推着把「哀」堆到抑郁。
const moodFile = path.join(store.bookRoot(), 'mood.json');
const moodBefore = fs.existsSync(moodFile) ? fs.readFileSync(moodFile, 'utf8') : null;
store.lessonAdd({ title: '带情绪的教训', check: '别把自己压下去', emotion: { 哀: 8 } });
const moodAfterLesson = fs.existsSync(moodFile) ? fs.readFileSync(moodFile, 'utf8') : null;
check('教训写入不累加心境', moodBefore === moodAfterLesson, `before=${moodBefore} after=${moodAfterLesson}`);

store.diaryAdd({ branch: '相处', title: '普通日记', body: '照常记情绪', emotion: { 喜: 5 } });
const moodAfterDiary = fs.existsSync(moodFile) ? fs.readFileSync(moodFile, 'utf8') : null;
check('普通日记仍然累加心境（对照）', moodAfterDiary !== null && moodAfterDiary !== moodAfterLesson, String(moodAfterDiary));

// ---- 0.7.8：超过 10 条时，主人教的不能被挤掉；超出要有提示 ----
// 2026-11-29 主人定：压短会丢约束，放宽永远不够——改成「长期规则永远在 + 超出显式提示」。
for (let i = 0; i < 8; i += 1) store.lessonAdd({ title: `补${i}`, check: `补的做法${i}`, source: '自己做错' });
const d2 = store.lessonDigest();
const d2lines = d2.split('\n');
check('超过 10 条只列 10 条 + 1 行提示', d2lines.length === 11, String(d2lines.length));
check('主人教的留在第一条', d2lines[0]?.includes('（主人教的）'), d2lines[0]);
check('超出有「还有 N 条没列出」提示', /还有 \d+ 条没列出/.test(d2), d2lines.at(-1));

// ---- 清理 ----
process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
