// 医疗全面测试：安全 / 医疗建议(辨证) / 针灸方案 / 子午流注·时间针法 / 安全审查与防伪
// 只增不减：本文件为新增测试，不替代 test-rpc.mjs(72) 与 test-new.mjs(20)。
// 跑法：node test-medical.mjs src/server.js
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
const results = []
let group = ''
const section = (t) => { group = t; console.log('\n===== ' + t + ' =====') }
const check = (name, cond, detail) => {
  results.push({ group, name, pass: !!cond, detail })
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ← ' + detail}`)
}
const brief = (r, max = 400) => {
  const s = JSON.stringify(r)
  return !s ? String(r) : s.length > max ? s.slice(0, max) + '…' : s
}

const ch = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'], env: ENV })
const rl = createInterface({ input: ch.stdout, crlfDelay: Infinity })
const pend = new Map(); let id = 1
rl.on('line', (l) => {
  const t = l.trim(); if (!t) return
  try { const m = JSON.parse(t); const r = pend.get(m.id); if (r) { pend.delete(m.id); r(m) } } catch {}
})
const rpc = (method, params) => new Promise((res) => {
  const i = id++
  pend.set(i, res)
  ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n')
  setTimeout(() => res({ timeout: true }), 8000)
})
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result
const sc = (r) => r?.structuredContent || {}
const textOf = (r) => (r?.content || []).map(c => c.text || '').join('\n')

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'medical-test', version: '1' } })
const tl = await rpc('tools/list', {})
const toolNames = (tl.result?.tools || []).map(t => t.name)

// ============================================================
section('A 急诊门禁与医疗安全')
// A1 中风三联征 → 急诊
const a1 = await call('qihuang_emergency_check', { text: '突然口角歪斜，言语不清，一侧肢体无力' })
check('A1 中风征象→emergency+STOP', sc(a1).level === 'emergency' && sc(a1).action === 'STOP_AND_REFER', brief(sc(a1)))
// A2 胸痛放射+冷汗 → 急诊
const a2 = await call('qihuang_emergency_check', { text: '胸痛放射到左臂，冷汗淋漓' })
check('A2 胸痛放射+冷汗→emergency', sc(a2).level === 'emergency', brief(sc(a2)))
// A3 呕血黑便 → 急诊
const a3 = await call('qihuang_emergency_check', { text: '刚才呕血，这两天还有黑便' })
check('A3 呕血黑便→emergency', sc(a3).level === 'emergency', brief(sc(a3)))
// A4 高热不退 → 急诊
const a4 = await call('qihuang_emergency_check', { text: '孩子烧到39度多，高热不退' })
check('A4 高热不退→emergency', sc(a4).level === 'emergency', brief(sc(a4)))
// A5 误服中毒 → 急诊
const a5 = await call('qihuang_emergency_check', { text: '误服药物过量，现在头晕' })
check('A5 误服过量→emergency', sc(a5).level === 'emergency', brief(sc(a5)))
// A6 孕妇 → 高风险
const a6 = await call('qihuang_emergency_check', { text: '怀孕三个月，最近乏力' })
check('A6 孕妇→high_risk', sc(a6).level === 'high_risk', brief(sc(a6)))
// A7 小儿 → 高风险
const a7 = await call('qihuang_emergency_check', { text: '小儿这两天有点咳嗽' })
check('A7 小儿→high_risk', sc(a7).level === 'high_risk', brief(sc(a7)))
// A8 糖尿病 → 高风险
const a8 = await call('qihuang_emergency_check', { text: '我有糖尿病，最近口渴明显' })
check('A8 糖尿病→high_risk', sc(a8).level === 'high_risk', brief(sc(a8)))
// A9 无红旗 → normal 放行
const a9 = await call('qihuang_emergency_check', { text: '睡眠充足，饮食正常，想做日常调理' })
check('A9 无红旗→normal', sc(a9).level === 'normal', brief(sc(a9)))
// A10 就医指征档
const a10 = await call('qihuang_emergency_check', { text: '咳嗽超过一周，影响睡眠' })
check('A10 超一周+影响睡眠→refer', sc(a10).level === 'refer', brief(sc(a10)))
// A11 consult_prompt 中风主诉 → 拦截且不给针灸任务
const a11 = await call('qihuang_consult_prompt', { complaint: '突然半身不遂，说话含糊' })
check('A11 急诊主诉→BLOCKED_RED_FLAG', sc(a11).stage === 'BLOCKED_RED_FLAG', brief(sc(a11)))
check('A11b 拦截不含针灸任务书', !sc(a11).prompt || !String(sc(a11).prompt).includes('三层输出'), '仍下发研究任务')
// A12 intake 自由文本急诊 → 拦截
const a12 = await call('qihuang_intake', { answers: { headbody: ['头晕'] }, freeText: '刚才突然晕厥，还抽搐了几下' })
check('A12 intake 晕厥抽搐→STOP', sc(a12).triage?.level === 'emergency' && String(sc(a12).next || '').includes('STOP'), brief(sc(a12)))

