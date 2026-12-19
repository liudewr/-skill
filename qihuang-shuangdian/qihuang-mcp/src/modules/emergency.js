// 急诊门禁模块（西医侧）
// 规则是数据：src/data/emergency.json。改红旗改数据，不动本文件。
// 三档输出：emergency（跳过中医流程） / high_risk（就医为主） / refer（就医指征） / normal
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DATA_FILE = join(__dirname, '..', 'data', 'emergency.json')

const BUILTIN = {
  emergency: ['胸痛', '呼吸困难', '呕血', '昏迷', '高热不退', '意识不清', '抽搐', '外伤'],
  highRisk: ['进行性加重', '孕妇', '儿童', '心动过速'],
  referral: ['超过一周'],
}

function load() {
  try { return JSON.parse(readFileSync(DATA_FILE, 'utf8')) } catch { return BUILTIN }
}

// 字符串包含匹配 + 最长匹配去重（「发热伴腰痛」命中时不再单独报「腰痛」）
export function scanTerms(text, terms) {
  const hit = terms.filter(t => text.includes(t))
  const maximal = hit.filter(t => !hit.some(g => g !== t && g.includes(t)))
  return maximal.sort()
}

/**
 * 门禁入口。
 * @param {string} text 症状描述原文
 * @param {object} opts
 * @param {string[]} opts.profileRisk 档案里的危险既往史（如「心动过速史」）
 * @returns {{level:'emergency'|'high_risk'|'refer'|'normal', emergency:string[], highRisk:string[], referral:string[], guidance:string, action:string}}
 */
export function triage(text, { profileRisk = [] } = {}) {
  const d = load()
  const emergency = scanTerms(text, d.emergency || [])
  const highRisk = scanTerms(text, d.highRisk || [])
  const referral = scanTerms(text, d.referral || [])

  // 档案危险既往史：单独列出，不参与文本匹配去重
  const fromProfile = (profileRisk || []).filter(r => !highRisk.includes(r))

  let level = 'normal'
  if (emergency.length) level = 'emergency'
  else if (highRisk.length || fromProfile.length) level = 'high_risk'
  else if (referral.length) level = 'refer'

  const guidance = {
    emergency: '急诊指征。跳过全部中医流程，只做一件事：说明哪条是危险信号、该查什么、该去哪个科。不许给穴位、不许给辨证、不许说"先观察几天"。',
    high_risk: '高风险。就医为主：输出该看哪个科、查什么；中医只给不干扰治疗的调理项（起居饮食），不给治疗性方案。',
    refer: '存在就医指征但非急症：建议近期门诊，中医研究可并行进行，报告须提示就医。',
    normal: '未检出红旗。走双线辨证流程。',
  }[level]

  const action = {
    emergency: 'STOP_AND_REFER',
    high_risk: 'REFER_FIRST',
    refer: 'REFER_PARALLEL',
    normal: 'PROCEED',
  }[level]

  return {
    level,
    action,
    emergency,
    highRisk: [...highRisk, ...fromProfile.map(r => `${r}（档案）`)],
    referral,
    guidance,
  }
}
