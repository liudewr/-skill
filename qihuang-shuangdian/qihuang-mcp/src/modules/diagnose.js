// 辨证引擎（通用规则匹配）
// 规则是数据：src/data/syndrome_rules.json。本文件只做一件事：遍历规则、打分、输出命中链。
// 匹配方式：term 内 | 分隔同义词，任一命中算该 term 命中；
//   all 全命中 + any 至少一个 + 不出现 not 中的词 → 规则生效，给 then.value 加 weight。
// 输出：每个维度的分值与领先结论、全部命中链、置信度。置信度只反映证据量，不代表诊断正确。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_FILE = join(__dirname, '..', 'data', 'syndrome_rules.json')

function loadRules() {
  try {
    const d = JSON.parse(readFileSync(DATA_FILE, 'utf8'))
    return Array.isArray(d.rules) ? d.rules : []
  } catch { return [] }
}

// term 命中：| 分隔同义词，任一包含即命中
export function termHit(text, term) {
  return String(term).split('|').some(t => t && text.includes(t))
}

/**
 * 单引擎诊断入口。
 * @param {string} text 症状描述原文（自由文本）
 * @param {object} opts
 * @param {string} opts.dimension 只算指定维度（如「寒热」），不传则全部
 * @param {object[]} opts.rules 覆盖规则表（测试用），默认读 syndrome_rules.json
 * @returns {{dimensions:object, hits:object[], conclusion:string, confidence:'high'|'medium'|'low'|'none'}}
 */
export function diagnose(text, { dimension = null, rules = null } = {}) {
  const all = (rules || loadRules()).filter(r => !dimension || r.then.dimension === dimension)
  const scores = {}   // dimension -> value -> { score, hits[] }
  const hits = []

  for (const r of all) {
    const ifc = r.if || {}
    const allOk = (ifc.all || []).every(t => termHit(text, t))
    if (!allOk) continue
    const anyOk = !(ifc.any || []).length || (ifc.any || []).some(t => termHit(text, t))
    if (!anyOk) continue
    const negatedBy = (r.not || []).filter(t => termHit(text, t))
    if (negatedBy.length) {
      hits.push({ rule: r.id, name: r.name, status: 'negated', negatedBy, evidence: r.evidence })
      continue
    }

    const d = r.then.dimension
    const v = r.then.value
    scores[d] ||= {}
    scores[d][v] ||= { score: 0, hits: [] }
    scores[d][v].score += r.then.weight || 1
    scores[d][v].hits.push({ rule: r.id, name: r.name, weight: r.then.weight || 1, note: r.then.note || '', evidence: r.evidence })
    hits.push({ rule: r.id, name: r.name, status: 'hit', dimension: d, value: v, weight: r.then.weight || 1, evidence: r.evidence })
  }

  const dimensions = {}
  const allDims = new Set(all.map(r => r.then.dimension))
  for (const d of allDims) {
    const vals = scores[d] || {}
    const entries = Object.entries(vals).map(([v, x]) => ({ value: v, score: x.score, hits: x.hits }))
      .sort((a, b) => b.score - a.score)
    const lead = entries[0]
    const second = entries[1]
    const gap = lead ? (second ? lead.score - second.score : lead.score) : 0
    let confidence = 'none'
    if (lead) {
      if (lead.score >= 4 && gap >= 3) confidence = 'high'
      else if (lead.score >= 2 && gap >= 2) confidence = 'medium'
      else if (lead.score >= 2) confidence = 'low'
    }
    dimensions[d] = { entries, lead: lead?.value ?? null, gap, confidence }
  }

  const parts = Object.entries(dimensions).map(([d, x]) =>
    x.lead ? `${d}：${x.entries.map(e => `${e.value} ${e.score}`).join(' / ')} → 偏${x.lead}（${x.confidence}）` : `${d}：证据不足`)

  return {
    dimensions,
    hits,
    conclusion: parts.length ? parts.join('；') : '没有可用规则命中，证据不足',
    confidence: Object.values(dimensions).map(x => x.confidence).sort((a, b) => rank(b) - rank(a))[0] ?? 'none',
    ruleCount: all.length,
    hitCount: hits.filter(h => h.status === 'hit').length,
  }
}

function rank(c) { return { high: 3, medium: 2, low: 1, none: 0 }[c] ?? 0 }
