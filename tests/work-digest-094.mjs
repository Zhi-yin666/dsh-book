// 工作本注入摘要 0.9.4 的回归测试
// 验证：不再用体感抢字数；最近三天的标题都要在；过去的内容报数量并给出翻法；
// 缺省上限内不超字数；装不下时给出「被挤掉几条」而不是悄悄消失。
// 全部跑在临时目录，不碰真实本子。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-work-digest-'));
const book = path.join(tmp, '.dsh-book');
const workDir = path.join(book, 'work');
fs.mkdirSync(workDir, { recursive: true });
process.chdir(tmp);

const { workAdd, workSearch, workDigest } = await import('../lib/store.mjs');

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

const dayKey = (daysAgo) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// 六天前的一条旧记录（三天窗口外）
const oldDay = dayKey(6);
fs.writeFileSync(
  path.join(workDir, `${oldDay}.md`),
  '## 10:00 · 旧任务：修启动脚本\n- 旧内容：改坏过一次，别再用那个写法\n- 体感: 这段也不该进注入\n',
  'utf8',
);

// 今天三条
workAdd({ title: '今日任务甲', detail: '甲的详情：关键结论在这里', feel: '体感词不该进注入' });
workAdd({ title: '今日任务乙', detail: '乙的详情内容' });
workAdd({ title: '今日任务丙' });

const d = workDigest();
check('三条标题都在摘要里', ['今日任务甲', '今日任务乙', '今日任务丙'].every((t) => d.includes(t)), d);
check('体感不进注入', !d.includes('体感词不该进注入'), d);
check('有余量时补一句正文摘要', d.includes('甲的详情：关键结论在这里'), d);
check('窗口外只报数量，不塞正文', d.includes('更早 1 条') && !d.includes('旧任务：修启动脚本'), d);
check('给出翻过去的入口', d.includes('book_tools_open') && d.includes('book_work_search'), d);
check('摘要不超过默认 800 字', [...d].length <= 800, String([...d].length));

// 旧内容真的能搜到
const oldHits = workSearch('旧任务 启动脚本');
check('过去的内容搜得到', oldHits.length > 0 && oldHits[0].title.includes('旧任务'), JSON.stringify(oldHits));
const oldDetailHits = workSearch('改坏过一次');
check('过去的内容按详情也能搜到', oldDetailHits.length > 0, JSON.stringify(oldDetailHits));

// 灌满：今天再写 30 条，摘要必须仍守上限，且明说「窗口内被挤掉几条」
for (let i = 0; i < 30; i += 1) {
  workAdd({ title: `压测条目 ${String(i).padStart(2, '0')} 标题显得长一些凑字数`, detail: '详情' });
}
const big = workDigest();
check('灌满后仍不超过 800 字', [...big].length <= 800, String([...big].length));
check('灌满后包含最新条目', big.includes('压测条目 29'), big.slice(0, 200));
check('灌满后明说被挤掉几条', big.includes('窗口内还有') && big.includes('book_work_search'), big);

// 自定义小上限：不能崩，也不能超
const tiny = workDigest({ workInjectLimit: 160 });
check('小上限下不超字数', [...tiny].length <= 160, String([...tiny].length));

process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
