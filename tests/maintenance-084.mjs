// 0.8.4 维护螺丝测试：合并日志 / 权重继承 / 压制日志 / 共享底座
//   node tests/maintenance-084.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-m084-'));
const projectDir = path.join(tmp, 'proj');
fs.mkdirSync(path.join(projectDir, '.dsh-book'), { recursive: true });
const fakeHome = path.join(tmp, 'home');
fs.mkdirSync(path.join(fakeHome, '.dsh', 'book', 'shared'), { recursive: true });
fs.writeFileSync(
  path.join(fakeHome, '.dsh', 'book', 'shared', 'rules.md'),
  '- 改配置前先查书\n- 工具命中优先\n# 这是注释，不该被读\n',
  'utf8',
);
process.env.USERPROFILE = fakeHome;
process.env.HOME = fakeHome;
process.chdir(projectDir);

const store = await import(new URL('../lib/store.mjs', import.meta.url).href);
const emo = await import(new URL('../lib/emotion.mjs', import.meta.url).href);
const {
  lessonAdd,
  lessonList,
  lessonMerge,
  lessonMergeLog,
  lessonDigest,
  sharedRules,
} = store;
const { bumpEmotion, readSuppressLog } = emo;

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: Boolean(cond) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};

// ── 1. 合并日志 + 权重继承 ──
const a = lessonAdd({ title: '甲', check: '动作要小', source: '自己做错', weight: 8 });
const b = lessonAdd({ title: '乙', check: '先造红循环', source: '自己做错', weight: 3 });
check('两条教训写进去了', Boolean(a.file && b.file));

const m = lessonMerge({ title: '合并条', check: '动作小且先造红循环', from: ['甲', '乙'] });
check('合并成功', m.merged.length === 2, JSON.stringify(m.merged));
check('继承最高权重 8', m.inheritedWeight === 8, `inherited=${m.inheritedWeight}`);

const mergedItem = lessonList({ limit: 50 }).find((x) => x.title === '合并条');
check('合并条入库且权重 8', mergedItem && mergedItem.weight === 8, `weight=${mergedItem?.weight}`);

const log = lessonMergeLog({ limit: 10 });
check('合并日志有 1 条', log.length === 1, `count=${log.length}`);
check('日志里保留了原始条目名', log[0]?.from?.length === 2 && log[0].from.every((x) => x.name), JSON.stringify(log[0]?.from));
check('日志记了合并条标题', log[0]?.title === '合并条');

// ── 2. 压制日志 ──
bumpEmotion({ 喜: 10 }, '测试：把喜写满');
const before = readSuppressLog({ limit: 10 }).length;
bumpEmotion({ 怒: 2 }, '测试：喜满时加怒');
const afterLog = readSuppressLog({ limit: 10 });
check('压制时写了日志', afterLog.length === before + 1, `before=${before} after=${afterLog.length}`);
check('日志记了原因', String(afterLog.at(-1)?.reason || '').includes('喜满'));
check('日志里能看到被压的增量', Number(afterLog.at(-1)?.inc?.怒) > 0);

// ── 3. 共享底座 ──
const rules = sharedRules();
check('共享规矩读到 2 条', rules.length === 2, JSON.stringify(rules));
check('注释行被过滤', !rules.some((r) => r.startsWith('#')));
check('共享规矩不进项目条目（只读）', lessonList({ limit: 50 }).every((x) => !x.check.includes('工具命中优先')));

const digest = lessonDigest({ limit: 10 });
check('注入里有共享规矩段', digest.includes('【共享规矩（只读，跨项目）】'));
check('注入里带出规矩内容', digest.includes('改配置前先查书'));

const failed = results.filter((r) => !r.ok);
console.log(`\n结果: ${failed.length ? 'FAIL ' + failed.length : 'PASS'}（${results.length} 项）`);
process.exit(failed.length ? 1 : 0);
