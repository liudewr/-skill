// 针灸知识资产统计（只读，不导入 index.db）
// 扫描 data/raw 两个原始语料文件，统计针灸相关关键词/医家的命中条目数与书名分布。
// 输出：控制台摘要 + audit_acupuncture_result.json + 审计报告 md（写入项目根）
// 用法：node --max-old-space-size=4096 scripts/audit_acupuncture.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(__dirname, '..')
const PROJECT_ROOT = resolve(PKG_ROOT, '..')
const RAW_FILES = [
  join(PKG_ROOT, 'data', 'raw', 'CPT_tcmBooks_source1_146244.json'),
  join(PKG_ROOT, 'data', 'raw', 'CPT_tcmKnowledge_source1_17921.json'),
]

// 关键词 → 别名（任一命中算该主题）
const TOPICS = {
  '子午流注': ['子午流注'],
  '纳甲法': ['纳甲'],
  '纳子法': ['纳子'],
  '灵龟八法': ['灵龟八法', '灵龟'],
  '飞腾八法': ['飞腾八法', '飞腾'],
  '五输穴': ['五输穴', '五俞穴', '井荥输经合', '井荥俞经合', '五输', '五俞'],
  '子母补泻': ['子母补泻', '补母泻子', '虚则补其母', '实则泻其子'],
  '原络配穴': ['原络配穴', '原络'],
  '俞募配穴': ['俞募配穴', '俞募', '募俞'],
  '八脉交会': ['八脉交会'],
  '特定穴': ['特定穴'],
  '开穴': ['开穴'],
  '十二经流注': ['十二经流注', '经脉流注', '气血流注'],
  '经络': ['经络'],
  '腧穴': ['腧穴'],
  '针刺手法': ['补泻手法', '烧山火', '透天凉', '平补平泻', '提插捻转'],
  '灸法': ['灸法', '艾灸'],
  '经外奇穴': ['经外奇穴', '奇穴'],
}

const SCHOLARS = {
  '皇甫谧': ['皇甫谧'],
  '杨继洲': ['杨继洲'],
  '窦汉卿/窦默': ['窦汉卿', '窦默', '窦太师'],
  '徐凤': ['徐凤'],
  '王国瑞': ['王国瑞'],
  '高武': ['高武'],
  '滑寿': ['滑寿', '滑伯仁'],
  '王惟一': ['王惟一', '王唯一'],
  '张介宾': ['张介宾', '张景岳'],
  '杨上善': ['杨上善'],
  '李梴': ['李梴'],
  '楼英': ['楼英'],
  '汪机': ['汪机'],
  '徐春甫': ['徐春甫'],
  '马莳': ['马莳'],
  '凌云': ['凌云', '凌汉章'],
}

function extractBook(text) {
  const m = text.match(/出处：\(([^)]+)\)/)
  if (m) return m[1].split('·')[0].split('•')[0].trim()
  const first = text.split('\n')[0].trim()
  return first ? `[无出处] ${first.slice(0, 20)}` : '[无出处]'
}

const stats = { topics: {}, scholars: {}, total: 0, withSource: 0 }
const samples = {}

let total = 0
for (const f of RAW_FILES) {
  console.error(`扫描 ${f}`)
  const raw = JSON.parse(readFileSync(f, 'utf8'))
  for (const rec of raw) {
    const text = String(rec?.text || '')
    if (!text) continue
    total++
    for (const [topic, terms] of Object.entries(TOPICS)) {
      if (terms.some(t => text.includes(t))) {
        stats.topics[topic] ||= { count: 0, books: {} }
        stats.topics[topic].count++
        const b = extractBook(text)
        stats.topics[topic].books[b] = (stats.topics[topic].books[b] || 0) + 1
        samples[topic] ||= text.replace(/\n/g, ' ').slice(0, 150)
      }
    }
    for (const [name, terms] of Object.entries(SCHOLARS)) {
      if (terms.some(t => text.includes(t))) {
        stats.scholars[name] ||= { count: 0, books: {} }
        stats.scholars[name].count++
        const b = extractBook(text)
        stats.scholars[name].books[b] = (stats.scholars[name].books[b] || 0) + 1
      }
    }
  }
}
stats.total = total

// 输出
const out = { total, scannedFiles: RAW_FILES, topics: stats.topics, scholars: stats.scholars }
writeFileSync(join(PKG_ROOT, 'data', 'audit_acupuncture_result.json'), JSON.stringify(out, null, 2))

console.log(`\n总扫描：${total} 条\n`)
console.log('=== 针灸主题命中（条目数）===')
for (const [t, v] of Object.entries(stats.topics).sort((a, b) => b[1].count - a[1].count)) {
  const books = Object.entries(v.books).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([b, n]) => `${b.slice(0, 24)}×${n}`).join(' | ')
  console.log(`  ${t}: ${v.count}  ${books}`)
}
console.log('\n=== 针灸医家命中（条目数）===')
for (const [n, v] of Object.entries(stats.scholars).sort((a, b) => b[1].count - a[1].count)) {
  console.log(`  ${n}: ${v.count}`)
}
console.log('\n=== 样例（每个主题一条）===')
for (const [t, s] of Object.entries(samples)) console.log(`\n[${t}] ${s}`)
