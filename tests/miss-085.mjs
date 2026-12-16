// 0.8.5 测试：漏用/用错日志 + 教训自检去重
//   node tests/miss-085.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-m085-'));
fs.mkdirSync(path.join(tmp, '.dsh-book'), { recursive: true });
process.chdir(tmp);

const store = await import(new URL('../lib/store.mjs', import.meta.url).href);
const miss = await import(new URL('../lib/miss-log.mjs', import.meta.url).href);
const { lessonAdd, lessonList, lessonMerge } = store;
const { addMiss, readMissLog, findMisuse } = miss;

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: Boolean(cond) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};

// ── 漏用日志 ──
addMiss({ kind: 'miss', tool: 'book_handoff_write', scenario: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], detail: '必做未完成' });
const one = readMissLog({ limit: 10 });
check('漏用记了一条', one.length === 1, `count=${one.length}`);
check('场景指纹最多留 8 个', one[0]?.scenario?.length === 8, `len=${one[0]?.scenario?.length}`);
check('工具名记下来了', one[0]?.tool === 'book_handoff_write');

// ── 用错关键词 ──
check('抓到「没用对」', findMisuse('你是不是没用对工具') === '没用对');
check('抓到「忘了用」', findMisuse('你又忘了用那个了') === '忘了用');
check('普通聊天不误报', findMisuse('今天天气不错') === '');
addMiss({ kind: 'misuse', detail: '没用对｜你是不是没用对' });
check('用错也能记', readMissLog({ limit: 10 }).length === 2);

// ── 教训自检去重 ──
const a = lessonAdd({ title: '甲', check: '动作要小，别硬冲', source: '自己做错' });
check('第一次正常写', a.ok && !a.duplicate, JSON.stringify(a.duplicate));
const b = lessonAdd({ title: '乙', check: '动作要小 别硬冲！', source: '主人教的' });
check('同样的 check 判成重复', b.duplicate === true, JSON.stringify(b.duplicate));
check('重复时不新建条目', lessonList({ limit: 50 }).length === 1, `count=${lessonList({ limit: 50 }).length}`);
check('复用旧条目的文件', b.file === a.file);

const c = lessonAdd({ title: '丙', check: '先造红循环再改代码', source: '自己做错' });
check('不同的 check 照常写', c.ok && !c.duplicate && c.file !== a.file);

// 合并条不受去重影响（合并条本来就是要新建的）
const m = lessonMerge({ title: '合并条', check: '动作要小，别硬冲', from: ['甲', '丙'] });
check('合并条不被去重挡住', Boolean(m.file), JSON.stringify(m).slice(0, 80));

const failed = results.filter((r) => !r.ok);
console.log(`\n结果: ${failed.length ? 'FAIL ' + failed.length : 'PASS'}（${results.length} 项）`);
process.exit(failed.length ? 1 : 0);
