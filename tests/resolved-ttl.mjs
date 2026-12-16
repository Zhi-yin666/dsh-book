// 0.7.4 已解决悬着的沉底测试（0.7.10 起用临时目录，不再碰真实数据）
// 做法：chdir 到临时目录 + 造 .dsh-book/diary/悬着/，把假条目放在那，
// 用 dryRun 跑一次 dream（dryRun 不写盘），最后整个临时目录删掉。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-resolved-'));
fs.mkdirSync(path.join(tmp, '.dsh-book', 'diary', '悬着'), { recursive: true });
process.chdir(tmp);

const { dreamRun, RESOLVED_TTL_DAYS } = await import('../lib/store.mjs');

const dir = path.join(tmp, '.dsh-book', 'diary', '悬着');
const name = '2026-01-01-0000-测试用例-可删除.md';
const fp = path.join(dir, name);

const ago = new Date(Date.now() - (RESOLVED_TTL_DAYS + 1) * 86400000);
const stamp = ago.toISOString().slice(0, 16).replace('T', ' ');
fs.writeFileSync(
  fp,
  [
    '---',
    'branch: 悬着',
    'mood: 中性',
    'emotion: 喜0 怒0 哀0 惧0',
    'intensity: 3',
    'keep: true',
    'resolved: true',
    `created: ${stamp}`,
    `lastAccess: ${stamp}`,
    'weight: 4',
    '---',
    '',
    '# 测试用例（可删除）',
    '',
    '这条只用于验证 0.7.4 的已解决悬着沉底逻辑，测试完临时目录会整个删掉。',
    '',
  ].join('\n'),
  'utf8',
);

const checks = [];
const check = (n, ok, x = '') => checks.push([n, !!ok, x]);

const r = dreamRun({ dryRun: true });
const hit = (r.sunk ?? []).find((s) => s.title.includes('测试用例-可删除'));
check('已解决的悬着被判定为沉底', !!hit, JSON.stringify(r.sunk ?? []));
check('沉底原因标为 resolved', hit?.reason === 'resolved', hit?.reason ?? '');

// 反向：满期内的已解决条目不该沉（用今天的日期造一条）
const fresh = path.join(dir, '2026-01-01-0001-测试用例-新鲜.md');
const nowStamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
fs.writeFileSync(
  fresh,
  ['---', 'branch: 悬着', 'resolved: true', `created: ${nowStamp}`, `lastAccess: ${nowStamp}`, 'weight: 3', '---', '', '# 测试用例（可删除）新鲜', ''].join('\n'),
  'utf8',
);
const r2 = dreamRun({ dryRun: true });
const hit2 = (r2.sunk ?? []).find((s) => s.title.includes('测试用例-新鲜'));
check('未满 3 天的已解决条目不沉', !hit2, hit2 ? JSON.stringify(hit2) : '');

// 清理：整个临时目录，真实本子没被碰过
process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`RESOLVED_TTL_DAYS = ${RESOLVED_TTL_DAYS}`);
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
