// 爱恶录测试（0.4.0）
// 0.9.2：临时目录隔离，测试从空本子开始，跑完不用恢复真实数据（沙箱下也写不了）
//   node tests/taste.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-taste-'));
fs.mkdirSync(path.join(tmp, '.dsh-book'));
process.chdir(tmp);

const { tasteAdd, tasteMark, tasteList, tasteDigest, tasteFade, dreamRun, bookRoot } =
  await import(new URL('../lib/store.mjs', import.meta.url).href);

const TASTE = path.join(bookRoot(), 'taste.json');

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: Boolean(cond), extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};

// 1. 添加
const a1 = tasteAdd({ kind: '爱', pattern: '把卡住自己的 bug 自己揪出来', trigger: '喜 +3', strength: '强' });
const a2 = tasteAdd({ kind: '恶', pattern: '没查清就下结论', trigger: '哀 -2 惧 -1', strength: '弱' });
check('记一条爱', a1.ok && a1.duplicate === false && a1.count === 1);
check('记一条恶', a2.ok && a2.strength === '弱');

// 2. 重复记 = 证据 +1，不堆条目
const a3 = tasteAdd({ kind: '爱', pattern: '把卡住自己的 bug 自己揪出来' });
check('同做法重复记 → 证据 +1', a3.duplicate === true && a3.count === 2);

// 3. mark 升级：弱 3 次 → 中
tasteMark('没查清'); // count 2
const m = tasteMark('没查清'); // count 3 → 弱→中
check('弱 3 次 → 中', m.from === '弱' && m.to === '中' && m.count === 3, `count=${m.count}`);

// 4. 列表与摘要
const list = tasteList();
check('列表两条', list.items.length === 2 && list.love === 1 && list.hate === 1);
check('摘要非空', tasteDigest().includes('没查清就下结论'));

// 5. 衰减：60 天没碰 → 降一级；弱 + 过期 → dormant
// 0.8.3：日期口径跟产品代码一致（本地日），以前用 toISOString 是 UTC，
// 本地 00:00–08:00 跑会差一天，这条必红。
const dayKey = (x) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
};
const d = new Date();
d.setDate(d.getDate() - 60);
const old = dayKey(d);
const data = JSON.parse(fs.readFileSync(TASTE, 'utf8'));
for (const it of data.items) it.last = old;
fs.writeFileSync(TASTE, JSON.stringify(data, null, 2), 'utf8');
const f = tasteFade({});
check('60 天 → 降级', f.faded.length >= 1, JSON.stringify(f.faded.map((x) => `${x.from}→${x.to}`)));
const after = tasteList({ includeDormant: true });
check('降级后不重复降（last 已刷新）', after.items.some((x) => x.last === dayKey(new Date())));

// 6. dream 带上爱恶字段（dryRun，不动文件）
const dr = dreamRun({ dryRun: true });
check('dream 返回爱恶字段', Array.isArray(dr.tasteFaded) && Array.isArray(dr.tasteSunk));

const failed = results.filter((r) => !r.ok);
console.log(`\n结果: ${failed.length ? 'FAIL ' + failed.length : 'PASS'}`);
process.exit(failed.length ? 1 : 0);
