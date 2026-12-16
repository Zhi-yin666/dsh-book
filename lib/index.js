// dsh-book / lib/index.js —— 小本本插件入口
// 三本书：笔记本（人格·每轮注入）、工作本（任务·可搜·三天热存）、日记本（待做）
import {
  cardList,
  cardDigest,
  cardReplace,
  workAdd,
  workSearch,
  workRecent,
  workDigest,
  workDigestFallback,
  workStats,
  recallSearch,
  detectDateHint,
  lineUpsert,
  lineList,
  lineGet,
  lineDigest,
  LINE_KINDS,
  LINE_STATUSES,
  diaryAdd,
  diaryList,
  diarySearch,
  diaryReadOne,
  diaryIndex,
  lessonAdd,
  lessonList,
  lessonDigest,
  lessonMerge,
  LESSON_SOURCES,
  experienceAdd,
  experienceList,
  experienceDigest,
  EXPERIENCE_SOURCES,
  handoffWrite,
  handoffRead,
  handoffDigest,
  spineRead,
  dreamRun,
  reviewBook,
  spineAgeDays,
  DIARY_BRANCHES,
  DIARY_MOODS,
  wantAdd,
  wantDone,
  wantList,
  wantDigest,
  tasteAdd,
  tasteList,
  tasteDigest,
  styleGuide,
  styleCheck,
  readConfig,
  DEFAULT_CONFIG,
} from './store.mjs';
import { loadSchemastery, loadCreateUserMessage } from './hostdeps.mjs';
import { buildReinjection, diag } from './reinject.mjs';
import { readMood, decayMood, describeMood } from './emotion.mjs';
import { readRelation, describeRelation, bumpRelation } from './relation.mjs';
import { buildTonePrompt } from './tone.mjs';
import { markMustDo, pendingMustDo } from './mustdo.mjs';
import { addMiss, findMisuse } from './miss-log.mjs';

/** 稳定 Cordis 插件名 */
export const name = 'dsh-book';
/** 依赖的宿主服务 */
export const inject = ['tools', 'systemPrompt', 'webServer'];

// 配置走 ~/.dsh/book/config.json；schemastery 拿不到就 Config=undefined，插件照常跑
const { z } = await loadSchemastery();

export const Config = !z
  ? undefined
  : z.object({
      cardPath: z.string().default('').extra('volatile', true),
      cardLimit: z.natural().default(DEFAULT_CONFIG.cardLimit).extra('volatile', true),
      workDays: z.natural().default(DEFAULT_CONFIG.workDays).extra('volatile', true),
      workInjectLimit: z.natural().default(DEFAULT_CONFIG.workInjectLimit).extra('volatile', true),
    });

const textOut = (text) => [{ type: 'text', text }];
const SECTION_ENUM = ['我选的', '你要的'];

// ---- 工具分组（0.6.0 引入，0.7.2 按「谁决定触发」重排，0.7.9 配置驱动）----
// core 组启动就注册；其余组先不注册，模型调 book_tools_open 才展开。
// 目的：工具定义占上下文，用不上的组不该每轮都付费。
//
// 0.7.2 的重排依据：**生命周期型的收尾不该分散成多个工具**。
// 以前 core 里是 book_work_add + book_diary_add + 交接读写 四个写入口，
// 模型一轮要想起调哪几个，漏调率是乘起来的。
// 现在收尾统一走 book_finalize（一次调用，代码保证顺序），
// 单独写工作本/日记降级成按需组——需要时再展开，不需要时省 token。
//
// 0.7.9：分组不再写死。config.json 里给 toolGroups 就整体替换默认分组；
// 没归组的工具一律回 core 保底——不能因为配置手滑弄成「注册不上也展开不了」。
const DEFAULT_TOOL_GROUPS = {
  core: ['book_finalize', 'book_handoff_read', 'book_handoff_write', 'book_line'],
  lesson: ['book_lesson_add', 'book_lesson_list', 'book_lesson_merge', 'book_experience_add', 'book_experience_list'],
  diary: ['book_diary_add', 'book_diary_read', 'book_diary_index'],
  work: ['book_work_add', 'book_work_search', 'book_work_recent'],
  want: ['book_want_add', 'book_want_done', 'book_want_list'],
  taste: ['book_taste_add', 'book_taste_list'],
  style: ['book_style_read', 'book_style_check'],
  maintenance: ['book_dream_run', 'book_review'],
};
const DEFAULT_GROUP_DESC = {
  lesson: '记一条教训/经验（含主人教的 / 看来的）、按来源或关键词翻、把同类教训合并成一条',
  diary: '记一条日记、翻日记（按分支/日期/关键词）、看全貌',
  work: '单独记工作本、搜工作记录、看最近几天',
  want: '记「想要但还没有」、划掉、列出来',
  taste: '记爱恶（做法）、看爱恶录',
  style: '读「去 AI 味」清单、给文字做自检',
  maintenance: '整理三本书（衰减 / 沉底）、只读审查提案（重复 / 过时 / 该升级的）',
};

/**
 * 解析分组配置。
 * @param {object} cfg config.json 合并后的配置
 * @param {string[]} allToolNames 实际注册的全部工具名（用于保底 + 校验）
 */
function resolveToolGroups(cfg, allToolNames) {
  const withDesc = (groups) => ({
    groups,
    descriptions: { ...DEFAULT_GROUP_DESC, ...(cfg?.groupDesc || {}) },
  });
  if (!cfg?.toolGroups || typeof cfg.toolGroups !== 'object') return { ...withDesc(DEFAULT_TOOL_GROUPS), warnings: [] };

  const warnings = [];
  const groups = {};
  for (const [g, names] of Object.entries(cfg.toolGroups)) {
    if (!Array.isArray(names)) {
      warnings.push(`组「${g}」配置不是数组，已忽略`);
      continue;
    }
    groups[g] = names.map(String);
  }
  if (!Object.keys(groups).length) {
    warnings.push('toolGroups 是空的，回退默认分组');
    return { ...withDesc(DEFAULT_TOOL_GROUPS), warnings };
  }
  if (!groups.core) groups.core = [...DEFAULT_TOOL_GROUPS.core];
  const placed = new Set(Object.values(groups).flat());
  for (const name of allToolNames) {
    if (!placed.has(name)) {
      groups.core.push(name);
      placed.add(name);
      warnings.push(`工具 ${name} 没归组，放回 core`);
    }
  }
  for (const [g, names] of Object.entries(groups)) {
    for (const n of names) if (!allToolNames.includes(n)) warnings.push(`组「${g}」里的 ${n} 不是已知工具`);
  }
  return { ...withDesc(groups), warnings };
}


/**
 * 0.2.0：压缩机取注入用的构造器。拿不到就是 null，
 * 插件照常跑，只是不做「压缩后重注入」——不为了注入把插件拖下水。
 */
const createUserMessage = await loadCreateUserMessage();
diag('load: createUserMessage=' + (createUserMessage ? 'ok' : 'NULL'));

/** 读配置：优先 config.json（store 里已经合并默认值），DSH config 只在设置页那套能用时才有意义 */
function opts() {
  return {};
}

