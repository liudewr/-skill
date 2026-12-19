// 真实 JSON-RPC 测试：按 MCP 协议逐条发消息，验证服务器行为
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// H6 测试数据隔离：病例/档案/日常记录全部写临时目录，不碰生产数据
const ISO = mkdtempSync(join(tmpdir(), 'qihuang-test-'))
const ENV = {
  ...process.env,
  QIHUANG_CASES_DIR: join(ISO, 'cases'),
  QIHUANG_PROFILE_FILE: join(ISO, 'profile.json'),
  QIHUANG_DAILY_INDEX: join(ISO, 'daily_log.json'),
  QIHUANG_DAILY_DIR: join(ISO, 'daily'),
}

const SERVER = process.argv[2]
const child = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'], env: ENV })
const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })

let pending = new Map()
let nextId = 1

rl.on('line', (line) => {
  const t = line.trim()
  if (!t) return
  let msg
  try { msg = JSON.parse(t) } catch { return }
  const res = pending.get(msg.id)
  if (res) { pending.delete(msg.id); res(msg) }
})

function rpc(method, params) {
  const id = nextId++
  return new Promise((resolve) => {
    pending.set(id, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    setTimeout(() => resolve({ timeout: true }), 8000)
  })
}

function brief(r, max = 900) {
  const s = JSON.stringify(r)
  return s.length > max ? s.slice(0, max) + '…' : s
}

const results = []
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail })
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ← ' + detail}`)
}

// 1. initialize
const init = await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'test', version: '1' },
})
check('initialize 返回协议版本', init.result?.protocolVersion === '2025-06-18', brief(init))
check('initialize 声明 tools 能力', !!init.result?.capabilities?.tools, brief(init))

// 2. tools/list
const tl = await rpc('tools/list', {})
const tools = tl.result?.tools || []
check('tools/list 返回 21 个工具', tools.length === 21, `实际 ${tools.length}`)
check('含红旗豁免工具', tools.some(t => t.name === 'qihuang_redflag_dismiss'), '')
check('含引用分层审计工具', tools.some(t => t.name === 'qihuang_citation_audit'), '')
check('含首选工具 consult_prompt', tools.some(t => t.name === 'qihuang_consult_prompt'), '')
check('含防伪工具 verify_citations', tools.some(t => t.name === 'qihuang_verify_citations'), '')

// 3. source_status
const ss = await rpc('tools/call', { name: 'qihuang_source_status', arguments: {} })
check('source_status 可用', ss.result?.structuredContent?.total > 0, brief(ss))
console.log('   total =', ss.result?.structuredContent?.total)

// 4. source_search 关键词
const se = await rpc('tools/call', {
  name: 'qihuang_source_search',
  arguments: { keyword: '针灸', forAcupuncture: true },
})
check('source_search 能按关键词筛', se.result?.structuredContent?.count > 0, brief(se))
console.log('   命中 =', se.result?.structuredContent?.count)

// 5. consult_prompt —— 无红旗
const c1 = await rpc('tools/call', {
  name: 'qihuang_consult_prompt',
  arguments: { complaint: '排尿需酝酿，尿有泡沫，右后背劳累后疼痛，动则汗出' },
})
const c1s = c1.result?.structuredContent
check('consult_prompt 建档成功', c1s?.ok === true && !!c1s?.caseId, brief(c1))
check('consult_prompt 返回任务书', typeof c1s?.prompt === 'string' && c1s.prompt.length > 500, '任务书过短')
check('consult_prompt 阶段为 P1', c1s?.stage === 'P1_READY', String(c1s?.stage))
console.log('   caseId =', c1s?.caseId)

// 6. consult_prompt —— 有红旗，应拦截
const c2 = await rpc('tools/call', {
  name: 'qihuang_consult_prompt',
  arguments: { complaint: '最近尿里有血，还发烧腰痛' },
})
const c2s = c2.result?.structuredContent
check('红旗被拦截', c2s?.stage === 'BLOCKED_RED_FLAG', String(c2s?.stage))
check('红旗拦截不返回针灸任务', !c2s?.prompt?.includes('三层输出'), '仍给了针灸要求')