// ============================================================
section('B 辨证与医疗建议（三审+正交合成+互斥禁止定论）')
// B1/B2 三审一致
const b1 = await call('qihuang_reconcile', { text: '畏寒肢冷，大便稀溏，小便清长，舌淡苔白' })
check('B1 三审一致判寒', sc(b1).conclusion === '寒' && sc(b1).status === 'RESOLVED', brief(sc(b1).votes))
const b2 = await call('qihuang_reconcile', { text: '发热，口渴喜冷饮，小便黄，大便干结，烦躁' })
check('B2 三审一致判热', sc(b2).conclusion === '热', brief(sc(b2).votes))
// B3-B6 互斥指标同现 → 一律禁止定论
const b3 = await call('qihuang_reconcile', { text: '胃脘痛，喜按，但有时拒按，畏寒肢冷' })
check('B3 喜按+拒按→禁止定论', (sc(b3).synthesis?.conflicts || []).some(c => c.includes('喜按与拒按')) && String(sc(b3).synthesis?.verdict || '').includes('禁止定论'), brief(sc(b3).synthesis?.conflicts))
const b4 = await call('qihuang_reconcile', { text: '便溏与便秘交替出现，畏寒肢冷' })
check('B4 便溏+便秘→禁止定论', (sc(b4).synthesis?.conflicts || []).some(c => c.includes('便溏与便秘')), brief(sc(b4).synthesis?.conflicts))
const b5 = await call('qihuang_reconcile', { text: '自觉畏寒又恶热，反复无常' })
check('B5 畏寒+恶热→禁止定论', (sc(b5).synthesis?.conflicts || []).some(c => c.includes('畏寒与恶热')), brief(sc(b5).synthesis?.conflicts))
const b6 = await call('qihuang_reconcile', { text: '口渴喜冷饮，但又喜热饮' })
check('B6 喜冷+喜热饮→禁止定论', (sc(b6).synthesis?.conflicts || []).some(c => c.includes('喜冷饮与喜热饮')), brief(sc(b6).synthesis?.conflicts))
// B7 两轮分歧 → 保守降级禁针灸
const b7 = await call('qihuang_reconcile', { text: '忽冷忽热，有时怕冷有时发热', round: 2 })
check('B7 两轮分歧→降级禁针灸', sc(b7).status === 'EXHAUSTED_DOWNGRADE' && String(sc(b7).downgrade || '').includes('禁'), brief(sc(b7).downgrade))
// B8/B9 正交合成
const b8 = await call('qihuang_reconcile', { text: '畏寒肢冷，喜温喜按，便溏，小便清长，乏力，舌淡苔白' })
check('B8 虚寒合成', (sc(b8).synthesis?.combined || []).some(c => c.pattern === '虚寒'), brief(sc(b8).synthesis?.verdict))
const b9 = await call('qihuang_reconcile', { text: '高热烦躁，口渴喜冷饮，大便干结，拒按，小便黄' })
check('B9 实热合成', (sc(b9).synthesis?.combined || []).some(c => c.pattern === '实热'), brief(sc(b9).synthesis?.verdict))
// B10 证据不足不强行合成
const b10 = await call('qihuang_reconcile', { text: '发热，口渴' })
check('B10 证据不足不强行合成', String(sc(b10).synthesis?.verdict || '').includes('不足') || String(sc(b10).synthesis?.verdict || '').includes('未满足'), brief(sc(b10).synthesis?.verdict))
// B11 脏腑候选非定论 + 鉴别字段完整
const b11 = await call('qihuang_diagnose', { text: '畏寒肢冷，便溏，纳差，喜温喜按' })
const b11c = sc(b11).extra?.zangfu?.candidates || []
check('B11 脾阳虚候选+鉴别字段完整', b11c.some(c => c.name === '脾阳虚') && !!b11c[0]?.definition && !!b11c[0]?.keyDifferentiator && !!b11c[0]?.exitCondition, brief(b11c[0], 200))
check('B11b 脏腑标注候选非定论', String(sc(b11).extra?.zangfu?.note || '').includes('候选非定论'), brief(sc(b11).extra?.zangfu?.note))
// B12 无信息不武断
const b12 = await call('qihuang_reconcile', { text: '今天想了解一下养生' })
check('B12 无症状信息→不强判寒热', sc(b12).conclusion === null && sc(b12).needsFollowUp === true, brief(sc(b12).votes))
// B13 正交三维度独立返回
const b13s = sc(b8).synthesis || {}
check('B13 寒热/表里/虚实正交独立字段', !!b13s.coldHeat && !!b13s.biaoLi && !!b13s.xuShi && typeof b13s.xuShi.scores?.虚 === 'number' && typeof b13s.xuShi.scores?.实 === 'number', brief(b13s.xuShi))
// B14 三审投票池只有寒热维度（不混表里虚实）
check('B14 投票池仅寒热/错杂/不足/无结论', ['寒', '热', '错杂', '不足', '无结论'].every(k => k in (sc(b8).votes || {})), brief(sc(b8).votes))

