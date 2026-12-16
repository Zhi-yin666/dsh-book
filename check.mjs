// dsh-book 护栏检查（0.9.1）—— 改完插件跑一次，替代「靠记得」的教训
//
// 三件事：
//   1. ~/.dsh/book/config.json：无 BOM + JSON 可解析
//   2. 跑 tests/ 下全部测试（排除 fake-host.mjs 这种辅助模块）
//   3. 汇总，exit code 反映成败
//
// 用法：node check.mjs   （在 dsh-book 根目录，或任意位置用绝对路径）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOME = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh', 'book');
const results = [];

// ── 1. config.json ──────────────────────────────────────────────
(function checkConfig() {
  const p = path.join(HOME, 'config.json');
  const name = 'config.json';
  if (!fs.existsSync(p)) { results.push({ name, ok: true, note: '不存在（用默认配置）' }); return; }
  const buf = fs.readFileSync(p);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    results.push({ name, ok: false, note: '带 UTF-8 BOM，插件会静默回退默认配置' });
    return;
  }
  try {
    JSON.parse(buf.toString('utf8'));
    results.push({ name, ok: true, note: '无 BOM、可解析' });
  } catch (e) {
    results.push({ name, ok: false, note: 'JSON 解析失败：' + e.message });
  }
})();

// ── 2. 全部测试 ────────────────────────────────────────────────
const SKIP = new Set(['fake-host.mjs']);
const testDir = path.join(ROOT, 'tests');
const tests = fs.existsSync(testDir)
  ? fs.readdirSync(testDir).filter((f) => f.endsWith('.mjs') && !f.startsWith('.') && !SKIP.has(f)).sort()
  : [];
// 0.9.2：全部测试（含 smoke-*、smoke.mjs）都改成临时目录隔离，
// 不再往真实本子写数据，所以护栏可以整组跑，不用再排除 smoke-*。

for (const t of tests) {
  const args = [path.join(testDir, t)];
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
  let r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 180000, env });
  // 0.9.3：DSH 沙箱禁止用管道捕获子进程输出（EPERM），但 stdio:'inherit' 是放行的。
  // 没有退出码时降级成直通模式——输出直接打在终端上，护栏只校验退出码，不再假红。
  if (r.status === null && r.error?.code === 'EPERM') {
    r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', timeout: 180000, env });
    const ok = r.status === 0;
    results.push({ name: 'tests/' + t, ok, note: ok ? '（沙箱直通，只校验退出码）' : 'exit ' + r.status });
    continue;
  }
  const out = (r.stdout || '').trim().split('\n');
  const last = out.length ? out[out.length - 1].slice(0, 80) : '';
  const ok = r.status === 0;
  results.push({ name: 'tests/' + t, ok, note: ok ? last : 'exit ' + r.status + ' ' + (last || (r.stderr || '').slice(-120)) });
}

// ── 3. 汇总 ────────────────────────────────────────────────────
let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.note ? '  — ' + r.note : ''}`);
}
console.log(`\n${results.length} 项，${failed ? failed + ' 项失败' : '全部通过'}`);
process.exit(failed ? 1 : 0);
