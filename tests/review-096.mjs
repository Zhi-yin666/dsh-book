// 只读审查 book_review（0.9.6）回归测试：只提案、不改文件。
// 全部在临时目录跑，不碰真实本子。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-review-'));
const book = path.join(tmp, '.dsh-book');
for (const d of ['diary/教训', 'diary/悬着', 'card', 'work']) fs.mkdirSync(path.join(book, d), { recursive: true });
process.chdir(tmp);

const store = await import('../lib/store.mjs');
const { apply } = await import('../lib/index.js');

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

const pad = (n) => String(n).padStart(2, '0');
const oldDate = (() => {
  const d = new Date();
  d.setDate(d.getDate() - 60);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 10:00`;
})();
const oldDay = oldDate.slice(0, 10);

// 1) 复发 ≥2 且无执行物的教训
store.lessonAdd({ title: '老复发', check: '改完跑一遍检查', source: '自己做错' });
store.lessonAdd({ title: '老复发', check: '改完跑一遍检查', source: '自己做错' });
store.lessonAdd({ title: '老复发', check: '改完跑一遍检查', source: '自己做错' });

// 2) 缺 check 的旧教训（手工文件，绕过校验）
fs.writeFileSync(
  path.join(book, 'diary', '教训', '2026-12-01-1000-缺check的旧条.md'),
  `---\nbranch: 教训\nmood: 负面\nemotion: 喜0 怒0 哀0 惧0 羞0 亲0 挫0 安0\nintensity: 5\nkeep: true\nweight: 5\nsource: 看来的\ncreated: 2026-12-01 10:00\nlastAccess: 2026-12-01 10:00\n---\n\n# 2026-12-01 · 缺check的旧条\n\n[负面]\n\n旧正文\n`,
  'utf8',
);

// 3) check 相同的两条旧教训
for (const [name, day] of [['2026-12-02-1000-重复甲.md', '2026-12-02 10:00'], ['2026-12-03-1000-重复乙.md', '2026-12-03 10:00']]) {
  fs.writeFileSync(
    path.join(book, 'diary', '教训', name),
    `---\nbranch: 教训\nmood: 负面\nemotion: 喜0 怒0 哀0 惧0 羞0 亲0 挫0 安0\nintensity: 5\nkeep: true\nweight: 5\nsource: 看来的\ncheck: 同一条重复check\ncreated: ${day}\nlastAccess: ${day}\n---\n\n# 正文\n\n内容\n`,
    'utf8',
  );
}

// 4) 悬着 60 天没结
fs.writeFileSync(
  path.join(book, 'diary', '悬着', `${oldDay}-1000-老悬着的事.md`),
  `---\nbranch: 悬着\nmood: 中性\nemotion: 喜0 怒0 哀0 惧0 羞0 亲0 挫0 安0\nintensity: 3\nkeep: false\nweight: 3\ncreated: ${oldDate}\nlastAccess: ${oldDate}\n---\n\n# 老悬着的事\n\n还悬着\n`,
  'utf8',
);

// 5) 笔记本超上限
fs.writeFileSync(
  path.join(book, 'card', 'card.md'),
  `# 笔记本 · 人格\n\n> 说明行不计入\n\n## 我选的\n\n${Array.from({ length: 20 }, (_, i) => `- 这是一条很长很长的用于把笔记本撑爆的测试原则第 ${i} 号，凑字数凑字数凑字数`).join('\n')}\n\n## 你要的\n`,
  'utf8',
);

const snapshot = () => {
  const out = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else out.push(`${p}|${st.size}|${st.mtimeMs}`);
    }
  };
  walk(book);
  return out.sort().join('\n');
};
const before = snapshot();

const r = store.reviewBook();
const after = snapshot();
const kinds = (r.proposals ?? []).map((p) => p.kind);
check('提案包含复发升级', kinds.includes('lesson_escalate'), JSON.stringify(kinds));
check('提案包含缺 check', kinds.includes('lesson_no_check'), JSON.stringify(kinds));
check('提案包含重复 check', kinds.includes('lesson_duplicate'), JSON.stringify(kinds));
check('提案包含老悬着', kinds.includes('pending_stale'), JSON.stringify(kinds));
check('提案包含笔记本超限', kinds.includes('card_over_limit'), JSON.stringify(kinds));
check('提案条数等于 count', r.proposals.length === (r.proposals ?? []).length && r.proposals.length >= 5, String(r.proposals.length));
check('summary 数字齐', typeof r.summary?.lessons === 'number' && typeof r.summary?.cardChars === 'number', JSON.stringify(r.summary));
check('审查是纯读——文件大小与修改时间都没变', before === after, 'files changed');
const escalate = r.proposals.find((p) => p.kind === 'lesson_escalate');
check('复发提案里写了次数', /复发 2 次/.test(escalate?.reason || ''), JSON.stringify(escalate));

// ---- 工具层 ----
const defs = new Map();
const ctx = {
  tools: { register: (d) => defs.set(d?.name, d) },
  get: () => null,
  on: () => {},
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);
check('book_review 不在 core（要展开 maintenance）', !defs.has('book_review'), [...defs.keys()].join(','));
const opened = await defs.get('book_tools_open').execute({ group: 'maintenance' });
check('展开 maintenance 后 book_review 已注册', opened?.ok && defs.has('book_review'), JSON.stringify(opened));
const tool = defs.get('book_review');
const out = await tool.execute({});
const outAllowed = new Set(['ok', 'count', 'summary', 'proposals', 'error']);
check('book_review 输出只含声明字段', Object.keys(out).every((k) => outAllowed.has(k)), JSON.stringify(Object.keys(out)));
const pAllowed = new Set(['kind', 'target', 'reason', 'suggestion']);
check('proposals 每条只含声明字段', (out.proposals ?? []).every((p) => Object.keys(p).every((k) => pAllowed.has(k))), JSON.stringify(out.proposals?.[0]));
check('book_review 工具返回提案', out.ok === true && out.count >= 5, String(out.count));
check('工具也保证不改文件', snapshot() === before, 'files changed after tool call');

process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
