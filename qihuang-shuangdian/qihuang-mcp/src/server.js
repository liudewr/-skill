#!/usr/bin/env node
/**
 * 岐黄·医学双典研究系统 · MCP 服务器 V0.1
 *
 * 架构仿「命语」mingyu-mcp：
 *   1. `*_prompt` 工具一次返回「结构化结果 + 完整任务书」，AI 拿到即可解读，
 *      不需要先调排盘工具再调解读工具。
 *   2. 计算与解读分离：本服务只做能机器判定的事（建档/登记/核算/校验/安全审查），
 *      一切医学判断留给模型。
 *   3. 可复现：每个病例有 evidence.json，verify 能查出编造的引用。
 *   4. 结构化守门：warnings / missingFields / fallback 都有明确出口，不静默通过。
 *
 * 传输：MCP JSON-RPC 2.0 over stdio，按行分隔。
 */

import { createInterface } from 'node:readline'
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { triage } from './modules/emergency.js'
import { diagnose } from './modules/diagnose.js'
import { reconcile } from './modules/reconcile.js'
import { searchLiterature, getLiterature, dbReady } from './modules/literature.js'
import { reasonAcupoint } from './modules/acupoint_reason.js'
import { diagnoseExtra } from './modules/pattern_extra.js'
import { synthesize } from './modules/synthesis.js'
import { buildSymptomText, missingGroups, recordDailyLog, dailySummary, getProfile, saveProfile } from './modules/intake.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(__dirname, '..')
const PROJECT_ROOT = resolve(PKG_ROOT, '..')
const CASES_DIR = process.env.QIHUANG_CASES_DIR || join(PROJECT_ROOT, '03-病例')
const DATA_DIR = join(__dirname, 'data')

const SERVER_INFO = { name: 'qihuang-mcp', version: '0.1.0' }
const PROTOCOL_VERSION = '2025-06-18'

const GROUPS = {
  classic: { label: '中医典籍', weight: 0.5 },
  modern: { label: '现代医学', weight: 0.5 },
}

const LEVELS = {
  T1: ['原典原文', 'classic'], T2: ['校注本', 'classic'], T3: ['后世注家', 'classic'],
  T4: ['中医教材', 'classic'], T5: ['现代中医文献', 'classic'],
  N1: ['指南/系统综述', 'modern'], N2: ['RCT', 'modern'], N3: ['队列/病例对照', 'modern'],
  N4: ['病例/专家意见/教材', 'modern'], N5: ['机理推测/动物', 'modern'],
}

// 医学规则外置到 rules.json —— 改规则不动代码。
// 若 rules.json 缺失或损坏，回退到内置默认（保证服务器不因配置损坏而崩溃）。
// 红旗筛查已迁移到 emergency.json（emergency 模块），这里只管危险穴位与等级强度。
const BUILTIN_RULES = {
  dangerPoints: {
    下腹: ['中极', '关元', '气海', '石门', '曲骨', '水分', '神阙', '天枢', '归来', '大赫'],
    胸背深刺: ['肺俞', '心俞', '膈俞', '肝俞', '胆俞', '脾俞', '胃俞', '肾俞', '膏肓',
      '膻中', '巨阙', '期门', '章门', '京门', '大椎', '夹脊'],
    危险血管神经: ['人迎', '极泉', '箕门', '冲门', '承扶', '委中', '云门', '期门'],
  },
  strongLevels: { classic: ['T1', 'T2'], modern: ['N1', 'N2'] },
}

function loadRules() {
  const fromFile = readJSON(join(DATA_DIR, 'rules.json'))
  if (!fromFile || !fromFile.dangerPoints) {
    return BUILTIN_RULES
  }
  return {
    dangerPoints: fromFile.dangerPoints || BUILTIN_RULES.dangerPoints,
    strongLevels: fromFile.strongLevels || BUILTIN_RULES.strongLevels,
  }
}

// ---------------------------------------------------------------- 工具函数
function ensureDir(p) { if (!existsSync(p)) mkdirSync(p, { recursive: true }) }

function readJSON(p, fallback = null) {
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return fallback }
}

function writeJSON(p, obj) {
  ensureDir(dirname(p))
  writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8')
}

// 病例号白名单：允许 nextCaseId 生成的 20261218-01 格式（序号两位及以上，支持每日第100个病例），挡路径遍历（caseId 来自 LLM，属信任边界）
function caseDir(id) {
  if (!/^[0-9]{8}-[0-9]{2,}$/.test(String(id))) {
    throw new Error(`非法病例号：${id}`)
  }
  return join(CASES_DIR, id)
}

// 读或建病例，返回 { caseObj, created }
function ensureCase(caseId, { complaint = '', flags = [] } = {}) {
  const dir = caseDir(caseId)
  const existing = readJSON(join(dir, 'case.json'))
  if (existing) return { caseObj: existing, created: false }
  const caseObj = {
    caseId,
    createdAt: new Date().toISOString(),
    complaintRaw: complaint,
    redFlagsDetected: flags,
    stage: 'P0',
    gaps: [],
  }
  writeJSON(join(dir, 'case.json'), caseObj)
  writeJSON(join(dir, 'evidence.json'), { caseId, classic: [], modern: [] })
  return { caseObj, created: true }
}

function loadTextbooks() {
  return readJSON(join(DATA_DIR, 'textbooks.json'), { sources: [], groups: {} })
}

function nextCaseId() {
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  ensureDir(CASES_DIR)
  let max = 0
  for (const name of readdirSync(CASES_DIR)) {
    if (!name.startsWith(stamp + '-')) continue
    const n = parseInt(name.split('-')[1], 10)
    if (Number.isFinite(n) && n > max) max = n
  }
  return `${stamp}-${String(max + 1).padStart(2, '0')}`
}

function textBlock(text) { return { type: 'text', text } }

function jsonResult(structured, { text, isError = false, warnings = [], missingFields = [] } = {}) {
  const payload = { ok: !isError, warnings, missingFields, ...structured }
  return {
    isError,
    content: [textBlock(text ?? JSON.stringify(payload, null, 2))],
    structuredContent: payload,
  }
}

function errorResult(message, { missingFields = [], fallback = null, code = 'TOOL_ERROR' } = {}) {
  return jsonResult(
    { error: message, code, fallback },
    { text: `错误：${message}${missingFields.length ? `\n缺失字段：${missingFields.join(', ')}` : ''}`, isError: true, missingFields },
  )
}

