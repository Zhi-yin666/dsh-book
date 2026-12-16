// lib/mustdo.mjs —— 「必做组」的状态认定（0.8.0）
//
// 网页版定的口径（2026-11-29）：
//   不 deny 指的是不阻断「执行」；「状态」可以另记。
//   工具照常执行、照常返回结果，但这次调用算不算「必做组已完成」，单独记一笔。
//
// 所以这个文件只做一件事：把每次必做工具的调用结果，记成「计入 / 不计入」。
// 不拦调用、不改返回值、不调模型。
//
// 持久化：~/.dsh/book/session/<sid 前 16 位 sha1>.json
//   ——必须落盘。纯内存标记压缩后就丢了，「半通过」会退化成「全通过」。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveBookHome } from './home.mjs';

const STATE_DIR = () => path.join(resolveBookHome(), 'session');

function stateFile(sid) {
  const name = crypto.createHash('sha1').update(String(sid ?? '')).digest('hex').slice(0, 16);
  return path.join(STATE_DIR(), `${name}.json`);
}

/** 读一个会话的必做状态；没有就是空的 checks */
export function readMustDo(sid) {
  try {
    const j = JSON.parse(fs.readFileSync(stateFile(sid), 'utf8'));
    const checks = j?.checks && typeof j.checks === 'object' && !Array.isArray(j.checks) ? j.checks : {};
    return { checks, updated: typeof j?.updated === 'string' ? j.updated : undefined };
  } catch {
    return { checks: {} };
  }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 记一次必做工具的调用结果。
 * @param {string} sid 会话 id
 * @param {string} tool 工具名
 * @param {boolean} ok 这次调用算不算「计入完成」
 * @param {string} [reason] 不计入时的原因（只给人看，不注入）
 */
export function markMustDo(sid, tool, ok, reason) {
  const name = String(tool || '').trim();
  if (!name) return { ok: false, error: '工具名不能为空' };
  try {
    const cur = readMustDo(sid);
    const c = cur.checks[name] ?? { done: 0, incomplete: 0 };
    const now = new Date().toISOString();
    if (ok) {
      c.done = (Number(c.done) || 0) + 1;
      c.lastDone = now;
    } else {
      c.incomplete = (Number(c.incomplete) || 0) + 1;
      c.lastIncomplete = now;
      if (reason) c.lastReason = String(reason).replace(/[\r\n]+/g, ' ').slice(0, 120);
    }
    cur.checks[name] = c;
    writeAtomic(stateFile(sid), JSON.stringify({ checks: cur.checks, updated: now }, null, 2));
    return { ok: true, check: c };
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}

/**
 * 这个会话里还没「计入」过的必做工具。
 * @param {string} sid
 * @param {string[]} mustDo 必做工具名列表
 */
export function pendingMustDo(sid, mustDo) {
  const checks = readMustDo(sid).checks;
  return (mustDo ?? []).filter((t) => !(Number(checks?.[t]?.done) > 0));
}
