// lib/home.mjs —— 本子根目录的唯一解析规则（0.7.7）
//
// 为什么单独抽出来：0.7.0 加了项目隔离（往上找 .dsh-book/），但只改在 store.mjs 里；
// emotion.mjs 的 mood.json 还写死在 ~/.dsh/book/。结果项目本子的日记写进项目目录、
// 心境却写进全局目录——两边不一致，测试也没法在临时目录里验心境。
// 现在两边都从这里取，规则只有一份。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 全局兜底：~/.dsh/book */
export function globalBookHome() {
  return path.join(os.homedir(), '.dsh', 'book');
}

/**
 * 从 cwd 往上找 `.dsh-book/`（最多 20 层）。找到就用项目自己的本子；
 * 找不到（或 cwd 不可用）就用全局目录。
 */
export function resolveBookHome() {
  try {
    let dir = process.cwd();
    for (let i = 0; i < 20; i++) {
      const cand = path.join(dir, '.dsh-book');
      try {
        if (fs.statSync(cand).isDirectory()) return cand;
      } catch {
        // 不存在，继续往上
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // cwd 拿不到就用全局
  }
  return globalBookHome();
}