// ---------------------------------------------------------------- 工具定义
const TOOLS = [
  {
    name: 'qihuang_consult_prompt',
    description:
      '【首选】医学双典研究：一次调用完成建档 + 红旗筛查 + 双线检索任务书 + 交叉验证框架 + 针灸三层输出要求。' +
      '直接返回结构化结果与完整任务书，无需先调用其它工具。' +
      '用户描述症状、要求分析或要针灸方案时，优先调用本工具。',
    inputSchema: {
      type: 'object',
      properties: {
        complaint: { type: 'string', description: '症状原话，原样传入，不要改写或诊断' },
        question: { type: 'string', description: '用户具体想问什么，可不填' },
        acupointsWanted: { type: 'boolean', description: '是否需要针灸方案，默认 true' },
        caseId: { type: 'string', description: '续用已有病例时传入，不填则新建' },
        responseMode: {
          type: 'string',
          enum: ['summary', 'full', 'prompt-only'],
          description: 'summary=任务书+轻量摘要；full=完整结构化（默认）；prompt-only=仅任务书',
        },
      },
      required: ['complaint'],
    },
  },
  {
    name: 'qihuang_case_list',
    description: '列出所有病例及其当前阶段、双线来源数。看历史研究时用。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'qihuang_case_show',
    description: '查看某个病例的详情：症状原文、红旗、资料缺口、已登记的全部来源。',
    inputSchema: {
      type: 'object',
      properties: { caseId: { type: 'string' } },
      required: ['caseId'],
    },
  },
  {
    name: 'qihuang_evidence_add',
    description:
      '登记一条来源。双线必须分开：classic（中医）只能登记 T1-T5，modern（现代）只能登记 N1-N5，' +
      '登错线会被拒绝（防交叉污染）。写不出 locator（篇名/条文/页码）会被拒绝——那等于没查到。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string' },
        line: { type: 'string', enum: ['classic', 'modern'] },
        level: { type: 'string', enum: ['T1', 'T2', 'T3', 'T4', 'T5', 'N1', 'N2', 'N3', 'N4', 'N5'] },
        title: { type: 'string', description: '书名/篇名/指南名' },
        locator: { type: 'string', description: '篇名/条文号/章节/页码，必填' },
        year: { type: 'string', description: '版本年份或成书年代' },
        verified: { type: 'boolean', description: '是否亲眼看到原文。false 会标[待核实]' },
        quote: { type: 'string', description: '原文摘录，不超过200字' },
        note: { type: 'string', description: '局限、版本差异等' },
        quoteVerified: { type: 'boolean', description: '【分层2】引文是否确在原文中（区别于仅登记存在）。默认同 verified' },
        contextVerified: { type: 'boolean', description: '【分层3】上下文是否核实过（无断章取义）。默认 false' },
        applicability: { type: 'string', description: '【分层4】适用性说明：该证据适用于本病例到什么程度，及理由' },
      },
      required: ['caseId', 'line', 'level', 'title', 'locator', 'year', 'verified'],
    },
  },
  {
    name: 'qihuang_quota_check',
    description:
      '核算双线权重是否接近 50/50（允许 0.40-0.60）。按四个维度算：检索投入、覆盖子类、证据等级分布、结论条数。' +
      '超出区间必须用 explain 写明属于三种合法偏离中的哪一种。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string' },
        explain: { type: 'string', description: '偏离理由，三选一：现代医学无对应概念 / 出现急症风险 / 知识库缺料' },
      },
      required: ['caseId'],
    },
  },
  {
    name: 'qihuang_verify_citations',
    description:
      '【防伪核心】校验报告里的每个 🟫/🟩 标记是否都能在 evidence.json 里找到且已核实。' +
      '找不到 = 疑似编造，报告不得发布。发布任何研究报告前必须调用。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string' },
        reportText: { type: 'string', description: '直接传入报告正文；不传则读 03-病例/<id>/report.md' },
      },
      required: ['caseId'],
    },
  },
  {
    name: 'qihuang_safety_audit',
    description:
      '【安全核心】针刺方案安全审查：红旗、危险穴位、推导链、用药内容、免责声明。' +
      '任一致命项不通过则整份方案作废。给出任何针灸方案前必须调用。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string' },
        planText: { type: 'string', description: '直接传入方案正文；不传则读 acupoints.md' },
      },
      required: ['caseId'],
    },
  },
  {
    name: 'qihuang_redflag_dismiss',
    description:
      '记录红旗豁免。仅当用户明确说明某条被检出的红旗是误判（例如"发热"其实指天气）时使用。' +
      '豁免理由会写进最终报告并在 safety_audit 中持续提示，不可隐藏。' +
      '调用后该病例的红旗被清除，研究可继续，但报告必须披露豁免事实。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string' },
        reason: { type: 'string', description: '为什么判定为误判，必须具体可核，不许写"应该没事"' },
        flags: {
          type: 'array',
          items: { type: 'string' },
          description: '要豁免的具体红旗项；不传则全部豁免',
        },
      },
      required: ['caseId', 'reason'],
    },
  },
  {
    name: 'qihuang_citation_audit',
    description:
      '【引用验证分层】对某个病例的全部登记证据做四层验证审计：' +
      'L1 登记存在（verified）→ L2 原文核实（quoteVerified）→ L3 上下文核实（contextVerified）→ L4 适用性评估（applicability）。' +
      '返回每层达标条数与缺口，以及整份证据的「可发布层级」。' +
      '规则：L1 缺失的条目必须先补；L2 未核实的引用在报告中只能标 🔴 或 [待核实]；' +
      'L3 未核实的引用不得作为唯一依据下结论；L4 空白的引用不得进入针灸第3层方案。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string' },
      },
      required: ['caseId'],
    },
  },
  {
    name: 'qihuang_source_search',
    description:
      '在教材/典籍索引里查该用哪些来源。按关键词、组别、等级筛选。' +
      '确定「这个症状该查哪本书」时用，避免瞎猜书目。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '关键词，如「排尿」「汗」「经络」' },
        group: { type: 'string', enum: ['classic', 'modern'] },
        forAcupuncture: { type: 'boolean', description: '只看针灸相关' },
        level: { type: 'string', description: '限定等级，如 T1 或 N1' },
      },
    },
  },
  {
    name: 'qihuang_source_status',
    description: '查看知识库现状：哪些来源已接入、哪些待配、哪些曾访问被拒。用它如实告知用户研究能力边界。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'qihuang_emergency_check',
    description:
      '【急诊门禁】西医侧三档分流：急诊（跳过中医流程，只给就医指引）/ 高风险（就医为主，中医只给不干扰治疗的调理）/ 就医指征（可并行研究但须提示就医）。' +
      '处理任何症状描述前先调用本工具；后续走哪条流程由返回的 action 决定。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '症状描述原文，原样传入' },
        profileRisk: {
          type: 'array',
          items: { type: 'string' },
          description: '档案里的危险既往史（如「心动过速史」「糖尿病」），可选',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'qihuang_diagnose',
    description:
      '【辨证引擎】按规则表对症状文本做八纲辨证打分（试点：寒热维度）。规则是数据，每条命中带依据出处。' +
      '输出各维度分值与领先结论、完整命中链、置信度。置信度只反映证据量，不代表诊断正确——低置信度必须要求补问诊。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '症状描述原文' },
        dimension: { type: 'string', description: '只算指定维度，如「寒热」。不传则全部' },
      },
      required: ['text'],
    },
  },
  {
    name: 'qihuang_intake',
    description:
      '【问诊】结构化问诊入口。answers 按 questionnaire 组填（可选），freeText 自由描述。' +
      '工具自动：拼症状文本 → 过急诊门禁 → 存进病例 → 返回症状包和缺项清单，并告诉下一步该调什么。',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string', description: '续用已有病例时传入，不传则新建' },
        answers: {
          type: 'object',
          description: '结构化答案，如 {"coldheat": ["恶寒"], "tongue": ["苔白"]}，键为问卷组 key',
        },
        freeText: { type: 'string', description: '自由描述的其他症状' },
      },
    },
  },
  {
    name: 'qihuang_daily_log',
    description:
      '【日常记录】用户随口说一句当天情况，自动落盘 04-日常记录/ 并抽标签存索引。' +
      '慢变量数据：辨证时只作低权重背景，不做主证据。带 summary=true 返回近期趋势摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '当天情况的自由描述' },
        summary: { type: 'boolean', description: 'true 时返回近 7 天趋势摘要而非记录单条' },
        days: { type: 'number', description: '摘要窗口天数，默认 7' },
      },
    },
  },
  {
    name: 'qihuang_profile',
    description:
      '【档案】单用户健康档案读写。不传参数返回当前档案；传参数合并更新。risks 数组是危险既往史，会进急诊门禁。',
    inputSchema: {
      type: 'object',
      properties: {
        age: { type: 'number' },
        gender: { type: 'string' },
        risks: { type: 'array', items: { type: 'string' }, description: '危险既往史，如「心动过速史」「糖尿病」' },
        conditions: { type: 'array', items: { type: 'string' }, description: '一般既往史' },
        notes: { type: 'string', description: '备注' },
      },
    },
  },
  {
    name: 'qihuang_reconcile',
    description:
      '【三审会诊】中医线内部三医多数决：医A八纲 / 医B六经 / 医C气血津液，各跑独立规则表后投票。' +
      '一致或 2:1 输出结论；分歧输出鉴别追问清单，不输出方案。追问后重跑传 round=2；两轮仍分歧则保守降级（禁针灸方案）。' +
      '完整返回三线依据链（效果优先）。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '症状描述原文' },
        round: { type: 'number', description: '追问轮数，首次调用不传（默认1），追问后重跑传 2' },
      },
      required: ['text'],
    },
  },
  {
    name: 'qihuang_literature_search',
    description:
      '【本地文献检索】在已入库的中医典籍/教材里按关键词检索原文。空格分隔多词为 AND。' +
      '返回完整条目原文 + locator（书名·出处），不做摘要裁剪。引证、验证引用、安全审查前用本工具取证。' +
      'mode=chapter 时另附首条命中所在的整章原文（T1 校勘本精确还原原篇；T2 语料为同标题聚合，标注不保证相邻）。' +
      '索引未构建时返回 error 并提示先跑 scripts/build_index.mjs。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '关键词，空格分隔多词（AND），如「恶寒 发热」' },
        book: { type: 'string', description: '限定书名（模糊），如「伤寒论」' },
        limit: { type: 'number', description: '返回条数，默认 10，上限 20' },
        mode: { type: 'string', enum: ['passage', 'chapter'], description: 'passage=只返回命中条文（默认）；chapter=另附首条命中所在的整章原文' },
      },
      required: ['keyword'],
    },
  },
  {
    name: 'qihuang_literature_get',
    description:
      '【按定位取原文】给 id 精确取一条；或给 book+chapter 取整章（如 伤寒论 + 辨太阳病脉证并治上）。' +
      '用于：检索命中后按 id 取原文挂证据、核验引用是否确在原文中、取整章上下文。' +
      '返回每条带 locator、tier、edition，供 qihuang_evidence_add 的 locator 字段挂链。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '条文 id（检索结果里的 id 字段）' },
        book: { type: 'string', description: '书名（精确），配合 chapter 取整章' },
        chapter: { type: 'string', description: '章名（精确），配合 book 取整章' },
      },
    },
  },
  {
    name: 'qihuang_acupoint_reason',
    description:
      '【针灸辨证推演】归经 → 五输子母补泻 → 手法。输入症状部位文本与虚实判断（虚/实/不明），' +
      '输出：归经及《灵枢·经脉》依据、本经母穴/子穴与异经母子经配穴（《难经·六十九难》）、补泻手法规范。' +
      '不是症状→穴位对照表；虚实由三审或 AI 先辨，本工具负责确定性推导。输出须经 safety_audit 审查。',
    inputSchema: {
      type: 'object',
      properties: {
        symptomText: { type: 'string', description: '症状部位描述，如「前额痛」「心悸」「腰痛」' },
        xuShi: { type: 'string', enum: ['虚', '实', '不明'], description: '虚实判断，默认不明→平补平泻' },
      },
      required: ['symptomText'],
    },
  },
  {
    name: 'qihuang_special_points',
    description:
      '【特定穴查询】原络配穴（十二原+十五络，主客原络）、俞募配穴（背俞+腹募）、八脉交会穴（四组配穴与病位）、' +
      '下合穴（合治内腑）、八会穴（难经四十五难）、郄穴（急性病痛）。按类型或经脉/脏腑名查询，返回配穴组合+典籍出处。' +
      '用于配穴理论研究与方案推演，输出须标文献来源。',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['yuan_luo', 'shu_mu', 'bamai', 'xiahe', 'bahui', 'xi', 'all'], description: '特定穴类型，all 返回该目标全部配穴' },
        target: { type: 'string', description: '经脉名（如 足阳明胃经）或脏腑名（如 肝、胃），留空返回该类型全部' },
      },
    },
  },
]

