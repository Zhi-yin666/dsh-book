// 八维情绪 + 事件化 + 关系值 的本地测试（在临时 .dsh-book 里跑，不碰真实本子）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'book-emo-'));
fs.mkdirSync(path.join(tmp, '.dsh-book'), { recursive: true });
process.chdir(tmp);

const emo = await import('../lib/emotion.mjs');
const rel = await import('../lib/relation.mjs');

let pass = 0;
const ok = (name, fn) => { fn(); pass += 1; console.log('PASS  ' + name); };

ok('八维：缺的补 0', () => {
  const e = emo.normalizeEmotion({ 喜: 3, 羞: 2 });
  assert.equal(e.喜, 3);
  assert.equal(e.羞, 2);
  assert.equal(e.怒, 0);
  assert.equal(e.安, 0);
});

ok('bumpEmotion 带原因写进 events', () => {
  const r = emo.bumpEmotion({ 喜: 4, 亲: 2 }, '主人夸本鲸说话不 AI 了');
  assert.ok(r.after.喜 >= 4, JSON.stringify(r.after));
  const m = emo.readMood();
  assert.ok(Array.isArray(m.events) && m.events.length >= 1);
  const last = m.events[m.events.length - 1];
  assert.equal(last.reason, '主人夸本鲸说话不 AI 了');
});

ok('describeMood 带最近原因', () => {
  const d = emo.describeMood(emo.decayMood(emo.readMood()));
  assert.ok(d.includes('主调'), d);
  assert.ok(d.includes('最近'), d);
});

ok('爽快：事件最多留 5 条', () => {
  for (let i = 0; i < 8; i++) emo.bumpEmotion({ 安: 0.2 }, '第' + i + '条');
  const m = emo.readMood();
  assert.ok(m.events.length <= 5, String(m.events.length));
});

ok('关系值默认 50，加 2 变 52', () => {
  const r0 = rel.readRelation();
  assert.equal(r0.value, 50);
  const r1 = rel.bumpRelation(2, '一起把图做完了');
  assert.equal(r1.after, 52);
  const d = rel.describeRelation();
  assert.ok(d.includes('52'), d);
});

ok('关系值夹在 0-100', () => {
  rel.bumpRelation(100, '过大');
  assert.equal(rel.readRelation().value, 100);
  rel.bumpRelation(-200, '过小');
  assert.equal(rel.readRelation().value, 0);
});

console.log(`\n结果: PASS（${pass} 项）`);