// 7. evidence_add —— 正常
const caseId = c1s?.caseId
const e1 = await rpc('tools/call', {
  name: 'qihuang_evidence_add',
  arguments: {
    caseId, line: 'classic', level: 'T1',
    title: '灵枢·经脉', locator: '经脉篇', year: '战国-汉',
    verified: true, quote: '肾足少阴之脉，起于小指之下',
  },
})
check('evidence_add 正常登记', e1.result?.structuredContent?.ok === true, brief(e1))

// 8. 交叉污染拦截
const e2 = await rpc('tools/call', {
  name: 'qihuang_evidence_add',
  arguments: {
    caseId, line: 'modern', level: 'T1',
    title: '灵枢·经脉', locator: '经脉篇', year: '战国-汉', verified: true,
  },
})
check('交叉污染被拒绝', e2.result?.structuredContent?.code === 'CROSS_CONTAMINATION',
  JSON.stringify(e2.result?.structuredContent))

// 9. 缺 locator 拦截
const e3 = await rpc('tools/call', {
  name: 'qihuang_evidence_add',
  arguments: {
    caseId, line: 'classic', level: 'T4',
    title: '针灸学', locator: '  ', year: '2021', verified: true,
  },
})
check('缺 locator 被拒绝', e3.result?.structuredContent?.code === 'MISSING_LOCATOR',
  JSON.stringify(e3.result?.structuredContent))

// 10. 再登记几条现代线
for (const [level, title, locator, year] of [
  ['N4', '内科学', '泌尿系统章', '2022'],
  ['N4', '诊断学', '症状学章', '2020'],
  ['N1', '泌尿指南', '排尿异常节', '2023'],
]) {
  await rpc('tools/call', {
    name: 'qihuang_evidence_add',
    arguments: { caseId, line: 'modern', level, title, locator, year, verified: true },
  })
}

// 11. quota_check
const q = await rpc('tools/call', {
  name: 'qihuang_quota_check',
  arguments: { caseId },
})
check('quota_check 返回四维度', Array.isArray(q.result?.structuredContent?.dimensions)
  && q.result.structuredContent.dimensions.length === 4, brief(q))
console.log('   average =', q.result?.structuredContent?.average)

// 12. verify —— 编造引用
const fakeReport = [
  '正常：🟫 T1 灵枢·经脉 说肾足少阴之脉起于小指之下',
  '编造：🟫 T1 针灸大成 说凡治癃闭必先取关元',
  '编造2：🟩 N1 2024年某指南 说泡沫尿首选检查',
  '无标记：🟫 某古籍说过这个',
].join('\n')
const v = await rpc('tools/call', {
  name: 'qihuang_verify_citations',
  arguments: { caseId, reportText: fakeReport },
})
const vs = v.result?.structuredContent
check('verify 检出编造引用', vs?.problemCount === 3, `检出 ${vs?.problemCount} 处，应为 3`)
check('verify 判定不通过', vs?.pass === false, String(vs?.pass))

// 13. verify —— 全部真实
const realReport = [
  '🟫 T1 灵枢·经脉 说肾足少阴之脉起于小指之下',
  '🟩 N4 内科学 讲泌尿系统章',
].join('\n')
const v2 = await rpc('tools/call', {
  name: 'qihuang_verify_citations',
  arguments: { caseId, reportText: realReport },
})
check('verify 真实引用通过', v2.result?.structuredContent?.pass === true,
  JSON.stringify(v2.result?.structuredContent?.problems))

// 14. safety —— 致命
const badPlan = '| 关元 | 下腹坠胀→取关元 |\n服用黄芪 30 克'
const s1 = await rpc('tools/call', {
  name: 'qihuang_safety_audit',
  arguments: { caseId, planText: badPlan },
})
check('safety 拦截用药', s1.result?.structuredContent?.fatal?.some(f => f.includes('用药')), brief(s1))
check('safety 拦截缺声明', s1.result?.structuredContent?.fatal?.some(f => f.includes('免责')), brief(s1))
check('safety 警告下腹穴', s1.result?.structuredContent?.warnings?.some(w => w.includes('下腹')), brief(s1))

// 15. safety —— 合规
const goodPlan = '| 复溜 | 动则汗出→卫外不固→止汗要穴→复溜 | 补 |\n⚠️ 本方案是文献研究推演，不是医嘱。'
const s2 = await rpc('tools/call', {
  name: 'qihuang_safety_audit',
  arguments: { caseId, planText: goodPlan },
})
check('safety 合规方案通过', s2.result?.structuredContent?.pass === true, brief(s2))

