// 数据管线：SylvanL 数据集 → 筛选目标书 → 条目切分 → SQLite 建库
// 用法：node scripts/build_index.mjs [raw json 路径]
// 结构：每条 {"text":"条目名\\n出处：(书名·卷N)\\n..."} 就是一个天然分片。
// 检索用 LIKE 精确子串（效果优先，2 字症状词不受分词器影响；数据量几万条级，毫秒级）。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(__dirname, '..')
const DATA_DIR = join(PKG_ROOT, 'data')
const DB_FILE = join(DATA_DIR, 'index.db')

// 第一批目标书（书名含这些关键词的条目保留）
const WANTED_BOOKS = [
  '灵枢', '素问', '难经', '伤寒论', '金匮', '针灸大成', '针灸甲乙经',
  '针灸学', '中医诊断学', '经络腧穴学', '刺法灸法学',
]

const rawFile = process.argv[2] || join(DATA_DIR, 'raw', 'CPT_tcmBooks_source1_146244.json')

console.log(`读取 ${rawFile} ...`)
const raw = JSON.parse(readFileSync(rawFile, 'utf8'))
if (!Array.isArray(raw)) {
  console.error('格式不对：顶层不是数组')
  process.exit(1)
}
console.log(`共 ${raw.length} 条，开始筛选切分`)

// 提取书名：出处：(宋•太平惠民和剂局方) / 出处：(圣济总录·卷四十一)
function extractBook(text) {
  const m = text.match(/出处：\(([^)]+)\)/)
  if (m) return m[1].split('·')[0].split('•')[0].trim()
  // 无出处字段时取第一行做条目名，书名留空
  return ''
}

const kept = []
const byBook = {}
let skipped = 0
for (const rec of raw) {
  const text = String(rec?.text || '').trim()
  if (!text) { skipped++; continue }
  const book = extractBook(text)
  const hit = WANTED_BOOKS.find(b => book.includes(b) || (book === '' && text.includes(b)))
  if (!hit) { skipped++; continue }
  kept.push({ book: book || hit, text })
  byBook[book || hit] = (byBook[book || hit] || 0) + 1
}
console.log(`保留 ${kept.length} 条（跳过 ${skipped} 条）`)
console.log('按书分布：')
for (const [b, n] of Object.entries(byBook).sort((a, c) => c[1] - a[1])) console.log(`  ${b}: ${n}`)

// 建库
if (existsSync(DB_FILE)) {
  const { rmSync } = await import('node:fs')
  rmSync(DB_FILE)
}
const db = new DatabaseSync(DB_FILE)
db.exec(`
  CREATE TABLE passages (
    id INTEGER PRIMARY KEY,
    book TEXT NOT NULL,
    chapter TEXT DEFAULT '',
    text TEXT NOT NULL,
    chars INTEGER DEFAULT 0
  );
  CREATE INDEX idx_book ON passages(book);
`)
const ins = db.prepare('INSERT INTO passages (book, chapter, text, chars) VALUES (?, ?, ?, ?)')

// chapter：text 里第一个结构字段（如 处方组成/主治/原文），暂用出处整串
function extractChapter(text) {
  const m = text.match(/出处：\(([^)]+)\)/)
  return m ? m[1] : ''
}

const t0 = Date.now()
for (const k of kept) {
  ins.run(k.book, extractChapter(k.text), k.text, k.text.length)
}
const meta = db.prepare('INSERT INTO passages (book, chapter, text, chars) VALUES (?, ?, ?, 0)')
meta.run('__META__', 'source', rawFile)
meta.run('__META__', 'built_at', new Date().toISOString())
meta.run('__META__', 'total_kept', String(kept.length))

const count = db.prepare('SELECT COUNT(*) AS n FROM passages').get()
console.log(`入库 ${count.n} 条，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`)
console.log(`索引库：${DB_FILE}`)
