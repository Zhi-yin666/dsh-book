// 教训合并测试（0.8.2）——不碰真实数据
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-merge-'))
fs.mkdirSync(path.join(tmp, '.dsh-book', 'diary', '教训'), { recursive: true })
process.chdir(tmp)

const store = await import('../lib/store.mjs')
const checks = []
const check = (n, ok, x = '') => checks.push([n, !!ok, x])

store.lessonAdd({ title: '甲', check: '做法甲', source: '自己做错' })
store.lessonAdd({ title: '乙', check: '做法乙', source: '自己做错' })
store.lessonAdd({ title: '丙', check: '做法丙', source: '自己做错' })

check('三条都在', store.lessonList().length === 3)

const r = store.lessonMerge({ title: '甲乙合并', check: '合并后的做法', from: ['甲', '乙'] })
check('合并成功', r.ok === true && r.merged.length === 2, JSON.stringify(r.merged))
check(
  '旧条目标了 merged',
  r.merged.every((n) => fs.readFileSync(path.join(tmp, '.dsh-book', 'diary', '教训', n), 'utf8').includes('merged: true')),
  JSON.stringify(r.merged),
)

const after = store.lessonList()
check('清单只剩合并条 + 丙', after.length === 2, JSON.stringify(after.map((x) => x.title)))
check('合并条在清单里', after.some((x) => x.title.includes('甲乙合并')))
const digest = store.lessonDigest()
check('digest 含合并后的做法', digest.includes('合并后的做法'), digest)
check('digest 不含旧做法', !digest.includes('做法甲') && !digest.includes('做法乙'), digest)

let threw = false
try {
  store.lessonMerge({ title: 'x', check: 'y', from: ['不存在'] })
} catch {
  threw = true
}
check('找不到条目会拒绝', threw)

process.chdir(os.tmpdir())
fs.rmSync(tmp, { recursive: true, force: true })

console.log('')
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`)
const allOk = checks.every((c) => c[1])
console.log('\n结果:', allOk ? 'PASS' : 'FAIL')
process.exit(allOk ? 0 : 1)
