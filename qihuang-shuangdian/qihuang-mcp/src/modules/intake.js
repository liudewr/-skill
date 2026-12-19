// 问诊 + 档案 + 日常记录（单用户）
// 问卷数据：src/data/questionnaire.json。答案存进病例 case.json，症状文本拼给辨证引擎。
// 日常记录：落盘 04-日常记录/ 按月 Markdown + data/daily_log.json 索引，词表抽取标签（不调模型）。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(__dirname, '..')
const PROJECT_ROOT = resolve(PKG_ROOT, '..')
const DATA_DIR = join(__dirname, '..', 'data')
const DAILY_DIR = process.env.QIHUANG_DAILY_DIR || join(PROJECT_ROOT, '04-日常记录')
const DAILY_INDEX = process.env.QIHUANG_DAILY_INDEX || join(DATA_DIR, 'daily_log.json')

// 日常记录标签词表（v1 词表匹配，P4+ 可换 LLM 抽取）
const TAG_TERMS = {
  睡眠: ['熬夜', '失眠', '睡不着', '早醒', '睡得好', '多梦', '睡到', '通宵', '午睡'],
  饮食: ['吃', '喝', '饭', '外卖', '零食', '辣', '油腻', '夜宵', '没胃口', '暴饮'],
  排便: ['大便', '便', '拉肚子', '便秘', '腹泻', '排便'],
  情绪: ['烦', '焦虑', '紧张', '生气', '心情', '低落', '开心', '压力'],
  运动: ['八段锦', '跑步', '运动', '锻炼', '散步', '打球', '走'],
  症状: ['头晕', '头痛', '疼', '痛', '晕', '乏力', '累', '困', '酸', '胀', '麻', '咳嗽', '感冒'],
}

export function loadQuestionnaire() {
  try { return JSON.parse(readFileSync(join(DATA_DIR, 'questionnaire.json'), 'utf8')) } catch { return { groups: [] } }
}

export function loadDailyLog() {
  try { return JSON.parse(readFileSync(DAILY_INDEX, 'utf8')) } catch { return [] }
}

// 从结构化答案生成症状描述文本（供辨证引擎/急诊门禁用）
// 拼 terms（与规则词表对齐的术语），无 terms 的项拼 text；正常类选项不进症状包。
export function buildSymptomText(answers) {
  const q = loadQuestionnaire()
  const parts = []
  for (const g of q.groups) {
    const picked = answers?.[g.key]
    if (!picked || g.free) continue
    const list = Array.isArray(picked) ? picked : [picked]
    for (const k of list) {
      if (k === '无' || k === '看不清' || k === '无寒热' || String(k).includes('正常')) continue
      const item = g.items?.find(i => i.key === k)
      if (!item) continue
      const t = item.terms?.length ? item.terms.join('，') : item.text
      if (t) parts.push(t)
    }
  }
  return parts.join('，')
}

export function missingGroups(answers) {
  const q = loadQuestionnaire()
  return q.groups.filter(g => !g.free && !(answers?.[g.key]?.length)).map(g => ({ key: g.key, label: g.label, ask: g.ask }))
}

// 日常记录：落盘 + 标签
export function recordDailyLog(text, { date = null } = {}) {
  const now = new Date()
  const d = date || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const tags = []
  for (const [tag, terms] of Object.entries(TAG_TERMS)) {
    if (terms.some(t => text.includes(t))) tags.push(tag)
  }

  ensureDir(DAILY_DIR)
  const monthFile = join(DAILY_DIR, `${d.slice(0, 7)}.md`)
  if (!existsSync(monthFile)) {
    writeFileSync(monthFile, `# 日常记录 ${d.slice(0, 7)}\n\n`, 'utf8')
  }
  writeFileSync(monthFile, `\n## ${d}\n${text}\n\n> 标签：${tags.length ? tags.join('、') : '（未识别）'}\n`, 'utf8', { flag: 'a' })

  const log = loadDailyLog()
  log.push({ date: d, text, tags, at: now.toISOString() })
  writeFileSync(DAILY_INDEX, JSON.stringify(log, null, 2), 'utf8')

  return { date: d, text, tags, file: monthFile }
}

export function dailySummary({ days = 7 } = {}) {
  const log = loadDailyLog()
  const recent = log.slice(-days)
  const tagCount = {}
  for (const e of recent) for (const t of e.tags || []) tagCount[t] = (tagCount[t] || 0) + 1
  return {
    days, records: recent.length,
    topTags: Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t, n]) => ({ tag: t, n })),
    recent: recent.slice(-7).map(e => ({ date: e.date, text: e.text.slice(0, 60) })),
  }
}

// ---------------- 档案（单用户）
const PROFILE_FILE = process.env.QIHUANG_PROFILE_FILE || join(DATA_DIR, 'profile.json')

export function getProfile() {
  try { return JSON.parse(readFileSync(PROFILE_FILE, 'utf8')) } catch { return null }
}

export function saveProfile(patch) {
  const cur = getProfile() || { createdAt: new Date().toISOString() }
  const merged = { ...cur, ...patch, updatedAt: new Date().toISOString() }
  writeFileSync(PROFILE_FILE, JSON.stringify(merged, null, 2), 'utf8')
  return merged
}

function ensureDir(p) { if (!existsSync(p)) mkdirSync(p, { recursive: true }) }