// 16. case_list / case_show
const cl = await rpc('tools/call', { name: 'qihuang_case_list', arguments: {} })
check('case_list 能列出', cl.result?.structuredContent?.count >= 1, brief(cl))
const cs = await rpc('tools/call', { name: 'qihuang_case_show', arguments: { caseId } })
check('case_show 能读证据', cs.result?.structuredContent?.evidence?.classic?.length >= 1, brief(cs))

// 16.5 急诊门禁
const em1 = await rpc('tools/call', {
  name: 'qihuang_emergency_check',
  arguments: { text: '突然胸痛，呼吸困难' },
})
check('急诊命中胸痛呼吸困难', em1.result?.structuredContent?.level === 'emergency'
  && em1.result?.structuredContent?.action === 'STOP_AND_REFER', brief(em1))

const em2 = await rpc('tools/call', {
  name: 'qihuang_emergency_check',
  arguments: { text: '感冒一周多了，总是咳嗽，影响睡眠' },
})
check('就医指征档', em2.result?.structuredContent?.level === 'refer', JSON.stringify(em2.result?.structuredContent))

const em3 = await rpc('tools/call', {
  name: 'qihuang_emergency_check',
  arguments: { text: '最近有点乏力，食欲一般' },
})
check('无红旗放行', em3.result?.structuredContent?.level === 'normal', JSON.stringify(em3.result?.structuredContent))

const em4 = await rpc('tools/call', {
  name: 'qihuang_emergency_check',
  arguments: { text: '今天有点头晕', profileRisk: ['心动过速史'] },
})
check('档案危险史进高风险', em4.result?.structuredContent?.level === 'high_risk'
  && em4.result?.structuredContent?.highRisk?.some(h => h.includes('档案')), brief(em4))

// 17. 辨证引擎（寒热试点）
const dg1 = await rpc('tools/call', {
  name: 'qihuang_diagnose',
  arguments: { text: '最近怕冷，手脚冰凉，喝热水才舒服，大便稀溏' },
})
check('寒证判寒', dg1.result?.structuredContent?.dimensions?.寒热?.lead === '寒', brief(dg1))

const dg2 = await rpc('tools/call', {
  name: 'qihuang_diagnose',
  arguments: { text: '最近发热，口渴爱喝凉的，小便黄，大便干结，烦躁' },
})
check('热证判热', dg2.result?.structuredContent?.dimensions?.寒热?.lead === '热', brief(dg2))

const dg3 = await rpc('tools/call', {
  name: 'qihuang_diagnose',
  arguments: { text: '又怕冷又发热' },
})
check('寒热并见不武断', dg3.result?.structuredContent?.dimensions?.寒热?.confidence === 'none',
  JSON.stringify(dg3.result?.structuredContent?.dimensions?.寒热))

const dg4 = await rpc('tools/call', {
  name: 'qihuang_diagnose',
  arguments: { text: '盗汗，手足心热，午后潮热' },
})
check('虚热带note', dg4.result?.structuredContent?.hits?.some(h => h.rule === 'C20' && h.status === 'hit'),
  brief(dg4))

// 18. 问诊 + 日常记录 + 档案
const in1 = await rpc('tools/call', {
  name: 'qihuang_intake',
  arguments: {
    answers: { coldheat: ['恶寒'], tongue: ['苔白'], stool: ['便溏'], diet: ['口不渴'] },
    freeText: '最近一周没精神',
  },
})
check('intake 生成症状包', in1.result?.structuredContent?.symptomText?.includes('恶寒'), brief(in1))
check('intake 报缺项', Array.isArray(in1.result?.structuredContent?.missing) && in1.result?.structuredContent?.missing.length > 0, JSON.stringify(in1.result?.structuredContent?.missing?.map(m => m.key)))

const in2 = await rpc('tools/call', {
  name: 'qihuang_intake',
  arguments: { answers: { headbody: ['胸闷'] }, freeText: '今天突然胸痛，呼吸困难' },
})
check('intake 急诊拦截', in2.result?.structuredContent?.triage?.level === 'emergency'
  && in2.result?.structuredContent?.next?.includes('STOP'), brief(in2))

const pr = await rpc('tools/call', {
  name: 'qihuang_profile',
  arguments: { age: 17, gender: '男', risks: ['心动过速史'] },
})
check('profile 建档', pr.result?.structuredContent?.profile?.risks?.includes('心动过速史'), brief(pr))

