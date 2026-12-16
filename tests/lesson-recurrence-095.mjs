// 教训复发计数 + 执行物挂钩（0.9.5）回归测试
// 全部在临时目录跑，不碰真实本子。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-lesson-recur-'));
fs.mkdirSync(path.join(tmp, '.dsh-book', 'diary', '教训'), { recursive: true });
process.chdir(tmp);

const store = await import('../lib/store.mjs');
const { apply } = await import('../lib/index.js');

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

// ---- store 层：重复 check = 复发 +1，不新建条目 ----
store.lessonAdd({ title: '同一类错', check: '改完跑一遍检查', source: '自己做错', body: '第一次' });
const before = store.lessonList({ limit: 500 }).length;
const r1 = store.lessonAdd({ title: '同一类错', check: '改完跑一遍检查', source: '自己做错', body: '第二次' });
check('重复 check 判为 duplicate', r1.duplicate === true, JSON.stringify(r1));
check('第一次复发 → repeat=1', r1.repeat === 1, String(r1.repeat));
check('重复不新建条目', store.lessonList({ limit: 500 }).length === before, String(before));
const r2 = store.lessonAdd({ title: '同一类错', check: '改完跑一遍检查' });
check('第二次复发 → repeat=2', r2.repeat === 2, String(r2.repeat));
check('≥2 次且无执行物 → escalate', r2.escalate === true, JSON.stringify(r2));

const item = store.lessonList({ limit: 500 }).find((x) => x.check === '改完跑一遍检查');
check('列表读回 repeat=2', item?.repeat === 2, JSON.stringify(item));
check('列表读回 lastRepeat 时间', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(item?.lastRepeat || ''), item?.lastRepeat);
check('文件 frontmatter 写了 repeat', /^repeat:\s*2\s*$/m.test(fs.readFileSync(item.file, 'utf8')), fs.readFileSync(item.file, 'utf8').slice(0, 300));

const digest = store.lessonDigest();
check('注入清单标复发次数', digest.includes('复发2次'), digest);
check('清单提示去更高层修', digest.includes('写本子不管用了') && digest.includes('correct'), digest);

// ---- 执行物：挂上之后不再催「没执行物」——重复的同一类错给了 exec 会补写到旧条 ----
store.lessonAdd({ title: '第二条', check: '写文件后读回校验', source: '自己做错' });
const rex = store.lessonAdd({ title: '第二条', check: '写文件后读回校验', exec: 'tools/check-bom.mjs' });
check('重复时报文带 exec', rex.exec === 'tools/check-bom.mjs', JSON.stringify(rex));
check('补写 exec 后 escalate=false', rex.escalate === false, JSON.stringify(rex));
const itemEx = store.lessonList({ limit: 500 }).find((x) => x.check === '写文件后读回校验');
check('exec 写进条目并读回', itemEx?.exec === 'tools/check-bom.mjs', JSON.stringify(itemEx));
const r3 = store.lessonAdd({ title: '第二条', check: '写文件后读回校验' });
check('带执行物的复发不催 escalate', r3.repeat === 2 && r3.escalate === false, JSON.stringify(r3));
const digest2 = store.lessonDigest();
check('清单里带出执行物', digest2.includes('执行物:tools/check-bom.mjs'), digest2);

// ---- 排序：复发 ≥2 且无执行物的排最前 ----
store.lessonAdd({ title: '新的普通条', check: '普通的新教训', source: '自己做错' });
const sorted = store.lessonList({ limit: 500 });
check('复发且无执行物的排最前', sorted[0]?.check === '改完跑一遍检查', JSON.stringify(sorted.map((x) => x.check)));
// 再灌一些普通条，让清单超 10 条，复发条仍必须在注入里
for (let i = 0; i < 10; i += 1) store.lessonAdd({ title: `灌水${i}`, check: `灌水做法${i}` });
const digest3 = store.lessonDigest();
check('超 10 条后复发条仍进注入', digest3.includes('改完跑一遍检查'), digest3.slice(0, 400));

// ---- 工具层：声明字段齐全、输出不多带 ----
const defs = new Map();
const ctx = {
  tools: { register: (d) => defs.set(d?.name, d) },
  get: () => null,
  on: () => {},
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);
const finLessonProps = defs.get('book_finalize')?.parameters?.properties?.lesson?.properties ?? {};
check('finalize lesson 有 exec 参数', !!finLessonProps.exec, Object.keys(finLessonProps).join(','));
await defs.get('book_tools_open').execute({ group: 'lesson' });
const addTool = defs.get('book_lesson_add');
const addProps = addTool?.parameters?.properties ?? {};
check('book_lesson_add 有 exec 参数', !!addProps.exec, Object.keys(addProps).join(','));
const dupOut = await addTool.execute({ title: '同一类错', check: '改完跑一遍检查' });
const addAllowed = new Set(['ok', 'file', 'day', 'source', 'duplicate', 'repeat', 'exec', 'escalate', 'error']);
check('book_lesson_add 输出只含声明字段', Object.keys(dupOut).every((k) => addAllowed.has(k)), JSON.stringify(dupOut));
check('book_lesson_add 回显重复与复发', dupOut.duplicate === true && dupOut.repeat === 3, JSON.stringify(dupOut));
const listTool = defs.get('book_lesson_list');
const listOut = await listTool.execute({ keyword: '改完跑一遍检查' });
const listAllowed = new Set(['title', 'check', 'source', 'origin', 'created', 'repeat', 'exec', 'lastRepeat']);
const hit = listOut.items?.[0] ?? {};
check('book_lesson_list 输出只含声明字段', Object.keys(hit).every((k) => listAllowed.has(k)), JSON.stringify(hit));
check('book_lesson_list 回显 repeat', hit.repeat === 3, JSON.stringify(hit));

// ---- 清理 ----
process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
