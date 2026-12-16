// 工具分组配置驱动测试（0.7.9）——不碰真实数据。
// 做法：chdir 到临时目录、造 .dsh-book/config.json，再多次 apply 假宿主。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-groups-'));
fs.mkdirSync(path.join(tmp, '.dsh-book'), { recursive: true });
process.chdir(tmp);

const { apply } = await import('../lib/index.js');
const configFile = path.join(tmp, '.dsh-book', 'config.json');
const writeConfig = (obj) => fs.writeFileSync(configFile, JSON.stringify(obj), 'utf8');

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

const makeCtx = () => {
  const defs = new Map();
  const ctx = {
    tools: { register: (d) => { defs.set(d?.name, d); return () => defs.delete(d.name); } },
    get: (n) => (n === 'systemPrompt' ? { section: () => {} } : null),
    on: () => {},
    effect: () => {},
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  return { defs, ctx };
};

// 场景 1：默认配置
const a = makeCtx();
apply(a.ctx);
const listA = await a.defs.get('book_tools_list').execute();
check('默认：core 注册 6 个', a.defs.size === 6, String(a.defs.size));
check('默认：7 个收起组', Object.keys(listA.groups).length === 7, Object.keys(listA.groups).join(','));

// 场景 2：自定义 toolGroups（整体替换 + 没归组的回 core）
writeConfig({ toolGroups: { core: ['book_finalize', 'book_handoff_read', 'book_handoff_write'], extra: ['book_lesson_add'] } });
const b = makeCtx();
apply(b.ctx);
const listB = await b.defs.get('book_tools_list').execute();
check('自定义：extra 组出现', Array.isArray(listB.groups.extra) && listB.groups.extra.includes('book_lesson_add'), JSON.stringify(listB.groups.extra));
check('自定义：没归组的工具回 core 并注册（不丢）', b.defs.has('book_lesson_list'), [...b.defs.keys()].join(','));
check('自定义：lesson 组不再出现', !listB.groups.lesson, Object.keys(listB.groups).join(','));

// 场景 3：groupDesc 覆盖描述
writeConfig({
  toolGroups: { core: ['book_finalize'], extra: ['book_lesson_add'] },
  groupDesc: { extra: '这是改过的描述' },
});
const c = makeCtx();
apply(c.ctx);
const listC = await c.defs.get('book_tools_list');
const resultC = await listC.execute();
const rendered = listC.output.render({}, resultC)[0].text;
check('groupDesc 覆盖生效', rendered.includes('这是改过的描述'), rendered);

// 场景 4：空 toolGroups 回退默认
writeConfig({ toolGroups: {} });
const d = makeCtx();
apply(d.ctx);
const listD = await d.defs.get('book_tools_list').execute();
check('空 toolGroups 回退默认 7 组', Object.keys(listD.groups).length === 7, Object.keys(listD.groups).join(','));

// 清理
process.chdir(os.tmpdir());
fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`);
const allOk = checks.every((c2) => c2[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