const in3 = await rpc('tools/call', {
  name: 'qihuang_intake',
  arguments: { answers: { coldheat: ['发热'], diet: ['口渴喜冷'] }, freeText: '有点头晕' },
})
check('intake 档案风险进高风险', in3.result?.structuredContent?.triage?.level === 'high_risk'
  && in3.result?.structuredContent?.triage?.highRisk?.some(h => h.includes('档案')), brief(in3))

const dl1 = await rpc('tools/call', {
  name: 'qihuang_daily_log',
  arguments: { text: '昨晚熬夜到两点，早上有点头晕' },
})
check('daily_log 记录', dl1.result?.structuredContent?.tags?.includes('睡眠'), brief(dl1))

const dl2 = await rpc('tools/call', {
  name: 'qihuang_daily_log',
  arguments: { summary: true },
})
check('daily_log 摘要', typeof dl2.result?.structuredContent?.records === 'number', brief(dl2))

// 19. 三审会诊
const rc1 = await rpc('tools/call', {
  name: 'qihuang_reconcile',
  arguments: { text: '怕冷，手脚冰凉，大便稀溏，小便清长，舌淡苔白' },
})
check('三审一致判寒', rc1.result?.structuredContent?.conclusion === '寒'
  && rc1.result?.structuredContent?.status === 'RESOLVED', brief(rc1))

const rc2 = await rpc('tools/call', {
  name: 'qihuang_reconcile',
  arguments: { text: '发热，口渴喜冷饮，小便黄，大便干结，烦躁' },
})
check('三审一致判热', rc2.result?.structuredContent?.conclusion === '热', brief(rc2))

const rc3 = await rpc('tools/call', {
  name: 'qihuang_reconcile',
  arguments: { text: '忽冷忽热，有时怕冷有时发热' },
})
check('寒热错杂出追问清单', rc3.result?.structuredContent?.needsFollowUp === true
  && Array.isArray(rc3.result?.structuredContent?.questions)
  && rc3.result?.structuredContent?.questions.length > 0, brief(rc3))

const rc4 = await rpc('tools/call', {
  name: 'qihuang_reconcile',
  arguments: { text: '忽冷忽热，有时怕冷有时发热', round: 2 },
})
check('两轮分歧保守降级', rc4.result?.structuredContent?.status === 'EXHAUSTED_DOWNGRADE'
  && rc4.result?.structuredContent?.downgrade?.includes('禁'), brief(rc4))

const rc5 = await rpc('tools/call', {
  name: 'qihuang_reconcile',
  arguments: { text: '盗汗，手足心热，午后潮热' },
})
check('三线依据链完整返回', rc5.result?.structuredContent?.lines?.length === 3
  && rc5.result?.structuredContent?.lines?.some(l => l.hits?.length > 0)
  && rc5.result?.structuredContent?.lines?.find(l => l.hits?.length)?.hits?.[0]?.evidence,
  brief(rc5))