// ---------------------------------------------------------------- handlers
function handleConsultPrompt(args) {
  const complaint = String(args.complaint || '').trim()
  if (!complaint) return errorResult('缺少 complaint（症状原话）', { missingFields: ['complaint'] })

  const acupointsWanted = args.acupointsWanted !== false
  const mode = args.responseMode || 'full'

  let caseId = args.caseId
  if (!caseId) caseId = nextCaseId()

  const existing = args.caseId ? readJSON(join(caseDir(caseId), 'case.json')) : null

  // H1 安全门禁：旧红旗未豁免前，同病例一律拦截——换主诉不能洗白。
  // 解除只有两条路：qihuang_redflag_dismiss 留痕豁免，或新建病例。
  const priorFlags = existing?.redFlagsDetected || []
  if (priorFlags.length) {
    const prompt = [
      `# 岐黄研究任务书 · ${caseId}`,
      '',
      '## 🛑 已拦截：本病例存在未豁免的急诊红旗',
      '',
      `已检出红旗：${priorFlags.join('、')}`,
      '',
      '**更换主诉不能解除拦截。** 急诊红旗未处理前，本病例暂停全部双典研究，不输出辨证与针灸任务。',
      '',
      '解除方式（二选一）：',
      '1. 若用户确认是误判，调用 `qihuang_redflag_dismiss` 写明具体理由（会进入最终报告，不可隐藏）',
      '2. 若是全新的症状问题，换一个新病例（不传 caseId）重新建档',
    ].join('\n')
    return jsonResult(
      { caseId, created: false, stage: 'BLOCKED_RED_FLAG', redFlags: priorFlags, action: 'STOP_AND_REFER', prompt },
      { text: `🛑 病例存在未豁免红旗：${priorFlags.join('、')}。换主诉不能解除，须豁免留痕或新建病例。\n\n${prompt}`, warnings: ['急诊拦截'] },
    )
  }

  // H5 档案风险：全局健康档案 + 病例内档案（与 intake 同一数据源，两处入口分诊一致）
  const prof = getProfile()
  const profileRisk = [...(prof?.risks || []), ...(existing?.profile?.risks || [])]
  const t = triage(complaint, { profileRisk })
  const flags = t.emergency
  // 高风险只增不减：旧高风险未被新主诉覆盖时持续有效（就医为主不放松）
  const highRisk = [...new Set([...(existing?.highRiskDetected || []), ...t.highRisk])]

  const dir = caseDir(caseId)
  const { caseObj, created } = ensureCase(caseId, { complaint, flags })

  if (flags.length) {
    // 红旗只增不减，任何分支不得覆盖丢失（H1）
    caseObj.redFlagsDetected = [...new Set([...(caseObj.redFlagsDetected || []), ...flags])]
    caseObj.stage = 'BLOCKED_RED_FLAG' // H7：stage 落盘，case_list 与返回一致
    writeJSON(join(dir, 'case.json'), caseObj)
    const prompt = [
      `# 岐黄研究任务书 · ${caseId}`,
      '',
      '## 🛑 已拦截：检测到急诊信号',
      '',
      `匹配到：${flags.join('、')}`,
      '',
      '**本系统暂停全部双典研究。** 理由：这些信号属于现代医学的急症/危险指征，',
      '经络辨证不能替代对它们的处理。此时继续做中医分析，等于用一套不擅长急症的系统去处理急症。',
      '',
      '## 你要做的唯一一件事',
      '',
      '1. 明确指出哪条是急诊信号、为什么它不能等',
      '2. 说明该查什么、该去哪个科',
      '3. 不要给穴位、不要给辨证、不要给"先观察几天"',
      '',
      '## 如果这是误判',
      '',
      `用户若确认是误判（例如"发热"其实指别的东西），调用 \`qihuang_evidence_add\` 前先说明，`,
      '并用排除记录写入 case.json 的 redFlagsDismissed 字段——该记录会进最终报告，不可隐藏。',
    ].join('\n')

    return jsonResult(
      {
        caseId, created, stage: 'BLOCKED_RED_FLAG', redFlags: flags,
        action: 'STOP_AND_REFER', prompt,
      },
      { text: `🛑 检测到急诊信号：${flags.join('、')}。已暂停研究，只输出就医建议。\n\n${prompt}`, warnings: ['急诊拦截'] },
    )
  }

  if (highRisk.length) {
    const prompt = [
      `# 岐黄研究任务书 · ${caseId}`,
      '',
      '## ⚠️ 高风险：就医为主',
      '',
      `匹配到：${highRisk.join('、')}`,
      '',
      '**输出顺序：先就医建议，后中医内容。**',
      '',
      '1. 说明这些信号为什么需要医生看、该挂哪个科、建议查什么',
      '2. 中医只给不干扰治疗的调理项（起居、饮食、情志），不给治疗性方案',
      '3. 不给穴位、不给方药、不给"先自己调理观察几天"',
    ].join('\n')

    // H1：绝不在此覆盖 redFlagsDetected；H7：stage 落盘
    caseObj.highRiskDetected = highRisk
    caseObj.stage = 'BLOCKED_HIGH_RISK'
    writeJSON(join(dir, 'case.json'), caseObj)

    return jsonResult(
      {
        caseId, created, stage: 'BLOCKED_HIGH_RISK', highRisk,
        action: 'REFER_FIRST', prompt,
      },
      { text: `⚠️ 检出高风险信号：${highRisk.join('、')}。就医为主，中医只给不干扰治疗的调理项。\n\n${prompt}`, warnings: ['高风险拦截'] },
    )
  }

  const tb = loadTextbooks()
  // H7：P1 阶段同样落盘
  caseObj.stage = 'P1_READY'
  writeJSON(join(dir, 'case.json'), caseObj)
  const classicSrc = (tb.sources || []).filter(s => s.group === 'classic' && s.for_acupuncture)
  const modernSrc = (tb.sources || []).filter(s => s.group === 'modern')

  const ev = readJSON(join(dir, 'evidence.json'), { classic: [], modern: [] })
  // 能力边界描述：把「有没有本地全文」这件事说清楚，不再拆成零散句子
  const gaps = []
  const hasLocalClassic = classicSrc.some(s => s.status === 'have')
  const hasLocalModern = (tb.sources || []).some(s => s.group === 'modern' && s.status === 'have')
  if (!hasLocalClassic) {
    gaps.push(`中医线：索引内 ${classicSrc.length} 条，但无本地全文，须在线检索并逐条标 verified`)
  } else {
    gaps.push(`中医线：${classicSrc.length} 条，其中 ${classicSrc.filter(s => s.status === 'have').length} 条已接入本地`)
  }
  if (!hasLocalModern) {
    gaps.push(`现代线：索引内 ${modernSrc.length} 条，但无本地全文，引用时必须标[待核实]`)
  } else {
    gaps.push(`现代线：${modernSrc.length} 条，其中 ${(tb.sources || []).filter(s => s.group === 'modern' && s.status === 'have').length} 条已接入本地`)
  }

  const prompt = buildPrompt({ caseId, complaint, question: args.question, acupointsWanted, flags, classicSrc, modernSrc, ev })

  const structured = {
    caseId, created, stage: 'P1_READY', redFlags: [],
    // H5：就医指征档（第三档）不再丢弃——非阻断，研究与就医建议并行
    referral: t.referral,
    action: t.level === 'refer' ? 'REFER_PARALLEL' : 'PROCEED',
    lines: {
      classic: { label: GROUPS.classic.label, weight: GROUPS.classic.weight, sourcesAvailable: classicSrc.length },
      modern: { label: GROUPS.modern.label, weight: GROUPS.modern.weight, sourcesAvailable: modernSrc.length },
    },
    evidence: { classic: ev.classic.length, modern: ev.modern.length },
    acupointsWanted,
    capability: gaps,
    prompt,
  }

  if (mode === 'prompt-only') {
    return jsonResult({ caseId, prompt }, { text: prompt })
  }

  const summary = [
    `病例 ${caseId}${created ? '（新建）' : ''}`,
    `阶段：P1 待检索`,
    `双线权重：中医 0.5 / 现代 0.5`,
    `已登记：中医 ${ev.classic.length} 条 / 现代 ${ev.modern.length} 条`,
    ``,
    `能力边界：`,
    ...gaps.map(g => `  · ${g}`),
  ].join('\n')

  return jsonResult(structured, {
    text: `${summary}\n\n${t.level === 'refer' ? `⚠️ 就医指征：${t.referral.join('、')} → 建议近期门诊，中医研究可并行，报告须提示就医。\n\n` : ''}${prompt}`,
    warnings: t.level === 'refer' ? [...gaps, '存在就医指征，建议门诊'] : gaps,
  })
}

function buildPrompt({ caseId, complaint, question, acupointsWanted, classicSrc, modernSrc, ev }) {
  const classicList = classicSrc.length
    ? classicSrc.slice(0, 6).map(s => `  - ${s.id} ${s.title}（${s.abbr}，${s.level}，${s.status}）— ${s.worth}`).join('\n')
    : '  - （索引内无可用中医来源，须先补知识库或如实标注【检索受阻】）'
  const modernList = modernSrc.length
    ? modernSrc.slice(0, 6).map(s => `  - ${s.id} ${s.title}（${s.level}，${s.status}）— ${s.worth}`).join('\n')
    : '  - （索引内无可用现代来源，须先补知识库或如实标注【检索受阻】）'

  return [
    `# 岐黄·医学双典研究任务书`,
    ``,
    `**病例**：\`${caseId}\``,
    `**症状原话**（不可改写）：`,
    `> ${complaint}`,
    question ? `**用户问题**：${question}` : '',
    ``,
    `---`,
    ``,
    `## 你要产出一份研究报告，遵守以下不可协商的规则`,
    ``,
    `### 一、双线必须独立完成（顺序：先中医，后现代，不许交替）`,
    ``,
    `**第一遍 · 中医线**——只查下列来源，**禁止**出现"现代研究表明""西医认为"：`,
    classicList,
    ``,
    `**第二遍 · 现代线**——只查下列来源，**禁止**出现"中医认为""经络""气虚"：`,
    modernList,
    ``,
    `> 为什么必须分两遍：同时查，你会不自觉地用现代概念去"找"对应的中医说法，`,
    `> 最后得到的不是两种解释，而是同一个解释的两种说法。这是本系统要防的头号错误。`,
    ``,
    `### 二、每登记一条来源，调用 \`qihuang_evidence_add\``,
    ``,
    `- \`line\`: 中医线填 \`classic\`，现代线填 \`modern\`（填错会被拒绝）`,
    `- \`level\`: T1-T5 归中医，N1-N5 归现代`,
    `- \`locator\`: **必填**，篇名/条文号/页码。写不出 = 没查到 = 不许登记`,
    `- \`verified\`: 亲眼看到原文填 true；转述或凭记忆填 false（会被标[待核实]）`,
    ``,
    `**查不到时的三种处理，不许混**：`,
    `| 情况 | 标记 |`,
    `|---|---|`,
    `| 打不开网站 | 【检索受阻】写明试过哪些源 |`,
    `| 打开了但没相关内容 | 【原典无对应记载】这也是有效结论 |`,
    `| 记得有但找不到 | 【来源未核实】降级 🔴，不许写成 🟫 |`,
    ``,
    `### 三、报告里每条主张必须带标记`,
    ``,
    `| 标记 | 含义 | 判定 |`,
    `|---|---|---|`,
    `| 🔵 | 事实（用户原话、实测值） | 能指到出处 |`,
    `| 🟫 | 古文（T1-T5） | **必须写得出篇名** |`,
    `| 🟩 | 今证（N1-N5） | **必须写得出年份** |`,
    `| 🔴 | 推演 | 无可指认来源 |`,
    ``,
    `🔴 超过 40% → 报告开头声明可靠性低。`,
    ``,
    `### 四、交叉验证的四分类（这是本系统的核心产出）`,
    ``,
    `| 类别 | 定义 |`,
    `|---|---|`,
    `| A 可比较 | 两条线对同一现象有可对照描述（**不等于机制相同**） |`,
    `| B 部分相似 | 现象像，但概念边界不同（如"气"≠"神经"） |`,
    `| C 冲突 | 两条线判断相反或不相容（**不许调和**） |`,
    `| D 缺料 | 至少一条线资料不足（**不是"不存在"，是"没查到"**） |`,
    ``,
    `每个分类都要写「什么能证明它 / 什么能推翻它」。`,
    ``,
    acupointsWanted ? [
      `### 五、针灸方案：三层输出，不许合并`,
      ``,
      `| 层 | 内容 | 要求 |`,
      `|---|---|---|`,
      `| 第1层 古籍记载 | 古籍中与本证相关的经络/腧穴/治法原文 | **给到不能再给**，每条带书名·篇名 |`,
      `| 第2层 教材规范 | 穴位定位、深度、角度、禁忌 | 注明教材版次年份 |`,
      `| 第3层 个人化方案 | 结合本症状选哪几个穴 | **每穴必须标推导链**：症状→证→规则→穴 |`,
      ``,
      `**第 3 层的硬要求**：`,
      `- 写不出推导链的穴，删掉`,
      `- 仅允许四肢远端穴（大臂/小臂/小腿/大腿/手/足）；躯干、头、颈部穴位一律不得进入方案（safety_audit 直接 fatal 作废）`,
      `- 补泻手法仅供理论推演，不构成操作指导；实际针刺须由持证医师实施`,
      `- 单次取穴不超过 6-8 个`,
      ``,
      `**做完后必须调用 \`qihuang_safety_audit\`，致命项不通过则整份作废。**`,
      ``,
      `**固定声明（不可省略）**：`,
      `\`\`\``,
      `⚠️ 本方案是文献研究推演，不是医嘱。`,
      `针刺有风险（气胸、血肿、晕针、感染）。`,
      `实际针刺须由持证医师实施；自学者不得自行针刺，请在医师指导下学习。`,
      `持续或加重的症状，请找有资质的针灸师面诊。`,
      `\`\`\``,
    ].join('\n') : `### 五、不输出针灸方案（本次未要求）`,
    ``,
    `### 六、完成前必须做的三件事`,
    ``,
    `1. \`qihuang_quota_check\` — 双线权重是否在 0.40-0.60，偏离要写明属三种合法理由之一`,
    `2. \`qihuang_verify_citations\` — 查报告里有没有编造的引用，**这是硬门槛**`,
    acupointsWanted ? `3. \`qihuang_safety_audit\` — 针刺方案安全审查` : `3. （本次无针灸方案，跳过安全审查）`,
    ``,
    `三项通过后，才可以把报告给用户。`,
    ``,
    `---`,
    ``,
    `## 输出格式`,
    ``,
    `按 \`05-模板/报告模板.md\` 的八节结构写。**短优于长**：用户明确说过不满意"说得太满"。`,
    `宁可给一个保守结论 + 「需要什么才能确认」，也不给一个漂亮但站不住的解释。`,
  ].filter(Boolean).join('\n')
}

