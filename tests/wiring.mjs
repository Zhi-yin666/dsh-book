// 接线测试（0.8.2）——专抓「配置/名单改了，但别处没跟上」
// 只读源码文本 + 不用真宿主，快、稳、不碰数据。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(here, '..', 'lib', 'index.js'), 'utf8')

const checks = []
const check = (n, ok, x = '') => checks.push([n, !!ok, x])

// 1) 所有工具名
const names = [...src.matchAll(/name:\s*'(book_[a-z_]+)'/g)].map((m) => m[1])
const uniq = [...new Set(names)]
check('工具名数量正常', uniq.length >= 15, String(uniq.length))

// 2) 每个工具都归了组（book_tools_list/open 是分组机制自己的元工具，不进组）
const META = new Set(['book_tools_list', 'book_tools_open'])
const groupsBlock = src.match(/const DEFAULT_TOOL_GROUPS = \{([\s\S]*?)\n\};/)
check('找到 DEFAULT_TOOL_GROUPS', !!groupsBlock)
const grouped = groupsBlock ? [...groupsBlock[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : []
check(
  '每个工具都归了组',
  uniq.filter((n) => !META.has(n)).every((n) => grouped.includes(n)),
  uniq.filter((n) => !META.has(n) && !grouped.includes(n)).join(','),
)

// 3) 组里没有不存在的工具
check(
  '组里没有不存在的工具',
  grouped.every((n) => uniq.includes(n)),
  grouped.filter((n) => !uniq.includes(n)).join(','),
)

// 4) WRITE_TOOLS 里的名字都真实存在
const writeBlock = src.match(/const WRITE_TOOLS = new Set\(\[([\s\S]*?)\]\);/)
check('找到 WRITE_TOOLS', !!writeBlock)
const writes = writeBlock ? [...writeBlock[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : []
check(
  'WRITE_TOOLS 都是真实工具',
  writes.every((n) => uniq.includes(n)),
  writes.filter((n) => !uniq.includes(n)).join(','),
)

// 5) 注入段 name / order 唯一
const sections = [...src.matchAll(/name: '(book:[a-z]+)'[\s\S]*?order: (\d+)/g)].map((m) => ({ name: m[1], order: Number(m[2]) }))
check('找到注入段', sections.length >= 8, String(sections.length))
check('注入段 name 唯一', new Set(sections.map((s) => s.name)).size === sections.length, JSON.stringify(sections.map((s) => s.name)))
check('注入段 order 唯一', new Set(sections.map((s) => s.order)).size === sections.length, JSON.stringify(sections.map((s) => s.order)))

console.log('')
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`)
const allOk = checks.every((c) => c[1])
console.log('\n结果:', allOk ? 'PASS' : 'FAIL')
process.exit(allOk ? 0 : 1)