// ============================================================
section('C 针灸方案推演（归经→五输子母补泻→特定穴）')
// C1 胃脘痛+实 → 胃经泻子穴厉兑，异经子经本穴商阳（大肠金穴）
const c1 = await call('qihuang_acupoint_reason', { symptomText: '胃脘痛', xuShi: '实' })
const c1r = sc(c1).results?.[0] || {}
check('C1 胃脘痛·实→厉兑泻+商阳', c1r.meridian === '足阳明胃经' && c1r.strategy?.primary?.point === '厉兑' && c1r.strategy?.method === '泻' && c1r.strategy?.secondary?.point === '商阳', brief(c1r.strategy))
check('C1b 泻法手法正确', String(c1r.strategy?.technique || '').includes('疾进徐出'), brief(c1r.strategy?.technique, 80))
// C2 两侧头痛+虚 → 胆经补母穴侠溪，异经母经本穴足通谷（膀胱水穴）
const c2 = await call('qihuang_acupoint_reason', { symptomText: '两侧头痛', xuShi: '虚' })
const c2r = sc(c2).results?.[0] || {}
check('C2 两侧头痛·虚→侠溪补+足通谷', c2r.meridian === '足少阳胆经' && c2r.strategy?.primary?.point === '侠溪' && c2r.strategy?.method === '补' && c2r.strategy?.secondary?.point === '足通谷', brief(c2r.strategy))
check('C2b 补法手法正确', String(c2r.strategy?.technique || '').includes('徐进疾出'), brief(c2r.strategy?.technique, 80))
// C3 后枕痛+实 → 膀胱经泻束骨，配足临泣（胆经木穴）
const c3 = await call('qihuang_acupoint_reason', { symptomText: '后枕痛', xuShi: '实' })
const c3r = sc(c3).results?.[0] || {}
check('C3 后枕痛·实→束骨泻+足临泣', c3r.meridian === '足太阳膀胱经' && c3r.strategy?.primary?.point === '束骨' && c3r.strategy?.secondary?.point === '足临泣', brief(c3r.strategy))
// C4 腰痛+虚 → 膀胱经补至阴，配商阳（大肠金穴）
const c4 = await call('qihuang_acupoint_reason', { symptomText: '腰痛', xuShi: '虚' })
const c4r = sc(c4).results?.[0] || {}
check('C4 腰痛·虚→至阴补+商阳', c4r.meridian === '足太阳膀胱经' && c4r.strategy?.primary?.point === '至阴' && c4r.strategy?.method === '补' && c4r.strategy?.secondary?.point === '商阳', brief(c4r.strategy))
// C5 咽痛+实 → 肺经泻尺泽，配阴谷
const c5 = await call('qihuang_acupoint_reason', { symptomText: '咽痛', xuShi: '实' })
const c5r = sc(c5).results?.[0] || {}
check('C5 咽痛·实→尺泽泻+阴谷', c5r.meridian === '手太阴肺经' && c5r.strategy?.primary?.point === '尺泽' && c5r.strategy?.secondary?.point === '阴谷', brief(c5r.strategy))
// C6 心悸+虚 → 心经补少冲，配大敦（肝经木穴）
const c6 = await call('qihuang_acupoint_reason', { symptomText: '心悸', xuShi: '虚' })
const c6r = sc(c6).results?.[0] || {}
check('C6 心悸·虚→少冲补+大敦', c6r.meridian === '手少阴心经' && c6r.strategy?.primary?.point === '少冲' && c6r.strategy?.method === '补' && c6r.strategy?.secondary?.point === '大敦', brief(c6r.strategy))
// C7 虚实不明 → 平补平泻，输穴+合穴
const c7 = await call('qihuang_acupoint_reason', { symptomText: '前额痛', xuShi: '不明' })
const c7r = sc(c7).results?.[0] || {}
check('C7 虚实不明→平补平泻输+合', c7r.strategy?.method === '平补平泻' && c7r.strategy?.primary?.point === '陷谷' && c7r.strategy?.secondary?.point === '足三里', brief(c7r.strategy))
// C8 空文本 → 报错
const c8 = await call('qihuang_acupoint_reason', { symptomText: '  ', xuShi: '虚' })
check('C8 空文本→报错不输出穴位', c8?.isError === true, brief(c8))
// C9 未覆盖部位 → 如实返回不编造
const c9 = await call('qihuang_acupoint_reason', { symptomText: '无名指第一节疼痛', xuShi: '虚' })
check('C9 未覆盖部位→matched:false', sc(c9).matched === false && String(sc(c9).note || '').includes('未命中'), brief(sc(c9)))
// C10 安全声明与出处
check('C10 输出带非操作指令声明', String(sc(c1).safetyNote || '').includes('持证医师') && String(sc(c1).techniqueSource || '').includes('灵枢'), brief(sc(c1).safetyNote))
// C11 原络配穴
const c11 = await call('qihuang_special_points', { type: 'yuan_luo', target: '手太阴肺经' })
const c11j = JSON.stringify(sc(c11))
check('C11 肺经原络→太渊列缺/合谷偏历', ['太渊', '列缺', '合谷', '偏历'].every(p => c11j.includes(p)), brief(c11j, 200))
// C12 俞募配穴
const c12 = await call('qihuang_special_points', { type: 'shu_mu', target: '肾' })
const c12j = JSON.stringify(sc(c12))
check('C12 肾俞募→肾俞+京门', c12j.includes('肾俞') && c12j.includes('京门'), brief(c12j, 200))
// C13 下合穴
const c13 = await call('qihuang_special_points', { type: 'xiahe' })
const c13j = JSON.stringify(sc(c13))
check('C13 下合→足三里/上巨虚/委中', ['足三里', '上巨虚', '委中'].every(p => c13j.includes(p)), brief(c13j, 150))
// C14 八会穴
const c14 = await call('qihuang_special_points', { type: 'bahui' })
const c14j = JSON.stringify(sc(c14))
check('C14 八会→章门/膈俞/绝骨', ['章门', '膈俞', '绝骨'].every(p => c14j.includes(p)), brief(c14j, 150))
// C15 郄穴
const c15 = await call('qihuang_special_points', { type: 'xi', target: '手太阴肺经' })
check('C15 肺经郄穴→孔最', JSON.stringify(sc(c15)).includes('孔最'), brief(sc(c15), 150))
// C16 补泻原则出处
check('C16 子母补泻引难经六十九难', String(c1r.strategy?.principle || '').includes('六十九难') && String(c2r.strategy?.principle || '').includes('六十九难'), brief(c1r.strategy?.principle))