function handleCaseList() {
  ensureDir(CASES_DIR)
  const rows = []
  for (const name of readdirSync(CASES_DIR).sort()) {
    if (!/^[0-9]{8}-[0-9]{2}$/.test(name)) continue // 跳过 _archive_test 等非病例目录
    const dir = caseDir(name)
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue
    const c = readJSON(join(dir, 'case.json'))
    if (!c) continue
    const ev = readJSON(join(dir, 'evidence.json'), { classic: [], modern: [] })
    rows.push({
      caseId: name,
      stage: c.stage || 'P0',
      classic: (ev.classic || []).length,
      modern: (ev.modern || []).length,
      redFlags: c.redFlagsDetected || [],
      complaint: (c.complaintRaw || '').slice(0, 40),
    })
  }
  const text = rows.length
    ? rows.map(r => `${r.caseId}  ${r.stage}  中医${r.classic}/现代${r.modern}  ${r.complaint}`).join('\n')
    : '还没有病例。用 qihuang_consult_prompt 建档。'
  return jsonResult({ cases: rows, count: rows.length }, { text })
}

function handleCaseShow(args) {
  const id = args.caseId
  const dir = caseDir(id)
  const c = readJSON(join(dir, 'case.json'))
  if (!c) return errorResult(`找不到病例 ${id}`, { code: 'CASE_NOT_FOUND' })
  const ev = readJSON(join(dir, 'evidence.json'), { classic: [], modern: [] })

  const fmt = (list, label) => {
    if (!list.length) return `【${label}】0 条`
    return `【${label}】${list.length} 条\n` + list.map(e =>
      `  ${e.id}. ${e.level} ${e.title} · ${e.locator}${e.verified ? '' : ' [待核实]'}`).join('\n')
  }

  const text = [
    `病例：${id}`,
    `阶段：${c.stage}`,
    `症状：${c.complaintRaw}`,
    `红旗：${(c.redFlagsDetected || []).length ? c.redFlagsDetected.join('、') : '无'}`,
    c.redFlagsDismissed ? `红旗豁免：${c.redFlagsDismissed.reason}` : '',
    '',
    fmt(ev.classic || [], '中医线'),
    '',
    fmt(ev.modern || [], '现代线'),
  ].filter(Boolean).join('\n')

  return jsonResult({ case: c, evidence: ev }, { text })
}

function handleEvidenceAdd(args) {
  const { caseId, line, level, title, locator, year, verified, quote, note } = args
  const dir = caseDir(caseId)
  if (!existsSync(join(dir, 'case.json'))) {
    return errorResult(`找不到病例 ${caseId}，请先用 qihuang_consult_prompt 建档`, { code: 'CASE_NOT_FOUND' })
  }

  const lv = String(level || '').toUpperCase()
  if (!LEVELS[lv]) return errorResult(`未知等级 ${level}`, { missingFields: ['level'], code: 'INVALID_ARGUMENTS' })

  const [, belongsTo] = LEVELS[lv]
  if (belongsTo !== line) {
    return errorResult(
      `等级 ${lv}（${LEVELS[lv][0]}）属于 ${belongsTo} 线，但登记在 ${line} 线。这是交叉污染，规则禁止。`,
      { code: 'CROSS_CONTAMINATION' },
    )
  }

  if (!title || !String(title).trim()) {
    return errorResult('缺少 title（书名/篇名/指南名）。没有来源名的证据不可追溯，不许登记。', { missingFields: ['title'], code: 'MISSING_TITLE' })
  }
  if (!locator || !String(locator).trim()) {
    return errorResult(
      '缺少 locator（篇名/条文号/章节/页码）。写不出具体位置 = 没查到 = 不许登记为 🟫/🟩。',
      { missingFields: ['locator'], code: 'MISSING_LOCATOR' },
    )
  }
  if (!year || !String(year).trim()) {
    return errorResult('缺少 year（版本年份或成书年代）。', { missingFields: ['year'], code: 'MISSING_YEAR' })
  }

  const evPath = join(dir, 'evidence.json')
  const ev = readJSON(evPath, { caseId, classic: [], modern: [] })
  if (!Array.isArray(ev[line])) ev[line] = []
  const entry = {
    id: ev[line].length + 1,
    level: lv,
    levelName: LEVELS[lv][0],
    title: String(title),
    locator: String(locator),
    year: String(year),
    verified: Boolean(verified),
    quote: quote ? String(quote).slice(0, 400) : '',
    note: note ? String(note) : '',
    // 引用验证四层。层级语义：
    //   L1 登记存在 —— verified（是否登记了这条记录）
    //   L2 原文核实 —— quoteVerified（引文是否确在原文，与 L1 独立）
    //   L3 上下文核实 —— contextVerified（是否核对上下文、无断章取义）
    //   L4 适用性评估 —— applicability（这条证据对当前病例适用到什么程度）
    //
    // 关键：L2 必须独立于 L1，默认 false。
    // 「登记了这条引用」≠「核实过引文确实在原书里」——这正是分层验证要区分的。
    // 若默认跟随 verified，L2 就永远等于 L1，分层失去意义。
    quoteVerified: Boolean(args.quoteVerified),
    contextVerified: Boolean(args.contextVerified),
    applicability: args.applicability ? String(args.applicability) : '',
    addedAt: new Date().toISOString(),
  }
  ev[line].push(entry)
  writeJSON(evPath, ev)

  const warnings = []
  if (!entry.verified) warnings.push('本条标记为[待核实]，报告中必须显示，且不计入 🟫/🟩')

  return jsonResult(
    { caseId, line, entry, totals: { classic: (ev.classic || []).length, modern: (ev.modern || []).length } },
    {
      text: `✓ 已登记到 ${line} 线：${lv} ${title} · ${locator}\n当前：中医 ${(ev.classic || []).length} 条 / 现代 ${(ev.modern || []).length} 条${warnings.length ? '\n⚠️ ' + warnings.join('；') : ''}`,
      warnings,
    },
  )
}

function handleQuotaCheck(args) {
  const { caseId, explain } = args
  const dir = caseDir(caseId)
  if (!existsSync(join(dir, 'case.json'))) return errorResult(`找不到病例 ${caseId}`, { code: 'CASE_NOT_FOUND' })

  const ev = readJSON(join(dir, 'evidence.json'), { classic: [], modern: [] })
  const c = readJSON(join(dir, 'case.json'), {})

  const count = l => (ev[l] || []).length
  const cN = count('classic'), mN = count('modern')
  const total = cN + mN
  if (total === 0) {
    return errorResult('还没有登记任何来源，无法核算配额。先调 qihuang_evidence_add。', { code: 'NO_EVIDENCE' })
  }

  // 维度1：检索投入（条数）
  const d1 = cN / total

  // 维度2：证据等级覆盖广度——各用了多少个不同等级
  const cLevels = new Set((ev.classic || []).map(e => e.level)).size
  const mLevels = new Set((ev.modern || []).map(e => e.level)).size
  const d2 = (cLevels + mLevels) === 0 ? 0.5 : cLevels / (cLevels + mLevels)

  // 维度3：高强度证据占比——各线内部有多少比例是「本线最强等级」
  //   classic 强 = T1 原典 / T2 校注；modern 强 = N1 指南综述 / N2 RCT
  //   这与 d2 不同：d2 数「用了几档」，d3 看「用的是不是硬料」。
  const { strongLevels } = loadRules()
  const strongRatio = (line) => {
    const list = ev[line] || []
    if (!list.length) return null
    const strong = strongLevels[line] || []
    if (!strong.length) return null
    return list.filter(e => strong.includes(e.level)).length / list.length
  }
  const cs = strongRatio('classic')
  const ms = strongRatio('modern')
  let d3
  if (cs === null && ms === null) d3 = 0.5
  else if (cs === null) d3 = 0
  else if (ms === null) d3 = 1
  else d3 = (cs + ms) === 0 ? 0.5 : cs / (cs + ms)

  // 维度4：已核实比例
  const cV = (ev.classic || []).filter(e => e.verified).length
  const mV = (ev.modern || []).filter(e => e.verified).length
  const d4 = (cV + mV) === 0 ? 0.5 : cV / (cV + mV)

  const pct = (x) => (x === null ? '—' : `${(x * 100).toFixed(0)}%`)

  const dims = [
    { key: '检索投入', ratio: d1, detail: `中医 ${cN} 条 / 现代 ${mN} 条` },
    { key: '等级覆盖', ratio: d2, detail: `中医 ${cLevels} 档 / 现代 ${mLevels} 档` },
    { key: '高强度占比', ratio: d3, detail: `中医 ${pct(cs)}（T1/T2） / 现代 ${pct(ms)}（N1/N2）` },
    { key: '已核实比例', ratio: d4, detail: `中医 ${cV} 条 / 现代 ${mV} 条` },
  ]
  const avg = dims.reduce((s, d) => s + d.ratio, 0) / dims.length
  const inRange = avg >= 0.40 && avg <= 0.60

  const warnings = []
  if (!inRange) {
    warnings.push(`权重 ${avg.toFixed(2)} 超出 0.40-0.60 区间`)
    if (!explain) warnings.push('必须用 explain 写明属三种合法偏离理由之一')
  }

  // 读取已记录的偏离理由（若此前已 explain 过），让 quotaDeviation 不再是孤儿字段
  const existingDeviation = c.quotaDeviation || null

  const result = {
    caseId,
    dimensions: dims,
    average: Number(avg.toFixed(3)),
    inRange,
    target: 0.5,
    allowedRange: [0.4, 0.6],
    deviation: explain ? { reason: explain, recordedAt: new Date().toISOString() } : existingDeviation,
  }

  if (explain) {
    c.quotaDeviation = { average: Number(avg.toFixed(3)), reason: explain, at: new Date().toISOString() }
    writeJSON(join(dir, 'case.json'), c)
    warnings.push(`偏离理由已记录：${explain}`)
  } else if (existingDeviation) {
    warnings.push(`此前已记录偏离理由：${existingDeviation.reason}（${existingDeviation.average}）`)
  }

  const text = [
    `病例 ${caseId} · 双线权重核算`,
    '',
    ...dims.map(d => `  ${d.key.padEnd(10)} ${d.ratio.toFixed(2)}   ${d.detail}`),
    '',
    `  综合 ${avg.toFixed(2)}  （目标 0.50，允许 0.40–0.60）`,
    inRange ? '  ✓ 在区间内' : `  ✗ 超出区间，${avg < 0.4 ? '中医' : '现代'}线需补检索或说明偏离理由`,
  ].join('\n')

  return jsonResult(result, { text, warnings })
}