// 20. 本地文献检索（索引存在时验证，未建索引则跳过断言内容）
const lit = await rpc('tools/call', {
  name: 'qihuang_literature_search',
  arguments: { keyword: '恶寒' },
})
if (lit.result?.structuredContent?.ready) {
  check('文献检索命中', lit.result?.structuredContent?.count > 0
    && lit.result?.structuredContent?.hits?.[0]?.locator, brief(lit))
  check('文献检索限书', (await rpc('tools/call', {
    name: 'qihuang_literature_search',
    arguments: { keyword: '恶寒', book: '伤寒论', limit: 3 },
  })).result?.structuredContent?.hits?.every(h => h.book.includes('伤寒论')), '')
  const lit2 = await rpc('tools/call', {
    name: 'qihuang_literature_search',
    arguments: { keyword: '太阳之为病', limit: 5 },
  })
  check('T1 校勘本优先命中', lit2.result?.structuredContent?.hits?.[0]?.tier === 'T1'
    && lit2.result?.structuredContent?.hits?.[0]?.text?.includes('太阳之为病'), brief(lit2))

  // chapter 模式：首条命中为伤寒论条1，应返回整篇"辨太阳病脉证并治上"30条
  const lit3 = await rpc('tools/call', {
    name: 'qihuang_literature_search',
    arguments: { keyword: '太阳之为病', mode: 'chapter', limit: 3 },
  })
  const cb = lit3.result?.structuredContent?.chapterBlock
  check('chapter 模式返回整章', cb?.chapter === '辨太阳病脉证并治上'
    && cb?.tier === 'T1' && cb?.count === 30 && cb?.passages?.length === 30,
    cb ? `${cb.chapter} ${cb.count}条` : brief(lit3))
  check('chapter 模式整章含桂枝汤', cb?.passages?.some(p => p.text.includes('桂枝汤主之')), '')

  // 按定位取原文：id 精确取 + book/chapter 取整章 + 错误参数拒绝
  const gid = lit2.result?.structuredContent?.hits?.[0]?.id
  const g1 = await rpc('tools/call', { name: 'qihuang_literature_get', arguments: { id: gid } })
  check('按 id 取原文', g1.result?.structuredContent?.passages?.[0]?.text?.includes('太阳之为病'), brief(g1))
  const g2 = await rpc('tools/call', {
    name: 'qihuang_literature_get',
    arguments: { book: '伤寒论', chapter: '辨太阳病脉证并治上' },
  })
  check('按 book+chapter 取整章', g2.result?.structuredContent?.count === 30, brief(g2))
  const g3 = await rpc('tools/call', { name: 'qihuang_literature_get', arguments: {} })
  check('get 空参数被拒', g3.result?.isError === true, brief(g3))

  // 针灸辨证推演：前额痛+实 → 阳明胃经泻子穴厉兑；肝虚（头痛·巅顶+虚）→ 补曲泉
  const ar1 = await rpc('tools/call', {
    name: 'qihuang_acupoint_reason', arguments: { symptomText: '前额痛', xuShi: '实' },
  })
  const ar1r = ar1.result?.structuredContent?.results?.[0]
  check('前额痛归阳明+实泻子', ar1r?.meridian === '足阳明胃经'
    && ar1r?.strategy?.primary?.point === '厉兑' && ar1r?.strategy?.method === '泻', brief(ar1))
  const ar2 = await rpc('tools/call', {
    name: 'qihuang_acupoint_reason', arguments: { symptomText: '巅顶痛', xuShi: '虚' },
  })
  const ar2r = ar2.result?.structuredContent?.results?.[0]
  check('巅顶痛归厥阴+虚补母', ar2r?.meridian === '足厥阴肝经'
    && ar2r?.strategy?.primary?.point === '曲泉' && ar2r?.strategy?.method === '补', brief(ar2))
  const ar3 = await rpc('tools/call', {
    name: 'qihuang_acupoint_reason', arguments: { symptomText: '无名怪病xyz' },
  })
  check('未覆盖部位如实返回', ar3.result?.structuredContent?.matched === false, brief(ar3))

  // 特定穴查询：胃经原络、肝俞募、八脉交会心胸组
  const sp1 = await rpc('tools/call', {
    name: 'qihuang_special_points', arguments: { type: 'yuan_luo', target: '足阳明胃经' },
  })
  check('胃经原络配穴', JSON.stringify(sp1.result?.structuredContent).includes('冲阳')
    && JSON.stringify(sp1.result?.structuredContent).includes('丰隆'), brief(sp1))
  const sp2 = await rpc('tools/call', {
    name: 'qihuang_special_points', arguments: { type: 'shu_mu', target: '肝' },
  })
  check('肝俞募配穴', JSON.stringify(sp2.result?.structuredContent).includes('肝俞')
    && JSON.stringify(sp2.result?.structuredContent).includes('期门'), brief(sp2))
  const sp3 = await rpc('tools/call', {
    name: 'qihuang_special_points', arguments: { type: 'bamai' },
  })
  check('八脉交会四组', sp3.result?.structuredContent?.bamai?.length === 4, brief(sp3))

  // 辨证附加维度：虚寒+脾阳虚候选 + 虚热鉴别
  const ex1 = await rpc('tools/call', {
    name: 'qihuang_diagnose', arguments: { text: '畏寒肢冷，便溏，纳差，喜温喜按' },
  })
  const ex1z = ex1.result?.structuredContent?.extra
  check('表里虚实+脏腑候选', ex1z?.bagang?.dimensions?.虚?.length > 0
    && ex1z?.zangfu?.candidates?.some(c => c.name === '脾阳虚'), brief(ex1).slice(0, 100))
  const ex2 = await rpc('tools/call', {
    name: 'qihuang_diagnose', arguments: { text: '潮热盗汗，五心烦热' },
  })
  check('虚热候选标注', ex2.result?.structuredContent?.extra?.zangfu?.candidates?.some(c => c.name === '肾阴虚'), '')

  // 正交合成：虚寒（畏寒+喜按+便溏+乏力）应合成虚寒倾向；虚热（潮热盗汗五心烦热）合成虚热
  const sy1 = await rpc('tools/call', {
    name: 'qihuang_reconcile',
    arguments: { text: '畏寒肢冷，喜温喜按，便溏，小便清长，乏力，舌淡苔白' },
  })
  const sy1s = sy1.result?.structuredContent?.synthesis
  check('虚寒合成', sy1s?.combined?.some(c => c.pattern === '虚寒'), JSON.stringify(sy1s?.verdict || ''))
  const sy2 = await rpc('tools/call', {
    name: 'qihuang_reconcile',
    arguments: { text: '潮热盗汗，五心烦热，舌红少苔，乏力' },
  })
  const sy2s = sy2.result?.structuredContent?.synthesis
  check('虚热合成或标注不确定', sy2s?.combined?.some(c => c.pattern === '虚热倾向')
    || sy2s?.verdict?.includes('不足'), JSON.stringify(sy2s?.verdict || ''))
  const sy3 = await rpc('tools/call', {
    name: 'qihuang_reconcile',
    arguments: { text: '畏寒肢冷，喜温喜按，乏力，但大便干结，高热烦躁，拒按' },
  })
  check('虚实冲突禁止定论', sy3.result?.structuredContent?.synthesis?.conflicts?.length > 0
    || sy3.result?.structuredContent?.synthesis?.verdict?.includes('不足'), brief(sy3).slice(0, 80))
} else {
  check('无库时检索走云端降级 CLOUD_FALLBACK', lit.result?.structuredContent?.mode === 'CLOUD_FALLBACK', brief(lit))
}

