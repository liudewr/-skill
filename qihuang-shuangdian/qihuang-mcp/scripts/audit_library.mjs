// 资料库审计：分层/书目/许可/重复/META 只读盘点。
// 用法：node scripts/audit_library.mjs
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DB_FILE = resolve(__dirname, '..', 'data', 'index.db')
const db = new DatabaseSync(DB_FILE, { readOnly: true })
const q = (s, ...p) => db.prepare(s).all(...p)

console.log('== 总量与分层 ==')
for (const r of q("SELECT tier, COUNT(*) c FROM passages WHERE book!='__META__' GROUP BY tier")) console.log(` ${r.tier}: ${r.c}`)
console.log('总量:', q("SELECT COUNT(*) n FROM passages WHERE book!='__META__'")[0].n)

console.log('\n== 书目数 ==')
console.log(' T1书目:', q("SELECT COUNT(DISTINCT book) n FROM passages WHERE tier='T1'")[0].n)
console.log(' T2书目:', q("SELECT COUNT(DISTINCT book) n FROM passages WHERE tier='T2'")[0].n)

console.log('\n== T1 书目分布 ==')
for (const r of q("SELECT book, COUNT(*) c FROM passages WHERE tier='T1' GROUP BY book ORDER BY c DESC")) console.log(` ${r.book}: ${r.c}`)

console.log('\n== T2 书目分布 ==')
for (const r of q("SELECT book, COUNT(*) c FROM passages WHERE tier='T2' GROUP BY book ORDER BY c DESC")) console.log(` ${r.book}: ${r.c}`)

console.log('\n== 许可/版本分布（tier | edition | license | 条数）==')
for (const r of q("SELECT tier, edition, license, COUNT(*) c FROM passages WHERE book!='__META__' GROUP BY tier, edition, license ORDER BY tier, c DESC")) console.log(` ${r.tier} | ${r.edition} | ${r.license} | ${r.c}`)

console.log('\n== 空 license/edition 条数 ==')
console.log(q("SELECT COUNT(*) c FROM passages WHERE book!='__META__' AND (license='' OR edition='')")[0].c)

console.log('\n== 精确重复（book+chapter+text 相同）==')
const dups = q("SELECT book, chapter, tier, COUNT(*) c FROM passages GROUP BY book, chapter, text HAVING c > 1")
console.log(` 重复组: ${dups.length}，多出条数: ${dups.reduce((s, r) => s + r.c - 1, 0)}`)
for (const r of dups) console.log(`  ${r.book} | ${String(r.chapter).slice(0, 30)} | ${r.tier} | ×${r.c}`)

console.log('\n== META ==')
for (const r of q("SELECT chapter, text FROM passages WHERE book='__META__'")) console.log(` ${r.chapter} = ${String(r.text).slice(0, 140)}`)

db.close()