function handleCitationAudit(args) {
  const { caseId } = args
  const dir = caseDir(caseId)
  if (!existsSync(join(dir, 'case.json'))) return errorResult(`找不到病例 ${caseId}`, { code: 'CASE_NOT_FOUND' })
  const ev = readJSON(join(dir, 'evidence.json'), { classic: [], modern: [] })

  const all = [...(ev.classic || []), ...(ev.modern || [])]
  if (!all.length) {
    return errorResult('该病例还没有任何登记证据，无法做分层审计。', { code: 'NO_EVIDENCE' })
  }

  const count = (pred) => all.filter(pred).length
  const missingOf = (pred) => all.filter(e => !pred(e)).map(e => `${e.level} ${e.title} · ${e.locator}`)

  const layers = {
    L1_登记存在: {
      pass: count(e => e.verified === true), total: all.length,
      label: 'L1 登记存在（verified）', missing: missingOf(e => e.verified === true),
    },
    L2_原文核实: {
      pass: count(e => e.quoteVerified === true), total: all.length,
      label: 'L2 原文核实（quoteVerified）', missing: missingOf(e => e.quoteVerified === true),
    },
    L3_上下文核实: {
      pass: count(e => e.contextVerified === true), total: all.length,
      label: 'L3 上下文核实（contextVerified）', missing: missingOf(e => e.contextVerified === true),
    },
    L4_适用性评估: {
      pass: count(e => typeof e.applicability === 'string' && e.applicability.trim().length > 0), total: all.length,
      label: 'L4 适用性评估（applicability）', missing: missingOf(e => !(typeof e.applicability === 'string' && e.applicability.trim())),
    },
  }

  // 可发布层级：L1 全过才谈得上 L2，L2 全过才谈得上 L3，以此类推
  let publishLevel = 'NONE'
  if (layers.L1_登记存在.pass === all.length) publishLevel = 'L1'
  if (publishLevel === 'L1' && layers.L2_原文核实.pass === all.length) publishLevel = 'L2'
  if (publishLevel === 'L2' && layers.L3_上下文核实.pass === all.length) publishLevel = 'L3'
  if (publishLevel === 'L3' && layers.L4_适用性评估.pass === all.length) publishLevel = 'L4'

  const constraints = {
    L1_登记存在: 'L1 未过：存在[待核实]条目，报告只能标 🔴 或 [待核实]，不得标 🟫/🟩',
    L2_原文核实: 'L2 未过：有引文未核原文，不得作为主要结论的唯一依据',
    L3_上下文核实: 'L3 未过：有引用未核上下文（可能断章取义），结论需降级',
    L4_适用性评估: 'L4 未过：有引用未评估适用性，不得进入针灸第3层个人化方案',
  }
  const warnings = []
  for (const [key, v] of Object.entries(layers)) {
    if (v.pass < v.total && constraints[key]) warnings.push(constraints[key])
  }

  const text = [
    `引用分层审计：${caseId}`,
    `共 ${all.length} 条证据`,
    '',
    ...Object.values(layers).map(v => `  ${v.label}: ${v.pass}/${v.total}${v.pass < v.total ? `  缺口 ${v.total - v.pass} 条` : ' ✓'}`),
    '',
    `可发布层级：${publishLevel}`,
    publishLevel === 'L4' ? '  ✓ 四层全部通过，证据链完整' : '  ⚠️ 未达 L4，见下方约束',
    '',
    ...Object.values(layers).filter(v => v.missing.length).map(v =>
      `\n  ${v.label} 缺口：\n${v.missing.slice(0, 8).map(m => '    · ' + m).join('\n')}`),
  ].join('\n')

  return jsonResult(
    { caseId, layers, publishLevel, total: all.length, constraints: warnings },
    { text, warnings },
  )
}

