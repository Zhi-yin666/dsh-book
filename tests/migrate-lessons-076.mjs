// 0.7.6 数据迁移：给已有教训补 source / check（只补缺的，不覆盖）。
// ⚠️ 会写真实数据（~/.dsh/book/diary/教训/）。跑之前先备份目录。
// 用法：node tests/migrate-lessons-076.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const dir = path.join(os.homedir(), '.dsh', 'book', 'diary', '教训');

// 按文件名前缀对应；内容读过正文后提炼的一句「下次该怎么做」
const PLAN = {
  '2026-10-26-2147': {
    source: '自己做错',
    check: 'ComfyUI 现起现用，出完图就关，别挂着占显存',
  },
  '2026-11-13-1847': {
    source: '自己做错',
    check: '名字、称呼、关系这类「我是谁」的问题，02 号记忆和日记本都要翻过再开口',
  },
  '2026-11-24-1948': {
    source: '自己做错',
    check: '没碰过的作品/角色先问清实际设定，别拿别的领域的常识补',
  },
  '2026-11-24-2125': {
    source: '自己做错',
    check: '被指出问题别往反方向拧到底：结果说清、过程不直播，中间状态自己判断',
  },
  '2026-11-26-2034': {
    source: '自己做错',
    check: '时间、日期、版本号先看文件时间戳或会话记录，别凭感觉补',
  },
};

const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
let changed = 0;
const report = [];

for (const f of files) {
  const full = path.join(dir, f);
  const raw = fs.readFileSync(full, 'utf8');
  const prefix = f.slice(0, 15);
  const plan = PLAN[prefix];
  if (!plan) {
    report.push(`SKIP  ${f}（没有对应计划）`);
    continue;
  }
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) {
    report.push(`SKIP  ${f}（没有 frontmatter）`);
    continue;
  }
  const meta = Object.fromEntries(
    m[1].split(/\r?\n/).map((line) => {
      const i = line.indexOf(':');
      return i > 0 ? [line.slice(0, i).trim(), line.slice(i + 1).trim()] : ['', ''];
    }),
  );
  const add = [];
  if (!meta.source) add.push(`source: ${plan.source}`);
  if (!meta.check) add.push(`check: ${plan.check}`);
  if (!add.length) {
    report.push(`SKIP  ${f}（已有 source/check）`);
    continue;
  }
  // 插在 frontmatter 的 weight 行后（没有 weight 就插最后）
  const lines = m[1].split(/\r?\n/);
  const wi = lines.findIndex((l) => l.startsWith('weight:'));
  const at = wi >= 0 ? wi + 1 : lines.length;
  lines.splice(at, 0, ...add);
  const out = '---\n' + lines.join('\n') + '\n---\n' + raw.slice(m[0].length);
  const tmp = full + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, out, 'utf8');
  fs.renameSync(tmp, full);
  changed++;
  report.push(`DONE  ${f}  +${add.join('  +')}`);
}

console.log(report.join('\n'));
console.log(`\n改动 ${changed} 个文件。`);
