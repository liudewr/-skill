// 三审多数决仲裁（中医线内部）
// 医A 八纲（syndrome_rules.json）/ 医B 六经（syndrome_rules_b.json）/ 医C 气血津液（syndrome_rules_c.json）
// 三线独立跑同一引擎、不同规则表，顺序执行（无并发）。
// 结论：一致/多数决/分歧（分歧生成鉴别追问清单，不输出方案）。
// 效果优先：完整返回三线依据链，不做省 token 的摘要裁剪。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose } from './diagnose.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_DIR = join(__dirname, '..', 'data')

function loadRulesFile(name) {
  try { return JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')).rules } catch { return [] }
}

const RULES_A = loadRulesFile('syndrome_rules.json')
const RULES_B = loadRulesFile('syndrome_rules_b.json')
const RULES_C = loadRulesFile('syndrome_rules_c.json')

// 寒热鉴别追问清单：分歧时按这条链生成问题
const DIFFERENTIAL_QUESTIONS = [
  '恶寒还是恶热？怕冷加衣能缓解吗？',
  '口渴吗？想喝凉的还是热的？',
  '小便清长还是短黄？',
  '大便稀溏还是干结？',
  '舌头颜色偏红还是偏淡？舌苔白还是黄？',
  '手脚是偏凉还是偏热？',
]

function lineReport(d, who) {
  const dim = d.dimensions['寒热'] || { entries: [], lead: null, confidence: 'none' }
  return {
    who, lead: dim.lead, confidence: dim.confidence, gap: dim.gap,
    scores: dim.entries.map(e => ({ value: e.value, score: e.score })),
    hits: d.hits.filter(h => h.status === 'hit').map(h => ({
      rule: h.rule, name: h.name, value: h.value, weight: h.weight, note: h.note || '', evidence: h.evidence,
    })),
    negated: d.hits.filter(h => h.status === 'negated').map(h => ({ rule: h.rule, name: h.name, by: h.negatedBy })),
  }
}

/**
 * 三审多数决。
 * @param {string} text 症状描述
 * @param {object} opts
 * @param {number} opts.round 本轮是第几轮（追问后重跑时传入），默认 1
 * @returns 完整仲裁报告：三线依据链 + 多数决结论 + 追问清单（分歧时）
 */
export function reconcile(text, { round = 1 } = {}) {
  const da = diagnose(text, { dimension: '寒热', rules: RULES_A })
  const db = diagnose(text, { dimension: '寒热', rules: RULES_B })
  const dc = diagnose(text, { dimension: '寒热', rules: RULES_C })

  const lines = [lineReport(da, '医A·八纲'), lineReport(db, '医B·六经'), lineReport(dc, '医C·气血津液')]

  const coldVotes = lines.filter(l => l.lead === '寒').length
  const heatVotes = lines.filter(l => l.lead === '热').length
  const mixedVotes = lines.filter(l => l.lead === '错杂').length
  const weakVotes = lines.filter(l => l.lead === '不足').length
  const noVotes = lines.filter(l => !l.lead).length

  let conclusion = null
  let confidence = 'none'
  let needsFollowUp = false
  let questions = []

  if (coldVotes >= 2) { conclusion = '寒'; confidence = 'medium' }
  else if (heatVotes >= 2) { conclusion = '热'; confidence = 'medium' }

  // 三线一致（3:0）→ 置信度上调一档
  if (coldVotes === 3 || heatVotes === 3) confidence = 'high'
  // 多数决（2:1）：多数方有一线 high 则整体 high
  if (conclusion && (coldVotes === 2 || heatVotes === 2)) {
    const majority = lines.filter(l => l.lead === conclusion)
    if (majority.some(l => l.confidence === 'high')) confidence = 'high'
  }

  // 分歧判定：有效票（寒/热）各 1，或没有形成多数且存在互斥结论
  const effective = coldVotes + heatVotes
  if (!conclusion) {
    if (effective === 0) {
      conclusion = null
      needsFollowUp = true
      questions = [...DIFFERENTIAL_QUESTIONS]
    } else if (effective === 1) {
      // 一票寒或热，其余为错杂/不足/无 → 倾向但不武断
      conclusion = coldVotes === 1 ? '寒' : '热'
      confidence = 'low'
      needsFollowUp = true
      questions = [...DIFFERENTIAL_QUESTIONS]
    } else {
      // 1寒 1热 1其他 → 真分歧
      needsFollowUp = true
      questions = [...DIFFERENTIAL_QUESTIONS]
    }
  }

  // 轮数守卫：超过 2 轮仍分歧 → 保守降级
  const exhausted = needsFollowUp && round >= 2
  const downgrade = exhausted ? '保守降级：不输出方案。只给起居饮食调理 + 建议面诊，禁止针灸方案。' : null

  const status = exhausted ? 'EXHAUSTED_DOWNGRADE'
    : needsFollowUp ? 'NEED_FOLLOW_UP'
    : 'RESOLVED'

  return {
    round,
    status,
    conclusion,
    confidence,
    votes: { 寒: coldVotes, 热: heatVotes, 错杂: mixedVotes, 不足: weakVotes, 无结论: noVotes },
    lines,
    needsFollowUp,
    questions: needsFollowUp ? questions : [],
    downgrade,
  }
}
