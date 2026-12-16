// book_finalize 集成测试（0.7.2）
// 只验证：注册位置、参数结构、空调用返回。
// **不传任何带 title 的字段**，所以不会写真实数据。
import { apply } from '../lib/index.js';

const defs = new Map();
const ctx = {
  tools: { register: (d) => defs.set(d?.name, d) },
  get: () => null,
  on: () => {},
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);

const checks = [];
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra]);

const f = defs.get('book_finalize');
check('已注册 book_finalize', !!f);

const props = f?.parameters?.properties ?? {};
check('参数含 work / lesson / diary / handoff / dream', ['work', 'lesson', 'diary', 'handoff', 'dream'].every((k) => props[k]));
check('work 必填 title', (props.work?.required ?? []).includes('title'));
check('lesson 写的是教训支', String(props.lesson?.description ?? '').includes('教训'));
check('diary 的 branch 用 DIARY_BRANCHES 枚举', Array.isArray(props.diary?.properties?.branch?.enum) && props.diary.properties.branch.enum.length >= 6);

// 空调用：什么都不写，四项全跳过
const r = await f.execute({});
check('空调用 ok = true', r.ok === true, JSON.stringify(r.failed));
check('空调用 done 为空', Array.isArray(r.done) && r.done.length === 0, JSON.stringify(r.done));
check('空调用 skipped 是 7 项（工作本/教训/经验/日记/交接/关系/线）', Array.isArray(r.skipped) && r.skipped.length === 7, JSON.stringify(r.skipped));
check('空调用含「关系」', r.skipped?.includes('关系'));
check('空调用含「经验」', r.skipped?.includes('经验'));
check('空调用含「线」', r.skipped?.includes('线'));

// 只有 detail、没有 title：工作本应被跳过（不写盘）
const r2 = await f.execute({ work: { detail: '不该被写入' } });
check('缺 title 时工作本被跳过', r2.skipped?.includes('工作本'));
check('缺 title 时也没有写失败', r2.failed?.length === 0, JSON.stringify(r2.failed));

// 分组：core 应立即注册 6 个（finalize + 交接读写 + 线 + 两个元工具）
check('core 注册数 = 6', defs.size === 6, [...defs.keys()].join(','));

console.log('启动即注册的工具:', [...defs.keys()].join(', '));
console.log('');
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`);
const allOk = checks.every((c) => c[1]);
console.log('\n结果:', allOk ? 'PASS' : 'FAIL');
process.exit(allOk ? 0 : 1);
