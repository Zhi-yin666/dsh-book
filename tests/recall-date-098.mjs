// 自动回忆的时间词识别（0.9.8）回归测试：说「昨天/前天/12月14日/周二」时优先回忆那天的记录。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-recall-date-'))
fs.mkdirSync(path.join(tmp, '.dsh-book', 'work'), { recursive: true })
process.chdir(tmp)

const store = await import('../lib/store.mjs')
const checks = []
const check = (name, cond, extra = '') => checks.push([name, !!cond, extra])

const pad = (n) => String(n).padStart(2, '0')
const dayKey = (ago) => {
  const d = new Date()
  d.setDate(d.getDate() - ago)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const y = dayKey(1)
const before = dayKey(2)
const old = dayKey(3)
for (const [day, title] of [[y, '昨天的实验记录'], [before, '前天的实验记录'], [old, '大前天的实验记录']]) {
  fs.writeFileSync(path.join(tmp, '.dsh-book', 'work', `${day}.md`), `## 10:00 · ${title}\n- 这一条只属于 ${day}\n`, 'utf8')
}
store.workAdd({ title: '今天的任务', detail: '今天的事' })

const h1 = store.detectDateHint('昨天，你还记得你说了什么吗')
check('认出「昨天」', h1?.day === y && h1?.label === '昨天', JSON.stringify(h1))
const h2 = store.detectDateHint('前天那个事')
check('认出「前天」', h2?.day === before, JSON.stringify(h2))
const h3 = store.detectDateHint('大前天那个事')
check('「大前天」不误判成前天', h3?.day === old, JSON.stringify(h3))
const md = Number(dayKey(1).slice(5, 7))
const dd = Number(dayKey(1).slice(8, 10))
const h4 = store.detectDateHint(`${md}月${dd}日 干了什么`)
check('认出「M月D日」', h4?.day === y, JSON.stringify(h4))
check('无时间词返回 null', store.detectDateHint('失乐园三视图那个') === null, JSON.stringify(store.detectDateHint('失乐园三视图那个')))

// 时间词优先：即使字面和昨天记录毫不相关，也把那天的记录捞出来
const r1 = store.recallSearch('昨天你还记得你说了什么吗')
check('「昨天」回忆有结果', r1.length > 0, JSON.stringify(r1))
check('「昨天」只回忆昨天的记录', r1.every((x) => x.day === y), JSON.stringify(r1.map((x) => [x.day, x.title])))
check('捞到了昨天的标题', r1.some((x) => x.title === '昨天的实验记录'), JSON.stringify(r1.map((x) => x.title)))
const r2 = store.recallSearch('前天那个事')
check('「前天」捞到前天', r2.some((x) => x.day === before && x.title === '前天的实验记录'), JSON.stringify(r2.map((x) => [x.day, x.title])))
const r3 = store.recallSearch('大前天那个事')
check('「大前天」捞到大前天', r3.some((x) => x.day === old), JSON.stringify(r3.map((x) => [x.day, x.title])))
check('不传时间词时不会乱带日期（今天任务不含日期词时）', store.recallSearch('今天的任务').every((x) => x.day === dayKey(0)), JSON.stringify(store.recallSearch('今天的任务').map((x) => x.day)))

// 集成：pre-step 的 head 带 昨天(label + MM-DD)
const { apply } = await import('../lib/index.js')
const sections = []
const handlers = {}
const ctx = {
  tools: { register: () => {} },
  get: (n) => (n === 'systemPrompt' ? { section: (s) => sections.push(s) } : null),
  on: (evt, fn) => { (handlers[evt] ??= []).push(fn) },
  effect: () => {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
}
apply(ctx)
const noteSec = sections.find((s) => s.name === 'book:note')
const agent = { session: { id: 'recall-date-sid', header: { origin: 'main' } }, ctx: { on: (evt, fn) => { (handlers['agent:' + evt] ??= []).push(fn) } } }
for (const h of handlers['agent/pre-step'] ?? []) {
  await h({ agent, signal: { aborted: false } }, async () => ({
    kind: 'enter',
    messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '昨天你还记得你说了什么吗' }] }],
  }))
}
const note = noteSec ? String(noteSec.text() ?? '') : ''
check('回忆抬头标了「昨天」与日期', note.includes('自动回忆 · 昨天') && note.includes(y.slice(5)), note.slice(0, 120))
check('回忆里是昨天的记录', note.includes('昨天的实验记录'), note)

process.chdir(os.tmpdir())
fs.rmSync(tmp, { recursive: true, force: true })

console.log('')
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`)
const allOk = checks.every((c) => c[1])
console.log('\n结果:', allOk ? 'PASS' : 'FAIL')
process.exit(allOk ? 0 : 1)
