// 会话状态清理测试（0.8.2）——不碰真实数据
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-book-session-'))
fs.mkdirSync(path.join(tmp, '.dsh-book', 'session'), { recursive: true })
process.chdir(tmp)

const store = await import('../lib/store.mjs')
const dir = path.join(tmp, '.dsh-book', 'session')
const oldFile = path.join(dir, 'old.json')
const newFile = path.join(dir, 'new.json')
fs.writeFileSync(oldFile, '{"checks":{}}')
fs.writeFileSync(newFile, '{"checks":{}}')
const old = new Date(Date.now() - 40 * 86400000)
fs.utimesSync(oldFile, old, old)

const checks = []
const check = (n, ok, x = '') => checks.push([n, !!ok, x])

const dry = store.dreamRun({ dryRun: true })
check('dryRun 报告旧文件', dry.sessionsPruned.some((x) => x.name === 'old.json'), JSON.stringify(dry.sessionsPruned))
check('dryRun 不删', fs.existsSync(oldFile))

const real = store.dreamRun({})
check('真跑删掉旧文件', !fs.existsSync(oldFile))
check('新文件保留', fs.existsSync(newFile))
check('真跑报告里没有新文件', !real.sessionsPruned.some((x) => x.name === 'new.json'))

process.chdir(os.tmpdir())
fs.rmSync(tmp, { recursive: true, force: true })

console.log('')
for (const [n, ok, x] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x && !ok ? '  -> ' + x : ''}`)
const allOk = checks.every((c) => c[1])
console.log('\n结果:', allOk ? 'PASS' : 'FAIL')
process.exit(allOk ? 0 : 1)