// 21. 审查修复回归：词表对齐 + 正常项排除 + 非法病例号
const fx1 = await rpc('tools/call', {
  name: 'qihuang_intake',
  arguments: { answers: { tongue: ['舌苔正常'], diet: ['正常'] } },
})
check('正常舌象不进症状包', !fx1.result?.structuredContent?.symptomText?.includes('淡红舌薄白苔'),
  JSON.stringify(fx1.result?.structuredContent?.symptomText))

const fx2 = await rpc('tools/call', {
  name: 'qihuang_intake',
  arguments: { answers: { thirst: ['多饮冷'], coldheat: ['发热'] } },
})
const fx2Text = fx2.result?.structuredContent?.symptomText || ''
check('多饮冷对齐进症状包', fx2Text.includes('口渴喜冷饮'), JSON.stringify(fx2Text))
const fx3 = await rpc('tools/call', {
  name: 'qihuang_reconcile',
  arguments: { text: fx2Text },
})
check('对齐后三审判热', fx3.result?.structuredContent?.conclusion === '热', brief(fx3))

const fx4 = await rpc('tools/call', {
  name: 'qihuang_consult_prompt',
  arguments: { complaint: '测试路径', caseId: '../evil' },
})
check('非法病例号被拒', fx4.result?.isError === true, brief(fx4))

const fx5 = await rpc('tools/call', {
  name: 'qihuang_consult_prompt',
  arguments: { complaint: '测试路径', caseId: `20990101-${String(Math.floor(Math.random() * 90) + 10)}` },
})
check('不存在病例号 created 正确', fx5.result?.structuredContent?.created === true, brief(fx5))

// 22. 未知工具
const un = await rpc('tools/call', { name: 'qihuang_nonexistent', arguments: {} })
check('未知工具报错', un.result?.isError === true, brief(un))

console.log('\n' + '='.repeat(56))
const failed = results.filter(r => !r.pass)
console.log(`通过 ${results.length - failed.length}/${results.length}`)
if (failed.length) {
  console.log('\n失败项：')
  for (const f of failed) console.log(`  · ${f.name} — ${f.detail}`)
}
child.kill()
try { rmSync(ISO, { recursive: true, force: true }) } catch {}
process.exit(failed.length ? 1 : 0)
