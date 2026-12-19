// 针灸专题语料二次筛选入库（T2 层）
// 数据源：data/raw 两个 SylvanL 文件。规则：
// 1. 经络腧穴学教材：标题行含「经络腧穴」「腧穴各论」「针灸学」等，或出处为教材
// 2. 时间针法：子午流注/灵龟八法/飞腾八法/纳甲/纳子，剔除方药误命中（海纳子、灵龟散等）
// 3. 配穴理论：五输穴/子母补泻/俞募/原络/八脉交会/特定穴，剔除方药与本草误命中
// 每条标注 chapter（标题行）、tier=T2、edition=SylvanL-acu-filtered
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(__dirname, '..')
const DB_FILE = join(PKG_ROOT, 'data', 'index.db')
const RAW_FILES = [
  join(PKG_ROOT, 'data', 'raw', 'CPT_tcmBooks_source1_146244.json'),
  join(PKG_ROOT, 'data', 'raw', 'CPT_tcmKnowledge_source1_17921.json'),
]

// 误命中黑名单：出现这些词的条目不取（方药/本草/气功干扰）
const NOISE = ['海纳子', '灵龟散', '灵龟膏', '开穴辟谷', '气功']

const TOPICS = [
  { book: '针灸专题·时间针法', terms: ['子午流注', '灵龟八法', '飞腾八法', '纳甲法', '纳子法', '按时开穴', '气血流注'] },
  { book: '针灸专题·配穴理论', terms: ['五输穴', '五俞穴', '井荥输经合', '井荥俞经合', '子母补泻', '补母泻子', '虚则补其母', '实则泻其子', '原络配穴', '俞募配穴', '八脉交会', '特定穴'] },
  { book: '针灸专题·针刺手法', terms: ['烧山火', '透天凉', '平补平泻', '提插捻转', '补泻手法'] },
]

// 经络腧穴学教材条目：标题或出处命中
const TEXTBOOK = /经络腧穴|腧穴各论|针灸学|刺法灸法|刺灸心法/

function firstLine(text) {
  return (text.split('\n')[0] || '').replace(/[　\s]/g, '').trim()
}
function extractSource(text) {
  const m = text.match(/出处：\(([^)]+)\)/)
  return m ? m[1] : ''
}

const db = new DatabaseSync(DB_FILE)
const ins = db.prepare(
  "INSERT INTO passages (book, chapter, text, chars, tier, edition, license) VALUES (?,?,?,?,?,?,?)")

const stats = {}
let inserted = 0
const seen = new Set()

for (const f of RAW_FILES) {
  const raw = JSON.parse(readFileSync(f, 'utf8'))
  for (const rec of raw) {
    const text = String(rec?.text || '').trim()
    if (!text || text.length < 30) continue
    if (NOISE.some(n => text.includes(n))) continue

    const head = firstLine(text)
    const source = extractSource(text)
    let book = null

    if (TEXTBOOK.test(head) || TEXTBOOK.test(source)) {
      book = '针灸专题·经络腧穴教材'
    } else {
      for (const tp of TOPICS) {
        if (tp.terms.some(t => text.includes(t))) { book = tp.book; break }
      }
    }
    if (!book) continue

    // 去重：同书同标题同前 80 字
    const key = book + '|' + text.slice(0, 80)
    if (seen.has(key)) continue
    seen.add(key)

    ins.run(book, head.slice(0, 60) || source.slice(0, 60), text, text.length,
      'T2', 'SylvanL-acu-filtered（二次筛选，未逐条精校）', 'Apache-2.0')
    stats[book] = (stats[book] || 0) + 1
    inserted++
  }
}

console.log('入库', inserted, '条')
for (const [b, n] of Object.entries(stats)) console.log(' ', b, n)

// 抽样：时间针法里是否还有误命中
const sample = db.prepare(
  "SELECT text FROM passages WHERE book='针灸专题·时间针法' AND (text LIKE '%海纳子%' OR text LIKE '%灵龟散%')"
).all()
console.log('时间针法残留误命中:', sample.length, '条')