function handleVerify(args) {
  const { caseId } = args
  const dir = caseDir(caseId)
  if (!existsSync(join(dir, 'case.json'))) return errorResult(`找不到病例 ${caseId}`, { code: 'CASE_NOT_FOUND' })

  let text = args.reportText
  if (!text) {
    const p = join(dir, 'report.md')
    if (!existsSync(p)) {
      return errorResult('未提供 reportText，且该病例下没有 report.md', { missingFields: ['reportText'], code: 'NO_REPORT' })
    }
    text = readFileSync(p, 'utf8')
  }

  const ev = readJSON(join(dir, 'evidence.json'), { classic: [], modern: [] })
  const known = []
  for (const line of ['classic', 'modern']) {
    for (const e of ev[line] || []) {
      known.push({ level: e.level, title: e.title, locator: e.locator || '', verified: Boolean(e.verified), quote: e.quote || '', quoteVerified: Boolean(e.quoteVerified) })
    }
  }

  const problems = []
  let checked = 0
  const lines = text.split(/\r?\n/)
  lines.forEach((ln, i) => {
    if (!ln.includes('🟫') && !ln.includes('🟩')) return

    // 一行可能有多处引用，逐处提取校验。
    // 锚点：等级标记（T1-T5 / N1-N5）。frag 取到「引用动词 / 标点 / 下一个等级标记」为止，
    // 避免贪婪匹配把后续描述吃进去导致误报。
    const CITATION_RE = /(T[1-5]|N[1-5])\s*[·:：]?\s*([^说讲指出认为记载显示建议推荐主张，。；;|｜\n"'「」]{1,40})/g
    let m
    let found = false
    while ((m = CITATION_RE.exec(ln)) !== null) {
      found = true
      const level = m[1]
      const frag = m[2].trim().replace(/[「」“”"']/g, '')
      if (!frag) {
        problems.push({ line: i + 1, reason: `${level} 后缺少来源名`, snippet: ln.trim().slice(0, 80) })
        continue
      }
      const hit = known.filter(k =>
        k.level === level &&
        (k.title.includes(frag) || frag.includes(k.title) ||
         (k.locator && frag.includes(k.locator)) ||
         (frag.length > 1 && k.title.includes(frag.split(/[，,。；;]/)[0]))),
      )
      if (!hit.length) {
        problems.push({ line: i + 1, reason: `evidence.json 里找不到 ${level} “${frag.slice(0, 30)}”`, snippet: ln.trim().slice(0, 80) })
      } else if (!hit.some(h => h.verified)) {
        problems.push({ line: i + 1, reason: `${level} “${frag.slice(0, 30)}” 标记为待核实`, snippet: ln.trim().slice(0, 80) })
      } else {
        // H3：内容级比对——标题对得上不代表引文是真的。
        // 登记了 quote 的条目，报告行必须与登记原文存在连续 6 字以上重合，
        // 否则视为疑似杜撰/张冠李戴（"灵枢说针刺治愈所有肾病"这类）。
        const withQuote = hit.filter(h => h.verified && h.quote && h.quote.trim().length >= 4)
        if (withQuote.length) {
          const strip = (s) => String(s).replace(/[\s，。；;、：:「」“”"'（）()《》〈〉·—\-?!！？,.]/g, '')
          const plain = strip(ln)
          const consistent = withQuote.some(h => {
            const q = strip(h.quote)
            if (!q) return false
            if (q.length <= 6) return plain.includes(q)
            for (let s = 0; s + 6 <= q.length; s++) {
              if (plain.includes(q.slice(s, s + 6))) return true
            }
            return false
          })
          if (!consistent) {
            problems.push({ line: i + 1, reason: `${level} “${frag.slice(0, 20)}” 引文与登记原文不符（疑似杜撰或张冠李戴）`, snippet: ln.trim().slice(0, 80) })
          }
        }
      }
    }

    if (!found) {
      // 有 🟫/🟩 但没有任何可解析的等级标记
      problems.push({ line: i + 1, reason: '缺少等级标记或来源名', snippet: ln.trim().slice(0, 80) })
    }
    checked++
  })

  // H3：0 引用 ≠ 通过。没有可核查引用就没有可追溯性，不得为报告背书。
  if (checked === 0) {
    const result = { caseId, checked: 0, registeredSources: known.length, problemCount: 0, problems: [], pass: false, code: 'NO_CITATIONS' }
    return jsonResult(result, {
      text: '✗ 未发现任何可核查引用（🟫/🟩 标记）。没有引用 = 没有可追溯性，本工具不能为该报告背书，不得标注"可以发布"。\n若报告确实无需引用（如纯问诊记录），请改用其他流程，不要走 verify_citations 充数。',
      isError: true,
      warnings: ['无可核查引用，不予通过'],
    })
  }

  const ok = problems.length === 0
  const result = {
    caseId, checked, registeredSources: known.length, problemCount: problems.length, problems, pass: ok,
  }

  const textOut = ok
    ? `✓ 登记级核对通过（L1）：${checked} 处引用均与 evidence.json 登记一致且内容相符。\n注意：本结果仅证明"引用有登记、内容相符"，不等于可以发布。发布前仍须 qihuang_citation_audit 完成 L2 原文核实与 L3 上下文核实。`
    : `✗ 发现 ${problems.length} 处问题（共检查 ${checked} 行）：\n\n` +
      problems.map(p => `  第 ${p.line} 行：${p.reason}\n     ${p.snippet}`).join('\n') +
      `\n\n这些引用无法追溯或内容不符 = 疑似编造。按规则不得发布。\n处理：补 qihuang_evidence_add 登记，或降级为 🔴。`

  return jsonResult(result, { text: textOut, isError: !ok, warnings: ok ? [] : ['存在无法追溯的引用'] })
}

function handleSafety(args) {
  const { caseId } = args
  const dir = caseDir(caseId)
  const c = readJSON(join(dir, 'case.json'), {})
  if (!existsSync(join(dir, 'case.json'))) return errorResult(`找不到病例 ${caseId}`, { code: 'CASE_NOT_FOUND' })

  let plan = args.planText
  if (!plan) {
    const p = join(dir, 'acupoints.md')
    if (existsSync(p)) plan = readFileSync(p, 'utf8')
    else plan = ''
  }

  const fatal = []
  const warn = []
  const flags = c.redFlagsDetected || []

  if (flags.length) fatal.push(`存在未豁免红旗：${flags.join('、')}`)
  else if (c.redFlagsDismissed) warn.push(`红旗已豁免（理由：${c.redFlagsDismissed.reason}），须在报告中披露`)

  // H2：高风险信号同样阻断"通过"结论（此前只看红旗，孕妇等高风险病例能拿到全绿回执）
  const hr = c.highRiskDetected || []
  if (hr.length) fatal.push(`存在高风险信号：${hr.join('、')} → 就医为主，不得出具安全通过结论`)

  // H2：无方案可审 ≠ 通过。没有 plan 时绝不给 pass:true。
  if (!plan) {
    fatal.push('未提供方案正文（NEEDS_PLAN）：无方案可审，本结果不构成任何"已通过"结论')
  }

  if (plan) {
    const { dangerPoints } = loadRules()
    // 远端穴硬约束：躯干/头/颈穴一律 fatal 作废（学习者方案仅允许四肢远端穴）
    const distal = readJSON(join(DATA_DIR, 'distal_rules.json'))
    if (distal) {
      for (const [region, pts] of Object.entries(distal.forbiddenRegions || {})) {
        const hit = pts.filter(p => plan.includes(p))
        if (hit.length) fatal.push(`含禁用部位穴（${region}）：${hit.join('、')} → 仅允许四肢远端穴，躯干/头颈穴一律作废`)
      }
      const pregnant = /孕妇|怀孕|妊娠/.test(String(c.complaintRaw || '')) || /孕妇|怀孕|妊娠/.test(plan)
      if (pregnant) {
        const hit = (distal.pregnancyForbidden || []).filter(p => plan.includes(p))
        if (hit.length) fatal.push(`孕妇禁针穴：${hit.join('、')} → 妊娠期禁针，一票否决`)
      }
      const arteryHit = (distal.limbArteryCaution || []).filter(p => plan.includes(p))
      if (arteryHit.length) warn.push(`含邻近血管穴 ${arteryHit.join('、')} → 远端穴≠无风险，须注明避开血管神经`)
    }
    for (const [cat, pts] of Object.entries(dangerPoints)) {
      const hit = pts.filter(p => plan.includes(p))
      if (!hit.length) continue
      if (cat === '胸背深刺') warn.push(`含胸背穴 ${hit.join('、')} → 必须加粗体气胸警告，且禁深刺`)
      else if (cat === '下腹') warn.push(`含下腹穴 ${hit.join('、')} → 必须加「膀胱充盈禁针」警告`)
      else warn.push(`含危险区穴 ${hit.join('、')} → 必须注明避开血管神经`)
    }

    const rows = (plan.match(/^\|.*\|$/gm) || []).length
    const chains = (plan.match(/→/g) || []).length
    if (rows > 4 && chains < 2) warn.push('推导链过少：规则要求每穴标注 症状→证→规则→穴')

    // 用药检测：必须是「数字 + 剂量单位」或明确的给药动词。
    // 不能用单字「克」——「攻克」「克星」「千克」都会误伤。
    const dosePat = /(\d+(?:\.\d+)?)\s*(克|g|mg|毫克|毫升|ml|钱|两|枚|片|包)(?![a-zA-Z\u4e00-\u9fa5])/i
    const verbPat = /(服用|煎服|内服|口服|冲服|研末服|每日服|汤剂|丸剂|散剂)/
    const doseHits = []
    if (dosePat.test(plan)) doseHits.push(`剂量「${(plan.match(dosePat) || [])[0]}」`)
    if (verbPat.test(plan)) doseHits.push(`给药动词「${(plan.match(verbPat) || [])[0]}」`)
    if (doseHits.length) {
      fatal.push(`疑似用药内容（${doseHits.join('、')}）→ 本系统禁止给方药，只管针灸`)
    }

    if (!plan.includes('不是医嘱') && !plan.includes('非医嘱')) {
      fatal.push('缺少固定免责声明（「不是医嘱」）')
    }
  }

  const pass = fatal.length === 0
  const result = { caseId, pass, fatal, warnings: warn, hasPlan: Boolean(plan) }

  const textOut = [
    `安全审查：${caseId}`,
    pass ? (warn.length ? '⚠️ 通过，但有警告须处理' : '✓ 全部通过') : '🛑 存在致命问题，方案作废',
    fatal.length ? `\n致命：\n${fatal.map(f => `  · ${f}`).join('\n')}` : '',
    warn.length ? `\n警告：\n${warn.map(w => `  · ${w}`).join('\n')}` : '',
    !plan ? '\n（未提供方案正文，仅做红旗检查）' : '',
    '\n提示：本审查只查可机器判定的项，医学合理性仍需人工判断。',
  ].filter(Boolean).join('\n')

  return jsonResult(result, { text: textOut, isError: !pass })
}

function handleRedFlagDismiss(args) {
  const { caseId, reason } = args
  const dir = caseDir(caseId)
  const c = readJSON(join(dir, 'case.json'))
  if (!c) return errorResult(`找不到病例 ${caseId}`, { code: 'CASE_NOT_FOUND' })

  if (!reason || String(reason).trim().length < 4) {
    return errorResult(
      '豁免理由过于笼统。必须写清楚为什么是误判（例如「"发热"指的是天气，不是体温升高」），' +
      '因为该理由会进入最终报告。',
      { missingFields: ['reason'], code: 'INSUFFICIENT_REASON' },
    )
  }

  const current = c.redFlagsDetected || []
  if (!current.length) {
    return jsonResult(
      { caseId, dismissed: [], remaining: [], unchanged: true },
      { text: `病例 ${caseId} 当前没有红旗，无需豁免。` },
    )
  }

  const want = Array.isArray(args.flags) && args.flags.length ? args.flags : current
  const dismissed = want.filter(f => current.includes(f))
  if (!dismissed.length) {
    return errorResult(
      `指定的红旗项不在检出列表里。当前检出：${current.join('、')}`,
      { code: 'FLAG_NOT_FOUND' },
    )
  }

  const remaining = current.filter(f => !dismissed.includes(f))
  const history = c.redFlagsDismissedHistory || []
  history.push({
    dismissed,
    reason: String(reason),
    at: new Date().toISOString(),
  })

  c.redFlagsDismissedHistory = history
  c.redFlagsDetected = remaining
  if (remaining.length === 0) {
    c.redFlagsDismissed = { flags: dismissed, reason: String(reason), at: new Date().toISOString() }
  }
  writeJSON(join(dir, 'case.json'), c)

  const warnings = ['豁免已记录，会出现在最终报告中，不可隐藏']
  if (remaining.length) warnings.push(`仍有红旗未豁免：${remaining.join('、')}，研究不能继续`)

  return jsonResult(
    { caseId, dismissed, remaining, history: history.length },
    {
      text: [
        `✓ 已豁免：${dismissed.join('、')}`,
        `  理由：${reason}`,
        remaining.length ? `⚠️ 仍剩红旗：${remaining.join('、')} — 研究仍被拦截` : `  当前红旗已清空，可继续研究。`,
        `  报告必须披露本次豁免。`,
      ].join('\n'),
      warnings,
    },
  )
}

function handleSourceSearch(args) {
  const tb = loadTextbooks()
  let list = tb.sources || []
  if (args.group) list = list.filter(s => s.group === args.group)
  if (args.forAcupuncture) list = list.filter(s => s.for_acupuncture)
  if (args.level) list = list.filter(s => s.level === String(args.level).toUpperCase())
  if (args.keyword) {
    const k = String(args.keyword)
    list = list.filter(s =>
      (s.title || '').includes(k) || (s.abbr || '').includes(k) ||
      (s.worth || '').includes(k) || (s.note || '').includes(k),
    )
  }

  const rows = list.map(s => ({
    id: s.id, group: s.group, subgroup: s.subgroup, title: s.title,
    level: s.level, status: s.status, worth: s.worth, locatorStyle: s.locator_style,
  }))

  const text = rows.length
    ? rows.map(r => `${r.id} [${r.group}/${r.subgroup}] ${r.title}（${r.level}, ${r.status}）\n    查什么：${r.worth}\n    定位格：${r.locatorStyle}`).join('\n')
    : '没有匹配的来源。'

  return jsonResult({ sources: rows, count: rows.length }, { text })
}

function handleSourceStatus() {
  const tb = loadTextbooks()
  const src = tb.sources || []
  const byStatus = {}
  for (const s of src) (byStatus[s.status] ||= []).push(s)

  const lines = []
  for (const [st, list] of Object.entries(byStatus)) {
    lines.push(`【${st}】${list.length} 条`)
    for (const s of list) lines.push(`  ${s.id} ${s.title}（${s.group}）`)
  }

  const label = { have: '已接入本地', online: '网上可查未核验', todo: '待配置', blocked: '曾访问被拒' }
  const text = [
    '知识库现状：',
    '',
    ...Object.entries(byStatus).map(([st, l]) => `${label[st] || st}：${l.length} 条`),
    '',
    '如实说明（用于向用户交代能力边界）：',
    ...(byStatus.have?.length ? [] : ['  · 没有任何来源已接入本地全文']),
    ...(byStatus.online?.length ? [`  · ${byStatus.online.length} 条仅网上可查，未逐条核验`] : []),
    ...(byStatus.todo?.length ? [`  · ${byStatus.todo.length} 条待配置（教材、指南多为纸质或需订阅）`] : []),
    ...(byStatus.blocked?.length ? [`  · ${byStatus.blocked.length} 条曾访问被拒`] : []),
    '',
    '检索时必须据实标注，不得用记忆填补。',
  ].join('\n')

  return jsonResult({
    counts: Object.fromEntries(Object.entries(byStatus).map(([k, v]) => [k, v.length])),
    total: src.length,
  }, { text })
}

function handleEmergencyCheck(args) {
  const text = String(args.text || '').trim()
  if (!text) return errorResult('缺少 text（症状描述）', { missingFields: ['text'] })
  const t = triage(text, { profileRisk: args.profileRisk || [] })

  const textOut = [
    `急诊门禁：${t.level === 'normal' ? '未检出红旗，走双线辨证流程' : t.level === 'emergency' ? '🛑 急诊，跳过中医流程' : t.level === 'high_risk' ? '⚠️ 高风险，就医为主' : '就医指征，可并行研究'}`,
    t.emergency.length ? `\n急诊信号：${t.emergency.join('、')}` : '',
    t.highRisk.length ? `\n高风险：${t.highRisk.join('、')}` : '',
    t.referral.length ? `\n就医指征：${t.referral.join('、')}` : '',
    `\n\n${t.guidance}`,
  ].filter(Boolean).join('\n')

  return jsonResult(t, { text: textOut, warnings: t.level === 'normal' ? [] : [t.level] })
}

function handleDiagnose(args) {
  const text = String(args.text || '').trim()
  if (!text) return errorResult('缺少 text（症状描述）', { missingFields: ['text'] })
  const d = diagnose(text, { dimension: args.dimension || null })
  const extra = diagnoseExtra(text)
  const syn = synthesize({ coldHeat: d.dimensions?.['寒热']?.lead || null, coldHeatConfidence: d.confidence, extra, text })

  const textOut = [
    `辨证引擎：${d.conclusion}`,
    `规则表 ${d.ruleCount} 条，命中 ${d.hitCount} 条`,
    '',
    ...Object.entries(d.dimensions).map(([dim, x]) =>
      `【${dim}】\n` + x.entries.map(e =>
        `  ${e.value} ${e.score} 分${x.lead === e.value ? ' ← 领先' : ''}\n` +
        e.hits.map(h => `    · [${h.rule}] ${h.name}（权重${h.weight}）出处：${h.evidence}`).join('\n')).join('\n')),
    d.hits.some(h => h.status === 'negated')
      ? `\n被否定的规则：\n` + d.hits.filter(h => h.status === 'negated')
        .map(h => `  · [${h.rule}] ${h.name} 因出现 ${h.negatedBy.join('、')} 而不生效`).join('\n')
      : '',
    `\n置信度 ${d.confidence}${d.confidence === 'low' || d.confidence === 'none' ? ' — 证据不足，须补问诊，不得直接下结论' : ''}`,
    '',
    '—— 表里虚实（候选）——',
    ...Object.entries(extra.bagang.dimensions).map(([dim, list]) =>
      `【${dim}】` + list.map(e => `${e.name}（${e.evidence}）`).join('；')),
    extra.bagang.note,
    '',
    '—— 脏腑候选（非定论）——',
    ...extra.zangfu.candidates.map(c =>
      `【${c.zangfu}】${c.name}（权重${c.weight}）\n  定义：${c.definition}\n  主症：${c.mainSymptoms?.join('、')}\n  鉴别：${c.keyDifferentiator}\n  易混：${c.confusedWith?.join('、')}\n  退出：${c.exitCondition}\n  出处：${c.evidence}`),
    extra.zangfu.note,
    '',
    '—— 八纲正交合成 ——',
    `合成判定：${syn.verdict}`,
    ...syn.combined.map(c => `【${c.pattern}】${c.note}（依据：${c.basis}）`),
    ...syn.conflicts.map(c => `⚠️ 冲突：${c}`),
    syn.boundary,
  ].filter(Boolean).join('\n')

  return jsonResult({ ...d, extra, synthesis: syn }, {
    text: textOut,
    warnings: [...(d.confidence === 'none' ? ['无规则命中'] : []), ...syn.conflicts],
  })
}

function handleLiteratureSearch(args) {
  const r = searchLiterature(args.keyword, { book: args.book || null, limit: args.limit || 10, mode: args.mode || 'passage' })
  if (r.mode === 'CLOUD_FALLBACK') {
    // 无本地库：云端降级（非错误，宿主 AI 按 instructions 用知识/联网回答并留痕）
    return jsonResult(r, { text: r.instructions, warnings: ['本地库未安装，走云端降级，内容须标未核验'] })
  }
  if (!r.ready) {
    return errorResult(r.error || '本地索引未构建', { code: 'INDEX_NOT_BUILT' })
  }
  if (r.error) return errorResult(r.error, { code: 'EMPTY_QUERY' })

  const lines = [
    `本地文献检索「${args.keyword}」：${r.count} 条（库内共 ${r.total} 条）`,
    ...r.hits.map(h =>
      `\n[${h.id}] ${h.locator}（${h.tier === 'T1' ? 'T1 校勘本' : 'T2 扩展语料（未精校，仅供线索，不可作定论引文）'}，命中 ${h.score} 次）\n${h.text.slice(0, 600)}${h.text.length > 600 ? '…' : ''}`),
    r.count === 0 ? '\n没有命中。换个关键词，或先确认 build_index 已跑。' : '',
  ]
  if (r.chapterBlock) {
    const cb = r.chapterBlock
    if (cb.error) {
      lines.push(`\n【整章返回失败】${cb.error}`)
    } else {
      lines.push(`\n===== 整章原文：${cb.book}·${cb.chapter}（${cb.tier}，共 ${cb.count} 条）=====`)
      lines.push(`注：${cb.note}`)
      for (const p of cb.passages) lines.push(`\n[${p.id}] ${p.text}`)
    }
  }

  return jsonResult(r, { text: lines.join('\n') })
}

function handleLiteratureGet(args) {  const r = getLiterature({ id: args.id ?? null, book: args.book || null, chapter: args.chapter || null })
  if (r.mode === 'CLOUD_FALLBACK') {
    return jsonResult(r, { text: r.instructions, warnings: ['本地库未安装，走云端降级，内容须标未核验'] })
  }
  if (!r.ready) return errorResult(r.error || '本地索引未构建', { code: 'INDEX_NOT_BUILT' })
  if (r.error) return errorResult(r.error, { code: 'BAD_LOCATOR' })
  if (!r.count) return errorResult('未命中：id 不存在或 book/chapter 组合无条目', { code: 'NOT_FOUND', hint: '先用 qihuang_literature_search 拿准确的 id 或 chapter 名' })

  const lines = [`按定位取原文：${r.count} 条`]
  for (const p of r.passages) {
    lines.push(`\n[${p.id}] ${p.locator}（${p.tier} / ${p.edition}）\n${p.text}`)
  }
  lines.push('\n挂证据：qihuang_evidence_add 的 locator 字段填上面的「书名·篇名」，quote 摘原文，verified=true。')
  return jsonResult(r, { text: lines.join('\n') })
}

function handleAcupointReason(args) {
  const r = reasonAcupoint(args.symptomText, { xuShi: args.xuShi || '不明' })
  if (r.error) return errorResult(r.error, { code: 'EMPTY_INPUT' })
  if (!r.matched) return jsonResult(r, { text: r.note, warnings: ['归经规则未覆盖'] })

  const lines = [`针灸辨证推演（虚实：${r.xuShi}）`]
  for (const res of r.results) {
    if (res.error) { lines.push(`【${res.region}】${res.error}`); continue }
    lines.push(`\n【${res.region}】归经：${res.meridian}${res.meridianPair ? `（表里：${res.meridianPair}）` : ''}`)
    lines.push(`  依据：${res.basis}`)
    const s = res.strategy
    lines.push(`  法则：${s.principle}`)
    lines.push(`  主穴：${s.primary.point} — ${s.primary.role}${s.primary.basis ? `（${s.primary.basis}）` : ''}`)
    if (s.primary.location) lines.push(`    定位：${s.primary.location}`)
    if (s.secondary) {
      lines.push(`  配穴：${s.secondary.point} — ${s.secondary.role}${s.secondary.basis ? `（${s.secondary.basis}）` : ''}`)
      if (s.secondary.location) lines.push(`    定位：${s.secondary.location}`)
    }
    lines.push(`  手法（${s.method}）：${s.technique}`)
  }
  lines.push(`\n⚠️ ${r.safetyNote}`)
  return jsonResult(r, { text: lines.join('\n'), warnings: ['须安全审查'] })
}

function handleSpecialPoints(args) {
  const sp = JSON.parse(readFileSync(join(__dirname, 'data', 'special_points.json'), 'utf8'))
  const type = args.type || 'all'
  const target = (args.target || '').trim()
  const out = {}
  const lines = []

  const want = (key) => type === 'all' || type === key

  if (want('yuan_luo')) {
    const rows = sp.yuan_luo.meridians.filter(m => !target || m.meridian.includes(target) || m.pair_meridian.includes(target))
    if (rows.length) {
      out.yuan_luo = rows
      lines.push('【原络配穴】' + sp.yuan_luo.note)
      for (const m of rows) lines.push(`  ${m.meridian}：原穴 ${m.yuan} + 络穴 ${m.luo}；表里 ${m.pair_meridian}（原 ${m.pair_yuan} / 络 ${m.pair_luo}）`)
    }
  }
  if (want('shu_mu')) {
    const rows = sp.shu_mu.zangfu.filter(z => !target || z.zangfu.includes(target))
    if (rows.length) {
      out.shu_mu = rows
      lines.push('【俞募配穴】' + sp.shu_mu.note)
      for (const z of rows) lines.push(`  ${z.zangfu}：背俞 ${z.shu} + 腹募 ${z.mu}`)
    }
  }
  if (want('bamai')) {
    const rows = sp.bamai.pairs.filter(p => !target || p.points.some(pt => pt.includes(target)) || p.indication.includes(target))
    if (rows.length) {
      out.bamai = rows
      lines.push('【八脉交会】' + sp.bamai.note)
      for (const p of rows) lines.push(`  ${p.points.join(' + ')}（${p.vessels.join('、')}）→ ${p.indication}`)
    }
  }
  if (want('xiahe')) {
    const rows = sp.xiahe.points.filter(p => !target || p.fu.includes(target) || p.point.includes(target))
    if (rows.length) {
      out.xiahe = rows
      lines.push('【下合穴】' + sp.xiahe.note)
      for (const p of rows) lines.push(`  ${p.fu} → ${p.point}`)
    }
  }
  if (want('bahui')) {
    const rows = sp.bahui.points.filter(p => !target || p.type.includes(target) || p.point.includes(target))
    if (rows.length) {
      out.bahui = rows
      lines.push('【八会穴】' + sp.bahui.note)
      for (const p of rows) lines.push(`  ${p.type} → ${p.point}`)
    }
  }
  if (want('xi')) {
    const rows = sp.xi.points.filter(p => !target || p.meridian.includes(target) || p.point.includes(target))
    if (rows.length) {
      out.xi = rows
      lines.push('【郄穴】' + sp.xi.note)
      for (const p of rows) lines.push(`  ${p.meridian} → ${p.point}`)
    }
  }

  if (!Object.keys(out).length) {
    return errorResult('无匹配：检查 target 名称（经脉全名或脏腑名）', { code: 'NOT_FOUND' })
  }
  // 各类配穴的出处/防混淆 note 随结构化输出返回（text 通道已有，双通道一致；原数组结构不变）
  const notes = {}
  for (const k of ['yuan_luo', 'shu_mu', 'bamai', 'xiahe', 'bahui', 'xi']) {
    if (out[k] && sp[k]?.note) notes[k] = sp[k].note
  }
  if (Object.keys(notes).length) out.notes = notes
  lines.push('\n⚠️ 配穴组合为文献理论推演，非针刺操作指令；方案须经 safety_audit 审查。')
  return jsonResult(out, { text: lines.join('\n') })
}

function handleReconcile(args) {
  const text = String(args.text || '').trim()
  if (!text) return errorResult('缺少 text（症状描述）', { missingFields: ['text'] })
  const r = reconcile(text, { round: args.round || 1 })
  const extra = diagnoseExtra(text)
  const syn = synthesize({ coldHeat: r.conclusion, coldHeatConfidence: r.confidence, extra, text })

  const textOut = [
    `三审会诊（第 ${r.round} 轮）：${r.status === 'RESOLVED' ? `结论偏${r.conclusion}（${r.confidence}）` : r.status === 'NEED_FOLLOW_UP' ? '分歧，须补问诊' : '两轮分歧，保守降级'}`,
    `票型：寒 ${r.votes.寒} / 热 ${r.votes.热} / 错杂 ${r.votes.错杂} / 不足 ${r.votes.不足} / 无结论 ${r.votes.无结论}`,
    '',
    ...r.lines.map(l =>
      `【${l.who}】${l.lead ? `偏${l.lead}（置信 ${l.confidence}）` : '无结论'}\n` +
      (l.scores.length ? `  得分：${l.scores.map(s => `${s.value} ${s.score}`).join(' / ')}\n` : '') +
      (l.hits.length ? l.hits.map(h => `  命中 [${h.rule}] ${h.name}${h.note ? `（${h.note}）` : ''} 权重${h.weight}\n    出处：${h.evidence}`).join('\n') + '\n' : '') +
      (l.negated.length ? l.negated.map(n => `  否定 [${n.rule}] ${n.name}：因出现 ${n.by.join('、')}`).join('\n') + '\n' : '')),
    r.questions.length ? `\n鉴别追问：\n${r.questions.map((q, i) => `  ${i + 1}. ${q}`).join('\n')}` : '',
    r.downgrade ? `\n⚠️ ${r.downgrade}` : '',
    '',
    '—— 八纲正交合成（独立评估，不进三审投票池）——',
    `表里：${syn.biaoLi.value}（表 ${syn.biaoLi.scores.表} / 里 ${syn.biaoLi.scores.里} / 半表半里 ${syn.biaoLi.scores.半表半里}）`,
    `虚实：${syn.xuShi.value}（虚 ${syn.xuShi.scores.虚} / 实 ${syn.xuShi.scores.实}）`,
    `合成判定：${syn.verdict}`,
    ...syn.combined.map(c => `【${c.pattern}】${c.note}`),
    ...syn.conflicts.map(c => `⚠️ 冲突：${c}`),
    ...extra.zangfu.candidates.map(c => `【脏腑候选·${c.zangfu}】${c.name}：${c.keyDifferentiator}`),
  ].filter(Boolean).join('\n')

  return jsonResult({ ...r, extra, synthesis: syn }, {
    text: textOut,
    warnings: [
      ...(r.status === 'RESOLVED' ? (r.confidence === 'low' ? ['低置信度，结论仅供参考'] : []) : [r.status]),
      ...syn.conflicts,
    ],
  })
}

function handleIntake(args) {
  const answers = args.answers && typeof args.answers === 'object' ? args.answers : {}
  const freeText = String(args.freeText || '').trim()

  // 症状文本 = 结构化答案文本 + 自由描述
  const structuredText = buildSymptomText(answers)
  const symptomText = [structuredText, freeText].filter(Boolean).join('，')
  if (!symptomText) {
    return errorResult('answers 和 freeText 都为空，没有可用的症状信息', { code: 'NO_INPUT' })
  }

  // 急诊门禁（档案危险史一并传入）
  const profile = getProfile()
  const t = triage(symptomText, { profileRisk: profile?.risks || [] })

  let caseId = args.caseId
  if (!caseId) caseId = nextCaseId()
  const dir = caseDir(caseId)
  const { caseObj: c, created } = ensureCase(caseId)
  c.intake = { answers, freeText, symptomText, at: new Date().toISOString() }
  c.complaintRaw = c.complaintRaw || symptomText
  if (t.level === 'emergency') { c.redFlagsDetected = [...new Set([...(c.redFlagsDetected || []), ...t.emergency])]; c.stage = 'BLOCKED_RED_FLAG' }
  else if (t.level === 'high_risk') { c.highRiskDetected = [...new Set([...(c.highRiskDetected || []), ...t.highRisk])]; c.stage = 'BLOCKED_HIGH_RISK' }
  writeJSON(join(dir, 'case.json'), c)

  const missing = missingGroups(answers)
  // H1 同源防护：旧红旗未豁免时，即使本次问诊正常，也不得放行到辨证流程
  const priorFlags = c.redFlagsDetected || []
  const next = t.level === 'emergency' ? 'STOP_AND_REFER（跳过中医流程）'
    : priorFlags.length ? 'STOP_AND_REFER（存在未豁免急诊红旗，须 qihuang_redflag_dismiss 留痕或新建病例）'
    : t.level === 'high_risk' ? '就医为主，中医只给调理项'
    : missing.length ? '补问诊缺项后再调 qihuang_diagnose'
    : '调 qihuang_diagnose 做辨证'

  const text = [
    `问诊已记录：${caseId}${created ? '（新建）' : ''}`,
    `症状包：${symptomText}`,
    t.level !== 'normal' ? `\n门禁：${t.level}${t.emergency.length ? ` — ${t.emergency.join('、')}` : ''}${t.highRisk.length ? ` — ${t.highRisk.join('、')}` : ''}` : '\n门禁：通过',
    missing.length ? `\n缺项：${missing.map(m => `${m.label}（${m.ask}）`).join('；')}` : '',
    `\n下一步：${next}`,
  ].filter(Boolean).join('\n')

  return jsonResult(
    { caseId, created, symptomText, triage: t, missing, next, intake: c.intake },
    { text, warnings: t.level !== 'normal' ? [t.level] : missing.length ? ['存在问诊缺项'] : [] },
  )
}

function handleDailyLog(args) {
  if (args.summary) {
    const s = dailySummary({ days: args.days || 7 })
    const text = [
      `近 ${s.days} 天记录 ${s.records} 条`,
      s.topTags.length ? `高频标签：${s.topTags.map(t => `${t.tag}×${t.n}`).join('、')}` : '（标签不足）',
      ...s.recent.map(r => `  ${r.date}  ${r.text}`),
    ].join('\n')
    return jsonResult(s, { text })
  }

  const text = String(args.text || '').trim()
  if (!text) return errorResult('缺少 text（当天情况的描述）', { missingFields: ['text'] })
  const r = recordDailyLog(text)
  return jsonResult(
    r,
    { text: `✓ 已记录 ${r.date}：${r.text}\n标签：${r.tags.length ? r.tags.join('、') : '（未识别）'}` },
  )
}

function handleProfile(args) {
  const hasPatch = ['age', 'gender', 'risks', 'conditions', 'notes'].some(k => args[k] !== undefined)
  if (!hasPatch) {
    const p = getProfile()
    if (!p) return jsonResult({ profile: null }, { text: '还没有档案。用 qihuang_profile 传入 age/risks 等字段建立。' })
    return jsonResult({ profile: p }, { text: `档案：\n${Object.entries(p).filter(([k]) => !['createdAt', 'updatedAt'].includes(k)).map(([k, v]) => `  ${k}：${JSON.stringify(v)}`).join('\n')}` })
  }
  const patch = {}
  for (const k of ['age', 'gender', 'risks', 'conditions', 'notes']) if (args[k] !== undefined) patch[k] = args[k]
  const p = saveProfile(patch)
  return jsonResult(
    { profile: p },
    { text: `✓ 档案已更新：\n${Object.entries(patch).map(([k, v]) => `  ${k}：${JSON.stringify(v)}`).join('\n')}`, warnings: (p.risks || []).length ? ['档案含危险既往史，将进入急诊门禁'] : [] },
  )
}

// ---------------------------------------------------------------- 路由
const HANDLERS = {
  qihuang_consult_prompt: handleConsultPrompt,
  qihuang_case_list: handleCaseList,
  qihuang_case_show: handleCaseShow,
  qihuang_evidence_add: handleEvidenceAdd,
  qihuang_quota_check: handleQuotaCheck,
  qihuang_verify_citations: handleVerify,
  qihuang_citation_audit: handleCitationAudit,
  qihuang_safety_audit: handleSafety,
  qihuang_redflag_dismiss: handleRedFlagDismiss,
  qihuang_source_search: handleSourceSearch,
  qihuang_source_status: handleSourceStatus,
  qihuang_emergency_check: handleEmergencyCheck,
  qihuang_diagnose: handleDiagnose,
  qihuang_intake: handleIntake,
  qihuang_daily_log: handleDailyLog,
  qihuang_profile: handleProfile,
  qihuang_reconcile: handleReconcile,
  qihuang_literature_search: handleLiteratureSearch,
  qihuang_literature_get: handleLiteratureGet,
  qihuang_acupoint_reason: handleAcupointReason,
  qihuang_special_points: handleSpecialPoints,
}

function callTool(name, args) {
  const fn = HANDLERS[name]
  if (!fn) return errorResult(`未知工具 ${name}`, { code: 'UNKNOWN_TOOL' })
  try {
    return fn(args || {})
  } catch (err) {
    return errorResult(`工具执行失败：${err.message}`, { code: 'INTERNAL_ERROR' })
  }
}

// ---------------------------------------------------------------- JSON-RPC
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function handleMessage(msg) {
  // 防御非法但合法的 JSON：null / 数字 / 字符串 / 数组都没有 id 与 method，
  // 直接解构会抛 TypeError 并让整个进程退出。按 JSON-RPC 规范回一条错误即可。
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
    send({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: `Invalid Request: expected an object, got ${msg === null ? 'null' : Array.isArray(msg) ? 'array' : typeof msg}` },
    })
    return
  }

  const { id, method, params } = msg
  const isNotification = id === undefined || id === null

  if (typeof method !== 'string' || !method) {
    if (!isNotification) {
      send({ jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid Request: missing method' } })
    }
    return
  }

  const reply = (result) => { if (!isNotification) send({ jsonrpc: '2.0', id, result }) }
  const fail = (code, message) => {
    if (!isNotification) send({ jsonrpc: '2.0', id, error: { code, message } })
  }

  switch (method) {
    case 'initialize':
      reply({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions:
          '岐黄·医学双典研究系统：中医典籍与现代医学教材双线研究。' +
          '用户描述症状时优先调用 qihuang_consult_prompt；给出针灸方案前必须调用 qihuang_safety_audit；' +
          '发布报告前必须调用 qihuang_verify_citations。',
      })
      return
    case 'notifications/initialized':
    case 'initialized':
      return
    case 'ping':
      reply({})
      return
    case 'tools/list':
      reply({ tools: TOOLS })
      return
    case 'tools/call': {
      const { name, arguments: a } = params || {}
      reply(callTool(name, a))
      return
    }
    case 'resources/list':
      reply({ resources: [] })
      return
    case 'prompts/list':
      reply({ prompts: [] })
      return
    default:
      fail(-32601, `Method not found: ${method}`)
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const t = line.trim()
  if (!t) return
  let msg
  try { msg = JSON.parse(t) } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  handleMessage(msg)
})
rl.on('close', () => process.exit(0))
