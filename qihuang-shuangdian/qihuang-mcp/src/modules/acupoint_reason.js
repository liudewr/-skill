// 针灸辨证推演：归经 → 五输子母补泻 → 手法。
// 输入症状文本 + 虚实判断（来自三审/AI），输出有出处的取穴推理链。
// 不做"症状→穴位"对照；每一步推导都带典籍依据。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WUSHU = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'wushu_points.json'), 'utf8'))
const PATTERNS = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'meridian_patterns.json'), 'utf8'))

const SHENG = WUSHU.sheng // 我生
function motherOf(element) { // 生我
  for (const [k, v] of Object.entries(SHENG)) if (v === element) return k
  return null
}

function findMeridian(name) {
  return WUSHU.meridians.find(m => m.name === name)
}

// 找某元素的同阴阳经（异经子母用）
function meridianByElement(element, yin) {
  return WUSHU.meridians.find(m => m.element === element && m.yin === yin)
}

export function reasonAcupoint(symptomText, { xuShi = '不明' } = {}) {
  const text = String(symptomText || '')
  if (!text.trim()) return { error: '症状文本为空' }

  // 1. 归经
  const matched = PATTERNS.patterns.filter(p => p.match.some(kw => text.includes(kw)))
  if (!matched.length) {
    return {
      matched: false,
      note: '未命中归经规则。当前规则表覆盖头痛分经/心悸/腰痛/胃脘/咽痛，未覆盖的部位请补充规则或由 AI 依经络循行推理。',
    }
  }

  const results = matched.map(p => {
    const m = findMeridian(p.meridian)
    if (!m) return { region: p.region, error: `规则表归经 ${p.meridian} 不在五输表中` }

    // 2. 子母补泻推导
    let strategy
    if (xuShi === '虚') {
      const motherEl = motherOf(m.element)
      const motherPoint = Object.values(m.points).find(pt => pt.element === motherEl)
      const motherMer = meridianByElement(motherEl, m.yin)
      // 异经补母取「母经本穴」（与母经同五行之穴），不是母经合穴。
      // 合穴仅在阴经属水时恰好为本穴；阳经合穴属土，取合穴会导致五行不成立
      // （如补膀胱水之母配大肠土穴曲池，土生金不生水，逻辑错误）。
      const motherBen = motherMer ? Object.values(motherMer.points).find(pt => pt.element === motherEl) : null
      strategy = {
        principle: '虚则补其母（《难经·六十九难》）',
        method: '补',
        primary: { point: motherPoint.name, role: `${m.name}之${motherEl}穴（母穴）`, basis: `${motherEl}生${m.element}`, location: motherPoint.location || '' },
        secondary: motherMer && motherBen ? {
          point: motherBen.name,
          role: `${motherMer.name}本穴（异经补母，${motherMer.name}属${motherEl}）`,
          basis: `${motherMer.name}属${motherEl}，为${m.name}之母经；取其本穴补母经之气`,
          location: motherBen.location || '',
        } : null,
        technique: WUSHU.technique.补,
      }
    } else if (xuShi === '实') {
      const childEl = SHENG[m.element]
      const childPoint = Object.values(m.points).find(pt => pt.element === childEl)
      const childMer = meridianByElement(childEl, m.yin)
      // 异经泻子同理：取「子经本穴」，非子经合穴
      const childBen = childMer ? Object.values(childMer.points).find(pt => pt.element === childEl) : null
      strategy = {
        principle: '实则泻其子（《难经·六十九难》）',
        method: '泻',
        primary: { point: childPoint.name, role: `${m.name}之${childEl}穴（子穴）`, basis: `${m.element}生${childEl}`, location: childPoint.location || '' },
        secondary: childMer && childBen ? {
          point: childBen.name,
          role: `${childMer.name}本穴（异经泻子，${childMer.name}属${childEl}）`,
          basis: `${childMer.name}属${childEl}，为${m.name}之子经；取其本穴泻子经之气`,
          location: childBen.location || '',
        } : null,
        technique: WUSHU.technique.泻,
      }
    } else {
      strategy = {
        principle: '虚实未明，平补平泻，取本经输穴/合穴为主（输穴主体重节痛，合治内腑）',
        method: '平补平泻',
        primary: { point: m.points.输.name, role: `${m.name}输穴`, location: m.points.输.location || '' },
        secondary: { point: m.points.合.name, role: `${m.name}合穴`, location: m.points.合.location || '' },
        technique: WUSHU.technique.平补平泻,
      }
    }

    return {
      region: p.region,
      meridian: m.name,
      meridianPair: p.meridian_pair,
      basis: p.basis,
      wushu: Object.fromEntries(Object.entries(m.points).map(([k, v]) => [k, `${v.name}(${v.element})`])),
      strategy,
    }
  })

  return {
    matched: true,
    xuShi,
    results,
    safetyNote: '取穴方案须经 qihuang_safety_audit 审查；本输出为文献推演，不构成针刺操作指令，实际针刺须由持证医师执行。',
    techniqueSource: WUSHU.technique.source,
  }
}