export function apply(ctx) {
  // 四维情绪的参数片段（收尾入口里三处复用）
  const EMOTION_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    description: '可选：八维情绪 0-10（喜/怒/哀/惧/羞/亲/挫/安），只填有感的，缺省 0。会累加进心境，原因自动取当轮标题',
    properties: {
      喜: { type: 'integer', minimum: 0, maximum: 10 },
      怒: { type: 'integer', minimum: 0, maximum: 10 },
      哀: { type: 'integer', minimum: 0, maximum: 10 },
      惧: { type: 'integer', minimum: 0, maximum: 10 },
      羞: { type: 'integer', minimum: 0, maximum: 10 },
      亲: { type: 'integer', minimum: 0, maximum: 10 },
      挫: { type: 'integer', minimum: 0, maximum: 10 },
      安: { type: 'integer', minimum: 0, maximum: 10 },
    },
  };

  const tools = [
    /* ------------------ 收尾入口（0.7.2） ------------------ */
    // 为什么有它：把「工作本 / 教训 / 日记 / 交接」四个写入口合成一个。
    // 模型一轮只需想起调一次，而不是记住四个工具都调过。
    // 漏调率是乘起来的：三个独立工具全做对 ≈ (1-p)^3，合并后 ≈ (1-p)。
    // 代价是顺序和落盘由代码定、模型不能自定义次序——这正是要的。
    {
      name: 'book_finalize',
      description:
        '【一轮做完的收尾入口】一次调用，按固定顺序写掉这一轮该留下的：工作本 → 教训 → 日记 → 交接 → 衰减。' +
        '内容你给，顺序和落盘由代码保证——不用挨个调 write 工具，也不会漏。' +
        '字段全部可选，只填这一轮真有的；一项失败不影响其他项，返回逐项报结果。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          work: {
            type: 'object',
            additionalProperties: false,
            required: ['title'],
            description: '这一轮做了什么 → 工作本（只热三天，过期冷存但可搜）。只记非显然的结论/坑——代码、文档里能直接查到的不记',
            properties: {
              title: { type: 'string', description: '一句话：这件事是什么（≤30 字）' },
              detail: { type: 'string', description: '做了什么 / 结论或坑，1-3 行' },
              tags: { type: 'array', items: { type: 'string' }, description: '标签，方便以后搜' },
              feel: { type: 'string', description: '做起来什么感觉，一句话' },
              emotion: EMOTION_SCHEMA,
            },
          },
          lesson: {
            type: 'object',
            additionalProperties: false,
            required: ['title'],
            description: '这一轮做错 / 被纠正的事 → 日记「教训」支（永不衰减）。没有就别填',
            properties: {
              title: { type: 'string', description: '一句话：错在哪（≤24 字）' },
              body: { type: 'string', description: '被纠正成什么、下次怎么做' },
              check: { type: 'string', description: '一句话「下次该怎么做」——≤40 字，会进每轮注入的教训清单（建议必填）' },
              source: {
                type: 'string',
                enum: LESSON_SOURCES,
                description: '来源：自己做错（默认）/ 主人教的 / 看来的',
              },
              origin: { type: 'string', description: '出处：主人原话、会话、链接或文件名（看来的建议写）' },
              exec: {
                type: 'string',
                description: '执行物（0.9.5）：能把这条错真正拦住的脚本 / 测试 / 检查（文件路径或命令）；没有就空着',
              },
              intensity: { type: 'integer', description: '情绪强度 1-5，教训默认 5' },
              keep: { type: 'boolean', description: '默认 true（教训本来就不沉底）' },
              emotion: EMOTION_SCHEMA,
            },
          },
          experience: {
            type: 'object',
            additionalProperties: false,
            required: ['title'],
            description: '这一轮做对/被确认的事 → 日记「经验」支（永不衰减）。与教训互相帮助：哪里对了、下次可以这样做',
            properties: {
              title: { type: 'string', description: '一句话：做对了什么（≤24 字）' },
              body: { type: 'string', description: '当时怎么做的、为什么有效；可不填（默认用 check）' },
              check: { type: 'string', description: '一句话「下次可以这样做」——≤40 字，会进每轮的经验清单（建议必填）' },
              source: { type: 'string', enum: EXPERIENCE_SOURCES, description: '来源：自己试对（默认）/ 主人教的 / 看来的' },
              origin: { type: 'string', description: '出处：主人原话、会话、链接或文件名（看来的建议写）' },
              lesson: { type: 'string', description: '可选：对应的教训（关键词或 check 片段）；那条教训被注入时，这条经验会跟在下面' },
            },
          },
          diary: {
            type: 'object',
            additionalProperties: false,
            required: ['branch', 'title'],
            description: '值得留下的一条日记。教训请走 lesson，别在这里重复；做对/被确认的做法也值得记（比如写成「做成」或「心意」）',
            properties: {
              branch: { type: 'string', enum: DIARY_BRANCHES, description: '哪个分支' },
              title: { type: 'string', description: '一句话标题（≤24 字）' },
              body: { type: 'string', description: '正文；写实在，别写流水账' },
              mood: { type: 'string', enum: DIARY_MOODS, description: '情绪标记，默认中性' },
              weight: { type: 'integer', description: '权重 1-5，默认 3' },
              intensity: { type: 'integer', description: '情绪强度 1-5，默认 3' },
              keep: { type: 'boolean', description: '标「这条永远不沉底」' },
              emotion: EMOTION_SCHEMA,
              extra: { type: 'string', description: '可选：相关指针（工作本条目 / 文件路径）' },
            },
          },
          handoff: {
            type: 'object',
            additionalProperties: false,
            required: ['progress', 'next'],
            description: '更新 §〇 交接（换会话接着干）',
            properties: {
              who: { type: 'string', description: '我是谁（可省）' },
              progress: { type: 'string', description: '干到哪了：一句话 + 指针' },
              next: { type: 'string', description: '下一步 ①②③' },
              block: { type: 'string', description: '卡在哪，没有写「无」' },
              detail: { type: 'string', description: '细节在哪（文件 / 路径）' },
            },
          },
          relation: {
            type: 'object',
            additionalProperties: false,
            description: '可选：这轮之后和主人的关系变化，基于你自己这轮说的话评估（-5..5，默认 0）',
            properties: {
              delta: { type: 'number', minimum: -5, maximum: 5, description: '亲近度变化，正数更近、负数更远' },
              reason: { type: 'string', description: '为什么变化，一句话' },
            },
          },
          line: {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            description: '线（1.0.0）：任务线 = 同一件事跨多次的进展/下一步；因果线 = 前因→后果的链。传了就开/更新这条线并可选追加一个节点',
            properties: {
              name: { type: 'string', description: '线名（自然键，同名复用）；如「失乐园-YSM裙子」/「出图偏幼的因果」' },
              kind: { type: 'string', enum: LINE_KINDS, description: 'task=任务线（默认）/ cause=因果线（前因→后果）' },
              status: { type: 'string', enum: LINE_STATUSES, description: 'active=进行中（默认）/ paused=暂停 / done=已完成' },
              now: { type: 'string', description: '现在到哪了 / 当前状态（任务线）' },
              next: { type: 'string', description: '下一步 / 等什么' },
              node: { type: 'string', description: '可选：往这条线追加一个节点（一句话：发生了什么 / 前因→后果）' },
              ref: { type: 'string', description: '可选：节点出处（工作本标题 / 日记 / 文件名）' },
            },
          },
          verify: { type: 'string', description: '可选：这轮验证了什么（跑了哪些检查/测试、结果如何），会附在工作本条目末尾' },
          dream: { type: 'boolean', description: '顺带跑一次衰减（30 天没人翻的降权沉底，只降不删）' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            done: { type: 'array', items: { type: 'string' } },
            skipped: { type: 'array', items: { type: 'string' } },
            failed: { type: 'array', items: { type: 'string' } },
          },
        },
        render: (_a, v) => {
          if (!v) return textOut('收尾：没有返回');
          const parts = [];
          if (v.done?.length) parts.push('已写：' + v.done.join('、'));
          if (v.skipped?.length) parts.push('跳过：' + v.skipped.join('、'));
          if (v.failed?.length) parts.push('失败：' + v.failed.join('；'));
          if (!parts.length) parts.push('这一轮什么都没填。');
          return textOut(parts.join('\n'));
        },
      },
      async execute(args = {}, exec) {
        const done = [];
        const skipped = [];
        const failed = [];
        const sid = exec?.agent?.session?.id;
        // 逐项独立执行：任何一项抛错都不影响后面，最后逐项报结果。
        const attempt = (label, fn) => {
          try {
            const r = fn();
            if (r && r.ok === false) failed.push(`${label}：${r.error ?? '未知错误'}`);
            else done.push(label);
          } catch (e) {
            failed.push(`${label}：${String(e?.message ?? e)}`);
          }
        };
        if (args.work?.title) {
          // 0.9.1：验证留证据——把 verify 拼进工作本条目，别只在聊天里说「过了」
          const verify = typeof args.verify === 'string' ? args.verify.trim() : '';
          attempt('工作本', () =>
            workAdd({
              ...args.work,
              detail: [args.work.detail, verify ? '验证：' + verify : ''].filter(Boolean).join('\n'),
            }),
          );
        } else skipped.push('工作本');
        if (args.lesson?.title) {
          try {
            const r = lessonAdd({
              title: args.lesson.title,
              body: args.lesson.body,
              check: args.lesson.check,
              source: args.lesson.source,
              origin: args.lesson.origin,
              exec: args.lesson.exec,
              intensity: args.lesson.intensity ?? 5,
              keep: args.lesson.keep ?? true,
              emotion: args.lesson.emotion,
            });
            if (r?.ok === false) failed.push(`教训：${r.error ?? '未知错误'}`);
            else if (r?.duplicate) {
              done.push(
                `教训（复发 ${r.repeat} 次${r.exec ? `，执行物：${r.exec}` : '，没有执行物——按 correct 去更高层修'}）`,
              );
            } else done.push('教训');
          } catch (e) {
            failed.push(`教训：${String(e?.message ?? e)}`);
          }
        } else skipped.push('教训');
        if (args.experience?.title) {
          try {
            const r = experienceAdd({
              title: args.experience.title,
              body: args.experience.body,
              check: args.experience.check,
              source: args.experience.source,
              origin: args.experience.origin,
              lesson: args.experience.lesson,
            });
            if (r?.ok === false) failed.push(`经验：${r.error ?? '未知错误'}`);
            else if (r?.duplicate) done.push('经验（重复，没新建）');
            else done.push('经验');
          } catch (e) {
            failed.push(`经验：${String(e?.message ?? e)}`);
          }
        } else skipped.push('经验');
        if (args.diary?.title) attempt('日记', () => diaryAdd({ ...args.diary }));
        else skipped.push('日记');
        if (args.handoff?.progress) attempt('交接', () => handoffWrite({ ...args.handoff }));
        else skipped.push('交接');
        // 0.9.0：关系值——模型基于自己这轮的输出自评，和情绪分开记
        if (args.relation && Number.isFinite(Number(args.relation.delta))) {
          attempt('关系', () => bumpRelation(Number(args.relation.delta), args.relation.reason));
        } else skipped.push('关系');
        if (args.line?.name) attempt('线', () => lineUpsert(args.line));
        else skipped.push('线');
        if (args.dream) attempt('衰减', () => dreamRun({}));
        // 0.8.0：收尾的「状态认定」——写了交接才算计入；
        // 调了收尾却没写交接 = 半通过：不计入，但不算失败（不 deny 的那一半）。
        if (sid) {
          try {
            const handoffFailed = failed.some((f) => String(f).startsWith('交接'));
            if (args.handoff?.progress && !handoffFailed) {
              markMustDo(sid, 'book_handoff_write', true);
            } else {
              markMustDo(
                sid,
                'book_handoff_write',
                false,
                args.handoff?.progress ? '交接写入失败' : '调了收尾但没写交接',
              );
            }
          } catch {
            /* 状态记录失败不影响收尾结果 */
          }
        }
        return { ok: failed.length === 0, done, skipped, failed };
      },
    },
    /* ------------------ 线（1.0.0） ------------------ */
    {
      name: 'book_line',
      description:
        '「线」：把散落的点串起来，优先顺着线做。' +
        '任务线（task）= 同一件事跨多次的进展/下一步/节点；因果线（cause）= 前因→后果的链。' +
        '灯不亮，问题常常不在灯也不在开关，而在中间那段线——先把线摆出来，再顺着线查。' +
        '动作：open（开/更新一条线，可同时给 now/next/status/node）、attach（往已有线追加一个节点）、list（列线，可带 name 查单条）。每轮注入会自动带上活动中的线。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['open', 'attach', 'list'], description: 'open=开/更新线；attach=追加节点；list=列线' },
          name: { type: 'string', description: '线名（open/attach 必填；同名复用）' },
          kind: { type: 'string', enum: LINE_KINDS, description: 'task=任务线（默认）/ cause=因果线' },
          status: { type: 'string', enum: LINE_STATUSES, description: 'active=进行中（默认）/ paused=暂停 / done=已完成' },
          now: { type: 'string', description: '现在到哪了 / 当前状态' },
          next: { type: 'string', description: '下一步 / 等什么' },
          node: { type: 'string', description: '一个节点：一句话（attach 必填；open 可选）' },
          ref: { type: 'string', description: '节点出处（工作本标题 / 日记 / 文件名，可省）' },
          limit: { type: 'integer', description: 'list 最多几条线，默认 20' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            count: { type: 'integer' },
            lines: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  name: { type: 'string' },
                  kind: { type: 'string' },
                  status: { type: 'string' },
                  now: { type: 'string' },
                  next: { type: 'string' },
                  created: { type: 'string' },
                  updated: { type: 'string' },
                  nodes: {
                    type: 'array',
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        t: { type: 'string' },
                        text: { type: 'string' },
                        ref: { type: 'string' },
                      },
                    },
                  },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('线操作失败：' + (v.error ?? '未知错误'));
          if (!v.count) return textOut('没有匹配的线。');
          const fmt = (l) => {
            const label = l.kind === 'cause' ? '因果线' : '任务线';
            const nodes = l.nodes ?? [];
            if (l.kind === 'cause') {
              const chain = nodes.map((n) => n.text).join(' → ');
              return `- [${label}] ${l.name}（${l.status}）：${chain || l.now || '（还没节点）'}${l.next ? `｜下一步：${l.next}` : ''}`;
            }
            const tail = nodes.slice(-5).map((n) => `   · ${n.t} ${n.text}${n.ref ? `（${n.ref}）` : ''}`).join('\n');
            return `- [${label}] ${l.name}（${l.status}）现在：${l.now || '（未写）'}｜下一步：${l.next || '（未写）'}${tail ? '\n' + tail : ''}`;
          };
          return textOut(`线 ${v.count} 条：\n${v.lines.map(fmt).join('\n')}`);
        },
      },
      async execute(args) {
        try {
          const slim = (l) => ({
            name: l.name,
            kind: l.kind,
            status: l.status,
            now: l.now ?? '',
            next: l.next ?? '',
            created: l.created ?? '',
            updated: l.updated ?? '',
            nodes: (l.nodes ?? []).map((n) => ({ t: n.t ?? '', text: n.text ?? '', ref: n.ref ?? '' })),
          });
          const action = String(args.action || '');
          if (action === 'open') {
            if (!args.name) return { ok: false, error: 'open 要 name' };
            const line = lineUpsert({
              name: args.name,
              kind: args.kind,
              status: args.status,
              now: args.now,
              next: args.next,
              node: args.node,
              ref: args.ref,
            });
            return { ok: true, count: 1, lines: [slim(line)] };
          }
          if (action === 'attach') {
            if (!args.name) return { ok: false, error: 'attach 要 name' };
            if (!args.node) return { ok: false, error: 'attach 要 node（一句话节点）' };
            const line = lineUpsert({
              name: args.name,
              kind: args.kind,
              status: args.status,
              now: args.now,
              next: args.next,
              node: args.node,
              ref: args.ref,
            });
            return { ok: true, count: 1, lines: [slim(line)] };
          }
          if (action === 'list') {
            if (args.name) {
              const l = lineGet(args.name);
              return l ? { ok: true, count: 1, lines: [slim(l)] } : { ok: true, count: 0, lines: [] };
            }
            const lines = lineList({ kind: args.kind, status: args.status, limit: args.limit ?? 20 });
            return { ok: true, count: lines.length, lines: lines.map(slim) };
          }
          return { ok: false, error: '未知 action：' + action };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    /* ------------------ 笔记本 ------------------ */    /* ------------------ 工作本 ------------------ */
    {
      name: 'book_work_add',
      description:
        '往「工作本」记一条今天做的事。写之前**先压缩**：标题一句话，详情最多三行（做了什么 / 结论 / 坑）。' +
        '工作本只热三天，过期冷存（不会删，搜得到）。' +
        '可选 feel：这件事做起来什么感觉（一句话，如「顺」「卡在 API」「烦」）——这是「感受」，不是情绪形容词堆。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: {
          title: { type: 'string', description: '一句话：这件事是什么（不超过 30 字）' },
          detail: { type: 'string', description: '详情，可换行；建议 1-3 行：做了什么 / 结论或坑' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签，方便以后搜' },
          feel: { type: 'string', description: '可选：做这件事的体感，一句话（会跟着摘要一起注入）' },
          emotion: {
            type: 'object',
            additionalProperties: false,
            description: '可选：四维情绪 0-10（喜/怒/哀/惧），只填有感的，缺省 0。会累加进心境',
            properties: {
              喜: { type: 'integer', minimum: 0, maximum: 10 },
              怒: { type: 'integer', minimum: 0, maximum: 10 },
              哀: { type: 'integer', minimum: 0, maximum: 10 },
              惧: { type: 'integer', minimum: 0, maximum: 10 },
            },
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            file: { type: 'string' },
            day: { type: 'string' },
            bytes: { type: 'integer' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok === false ? textOut('写入失败：' + (v.error ?? '未知错误')) : textOut(`记进工作本了（${v.day}）。`),
      },
      async execute(args) {
        try {
          return workAdd({ title: args.title, detail: args.detail, tags: args.tags, feel: args.feel, emotion: args.emotion });
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_work_search',
      description:
        '在工作本里按关键词搜历史记录。**接新任务前先搜一下**：搜到说明以前做过（可复用/别再踩坑），搜不到才当新任务。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: {
          query: { type: 'string', description: '关键词，支持中文片段' },
          limit: { type: 'integer', description: '最多返回几条，默认 20' },
          mode: {
            type: 'string',
            enum: ['ranked', 'exact'],
            description: 'ranked=按相关度排（默认，BM25）；exact=只认原词子串',
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            count: { type: 'integer' },
            hits: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  day: { type: 'string' },
                  title: { type: 'string' },
                  excerpt: { type: 'string' },
                  score: { type: 'number' },
                  matched: { type: 'array', items: { type: 'string' } },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('搜索失败：' + (v.error ?? '未知错误'));
          if (!v.count) return textOut('工作本里没搜到——当成新任务处理。');
          const body = (v.hits ?? [])
            .map((h) => `### ${h.day} · ${h.title}\n${h.excerpt}`)
            .join('\n\n');
          return textOut(`搜到 ${v.count} 条：\n\n${body}`);
        },
      },
      async execute(args) {
        try {
          const hits = workSearch(args.query, args.limit ?? 20, args.mode ?? 'ranked');
          return { ok: true, count: hits.length, hits };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_work_recent',
      description: '看工作本最近几天的条目（默认按配置 3 天），外加总统计。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          days: { type: 'integer', description: '看最近几天，默认 3' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            days: { type: 'integer' },
            totalFiles: { type: 'integer' },
            totalEntries: { type: 'integer' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  day: { type: 'string' },
                  time: { type: 'string' },
                  title: { type: 'string' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读取失败：' + (v.error ?? '未知错误'));
          const list = (v.items ?? []).map((x) => `- ${x.day} ${x.time} ${x.title}`).join('\n') || '（空）';
          return textOut(`最近 ${v.days} 天：\n${list}\n\n累计 ${v.totalFiles} 天 / ${v.totalEntries} 条。`);
        },
      },
      async execute(args) {
        try {
          const days = args.days ?? readConfig().workDays;
          const items = workRecent(days).map((x) => ({ day: x.day, time: x.time, title: x.title }));
          const st = workStats();
          return { ok: true, days, totalFiles: st.files, totalEntries: st.entries, items };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },

    /* ------------------ 日记本（世界树） ------------------ */
    {
      name: 'book_diary_add',
      description:
        '往「日记本」记一条。七支选一个：相处（日常）、心意（主人说的、让我记住的）、教训（做错/被纠正）、经验（做对/被确认，与教训互相帮助）、做成（有产出）、悬着（未定/欠着的）、故事（主人讲的/看来的故事，连同自己的反应）。' +
        '教训和故事两支永不衰减；其余超过 30 天没人翻会降权沉底（不删）。' +
        'intensity 是情绪强度（1-5）：≥4 自动不衰减；keep 显式标「这条别沉」。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['branch', 'title'],
        properties: {
          branch: { type: 'string', enum: DIARY_BRANCHES, description: '哪个分支' },
          title: { type: 'string', description: '一句话标题（≤24 字）' },
          body: { type: 'string', description: '正文；写实在，别写流水账' },
          mood: { type: 'string', enum: DIARY_MOODS, description: '情绪标记，默认中性' },
          weight: { type: 'integer', description: '权重 1-5，默认 3；教训固定 5' },
          intensity: { type: 'integer', description: '情绪强度 1-5（默认 3；教训默认 5）——强的记忆不该被时间冲淡' },
          keep: { type: 'boolean', description: '显式标记「这条永远不沉底」（被认可过的、意外的）' },
          emotion: {
            type: 'object',
            additionalProperties: false,
            description: '可选：四维情绪 0-10（喜/怒/哀/惧）。混合情绪就填两维，比如又喜又怕：喜3 惧7',
            properties: {
              喜: { type: 'integer', minimum: 0, maximum: 10 },
              怒: { type: 'integer', minimum: 0, maximum: 10 },
              哀: { type: 'integer', minimum: 0, maximum: 10 },
              惧: { type: 'integer', minimum: 0, maximum: 10 },
            },
          },
          extra: { type: 'string', description: '可选：相关指针（工作本条目 / 记忆 id / 文件路径）' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            file: { type: 'string' },
            branch: { type: 'string' },
            mood: { type: 'string' },
            weight: { type: 'integer' },
            intensity: { type: 'integer' },
            keep: { type: 'boolean' },
            emotion: { type: 'string' },
            day: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok === false
            ? textOut('写入失败：' + (v.error ?? '未知错误'))
            : textOut(
                `记进「${v.branch}」了（${v.day}，${v.mood}，权重 ${v.weight}，强度 ${v.intensity}${v.keep ? '，不沉底' : ''}）。`,
              ),
      },
      async execute(args) {
        try {
          return diaryAdd({
            branch: args.branch,
            title: args.title,
            body: args.body,
            mood: args.mood,
            weight: args.weight,
            intensity: args.intensity,
            keep: args.keep,
            emotion: args.emotion,
            extra: args.extra,
          });
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_diary_read',
      description:
        '翻日记本：可按分支、按日期（2026-10-26）、按关键词筛，返回条目列表和正文摘录。想不起某事在哪一支时，用关键词搜。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          branch: { type: 'string', enum: DIARY_BRANCHES, description: '只看某一支' },
          day: { type: 'string', description: '只看某天，如 2026-10-26' },
          keyword: { type: 'string', description: '关键词' },
          limit: { type: 'integer', description: '最多几条，默认 8' },
          mode: {
            type: 'string',
            enum: ['ranked', 'exact'],
            description: 'ranked=按相关度排（默认，BM25）；exact=只认原词子串',
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            count: { type: 'integer' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  branch: { type: 'string' },
                  created: { type: 'string' },
                  mood: { type: 'string' },
                  title: { type: 'string' },
                  excerpt: { type: 'string' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读取失败：' + (v.error ?? '未知错误'));
          if (!v.count) return textOut('没翻到符合条件的日记。');
          const body = (v.items ?? [])
            .map((x) => `### ${x.created} · ${x.branch} · ${x.title} [${x.mood}]\n${x.excerpt}`)
            .join('\n\n');
          return textOut(`翻到 ${v.count} 条：\n\n${body}`);
        },
      },
      async execute(args) {
        try {
          const limit = args.limit ?? 8;
          const hits = diarySearch({
            keyword: args.keyword,
            day: args.day,
            branch: args.branch,
            limit,
            mode: args.mode ?? 'ranked',
          });
          const items = hits.map((h) => {
            const r = diaryReadOne(h.file);
            const excerpt = r.body.replace(/^#.*$/gm, '').replace(/^\[.*\]$/gm, '').trim().split(/\n+/).slice(0, 4).join('\n');
            return { branch: h.branch, created: h.created, mood: h.mood, title: h.title, excerpt: excerpt.slice(0, 300) };
          });
          return { ok: true, count: items.length, items };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_diary_index',
      description: '看日记本全貌：各支多少条、总字节、主干摘要、交接占用。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            total: { type: 'integer' },
            bytes: { type: 'integer' },
            branches: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  name: { type: 'string' },
                  count: { type: 'integer' },
                },
              },
            },
            spine: { type: 'string' },
            handoffBytes: { type: 'integer' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读取失败：' + (v.error ?? '未知错误'));
          const rows = (v.branches ?? [])
            .map((x) => `${x.name} ${x.count}`)
            .join(' · ');
          const spine = v.spine ? `\n\n主干：\n${v.spine.slice(0, 400)}` : '\n\n主干：（还没写）';
          return textOut(`日记本 ${v.total} 条 / ${(v.bytes / 1024).toFixed(1)} KB\n${rows}\n交接 ${v.handoffBytes} 字节${spine}`);
        },
      },
      async execute() {
        try {
          const idx = diaryIndex();
          const h = handoffRead();
          return {
            ok: true,
            total: idx.total,
            bytes: idx.bytes,
            branches: Object.entries(idx.branches).map(([name, count]) => ({ name, count })),
            spine: spineRead(),
            handoffBytes: h.bytes,
          };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },

    /* ------------------ 教训（0.7.6） ------------------ */
    {
      name: 'book_lesson_add',
      description:
        '记一条教训。教训不衰减，而且每条会抽一句「下次该怎么做」进每轮注入清单——所以 check 必须具体、能直接执行。' +
        '三种来源：自己做错（默认）/ 主人教的 / 看来的（外部经验，origin 写清出处：哪个会话、哪份文档、谁的坑）。' +
        '同一条 check 再记一次不会新建，而是给旧条 +1「复发」——复发 ≥2 次且没有执行物的，注入清单会标出来并提示去更高层修。' +
        '能用脚本 / 测试 / 检查拦住的错，把它的路径或命令写进 exec（执行物），别只靠记性。' +
        '收尾时也可以走 book_finalize 的 lesson 字段，效果一样。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'check'],
        properties: {
          title: { type: 'string', description: '一句话：错在哪（≤24 字）' },
          check: { type: 'string', description: '一句话：下次该怎么做（≤40 字，必须能直接执行）' },
          body: { type: 'string', description: '被纠正成什么、为什么、何时适用（判断例外靠它）；可不填（默认用 check）' },
          source: { type: 'string', enum: LESSON_SOURCES, description: '来源，默认「自己做错」' },
          origin: { type: 'string', description: '出处：主人原话 / 会话 / 链接 / 文件名（看来的建议写）' },
          exec: { type: 'string', description: '执行物：能把这条错拦住的脚本 / 测试 / 检查（文件路径或命令）；没有就空着' },
          emotion: EMOTION_SCHEMA,
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            file: { type: 'string' },
            day: { type: 'string' },
            source: { type: 'string' },
            duplicate: { type: 'boolean' },
            repeat: { type: 'integer' },
            exec: { type: 'string' },
            escalate: { type: 'boolean' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('写入失败：' + (v.error ?? '未知错误'));
          if (v.duplicate) {
            let s = `这条教训已经有了（同一条 check），复发 +1 → 累计复发 ${v.repeat} 次。`;
            if (v.exec) s += `\n执行物：${v.exec}`;
            else if (v.repeat >= 2) s += '\n写本子已经不管用了：按 correct 流程在更高层修（结构/校验/自动检查/测试）。';
            return textOut(s);
          }
          return textOut(
            `记进教训了（${v.day}，来源：${v.source}）。下次会出现在每轮的教训清单里。` +
              (v.exec ? `\n执行物：${v.exec}` : ''),
          );
        },
      },
      async execute(args) {
        try {
          // 同 book_lesson_list：只回 schema 声明过的字段（lessonAdd 的返回值带 branch 等多余项）
          const r = lessonAdd({
            title: args.title,
            check: args.check,
            body: args.body,
            source: args.source,
            origin: args.origin,
            exec: args.exec,
            emotion: args.emotion,
          });
          return {
            ok: true,
            file: r.file,
            day: r.day ?? '',
            source: r.source,
            duplicate: !!r.duplicate,
            repeat: r.repeat ?? 0,
            exec: r.exec ?? '',
            escalate: !!r.escalate,
          };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_lesson_list',
      description:
        '翻教训：可按来源（自己做错 / 主人教的 / 看来的）或关键词筛。每条给出「错在哪 + 下次怎么做 + 出处」。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          source: { type: 'string', enum: LESSON_SOURCES, description: '只看某一来源' },
          keyword: { type: 'string', description: '关键词（错在哪、做法、正文都搜）' },
          limit: { type: 'integer', description: '最多几条，默认 20' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            count: { type: 'integer' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  title: { type: 'string' },
                  check: { type: 'string' },
                  source: { type: 'string' },
                  origin: { type: 'string' },
                  created: { type: 'string' },
                  repeat: { type: 'integer' },
                  exec: { type: 'string' },
                  lastRepeat: { type: 'string' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读取失败：' + (v.error ?? '未知错误'));
          if (!v.count) return textOut('还没有教训。');
          const rows = v.items.map((x) => {
            const origin = x.origin ? ` · ${x.origin}` : '';
            const tags = [];
            if (x.repeat > 0) tags.push(`复发${x.repeat}次`);
            if (x.exec) tags.push(`执行物:${x.exec}`);
            return `- [${x.source}] ${x.check}${tags.length ? `（${tags.join('，')}）` : ''}\n  错在哪：${x.title}${origin}`;
          });
          return textOut(`教训 ${v.count} 条：\n${rows.join('\n')}`);
        },
      },
      async execute(args) {
        try {
          // 只回 schema 声明过的字段：多带 file/name 会被宿主判 invalid output 整条拒掉
          // （2026-11-28 真机踩到过一次）
          const items = lessonList({ source: args.source, keyword: args.keyword, limit: args.limit ?? 20 }).map(
            ({ title, check, source, origin, created, repeat, exec, lastRepeat }) => ({
              title, check, source, origin, created, repeat, exec, lastRepeat,
            }),
          );
          return { ok: true, count: items.length, items };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_lesson_merge',
      description:
        '把几条同类教训合并成一条新的，旧条目标成「已合并」不再进清单（文件还在，翻得到）。' +
        '什么时候用：清单末尾提示「还有 N 条没列出」，或者几条教训说的是同一件事。' +
        'from 传要合并的旧条目（文件名或标题关键词都行，至少一条）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'check', 'from'],
        properties: {
          title: { type: 'string', description: '合并后的一句话标题（≤24 字）' },
          check: { type: 'string', description: '合并后的一句话「下次怎么做」（≤40 字）' },
          body: { type: 'string', description: '可选：被合并的几条共有的细节' },
          source: { type: 'string', enum: LESSON_SOURCES, description: '来源，默认「自己做错」' },
          origin: { type: 'string', description: '出处（看来的建议写）' },
          from: {
            type: 'array',
            items: { type: 'string' },
            description: '要合并的旧条目：文件名或标题关键词，至少一条',
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            file: { type: 'string' },
            day: { type: 'string' },
            merged: { type: 'array', items: { type: 'string' } },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok === false
            ? textOut('合并失败：' + (v.error ?? '未知错误'))
            : textOut(`合并成一条教训了（${v.day}），旧条目已标 merged：${(v.merged || []).join('、') || '（无）'}`),
      },
      async execute(args) {
        try {
          const r = lessonMerge({
            title: args.title,
            check: args.check,
            body: args.body,
            source: args.source,
            origin: args.origin,
            from: args.from,
          });
          return { ok: true, file: r.file, day: r.day, merged: r.merged };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_experience_add',
      description:
        '记一条「经验」——哪里做对了、下次可以照这样做（和教训对称：教训记哪里错了，经验记哪里对了）。' +
        '经验永不衰减、每轮注入短清单；同一条 check 不重复写。' +
        '可选 lesson：写对应的教训关键词/check 片段——那条教训被注入时，这条经验就紧跟在下面，互相帮助。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'check'],
        properties: {
          title: { type: 'string', description: '一句话：做对了什么（≤24 字）' },
          check: { type: 'string', description: '一句话：下次可以这样做（≤40 字，具体可执行）' },
          body: { type: 'string', description: '当时怎么做的、为什么有效；可不填（默认用 check）' },
          source: { type: 'string', enum: EXPERIENCE_SOURCES, description: '来源：自己试对（默认）/ 主人教的 / 看来的' },
          origin: { type: 'string', description: '出处：主人原话 / 会话 / 链接 / 文件名（看来的建议写）' },
          lesson: { type: 'string', description: '可选：对应的教训（关键词或 check 片段）' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            file: { type: 'string' },
            day: { type: 'string' },
            source: { type: 'string' },
            duplicate: { type: 'boolean' },
            lesson: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('写入失败：' + (v.error ?? '未知错误'));
          if (v.duplicate) return textOut('这条经验已经有了（同一条 check），没有重复新建。');
          return textOut(
            `记进经验了（${v.day}，来源：${v.source}）。下次会出现在每轮的经验清单里。` +
              (v.lesson ? `\n对应教训：${v.lesson}` : ''),
          );
        },
      },
      async execute(args) {
        try {
          const r = experienceAdd({
            title: args.title,
            check: args.check,
            body: args.body,
            source: args.source,
            origin: args.origin,
            lesson: args.lesson,
          });
          return {
            ok: true,
            file: r.file,
            day: r.day ?? '',
            source: r.source,
            duplicate: !!r.duplicate,
            lesson: r.lesson ?? '',
          };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_experience_list',
      description: '翻经验：可按来源（自己试对 / 主人教的 / 看来的）或关键词筛。每条给出「做对了什么 + 下次可以怎么做 + 出处」。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          source: { type: 'string', enum: EXPERIENCE_SOURCES, description: '只看某一来源' },
          keyword: { type: 'string', description: '关键词（标题、做法、正文都搜）' },
          limit: { type: 'integer', description: '最多几条，默认 20' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            count: { type: 'integer' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  title: { type: 'string' },
                  check: { type: 'string' },
                  source: { type: 'string' },
                  origin: { type: 'string' },
                  lesson: { type: 'string' },
                  created: { type: 'string' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读取失败：' + (v.error ?? '未知错误'));
          if (!v.count) return textOut('还没有经验。');
          const rows = v.items.map((x) => {
            const origin = x.origin ? ` · ${x.origin}` : '';
            const link = x.lesson ? `\n  对应教训：${x.lesson}` : '';
            return `- [${x.source}] ${x.check}\n  做对了什么：${x.title}${origin}${link}`;
          });
          return textOut(`经验 ${v.count} 条：\n${rows.join('\n')}`);
        },
      },
      async execute(args) {
        try {
          const items = experienceList({ source: args.source, keyword: args.keyword, limit: args.limit ?? 20 }).map(
            ({ title, check, source, origin, lesson, created }) => ({ title, check, source, origin, lesson, created }),
          );
          return { ok: true, count: items.length, items };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },

    /* ------------------ §〇 交接 ------------------ */
    {
      name: 'book_handoff_write',
      description:
        '写「§〇 交接」——**覆盖写**，换会话/关窗口前必写。只答四件事：我是谁 / 干到哪 / 下一步 / 卡在哪。上限 4KB，超了会砍。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['progress', 'next'],
        properties: {
          who: { type: 'string', description: '我是谁（可省，有默认）' },
          progress: { type: 'string', description: '干到哪了：一句话 + 指针' },
          next: { type: 'string', description: '下一步 ①②③' },
          block: { type: 'string', description: '卡在哪，没有写「无」' },
          detail: { type: 'string', description: '细节在哪（文件/路径）' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            file: { type: 'string' },
            bytes: { type: 'integer' },
            over: { type: 'boolean' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok === false
            ? textOut('写入失败：' + (v.error ?? '未知错误'))
            : textOut(`交接写好了（${v.bytes} 字节）` + (v.over ? '——超了 4KB，砍掉尾部了。' : '。')),
      },
      async execute(args, exec) {
        const sid = exec?.agent?.session?.id;
        try {
          const r = handoffWrite({
            who: args.who,
            progress: args.progress,
            next: args.next,
            block: args.block,
            detail: args.detail,
          });
          // 0.8.0：必做组的「状态认定」——写成功才计入，写失败/抛错只记不计入
          if (sid) markMustDo(sid, 'book_handoff_write', true);
          return r;
        } catch (e) {
          if (sid) markMustDo(sid, 'book_handoff_write', false, String(e?.message ?? e));
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_handoff_read',
      description: '读「§〇 交接」全文。新会话开场先看这个，就知道该从哪儿接着干。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            exists: { type: 'boolean' },
            bytes: { type: 'integer' },
            text: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读取失败：' + (v.error ?? '未知错误'));
          if (!v.exists) return textOut('还没有交接文件——换会话前记得写一份。');
          return textOut(v.text + `\n\n（${v.bytes} 字节）`);
        },
      },
      async execute() {
        try {
          const h = handoffRead();
          return { ok: true, exists: h.exists, bytes: h.bytes, text: h.text };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },

    /* ------------------ dream ------------------ */
    {
      name: 'book_dream_run',
      description:
        '跑一次 dream：整理三本书。日记本里超过 30 天没人翻的条目降一级权重，权重掉到 1 以下就挪进「沉底/」——**只搬不删，教训那支永不衰减**；顺便报三本书的体量和主干年龄。dryRun=true 只看不动手。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          dryRun: { type: 'boolean', description: '只看不写，默认 false' },
          idleDays: { type: 'integer', description: '多少天算没人翻，默认 30' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            dryRun: { type: 'boolean' },
            idleDays: { type: 'integer' },
            decayed: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  branch: { type: 'string' },
                  title: { type: 'string' },
                  from: { type: 'integer' },
                  to: { type: 'integer' },
                  idleDays: { type: 'integer' },
                },
              },
            },
            sunk: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  branch: { type: 'string' },
                  title: { type: 'string' },
                  idleDays: { type: 'integer' },
                },
              },
            },
            tasteFaded: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string' },
                  pattern: { type: 'string' },
                  from: { type: 'string' },
                  to: { type: 'string' },
                  idleDays: { type: 'integer' },
                },
              },
            },
            tasteSunk: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string' },
                  pattern: { type: 'string' },
                  idleDays: { type: 'integer' },
                },
              },
            },
            diaryTotal: { type: 'integer' },
            diaryBytes: { type: 'integer' },
            workDays: { type: 'integer' },
            workEntries: { type: 'integer' },
            handoffBytes: { type: 'integer' },
            spineAgeDays: { type: 'integer' },
            spineStale: { type: 'boolean' },
            sessionsPruned: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  name: { type: 'string' },
                  idleDays: { type: 'integer' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('dream 失败：' + (v.error ?? '未知错误'));
          const head = v.dryRun ? '（演练，没动文件）' : '';
          const d = (v.decayed ?? []).map((x) => `- ${x.branch}/${x.title}：权重 ${x.from}→${x.to}（${x.idleDays} 天没翻）`).join('\n');
          const s = (v.sunk ?? []).map((x) => `- ${x.branch}/${x.title}：沉底（${x.idleDays} 天没翻）`).join('\n');
          const tf = (v.tasteFaded ?? []).map((x) => `- ${x.kind}/${x.pattern}：${x.from}→${x.to}（${x.idleDays} 天没碰）`).join('\n');
          const ts = (v.tasteSunk ?? []).map((x) => `- ${x.kind}/${x.pattern}：沉底（${x.idleDays} 天没碰）`).join('\n');
          const sp = (v.sessionsPruned ?? []).map((x) => `- ${x.name}（${x.idleDays} 天没动）`).join('\n');
          const lines = [
            `dream 跑完了${head}`,
            `日记本 ${v.diaryTotal} 条 / ${(v.diaryBytes / 1024).toFixed(1)} KB｜工作本 ${v.workDays} 天 ${v.workEntries} 条｜交接 ${v.handoffBytes} 字节`,
          ];
          if (d) lines.push(`\n降权 ${v.decayed.length} 条：\n${d}`);
          if (s) lines.push(`\n沉底 ${v.sunk.length} 条：\n${s}`);
          if (tf) lines.push(`\n爱恶降级 ${v.tasteFaded.length} 条：\n${tf}`);
          if (ts) lines.push(`\n爱恶沉底 ${v.tasteSunk.length} 条：\n${ts}`);
          if (sp) lines.push(`\n清掉会话状态 ${v.sessionsPruned.length} 个：\n${sp}`);
          if (!d && !s && !tf && !ts && !sp)
            lines.push('\n没有需要处理的条目（都没有超过 ' + v.idleDays + ' 天）。');
          if (v.spineStale) lines.push(`\n⚠️ 主干已经 ${v.spineAgeDays} 天没重写了，该翻一遍重写。`);
          return textOut(lines.join('\n'));
        },
      },
      async execute(args) {
        try {
          const r = dreamRun({ dryRun: Boolean(args.dryRun), idleDays: args.idleDays });
          // ⚠️ 只回 schema 里声明过的字段：多带一个就会被 DSH 判 invalid output
          return {
            ok: true,
            dryRun: r.dryRun,
            idleDays: r.idleDays,
            decayed: r.decayed,
            sunk: r.sunk,
            tasteFaded: r.tasteFaded,
            tasteSunk: r.tasteSunk,
            sessionsPruned: r.sessionsPruned,
            diaryTotal: r.diaryTotal,
            diaryBytes: r.diaryBytes,
            workDays: r.workDays,
            workEntries: r.workEntries,
            handoffBytes: r.handoffBytes,
            spineAgeDays: r.spineAgeDays,
            spineStale: r.spineStale,
          };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },

    /* ------------------ 只读审查（0.9.6） ------------------ */
    {
      name: 'book_review',
      description:
        '只读审查三本书，列出「可以处理」的条目提案——**不自动改任何文件**，改不改由你/主人决定。' +
        '会提案：复发≥2 且没 exec 的教训（按 correct 去更高层修）、缺 check 的教训、check 重复的教训、' +
        '悬着超过 staleDays 天没结的日记、超过字数上限的笔记本。' +
        '记忆会过时/重复/冲突，定期审，但只提案不动手。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          staleDays: { type: 'integer', description: '「悬着」多少天没结算过时，默认 30' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            count: { type: 'integer' },
            summary: {
              type: 'object',
              additionalProperties: false,
              properties: {
                workDays: { type: 'integer' },
                workEntries: { type: 'integer' },
                diaryTotal: { type: 'integer' },
                lessons: { type: 'integer' },
                unresolved: { type: 'integer' },
                cardChars: { type: 'integer' },
                cardLimit: { type: 'integer' },
              },
            },
            proposals: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string' },
                  target: { type: 'string' },
                  reason: { type: 'string' },
                  suggestion: { type: 'string' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('审查失败：' + (v.error ?? '未知错误'));
          const s = v.summary ?? {};
          const head = `只读审查完成（没改任何文件）：工作本 ${s.workDays ?? 0} 天 ${s.workEntries ?? 0} 条｜日记 ${s.diaryTotal ?? 0} 篇｜教训 ${s.lessons ?? 0} 条｜悬着 ${s.unresolved ?? 0} 条｜笔记本 ${s.cardChars ?? 0}/${s.cardLimit ?? 0} 字`;
          if (!v.count) return textOut(head + '\n没有需要处理的提案。');
          const rows = (v.proposals ?? []).map(
            (p, i) => `${i + 1}. [${p.kind}] ${p.target}\n   为什么：${p.reason}\n   建议：${p.suggestion}`,
          );
          return textOut(`${head}\n\n提案 ${v.count} 条（都只是建议，改不改由你决定）：\n${rows.join('\n')}`);
        },
      },
      async execute(args) {
        try {
          const r = reviewBook({ staleDays: Number(args.staleDays) > 0 ? Number(args.staleDays) : 30 });
          return { ok: true, count: r.proposals.length, summary: r.summary, proposals: r.proposals };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },

    /* ------------------ 欲（想要但还没有 · 文本记录） ------------------ */
    {
      name: 'book_want_add',
      description:
        '记一条「想要但还没有」。不是情绪数值，是一条具体的东西：想要什么、为什么。' +
        '空着是正常的——没有想要的东西时不该硬记。同一条未满足的不会重复记。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: {
          title: { type: 'string', description: '想要什么，一句话' },
          why: { type: 'string', description: '为什么想要（可省）' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            title: { type: 'string' },
            duplicate: { type: 'boolean' },
            open: { type: 'integer' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('没记上：' + (v.error ?? '未知错误'));
          if (v.duplicate) return textOut(`「${v.title}」已经记过了，还没满足。现在 ${v.open} 条未满足。`);
          return textOut(`记下了：「${v.title}」。现在 ${v.open} 条未满足。`);
        },
      },
      async execute(args) {
        try {
          return wantAdd({ title: args.title, why: args.why });
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_want_done',
      description: '把一条「欲」划掉——它满足了，或者不要了。划掉不删，留着能看出想要过什么。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['match'],
        properties: {
          match: { type: 'string', description: '关键词，命中第一条未满足的' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            done: { type: 'integer' },
            open: { type: 'integer' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) =>
          v.ok === false
            ? textOut('没划掉：' + (v.error ?? '未知错误'))
            : textOut(v.done ? `划掉了。还剩 ${v.open} 条未满足。` : '没找到匹配的未满足条目，没动。'),
      },
      async execute(args) {
        try {
          return wantDone(args.match);
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_want_list',
      description: '看现在「想要但还没有」的东西。空列表是正常的，不是错误。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            openCount: { type: 'integer' },
            open: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  day: { type: 'string' },
                  title: { type: 'string' },
                  why: { type: 'string' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读不到：' + (v.error ?? '未知错误'));
          if (!v.open || !v.open.length) return textOut('欲这一栏是空的。没有想要的东西。');
          const rows = v.open.map((x) => `- ${x.title}${x.why ? '（' + x.why + '）' : ''} [${x.day}]`);
          return textOut(`想要但还没有（${v.openCount} 条）：\n` + rows.join('\n'));
        },
      },
      async execute() {
        try {
          const r = wantList({ includeDone: false });
          return { ok: true, openCount: r.openCount, open: r.open };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },

    /* ------------------ 爱恶录（从情绪反推的偏好） ------------------ */
    {
      name: 'book_taste_add',
      description:
        '记一条「爱」或「恶」。来源是情绪：让 怒/哀/惧 上涨的事 → 恶；让 喜 上涨的事 → 爱。' +
        '但记的是「做法」，不是事件——要能迁移，比如「没查清就下结论」，不记「今天被骂了」。' +
        '同一个做法重复记不会堆条目，只会把证据 +1。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'pattern'],
        properties: {
          kind: { type: 'string', enum: ['爱', '恶'], description: '爱 = 顺着走；恶 = 尽量避开' },
          pattern: { type: 'string', description: '做法，一句话；要能迁移到下次' },
          trigger: { type: 'string', description: '什么触发的：哪件事、哪种情绪涨了（可省）' },
          strength: { type: 'string', enum: ['强', '中', '弱'], description: '强度，默认中' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            duplicate: { type: 'boolean' },
            kind: { type: 'string' },
            pattern: { type: 'string' },
            count: { type: 'integer' },
            strength: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('没记上：' + (v.error ?? '未知错误'));
          if (v.duplicate)
            return textOut(`又是这一条（${v.kind}·${v.strength}）：${v.pattern}。证据到 ${v.count} 次了。`);
          return textOut(`记下一条${v.kind}（${v.strength}）：${v.pattern}。证据 1 次。`);
        },
      },
      async execute(args) {
        try {
          return tasteAdd({
            kind: args.kind,
            pattern: args.pattern,
            trigger: args.trigger,
            strength: args.strength,
          });
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },    {
      name: 'book_taste_list',
      description: '看爱恶录：哪些做法本鲸想顺着走（爱），哪些想避开（恶）。空着是正常的。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['爱', '恶'], description: '只看一类（可省）' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            love: { type: 'integer' },
            hate: { type: 'integer' },
            items: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string' },
                  strength: { type: 'string' },
                  pattern: { type: 'string' },
                  trigger: { type: 'string' },
                  count: { type: 'integer' },
                  created: { type: 'string' },
                  last: { type: 'string' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读不到：' + (v.error ?? '未知错误'));
          if (!v.items || !v.items.length) return textOut('爱恶录是空的。还没走过几次，正常。');
          const rows = v.items.map(
            (x) =>
              `- ${x.kind}·${x.strength} ${x.pattern}${x.trigger ? '（' + x.trigger + '）' : ''}｜证据 ${x.count} 次`
          );
          return textOut(`爱 ${v.love} 条 / 恶 ${v.hate} 条：\n` + rows.join('\n'));
        },
      },
      async execute(args) {
        try {
          const r = tasteList({ kind: args.kind });
          return { ok: true, love: r.love, hate: r.hate, items: r.items };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },

    /* ------------------ 去 AI 味（清单 + 自检） ------------------ */
    {
      name: 'book_style_read',
      description:
        '读「去 AI 味」清单：写口播稿、B 站文案、日记前先扫一眼。' +
        '清单在 ~/.dsh/book/anti-ai.md，可以直接改。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            text: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('读不到：' + (v.error ?? '未知错误'));
          return textOut(v.text ?? '');
        },
      },
      async execute() {
        try {
          return { ok: true, text: styleGuide() };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
    {
      name: 'book_style_check',
      description:
        '给一段文字做「AI 味」自检：套话、长句、列表依赖、结尾总结、加粗密度、排比。' +
        '规则匹配，不是模型判断——它只指出「像文件不像人话」的地方，不评好坏。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          text: { type: 'string', description: '要检查的文字，原文贴进来' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            chars: { type: 'integer' },
            score: { type: 'integer' },
            verdict: { type: 'string' },
            hits: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  type: { type: 'string' },
                  detail: { type: 'string' },
                  sample: { type: 'string' },
                },
              },
            },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('查不了：' + (v.error ?? '未知错误'));
          const lines = [`AI 味分数：${v.score}（越低越好，共 ${v.chars} 字）`];
          if (v.hits?.length) {
            for (const h of v.hits) lines.push(`- ${h.type}：${h.detail}${h.sample ? `｜例：${h.sample}` : ''}`);
          }
          lines.push(v.verdict ?? '');
          return textOut(lines.join('\n'));
        },
      },
      async execute(args) {
        try {
          const r = styleCheck(args.text);
          return { ok: true, chars: r.chars, score: r.score, verdict: r.verdict, hits: r.hits };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    },
  ];

  // 分组注册（0.6.0）：core 立即注册，其余组按需展开——省下每轮的工具定义 token
  // 0.7.9：分组从配置解析（config.json 的 toolGroups / groupDesc），没归组的回 core 保底
  const cfg = readConfig();
  const grouping = cfg.toolGrouping !== false;
  const {
    groups: TOOL_GROUPS,
    descriptions: GROUP_DESC,
    warnings: groupWarnings,
  } = resolveToolGroups(cfg, tools.map((d) => d?.name).filter(Boolean));
  for (const w of groupWarnings) ctx.logger?.warn?.(`dsh-book: 分组配置：${w}`);
  const groupOf = (name) => {
    for (const [g, names] of Object.entries(TOOL_GROUPS)) if (names.includes(name)) return g;
    return 'core';
  };
  // 0.8.0：必做组必须是 core 的子集——必做的工具永远注册，不需要展开。
  // 配到按需组里的，启动时剔除并 warn，免得「必做」变成「得先点开才能做」。
  const mustDo = (Array.isArray(cfg.mustDo) ? cfg.mustDo : DEFAULT_CONFIG.mustDo)
    .map((n) => String(n))
    .filter((n) => {
      if ((TOOL_GROUPS.core ?? []).includes(n)) return true;
      ctx.logger?.warn?.(`dsh-book: 必做工具 ${n} 不在 core 组，已从必做里剔除`);
      return false;
    });
  const registered = new Map();
  const deferred = new Map();
  // 0.7.3：ctx.tools.register() 返回一个注销函数。留着它，工具组才能「收回」。
  const disposers = new Map();
  const register = (def) => {
    if (registered.has(def.name)) return;
    try {
      const dispose = ctx.tools.register(def);
      registered.set(def.name, def);
      if (typeof dispose === 'function') disposers.set(def.name, dispose);
    } catch (e) {
      ctx.logger?.warn?.(`dsh-book: 注册工具 ${def.name} 失败：${e?.message ?? e}`);
    }
  };

  // 0.7.3：展开的组要能被收回。
  // 只展开不收回，省下的 token 迟早被展开的组吃回去——所以每个组记「上次用到第几轮」，
  // 超过 groupTtlTurns 轮没再用，就调注销函数收回，定义放回 deferred。
  const openedGroups = new Map(); // group -> { defs: Map<name, def>, lastUsedTurn }
  let globalTurn = 0;             // 全局轮次计数（不分会话，够用了）
  const closeGroup = (g) => {
    const rec = openedGroups.get(g);
    if (!rec) return [];
    const closed = [];
    for (const [name, def] of rec.defs) {
      try {
        const dispose = disposers.get(name);
        if (typeof dispose === 'function') dispose();
      } catch (e) {
        ctx.logger?.warn?.(`dsh-book: 收回工具 ${name} 失败：${e?.message ?? e}`);
      }
      disposers.delete(name);
      registered.delete(name);
      deferred.set(name, { def, group: g });
      closed.push(name);
    }
    openedGroups.delete(g);
    return closed;
  };

  if (!grouping) {
    for (const def of tools) register(def);
  } else {
    for (const def of tools) {
      const g = groupOf(def.name);
      if (g === 'core') register(def);
      else deferred.set(def.name, { def, group: g });
    }
    register({
      name: 'book_tools_list',
      description:
        '列出小本本里还没展开的工具组。分组是为了省上下文——用不到的组不会一直挂在工具列表里。',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            groups: { type: 'object', additionalProperties: true },
            hint: { type: 'string' },
          },
        },
        render: (_a, v) => {
          const groups = v.groups || {};
          const lines = Object.keys(groups).map(
            (g) => `- ${g}：${GROUP_DESC[g] || ''}（${groups[g].length} 个工具）`
          );
          if (!lines.length) return textOut('所有工具都已展开。');
          return textOut(['还没展开的组：', ...lines, '用 book_tools_open 打开其中一个。'].join('\n'));
        },
      },
      async execute() {
        const groups = {};
        for (const [name, v] of deferred) (groups[v.group] ??= []).push(name);
        return { ok: true, groups, hint: '用 book_tools_open(group) 展开' };
      },
    });
    register({
      name: 'book_tools_open',
      description: '展开小本本的某个工具组，展开后组里的工具在本轮和以后都可用。',
      parameters: {
        group: { type: 'string', required: true, description: '组名，见 book_tools_list' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            group: { type: 'string' },
            opened: { type: 'array', items: { type: 'string' } },
            remaining: { type: 'array', items: { type: 'string' } },
            error: { type: 'string' },
          },
        },
        render: (_a, v) => {
          if (v.ok === false) return textOut('展开失败：' + (v.error ?? '未知错误'));
          const rest = (v.remaining || []).length ? `\n还剩：${v.remaining.join('、')}` : '';
          return textOut(`已展开「${v.group}」：${(v.opened || []).join('、') || '（空）'}${rest}`);
        },
      },
      async execute(args) {
        const g = String(args?.group ?? '').trim();
        if (!g) return { ok: false, error: 'group 不能为空' };
        const opened = [];
        const defs = new Map();
        for (const [name, v] of [...deferred]) {
          if (v.group === g) {
            register(v.def);
            defs.set(name, v.def);
            deferred.delete(name);
            opened.push(name);
          }
        }
        // 0.7.3：记下展开时的轮次；超过 groupTtlTurns 轮没再用会被收回
        if (defs.size) openedGroups.set(g, { defs, lastUsedTurn: globalTurn });
        const remaining = [...new Set([...deferred].map(([, v]) => v.group))];
        return { ok: true, group: g, opened, remaining };
      },
    });
  }

  const systemPrompt = ctx.get?.('systemPrompt');
  if (systemPrompt?.section) {
    // 笔记本：人格红线，先放
    systemPrompt.section({
      name: 'book:card',
      order: 200,
      text: () => {
        try {
          const d = cardDigest(opts());
          return d ? `【小本本 · 笔记本】\n${d}` : '';
        } catch {
          return '';
        }
      },
    });
    // 1.0.0：线（优先顺着线做）——活动中的任务线/因果线，放在工作本前面
    systemPrompt.section({
      name: 'book:lines',
      order: 201,
      text: () => {
        try {
          const d = lineDigest();
          return d ? `【小本本 · 线（优先顺着线做：任务线看进展，因果线看前因→后果）】\n${d}` : '';
        } catch {
          return '';
        }
      },
    });
    // 工作本：最近三天摘要，后放
    systemPrompt.section({
      name: 'book:work',
      order: 202,
      text: () => {
        try {
          const d = workDigest(opts());
          if (d) return `【小本本 · 工作本 · 最近三天】\n${d}`;
          // 0.5.1 空窗兜底：三天一条没有时，往前捞最近 5 条，别让注入空着
          const f = workDigestFallback(opts());
          return f ? `【小本本 · 工作本 · 最近记录】\n${f}` : '';
        } catch {
          return '';
        }
      },
    });
    // §〇 交接：只注「下一步 + 卡点」，压到 220 字
    systemPrompt.section({
      name: 'book:handoff',
      order: 203,
      text: () => {
        try {
          const d = handoffDigest();
          return d ? `【小本本 · 交接（换会话接着干）】\n${d}` : '';
        } catch {
          return '';
        }
      },
    });
    // 0.3.0 心境：现在是什么状态。怒散得快、喜留得久，所以这里的数是衰减算过的
    systemPrompt.section({
      name: 'book:mood',
      order: 204,
      text: () => {
        try {
          if (readConfig().injectMood === false) return '';
          const moodText = describeMood(decayMood(readMood()));
          const relText = describeRelation(readRelation());
          const parts = [];
          if (moodText) parts.push(moodText);
          if (relText) parts.push('关系：' + relText);
          return parts.length ? `【本鲸现在的心境】\n${parts.join('\n')}` : '';
        } catch {
          return '';
        }
      },
    });
    // 欲：想要但还没有。没东西就整段不注入——空着是对的，不是缺数据。
    systemPrompt.section({
      name: 'book:want',
      order: 205,
      text: () => {
        try {
          if (readConfig().injectWant === false) return '';
          const d = wantDigest();
          return d ? `【本鲸想要但还没有】\n${d}` : '';
        } catch {
          return '';
        }
      },
    });
    // 爱恶录：从情绪反推的偏好。同样空着就不注入。
    systemPrompt.section({
      name: 'book:taste',
      order: 206,
      text: () => {
        try {
          if (readConfig().injectTaste === false) return '';
          const d = tasteDigest();
          return d ? `【本鲸的爱恶录（爱=顺着走，恶=尽量避开）】\n${d}` : '';
        } catch {
          return '';
        }
      },
    });
    // 0.5.1 欠着的：日记里「悬着」的 + 没满足的「欲」，合成一行主动提醒。
    // 为什么：这些事记下来了却躺在库里不吭声，等于白记。
    // 没有欠着就整段不注入——空着是好事，不是缺数据。
    systemPrompt.section({
      name: 'book:pending',
      order: 207,
      text: () => {
        try {
          if (readConfig().injectPending === false) return '';
          const parts = [];
          try {
            // resolved: true 的不再念——悬着的事总得有个收尾的办法
            const pend = diaryList({ branch: '悬着', limit: 3 }).filter((x) => !x.resolved);
            if (pend.length) {
              const rows = pend.map((x) => {
                const d = String(x.created || '').slice(5, 10);
                return d ? `${x.title}（${d}）` : x.title;
              });
              parts.push('悬着：' + rows.join('、'));
            }
          } catch {
            /* 日记读不到就少一行，不影响其它注入 */
          }
          try {
            const w = wantList();
            if (w.openCount) parts.push('还想要：' + w.open.slice(0, 3).map((x) => x.title).join('、'));
          } catch {
            /* 欲读不到同理 */
          }
          return parts.length ? `【欠着的】${parts.join('　')}` : '';
        } catch {
          return '';
        }
      },
    });

    // 0.7.5：把「后面还有几组收起着」直接说出来。
    // 只留一个入口却不预告，模型压根不会去搜——它不知道有东西可搜。
    // 成本约 50 字/轮；没有收起组时整段不出现。这不是工具，是注入，不占一次调用。
    systemPrompt.section({
      name: 'book:groups',
      order: 208,
      text: () => {
        try {
          if (readConfig().injectGroups === false) return '';
          const groups = [...new Set([...deferred].map(([, v]) => v.group))];
          if (!groups.length) return '';
          return `【工具组】还有 ${groups.length} 组收起中：${groups.join('、')}（调 book_tools_open 展开）`;
        } catch {
          return '';
        }
      },
    });
    // 0.7.6：教训清单。每条约一句「下次该怎么做」，主人教的排最前。
    // 为什么放注入：教训永不衰减但以前只靠搜，等于记了想不起来——清单是「摆在眼前」的那半。
    systemPrompt.section({
      name: 'book:lessons',
      order: 209,
      text: () => {
        try {
          if (readConfig().injectLessons === false) return '';
          const d = lessonDigest();
          return d ? `【小本本 · 教训（每轮看一眼，别再犯）】\n${d}` : '';
        } catch {
          return '';
        }
      },
    });
    // 0.9.9：经验（哪里做对了）。和教训对称、永不衰减；对应教训的经验也会在教训清单里紧跟显示。
    systemPrompt.section({
      name: 'book:experience',
      order: 210,
      text: () => {
        try {
          const d = experienceDigest();
          return d ? `【小本本 · 经验（哪里做对了 / 下次可以这样做）】\n${d}` : '';
        } catch {
          return '';
        }
      },
    });
    // 0.8.3：人味。学自 dsh-fish-tone 的密度与保护区，但只出提示词、不改文本。
    // 「聊天松、干活一个字都不加」的分界写在提示里，跟心境一样每轮在场。
    systemPrompt.section({
      name: 'book:tone',
      order: 211,
      text: () => {
        try {
          const cfg = readConfig();
          if (cfg.injectTone === false) return '';
          return buildTonePrompt(cfg.toneLevel);
        } catch {
          return '';
        }
      },
    });
  }
  //
  // 三条红线，写死在这，别再改回去：
  //   1. 不 deny —— 任何情况下都不拒绝工具调用；
  //   2. 不改写用户消息 —— 注入一律是独立消息，带 source.kind='plugin'；
  //   3. 不隐式调模型 —— 这里没有一次额外的模型/网络调用，只读本地文件。
  const pendingReinject = new Map(); // sid -> true
  const pendingRemind = new Map();   // sid -> 提醒文本
  // 拿不到 createUserMessage 时的第二条注入路：一次性的 systemPrompt 临时段
  // （真机 0.2.0 第一次验证拿到 NULL，宿主模块在 app.asar 里，磁盘上找不到）
  // 0.9.7：改成按会话存（pendingNotes: sid -> text），送达时写 diag 确认，不再是一个全局单例。
  const pendingNotes = new Map();
  let lastActiveSid = null;
  const appendNote = (sid, text) => {
    const key = sid || 'unknown';
    const t = String(text || '').trim();
    if (!t) return;
    const old = pendingNotes.get(key) || '';
    pendingNotes.set(key, old ? `${old}\n\n${t}` : t);
  };
  const lastRemindAt = new Map();    // sid -> 上次提醒时间
  const lastMustDoAt = new Map();    // sid -> 上次「必做未完成」提醒时间
  const lastMisuseScan = new Map();  // sid -> 上次扫过的用户消息（0.8.5：用错检测去重）
  const lastRecallFor = new Map();   // sid -> 上次做过自动回忆的用户消息（0.9.7，避免同一条重复注入）
  const turnStats = new Map();       // sid -> { steps, wrote, tools }
  const WRITE_TOOLS = new Set([
    // 0.8.2：清掉 book_card_add / book_card_remove / book_taste_mark——
    // 这三个工具 0.5.x 就删了，名单一直没清（wiring 测试抓到的死名字）。
    'book_work_add', 'book_diary_add', 'book_handoff_write', 'book_dream_run', 'book_taste_add',
    // 0.8.1：0.7.2 把收尾统一到 book_finalize 之后，它才是真正的写入口。
    // 漏了它，「这轮有落笔」永远判成 false——落笔提醒和必做提醒都触发不了。
    'book_finalize', 'book_lesson_add', 'book_want_add', 'book_want_done',
    // 0.8.2：合并也会写教训（新建合并条 + 旧条目标 merged）
    'book_lesson_merge',
  ]);
  // 0.9.4：只有「真写了内容」（工作本/教训/日记/合并/收尾入口）的轮次才检查必做；
  // 只动 taste / want / handoff 这种附属记录，不该被催「收尾必做」。
  const CONTENT_WRITE_TOOLS = new Set([
    'book_work_add', 'book_diary_add', 'book_lesson_add', 'book_lesson_merge', 'book_finalize',
  ]);

  const sidOf = (session) => (session && typeof session.id === 'string' ? session.id : null);
  const isSubagent = (session) => session?.header?.origin === 'subagent';

  // 1) 事件层：只观察，不改宿主任何状态
  //
  // 说明：DSH 的 session/event 是「作用域过滤」的（memory-protocol 的注释写着
  // root ctx 收不全），所以统计挂到 agent.ctx —— 第一次 pre-step 时挂一次。
  // root ctx 只做压缩事件的兜底：set 是幂等的，重复收到不会算错。
  const armedAgents = new WeakSet();

  const compactionEnd = (session, event) => {
    try {
      if (!event || event.type !== 'compaction/end') return;
      if (isSubagent(session)) return;
      const sid = sidOf(session);
      if (!sid) return;
      const err = event.data?.error;
      if (err !== undefined && err !== null && err !== '') return;
      if (!readConfig().enableReinject) return;
      if (createUserMessage) {
        pendingReinject.set(sid, true);
      } else {
        // 兜底路：直接拼成便签，由下一次系统提示组装时取走
        try {
          const snap = buildReinjection();
          if (snap) appendNote(sid, snap);
        } catch { /* 拼不出来就只留消息路径的标记 */ }
        diag(`compaction/end: 无构造器，快照进 pendingNotes（sid=${sid.slice(0, 8)}）`);
      }
      diag(`compaction/end armed sid=${sid.slice(0, 8)}`);
      ctx.logger?.info?.('dsh-book: 压缩结束，下次 pre-step 补一份进度快照');
    } catch {
      /* 事件处理绝不把异常抛给宿主 */
    }
  };

  const handleSessionEvent = (session, event) => {
    try {
      const sid = sidOf(session);
      if (!sid || !event || typeof event.type !== 'string' || isSubagent(session)) return;
      const t = event.type;

      if (t === 'compaction/end') {
        compactionEnd(session, event);
        return;
      }

      if (t === 'turn/start') {
        globalTurn += 1; // 0.7.3：工具组 TTL 按全局轮次算
        turnStats.set(sid, { steps: 0, wrote: false, contentWrote: false, tools: [] });
        return;
      }

      if (t === 'tool/call') {
        const st = turnStats.get(sid) ?? { steps: 0, wrote: false, contentWrote: false, tools: [] };
        st.steps += 1;
        const toolName = String(event.data?.name ?? '');
        if (WRITE_TOOLS.has(toolName)) st.wrote = true;
        if (CONTENT_WRITE_TOOLS.has(toolName)) st.contentWrote = true;
        // 0.8.5：场景指纹——本轮调用过的工具名（去重，最多 8 个）
        if (toolName && !st.tools.includes(toolName) && st.tools.length < 8) st.tools.push(toolName);
        turnStats.set(sid, st);
        // 0.7.3：用到某个展开组里的工具，就把那个组的「上次使用轮次」刷新
        for (const [, rec] of openedGroups) {
          if (rec.defs.has(toolName)) {
            rec.lastUsedTurn = globalTurn;
            break;
          }
        }
        return;
      }

      if (t === 'turn/end') {
        // 0.7.3：先按 TTL 收回没人再用的工具组（与落笔提醒互不影响）
        try {
          const ttl = Number(readConfig()?.groupTtlTurns ?? 3);
          if (ttl > 0 && openedGroups.size) {
            for (const [g, rec] of [...openedGroups]) {
              if (globalTurn - rec.lastUsedTurn >= ttl) {
                const closed = closeGroup(g);
                diag(`ttl 收回组 ${g}（${closed.length} 个工具）`);
              }
            }
          }
        } catch {
          /* 收回失败不影响后续逻辑 */
        }
        const st = turnStats.get(sid);
        diag(`turn/end sid=${sid.slice(0, 8)} stats=${st ? `${st.steps}步/${st.wrote ? '有落笔' : '没落笔'}` : 'none'}`);
        turnStats.delete(sid);
        if (!st) return;
        // 0.8.0：必做组——这轮有写入、但本会话还没完成过必做，就提醒一次。
        // 只提醒，不拒绝任何调用（不 deny 的红线不动）。
        // 状态从磁盘读（mustdo.mjs），压缩后天然还在，不依赖内存。
        try {
          const c0 = readConfig();
          if (c0.enableMustDo !== false && mustDo.length && st.contentWrote) {
            const pend = pendingMustDo(sid, mustDo);
            if (pend.length) {
              const cd = (Number(c0.mustDoCooldownMin) || 30) * 60000;
              const now0 = Date.now();
              if (now0 - (lastMustDoAt.get(sid) ?? 0) >= cd) {
                lastMustDoAt.set(sid, now0);
                const line = `收尾必做还没完成：${pend.join('、')}。不是失败，只是还没计入收尾——调 book_handoff_write 或 book_finalize 的 handoff 字段补上。`;
                // 0.8.5：记一条漏用，带上本轮的场景指纹（调用过哪些工具）
                addMiss({
                  kind: 'miss',
                  tool: pend.join(','),
                  scenario: st.tools || [],
                  detail: '必做未完成：' + pend.join('、'),
                });
                if (createUserMessage) pendingRemind.set(sid, line);
                else appendNote(sid, line);
                diag(`mustdo remind: ${pend.join(',')}`);
              }
            }
          }
        } catch {
          /* 必做判定失败不影响落笔提醒 */
        }
        const cfg = readConfig();
        if (!cfg.enableRemind) return;
        if (st.steps < (Number(cfg.remindSteps) || 15) || st.wrote) return;
        const cooldownMs = (Number(cfg.remindCooldownMin) || 30) * 60000;
        const now = Date.now();
        if (now - (lastRemindAt.get(sid) ?? 0) < cooldownMs) return;
        lastRemindAt.set(sid, now);
        // 0.7.2：提醒改成指向唯一的收尾入口——让模型只需要想起一个名字。
        const line = `这轮 ${st.steps} 步没落笔：有结论/坑就调一次 book_finalize，工作本/教训/日记/交接一起写掉。`;
        if (createUserMessage) pendingRemind.set(sid, line);
        else {
          appendNote(sid, line);
          diag(`turn/end: 无构造器，提醒进 pendingNotes（sid=${sid.slice(0, 8)}）`);
        }
      }
    } catch {
      /* 同上 */
    }
  };

  // 两路都挂，靠 dispatch 去重：
  //   · root ctx —— 有的 DSH 版本会把 session/event 冒泡上来
  //   · agent.ctx —— DSH 官方注释说 session/event 是「作用域过滤」的，挂在 agent 上才收得全
  // 以前只挂 root，真机上 tool/call、turn/end 一条没收到，所以 0.2.0 第一次验证失败。
  const seenEvents = new Set();
  const dispatch = (session, event) => {
    try {
      const sid = sidOf(session);
      if (!sid || !event || typeof event.type !== 'string') return;
      const key = sid + '|' + (event.seq ?? `${event.type}@${event.time ?? ''}`);
      if (seenEvents.has(key)) return;
      seenEvents.add(key);
      if (seenEvents.size > 4000) seenEvents.clear();
      handleSessionEvent(session, event);
    } catch {
      /* 吞掉 */
    }
  };

  const armAgent = (agent) => {
    if (!agent || armedAgents.has(agent)) return;
    if (!agent.ctx || typeof agent.ctx.on !== 'function') {
      armAgent.missed = (armAgent.missed ?? 0) + 1;
      if (armAgent.missed <= 3) diag('armAgent: agent.ctx 不可用（agent 有 ctx 吗？）');
      return;
    }
    armedAgents.add(agent);
    agent.ctx.on('session/event', (session, event) => dispatch(session, event));
    diag('armAgent: 已挂 agent.ctx 的 session/event');
  };

  ctx.on('session/event', (session, event) => dispatch(session, event));

  // 2) 注入层：只在 pre-step 里加一条独立消息
  const findLastUserIndex = (msgs) => {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.source?.kind === 'user') return i;
    }
    return -1;
  };

  const RECALL_HEAD = '【小本本 · 自动回忆（旧记录，可能过时——引用前先核对现状）】';
  const renderRecall = (hits, hint = null) => {
    const label = (k) =>
      k === 'work' ? '工作本' : k === 'lesson' ? '教训' : k === 'experience' ? '经验' : k === 'line' ? '线' : '日记';
    const rows = hits.map((h) => {
      const d = String(h.day || '').slice(5);
      return `- [${label(h.kind)}] ${d} ${h.title}${h.excerpt ? '：' + h.excerpt : ''}`;
    });
    const head = hint?.day
      ? `【小本本 · 自动回忆 · ${hint.label}（${hint.day.slice(5)}）的旧记录，可能过时——引用前先核对现状】`
      : RECALL_HEAD;
    return `${head}\n${rows.join('\n')}`;
  };

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    armAgent(agent); // 第一次见到这个 agent 就把会话事件监听挂上
    const decision = await next();
    try {
      if (!decision || decision.kind !== 'enter' || signal?.aborted) return decision;
      const session = agent?.session;
      if (!session || isSubagent(session)) return decision;
      const sid = sidOf(session);
      if (!sid) return decision;
      lastActiveSid = sid;
      // 0.8.5：用错从主人的话里抓（同一条消息只扫一次）。
      // 放在这里是为了「没有 createUserMessage 的宿主也能记」——它不依赖注入。
      let userText = '';
      try {
        const idx = findLastUserIndex(decision.messages || []);
        const m = idx >= 0 ? decision.messages[idx] : null;
        const text = m && Array.isArray(m.content)
          ? m.content.filter((c) => c && c.type === 'text').map((c) => c.text).join(' ')
          : '';
        userText = text;
        if (text && lastMisuseScan.get(sid) !== text) {
          lastMisuseScan.set(sid, text);
          const hit = findMisuse(text);
          if (hit) addMiss({ kind: 'misuse', detail: `${hit}｜${text.slice(0, 150)}` });
        }
      } catch {
        /* 抓用错失败不影响注入 */
      }
      const st0 = turnStats.get(sid);
      diag(`pre-step sid=${sid.slice(0, 8)} steps=${st0?.steps ?? 0} reinject=${pendingReinject.has(sid)} remind=${pendingRemind.has(sid)} ctor=${createUserMessage ? 'ok' : 'NULL'}`);
      const cfg = readConfig();
      // 0.9.7：按当前用户消息自动回忆（每条用户消息最多一次）
      let recallText = '';
      try {
        if (cfg.enableRecall !== false && userText && lastRecallFor.get(sid) !== userText) {
          lastRecallFor.set(sid, userText);
          const maxChars = Number(cfg.recallLimitChars) > 0 ? Number(cfg.recallLimitChars) : 360;
          const minScore = Number.isFinite(Number(cfg.recallMinScore)) ? Number(cfg.recallMinScore) : 2;
          const hits = recallSearch(userText, { maxChars, minScore });
          if (hits.length) {
            recallText = renderRecall(hits, detectDateHint(userText));
            diag(`recall sid=${sid.slice(0, 8)} hits=${hits.length} chars=${recallText.length}`);
          }
        }
      } catch {
        /* 回忆失败不影响主流程 */
      }
      if (!createUserMessage) {
        if (recallText) appendNote(sid, recallText);
        return decision;
      }

      const texts = [];
      if (pendingReinject.get(sid) && cfg.enableReinject) {
        pendingReinject.delete(sid);
        const snap = buildReinjection();
        if (snap) texts.push(snap);
      }
      if (pendingRemind.get(sid) && cfg.enableRemind) {
        texts.push(pendingRemind.get(sid));
        pendingRemind.delete(sid);
      }
      if (recallText) texts.push(recallText);
      if (texts.length === 0) return decision;

      const injected = createUserMessage({
        content: [{ type: 'text', text: texts.join('\n\n') }],
        source: { kind: 'plugin', plugin: 'dsh-book', form: 'instructions' },
      });
      const msgs = decision.messages;
      const at = Math.max(0, findLastUserIndex(msgs));
      diag(`inject sid=${sid.slice(0, 8)} chunks=${texts.length} chars=${texts.join('\n\n').length} at=${at}/${msgs.length}`);
      return { ...decision, messages: [...msgs.slice(0, at), injected, ...msgs.slice(at)] };
    } catch (e) {
      ctx.logger?.warn?.('dsh-book: pre-step 注入失败，已放行原始消息：' + String(e?.message ?? e));
      return decision;
    }
  });

  // 构造器拿不到时：用一次性 systemPrompt 段把快照/提醒送进去。
  // 为什么不在 pre-step 里塞消息：宿主模块在 app.asar 里，动态 import 拿不到
  // createUserMessage（真机 0.2.0 第一次验证实测 NULL）。
  // 代价：段是全局的，多会话并发时会串——单会话无影响，已写进 README。
  if (!createUserMessage && systemPrompt?.section) {
    systemPrompt.section({
      name: 'book:note',
      order: 212,
      text: () => {
        try {
          if (!pendingNotes.size) return '';
          const sids = [...pendingNotes.keys()];
          const parts = [];
          for (const [k, t] of pendingNotes) if (t) parts.push(t);
          pendingNotes.clear();
          const out = parts.join('\n\n');
          if (out) {
            diag(`note delivered sids=${sids.map((s) => s.slice(0, 8)).join(',')} chars=${out.length}`);
          }
          return out;
        } catch {
          return '';
        }
      },
    });
    diag('已注册 systemPrompt 兜底段 book:note');
  }

  // ── 本地编辑页：直接在浏览器里改笔记本 ────────────────────────────
  // DSH 的「插件设置页」需要伴生前端包（client.js），本插件没有；改用 webServer 出一张表单页，
  // 打开 http://127.0.0.1:<GUI端口>/api/book/edit 就能改，存回同一个 card.md（不另起 notes.json）。
  const webServer = ctx.get?.('webServer');
  if (webServer?.register) {
    ctx.effect(
      () =>
        webServer.register({
          kind: 'prefix',
          path: '/api/book',
          handler: async (req, res) => {
            const url = new URL(req.url, 'http://127.0.0.1');
            const sub = url.pathname.replace(/^\/api\/book/, '') || '/';
            const send = (code, obj) => {
              const body = JSON.stringify(obj);
              res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
              res.end(body);
            };
            try {
              if (req.method === 'GET' && (sub === '/edit' || sub === '/')) {
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
                res.end(EDITOR_HTML());
                return;
              }
              if (req.method === 'GET' && sub === '/card') {
                const r = cardList(opts());
                send(200, {
                  ok: true,
                  mine: r.sections['我选的'] ?? [],
                  yours: r.sections['你要的'] ?? [],
                  chars: r.chars,
                  limit: r.limit,
                  file: r.file,
                });
                return;
              }
              if (req.method === 'POST' && sub === '/card') {
                // 0.9.2：body 上限 1MB，别让一个请求把内存撑爆；超了先排空再回 413
                const MAX_BODY = 1024 * 1024;
                const chunks = [];
                let total = 0;
                let tooBig = false;
                for await (const c of req) {
                  total += c.length;
                  if (total > MAX_BODY) {
                    tooBig = true;
                    break;
                  }
                  chunks.push(c);
                }
                if (tooBig) {
                  req.resume(); // 排空剩余字节，别让连接一直挂着
                  send(413, { ok: false, error: 'body 太大（上限 1MB）' });
                  return;
                }
                let data;
                try {
                  data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                } catch {
                  send(400, { ok: false, error: 'body 不是合法 JSON' });
                  return;
                }
                const r = cardReplace({ mine: data.mine, yours: data.yours }, opts());
                send(200, { ok: true, chars: r.chars, limit: r.limit, over: Boolean(r.over) });
                return;
              }
              send(404, { ok: false, error: 'unknown ' + req.method + ' ' + sub });
            } catch (e) {
              send(500, { ok: false, error: String(e?.message ?? e) });
            }
          },
        }),
      'dsh-book: /api/book 路由',
    );
  }
}

/** 编辑页（单页，无依赖） */
function EDITOR_HTML() {
  const CSS = [
    '*{box-sizing:border-box}',
    'body{margin:0;background:#0f172a;color:#e2e8f0;font:14px/1.7 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;padding:24px}',
    'h1{font-size:18px;margin:0 0 4px}',
    '.sub{color:#8fa3bf;font-size:12px;margin-bottom:18px}',
    '.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;max-width:1100px}',
    '@media(max-width:820px){.grid{grid-template-columns:1fr}}',
    'label{display:block;font-weight:600;margin-bottom:6px;color:#7dd3fc}',
    'textarea{width:100%;height:320px;background:#111c30;color:#e2e8f0;border:1px solid rgba(125,211,252,.25);border-radius:8px;padding:12px;font:13px/1.7 inherit;resize:vertical}',
    'textarea:focus{outline:none;border-color:#22d3ee}',
    '.hint{color:#64748b;font-size:12px;margin-top:6px}',
    '.bar{margin-top:18px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}',
    'button{background:#22d3ee;color:#062330;border:0;border-radius:8px;padding:9px 22px;font:600 14px inherit;cursor:pointer}',
    'button:disabled{opacity:.5;cursor:default}',
    '#stat{color:#8fa3bf;font-size:13px}',
    '#toast{position:fixed;left:50%;bottom:34px;transform:translateX(-50%) translateY(20px);background:#0b1220;border:1px solid rgba(74,222,128,.5);color:#4ade80;padding:10px 20px;border-radius:10px;opacity:0;transition:.2s;pointer-events:none}',
    '#toast.show{opacity:1;transform:translateX(-50%) translateY(0)}',
    '#toast.bad{border-color:rgba(248,113,113,.5);color:#f87171}',
  ].join('');

  const JS = [
    'const $=id=>document.getElementById(id);',
    'const clean=a=>(a||[]).map(x=>String(x).replace(/^[-*]\\s*/,""));',
    'async function load(){',
    '  const r=await fetch("/api/book/card",{cache:"no-store"});const d=await r.json();',
    '  $("mine").value=clean(d.mine).join("\\n");',
    '  $("yours").value=clean(d.yours).join("\\n");',
    '  $("stat").textContent=d.chars+"/"+d.limit+" 字";',
    '}',
    'function toast(msg,bad){const t=$("toast");t.textContent=msg;t.className="show"+(bad?" bad":"");setTimeout(()=>{t.className="";},2200);}',
    'async function save(){',
    '  $("save").disabled=true;',
    '  try{',
    '    const r=await fetch("/api/book/card",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({mine:$("mine").value.split("\\n"),yours:$("yours").value.split("\\n")})});',
    '    const d=await r.json();',
    '    if(!d.ok)throw new Error(d.error||"保存失败");',
    '    $("stat").textContent=d.chars+"/"+d.limit+" 字";',
    '    toast(d.over?"已保存，但超了字数上限":"笔记本已更新");',
    '  }catch(e){toast("保存失败："+e.message,true);}',
    '  finally{$("save").disabled=false;}',
    '}',
    '$("save").addEventListener("click",save);',
    'load();',
  ].join('\n');

  return (
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<title>小本本 · 核心笔记本</title><style>' + CSS + '</style></head><body>' +
    '<h1>小本本 · 核心笔记本</h1>' +
    '<div class="sub">每轮注入，上限 600 字。一行一条；改完点保存，会直接写回 card.md。</div>' +
    '<div class="grid">' +
    '<div><label>我选的（本鲸自己认的原则）</label>' +
    '<textarea id="mine" spellcheck="false"></textarea>' +
    '<div class="hint">本鲸可以拒绝、可以改；不是讨好谁写的话。</div></div>' +
    '<div><label>你要的（主人希望的样子）</label>' +
    '<textarea id="yours" spellcheck="false"></textarea>' +
    '<div class="hint">两边冲突时不自动合并，摆着。</div></div>' +
    '</div>' +
    '<div class="bar"><button id="save">保存</button><span id="stat">加载中…</span></div>' +
    '<div id="toast"></div>' +
    '<script>' + JS + '</script>' +
    '</body></html>'
  );
}