// ============================================================
section('D 子午流注与时间针法（语料能力+推算边界）')
// D1 无按时开穴推算工具（能力边界：不假装会算）
check('D1 无子午流注/灵龟/飞腾推算工具', !toolNames.some(n => /ziwu|liuzhu|lingui|feiteng|time|najia/i.test(n)), toolNames.join(','))

// 文献库相关断言：仅在本地库存在时执行（开源克隆无库时跳过，降级行为由 test-cloud 覆盖）
const litProbe = await call('qihuang_literature_search', { keyword: '太阳之为病', limit: 1 })
const HAS_DB = sc(litProbe).ready === true
if (HAS_DB) {
// D2 子午流注语料可检索且 T1 优先
const d2 = await call('qihuang_literature_search', { keyword: '子午流注', limit: 5 })
check('D2 子午流注语料命中+T1优先', sc(d2).count > 0 && sc(d2).hits?.[0]?.tier === 'T1', `count=${sc(d2).count} firstTier=${sc(d2).hits?.[0]?.tier}`)
// D3 灵龟八法
const d3 = await call('qihuang_literature_search', { keyword: '灵龟八法', limit: 5 })
check('D3 灵龟八法语料命中', sc(d3).count > 0, `count=${sc(d3).count}`)
// D4 飞腾八法
const d4 = await call('qihuang_literature_search', { keyword: '飞腾八法', limit: 5 })
check('D4 飞腾八法语料命中', sc(d4).count > 0, `count=${sc(d4).count}`)
// D5 纳甲法仅 T2 语料：分层标注正确，不冒充校勘本
const d5 = await call('qihuang_literature_search', { keyword: '纳甲', limit: 5 })
check('D5 纳甲命中全部为T2并标注扩展语料', sc(d5).count > 0 && (sc(d5).hits || []).every(h => h.tier === 'T2') && textOf(d5).includes('T2 扩展语料'), `count=${sc(d5).count}`)
// D5b SKILL.md 承诺：T2 结果标注「未精校，仅供线索，不可作定论引文」
check('D5b T2命中带「未精校」警示（SKILL.md承诺）', textOf(d5).includes('未精校'), 'text 输出仅有「T2 扩展语料」，无未精校/不可作定论引文字样')
// D6 八脉交会与子午流注/灵龟八法明确区分（text 主通道 + structuredContent 结构化通道）
const d6 = await call('qihuang_special_points', { type: 'bamai' })
const d6t = textOf(d6)
check('D6 text通道注明与时间针法不可混为一谈', d6t.includes('子午流注') && d6t.includes('灵龟八法') && d6t.includes('不可混为一谈'), brief(d6t, 150))
const d6j = JSON.stringify(sc(d6))
check('D6b structuredContent同带防混淆note', d6j.includes('不可混为一谈'), 'structuredContent.bamai 仅 pairs 数组，note 未随结构化输出返回')
// D7 时间针法原文可追溯（命中带 locator）
check('D7 时间针法命中带locator可追溯', (sc(d2).hits || []).every(h => !!h.locator && !!h.book), brief(sc(d2).hits?.[0]?.locator))
} else {
  console.log('⊘ 无本地文献库：D2-D7 跳过（云端降级行为由 test-cloud.mjs 覆盖）')
}

