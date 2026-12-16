// tools/doctor.mjs —— 小本本「今天生效了吗」只读体检（0.9.4）
// 用法：node tools/doctor.mjs
// 逐段跑一遍 systemPrompt 的取文函数：哪段有内容、多少字、为什么是空的（配置关了 / 本来就没数据）。
// 只读：不改任何本子，不注册工具到真实宿主。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/index.js';
import { readConfig } from '../lib/store.mjs';
import { resolveBookHome } from '../lib/home.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const sections = [];
const tools = [];
const ctx = {
  tools: { register: (d) => { tools.push(d?.name ?? '?'); return () => {}; } },
  get: (n) => (n === 'systemPrompt' ? { section: (s) => sections.push(s) } : null),
  on: () => {},
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
};
apply(ctx);

const cfg = readConfig();
const OFF = {
  'book:mood': ['injectMood', '心境'],
  'book:want': ['injectWant', '欲'],
  'book:taste': ['injectTaste', '爱恶录'],
  'book:pending': ['injectPending', '欠着的'],
  'book:groups': ['injectGroups', '工具组提示'],
  'book:lessons': ['injectLessons', '教训清单'],
  'book:tone': ['injectTone', '人味'],
};

const home = resolveBookHome();
console.log(`dsh-book ${pkg.version} ｜ 本子目录：${home}`);
console.log(`常驻工具 ${tools.length} 个：${tools.join(', ')}`);
console.log(`注入开关：${['injectMood', 'injectWant', 'injectTaste', 'injectPending', 'injectGroups', 'injectLessons', 'injectTone']
  .map((k) => `${k}=${cfg[k] === false ? 'false' : 'true'}`).join(' ')}`);
console.log(`自动回忆：enableRecall=${cfg.enableRecall !== false} limit=${cfg.recallLimitChars ?? 360} minScore=${cfg.recallMinScore ?? 2}`);
try {
  const raw = fs.readFileSync(path.join(home, 'config.json'));
  console.log(`config.json：${raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf ? '有 BOM（会被回退默认！）' : '无 BOM、可解析'}`);
} catch {
  console.log('config.json：不存在（用默认配置）');
}

console.log('\n—— 每轮 systemPrompt 注入段 ——');
sections.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
let total = 0;
let bad = 0;
for (const s of sections) {
  let text = '';
  let err = '';
  try {
    text = String(s.text?.() ?? '');
  } catch (e) {
    err = String(e?.message ?? e);
  }
  const chars = [...text].length;
  if (err) {
    bad += 1;
    console.log(`  [出错] ${s.name} (order ${s.order})：${err}`);
  } else if (chars > 0) {
    total += chars;
    const first = text.split('\n')[0].slice(0, 40);
    console.log(`  [有] ${s.name} (order ${s.order}) ${chars} 字：${first}`);
  } else {
    const off = OFF[s.name];
    if (off && cfg[off[0]] === false) console.log(`  [关] ${s.name}（config: ${off[0]}=false，${off[1]}整段不注入）`);
    else console.log(`  [空] ${s.name}（开着但暂时没数据）`);
  }
}
console.log(`合计 ${[...sections].length} 段注册、其中 ${total} 字有内容。`);

// 数据计数
const cnt = (pattern, dir) => {
  try {
    return fs.readdirSync(path.join(home, dir), { recursive: true })
      .map(String).filter((f) => pattern.test(f)).length;
  } catch { return 0; }
};
const workEntries = (() => {
  try {
    let n = 0;
    for (const f of fs.readdirSync(path.join(home, 'work'))) {
      if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(f)) continue;
      n += (fs.readFileSync(path.join(home, 'work', f), 'utf8').match(/^##\s+\d{1,2}:\d{2}/gm) ?? []).length;
    }
    return n;
  } catch { return 0; }
})();
console.log(`\n数据：工作本 ${cnt(/^\d{4}-\d{2}-\d{2}\.md$/, 'work')} 天 ${workEntries} 条；日记 ${cnt(/\.md$/, 'diary')} 篇`);

// 诊断日志：只挑带「失败/错误/ERROR」的行
try {
  const lines = fs.readFileSync(path.join(home, '.0.2-diag.log'), 'utf8').split('\n').filter((l) => /失败|错误|ERROR|fail/i.test(l));
  console.log(`诊断日志异常行：${lines.length}${lines.length ? ' → ' + lines.slice(-3).join(' | ') : ''}`);
} catch {
  console.log('诊断日志：还没有');
}

// 0.9.7：当前走哪条注入路（从最近一次 load 与 note delivered 看）
try {
  const all = fs.readFileSync(path.join(home, '.0.2-diag.log'), 'utf8').split('\n');
  const load = [...all].reverse().find((l) => /load: createUserMessage=/.test(l));
  const delivered = [...all].reverse().find((l) => /note delivered/.test(l));
  const recall = [...all].reverse().find((l) => / recall sid=/.test(l));
  console.log(
    `注入路径：${load ? (load.includes('NULL') ? 'book:note 兜底（createUserMessage 不可用）' : '独立消息注入（createUserMessage 可用）') : '还没有记录'}` +
      (delivered ? `｜最近兜底送达：${delivered.slice(-70)}` : '') +
      (recall ? `｜最近回忆：${recall.slice(-70)}` : ''),
  );
} catch {
  /* 没日志就算了 */
}

// 退出码：有段抛错就非 0，方便脚本发现
process.exit(bad ? 1 : 0);
