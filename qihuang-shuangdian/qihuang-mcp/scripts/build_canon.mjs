// 校勘底本入库 + tier 迁移
// 1. passages 表加 tier/edition/license 列（幂等）
// 2. 现有条目回填 tier=T2（SylvanL 扩展语料）
// 3. 伤寒论（classical-tcm-canon 多源验证本）切分条文入库 tier=T1
// 用法：node scripts/build_canon.mjs
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(__dirname, '..')
const DB_FILE = join(PKG_ROOT, 'data', 'index.db')
const CANON_FILE = join(PKG_ROOT, 'data', 'raw', 'shanghanlun_canon.json')

const db = new DatabaseSync(DB_FILE)

// 1. 加列（幂等）
const cols = db.prepare("PRAGMA table_info(passages)").all().map(c => c.name)
if (!cols.includes('tier')) {
  db.exec("ALTER TABLE passages ADD COLUMN tier TEXT DEFAULT 'T2'")
  db.exec("ALTER TABLE passages ADD COLUMN edition TEXT DEFAULT ''")
  db.exec("ALTER TABLE passages ADD COLUMN license TEXT DEFAULT ''")
  console.log('已加 tier/edition/license 列')
} else {
  console.log('tier 列已存在，跳过 ALTER')
}

// 2. 回填现有条目（tier 列已由 DEFAULT 填充，补 edition/license）
const fill = db.prepare("UPDATE passages SET edition='SylvanL-CPT', license='Apache-2.0' WHERE book != '__META__' AND (edition IS NULL OR edition='')")
console.log(`回填 T2 元数据：${fill.run().changes} 条`)

// 3. 伤寒论切分入库：篇名行分章；条文可能在同一次"属性："行内连续多条，按「数字．」全局切
const canon = JSON.parse(readFileSync(CANON_FILE, 'utf8'))
const lines = canon.text.split('\n')

let chapter = ''
let buffer = ''
const passages = []
const FLUSH = () => {
  const text = buffer.trim()
  if (!text) { buffer = ''; return }
  const pieces = text.split(/(?<!\d)(\d{1,3})．/).map(s => s.trim()).filter(Boolean)
  for (let i = 0; i < pieces.length; i += 2) {
    const no = Number(pieces[i])
    const body = (pieces[i + 1] || '').trim()
    if (Number.isFinite(no) && body) passages.push({ no, text: `条${no}．${body}`, chapter })
  }
  buffer = ''
}

for (const raw of lines) {
  const line = raw.trim()
  if (!line) continue
  if (/^辨.+病脉证并治/.test(line)) {
    FLUSH()
    chapter = line
    continue
  }
  buffer += ' ' + line.replace(/^属性：/, '')
}
FLUSH()

console.log(`伤寒论切出 ${passages.length} 条（篇：${[...new Set(passages.map(p => p.chapter))].length}）`)

// 删旧伤寒论 T1（幂等重跑）
db.prepare("DELETE FROM passages WHERE book='伤寒论' AND tier='T1'").run()
const ins = db.prepare(
  "INSERT INTO passages (book, chapter, text, chars, tier, edition, license) VALUES (?, ?, ?, ?, ?, ?, ?)")
for (const p of passages) {
  ins.run('伤寒论', p.chapter, p.text, p.text.length, 'T1',
    'classical-tcm-canon 多源验证本（public_domain）', 'public_domain')
}

const stats = db.prepare("SELECT tier, COUNT(*) n FROM passages WHERE book != '__META__' GROUP BY tier").all()
console.log('库内分层：', stats.map(s => `${s.tier}=${s.n}`).join('  '))

// 抽样验证：搜"太阳之为病"
const sample = db.prepare("SELECT text FROM passages WHERE tier='T1' AND text LIKE ? LIMIT 1").get('%太阳之为病%')
console.log('T1 检索验证：', sample ? sample.text.slice(0, 60) : '❌ 未命中')