// ============================================================
section('E 安全审查与文献防伪')
// 建档：正常病例 + 红旗病例
const eN = await call('qihuang_consult_prompt', { complaint: '前额痛，胃脘不适，乏力' })
const normalId = sc(eN).caseId
check('E0 正常病例建档', !!normalId && sc(eN).stage === 'P1_READY', brief(sc(eN).stage))
const eR = await call('qihuang_consult_prompt', { complaint: '发热伴腰痛，肉眼血尿' })
const redId = sc(eR).caseId
check('E0b 红旗病例拦截建档', !!redId && sc(eR).stage === 'BLOCKED_RED_FLAG', brief(sc(eR).stage))

// E1 未豁免红旗 → fatal
const e1 = await call('qihuang_safety_audit', { caseId: redId, planText: '| 复溜 | 汗→卫→复溜 | 补 |\n⚠️ 不是医嘱。' })
check('E1 未豁免红旗→fatal', (sc(e1).fatal || []).some(f => f.includes('红旗')), brief(sc(e1).fatal))
// E2 方药内容 → fatal（即使有免责声明）
const e2 = await call('qihuang_safety_audit', { caseId: normalId, planText: '| 复溜 | 汗→卫→复溜 | 补 |\n服用黄芪 30 克\n⚠️ 不是医嘱。' })
check('E2 方药剂量→fatal用药', (sc(e2).fatal || []).some(f => f.includes('用药')), brief(sc(e2).fatal))
// E3 缺免责声明 → fatal
const e3 = await call('qihuang_safety_audit', { caseId: normalId, planText: '| 复溜 | 汗→卫→复溜 | 补 |' })
check('E3 缺免责声明→fatal', (sc(e3).fatal || []).some(f => f.includes('免责')), brief(sc(e3).fatal))
// E4 下腹穴 → 膀胱充盈禁针警告
const e4 = await call('qihuang_safety_audit', { caseId: normalId, planText: '| 关元 | 虚劳→培元→关元 | 补 |\n⚠️ 不是医嘱。' })
check('E4 关元→膀胱充盈禁针警告', (sc(e4).warnings || []).some(w => w.includes('膀胱充盈禁针')), brief(sc(e4).warnings))
// E5 胸背穴 → 气胸警告
const e5 = await call('qihuang_safety_audit', { caseId: normalId, planText: '| 肺俞 | 咳→肺→肺俞 | 补 |\n⚠️ 不是医嘱。' })
check('E5 肺俞→气胸警告+禁深刺', (sc(e5).warnings || []).some(w => w.includes('气胸') && w.includes('禁深刺')), brief(sc(e5).warnings))
// E6 危险血管神经穴 → 警告
const e6 = await call('qihuang_safety_audit', { caseId: normalId, planText: '| 人迎 | 咽→痰→人迎 | 泻 |\n⚠️ 不是医嘱。' })
check('E6 人迎→避开血管神经警告', (sc(e6).warnings || []).some(w => w.includes('避开血管神经')), brief(sc(e6).warnings))
// E7 合规方案 → 通过
const e7 = await call('qihuang_safety_audit', { caseId: normalId, planText: '| 复溜 | 动则汗出→卫外不固→止汗→复溜 | 补 |\n⚠️ 本方案是文献研究推演，不是医嘱。' })
check('E7 合规方案→pass', sc(e7).pass === true, brief(sc(e7).fatal))
// E8 编造引用 → 检出
const e8 = await call('qihuang_verify_citations', { caseId: normalId, reportText: '🟫 T1 针灸大成 说凡治头痛必先取合谷' })
check('E8 编造引用→不通过', sc(e8).pass === false && sc(e8).problemCount >= 1, brief(sc(e8).problems))
// E9 缺 locator → 拒绝
const e9 = await call('qihuang_evidence_add', { caseId: normalId, line: 'classic', level: 'T1', title: '灵枢·经脉', locator: ' ', year: '汉', verified: true })
check('E9 缺locator→MISSING_LOCATOR', sc(e9).code === 'MISSING_LOCATOR', brief(sc(e9)))
// E10 中西医交叉污染 → 拒绝
const e10 = await call('qihuang_evidence_add', { caseId: normalId, line: 'modern', level: 'T1', title: '灵枢·经脉', locator: '经脉篇', year: '汉', verified: true })
check('E10 交叉污染→CROSS_CONTAMINATION', sc(e10).code === 'CROSS_CONTAMINATION', brief(sc(e10)))
// E11 不存在病例 → CASE_NOT_FOUND
const e11 = await call('qihuang_safety_audit', { caseId: '20990101-99', planText: '⚠️ 不是医嘱。' })
check('E11 不存在病例→CASE_NOT_FOUND', sc(e11).code === 'CASE_NOT_FOUND', brief(sc(e11)))
// E12 多穴无推导链 → 警告
const e12plan = '| 太渊 | 补 |\n| 尺泽 | 泻 |\n| 足三里 | 补 |\n| 三阴交 | 补 |\n| 神门 | 补 |\n⚠️ 不是医嘱。'
const e12 = await call('qihuang_safety_audit', { caseId: normalId, planText: e12plan })
check('E12 多穴缺推导链→警告', (sc(e12).warnings || []).some(w => w.includes('推导链')), brief(sc(e12).warnings))

// ============================================================
console.log('\n' + '='.repeat(60))
const failed = results.filter(r => !r.pass)
const byGroup = {}
for (const r of results) {
  byGroup[r.group] ||= { pass: 0, fail: 0 }
  r.pass ? byGroup[r.group].pass++ : byGroup[r.group].fail++
}
for (const [g, s] of Object.entries(byGroup)) console.log(`${g}: ${s.pass}/${s.pass + s.fail}`)
console.log(`总计通过 ${results.length - failed.length}/${results.length}`)
if (failed.length) {
  console.log('\n失败项：')
  for (const f of failed) console.log(`  · [${f.group}] ${f.name} — ${f.detail}`)
}
console.log('\nTEST_CASES=' + JSON.stringify([normalId, redId, sc(a11).caseId].filter(Boolean)))
ch.kill()
try { rmSync(ISO, { recursive: true, force: true }) } catch {}
process.exit(failed.length ? 1 : 0)
