// 合并抽样复核（0.8.4）—— 不是功能，是发布前的验收流程
// 用途：拿一段真实的合并记录，人工看模型合并有没有偏。跑出来没问题就是发布依据，有问题就是下个补丁入口。
// 用法：node tools/merge-audit.mjs [最近几条，默认 10]
import { lessonMergeLog } from '../lib/store.mjs';

const n = Number(process.argv[2]) || 10;
const all = lessonMergeLog({ limit: 500 });

if (!all.length) {
  console.log('还没有合并记录。先合并几条，再回来复核。');
  process.exit(0);
}

const sample = all.slice(-n);
console.log(`合并抽样复核：最近 ${sample.length} 次（共 ${all.length} 条记录）\n`);

for (const e of sample) {
  const when = String(e.time || '').slice(0, 16).replace('T', ' ');
  console.log(`[${when}] 合并成「${e.title}」  继承权重 ${e.inheritedWeight ?? '?'}`);
  for (const f of e.from || []) {
    console.log(`    ← ${f.name}（${f.source || '?'}，权重 ${f.weight ?? '?'}）${f.title || ''}`);
  }
  console.log('');
}

console.log('人工看三件事：');
console.log('  1. 合并后的 check 有没有盖住原条目的意思？');
console.log('  2. 有没有把不同类的教训硬并到一起？');
console.log('  3. 合并条少了哪条原条目里的关键约束？');
console.log('合错了怎么拆：删掉合并条，把日志里那些旧条目的 merged: true 去掉。');
