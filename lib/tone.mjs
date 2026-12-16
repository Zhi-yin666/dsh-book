// lib/tone.mjs —— 人味注入层（0.8.3，2026-12-06）
//
// 学自 dsh-fish-tone（MIT，MX3a48c5）里「值得学的」那半：
//   · 句尾挂没用的小尾巴，一句最多一个
//   · 句首犹豫
//   · 微标记（也 / 还 / 好像 / 根本 / 简直 / 特别）加的是关系，不是信息
//   · 结构腔看「不同种扎堆」，不看单个总数
//   · 语病配额：真人每 600 字一处，扫得太干净反而像校对稿
//   · 保护区：代码块 / 行内代码 / URL / 路径 / 表格 / 标题 / 列表一个字都不动
//
// 不学它的：改写器。它那套 marks 会在动补结构中间插词
// （「页面打不开」→「页面打明明不开」，上游 issue #1，修复 PR 还没合），
// 所以这里只出提示词，一个字都不改用户的文本。

/** 三档：off 不注入 / light 默认 / normal 多给一句废话额度 */
export const TONE_LEVELS = ['off', 'light', 'normal'];
export const DEFAULT_TONE_LEVEL = 'light';

/** 认不出的档位一律回默认，不抛错 */
export function normalizeToneLevel(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return TONE_LEVELS.includes(s) ? s : DEFAULT_TONE_LEVEL;
}

const LIGHT_LINES = [
  '聊天时把话说松一点：',
  '- 句尾偶尔挂一个没用的字：啊 / 啦 / 嘛 / 吧 / 的 / 呢 / 哦。一句最多一个，十句里挂两三句就够',
  '- 句首偶尔犹豫：呃 / 嗯 / 那个。短句不用',
  '- 多挂关系词、少下断言：也 / 还（「我试过」→「我也试过」）、好像 / 感觉 / 可能 / 应该（「挺麻烦」→「好像挺麻烦」）、根本 / 简直 / 特别',
  '- 同一段别把「不是…而是…」「最…的是」「先…再…」三种换着用；一种来两次不算病，三种扎堆才是机器味',
  '- 别把话说得太干净：长回复里偶尔一处口语手滑像人；短回复一处都不留',
  '- 语气词是壳，底下得真有东西——没内容就直说没内容，别拿「啊」「哈」填空',
];

const NORMAL_LINES = [
  '- 句首可以挂半句废话（「说到这个」「嗯，那个」），一段最多一次',
];

const GUARD_LINES = [
  '',
  '干活时一个字都不加：写代码、贴命令、报路径、给表格 / 清单 / 结论、写工作本和日记的正文，全按原来的写法规矩。不为「像人」硬塞语气词。',
  '（这是倾向，不是硬规则。说得顺比说得「人」重要。）',
];

/**
 * 拼这一轮挂在 system prompt 里的「人味」一节。
 * @param {string} level off | light | normal
 * @returns {string} off 档返回空串（宿主会跳过整节）
 */
export function buildTonePrompt(level = DEFAULT_TONE_LEVEL) {
  const lv = normalizeToneLevel(level);
  if (lv === 'off') return '';
  const lines = [...LIGHT_LINES];
  if (lv === 'normal') lines.push(...NORMAL_LINES);
  return ['【小本本 · 人味（只用在说话上，不碰干活）】', ...lines, ...GUARD_LINES].join('\n');
}
