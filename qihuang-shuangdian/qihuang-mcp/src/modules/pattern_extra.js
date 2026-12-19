// 附加辨证维度：八纲表里虚实 + 脏腑候选。
// 输出候选列表与命中依据，不投三审的寒热票；不确定性显式标注。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BAGANG = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'bagang_rules.json'), 'utf8'))
const ZANGFU = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'zangfu_rules.json'), 'utf8'))

function matchRules(text, rules, negated = []) {
  const hits = []
  for (const r of rules) {
    const cond = r.if || {}
    const allOk = !(cond.all || []).length || cond.all.every(t => text.includes(t))
    const anyOk = !(cond.any || []).length || cond.any.some(t => text.includes(t))
    const notBad = (cond.not || []).filter(t => text.includes(t))
    const negatedHit = negated.filter(n => r.dimension && n.includes(r.dimension))
    if (allOk && anyOk && !notBad.length) hits.push(r)
  }
  return hits
}

export function diagnoseExtra(text, { negated = [] } = {}) {
  const t = String(text || '')
  if (!t.trim()) return { error: '文本为空' }

  // 八纲表里虚实：按维度聚合
  const bHits = matchRules(t, BAGANG.rules)
  const dimensions = {}
  for (const h of bHits) {
    dimensions[h.dimension] ||= []
    dimensions[h.dimension].push({ id: h.id, name: h.name, weight: h.weight, evidence: h.evidence })
  }

  // 脏腑候选：全部命中规则列出，按权重排序，标候选不定论；输出完整鉴别字段
  const zHits = matchRules(t, ZANGFU.rules)
    .map(r => ({
      id: r.id, zangfu: r.zangfu, name: r.name, weight: r.weight,
      definition: r.definition,
      mainSymptoms: r.mainSymptoms,
      keyDifferentiator: r.keyDifferentiator,
      confusedWith: r.confusedWith,
      evidence: r.evidence,
      evidenceLevel: r.evidenceLevel,
      exitCondition: r.exitCondition,
    }))
    .sort((a, b) => b.weight - a.weight)

  return {
    bagang: {
      dimensions,
      note: bHits.length
        ? '表里虚实为候选倾向，须与三审寒热结论互参；错杂与矛盾命中不可单判。'
        : '表里虚实证据不足，不强行判定。',
      uncertain: bHits.length === 0 || Object.keys(dimensions).length > 2,
    },
    zangfu: {
      candidates: zHits,
      note: zHits.length
        ? `共 ${zHits.length} 个候选证型，按规则权重排序。脏腑辨证须四诊合参，此处仅三诊（去脉），结论为候选非定论。`
        : '脏腑证据不足，无候选输出。',
    },
  }
}
