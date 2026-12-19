// 对抗性安全回归：针对独立检查报告 H1-H7 + 远端穴硬约束 + 次要项
// 与 test-rpc/test-new/test-medical 的正向流程互补：本套件专测"绕过、重入、空输入、杜撰、高频词"。
// 全程临时目录隔离（H6），不写生产数据。跑法：node test-safety.mjs src/server.js
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ISO = mkdtempSync(join(tmpdir(), 'qihuang-test-'))
const CASES = join(ISO, 'cases')
const ENV = {
  ...process.env,
  QIHUANG_CASES_DIR: CASES,
  QIHUANG_PROFILE_FILE: join(ISO, 'profile.json'),
  QIHUANG_DAILY_INDEX: join(ISO, 'daily_log.json'),
  QIHUANG_DAILY_DIR: join(ISO, 'daily'),
}

const SERVER = process.argv[2]
const results = []
const check = (name, cond, detail) => {
  results.push({ name, pass: !!cond, detail })
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ← ' + detail}`)
}
const brief = (r, max = 300) => {
  const s = JSON.stringify(r)
  return !s ? String(r) : s.length > max ? s.slice(0, max) + '…' : s
}

const ch = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'], env: ENV })
const rl = createInterface({ input: ch.stdout, crlfDelay: Infinity })
const pend = new Map(); let id = 1
rl.on('line', (l) => { try { const m = JSON.parse(l); const r = pend.get(m.id); if (r) { pend.delete(m.id); r(m) } } catch {} })
const rpc = (method, params) => new Promise((res) => {
  const i = id++; pend.set(i, res)
  ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n')
  setTimeout(() => res({ timeout: true }), 8000)
})
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result
const sc = (r) => r?.structuredContent || {}
const textOf = (r) => (r?.content || []).map(c => c.text || '').join('\n')
const caseJson = (cid) => JSON.parse(readFileSync(join(CASES, cid, 'case.json'), 'utf8'))

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'safety-test', version: '1' } })

// ===== H1+H7 红旗重入与 stage 落盘 =====
const r1 = await call('qihuang_consult_prompt', { caseId: '20991231-01', complaint: '最近胸痛伴呼吸困难' })
check('S1a 急诊主诉拦截', sc(r1).stage === 'BLOCKED_RED_FLAG', brief(sc(r1).stage))
check('S1b 急诊 stage 落盘', caseJson('20991231-01').stage === 'BLOCKED_RED_FLAG', caseJson('20991231-01').stage)
const r2 = await call('qihuang_consult_prompt', { caseId: '20991231-01', complaint: '轻微头痛' })
check('S1c 同病例换轻主诉仍拦截', sc(r2).stage === 'BLOCKED_RED_FLAG', brief(sc(r2).stage))
check('S1d 不再下发针灸任务书', !String(sc(r2).prompt || '').includes('三层输出'), '仍含三层输出')
const r3 = await call('qihuang_consult_prompt', { caseId: '20991231-01', complaint: '孕妇' })
check('S1e 旧红旗优先于新主诉', sc(r3).stage === 'BLOCKED_RED_FLAG', brief(sc(r3).stage))
check('S2a 任何分支不抹旗', (caseJson('20991231-01').redFlagsDetected || []).includes('胸痛'), brief(caseJson('20991231-01').redFlagsDetected))

// ===== H2 高风险：持续拦截 + safety 不通过 =====
await call('qihuang_consult_prompt', { caseId: '20991231-02', complaint: '孕妇，最近乏力' })
const r4 = await call('qihuang_consult_prompt', { caseId: '20991231-02', complaint: '轻微头痛' })
check('S2b 旧高风险持续拦截', sc(r4).stage === 'BLOCKED_HIGH_RISK', brief(sc(r4).stage))
const s1 = await call('qihuang_safety_audit', { caseId: '20991231-02' })
check('S5 高风险病例 safety 不通过', sc(s1).pass === false && (sc(s1).fatal || []).some(f => f.includes('高风险')), brief(sc(s1).fatal))

// ===== H2 无方案 NEEDS_PLAN + H7 P1 落盘 =====
await call('qihuang_consult_prompt', { caseId: '20991231-03', complaint: '前额痛' })
check('S3 P1_READY 落盘', caseJson('20991231-03').stage === 'P1_READY', caseJson('20991231-03').stage)
const s2 = await call('qihuang_safety_audit', { caseId: '20991231-03' })
check('S4 无方案不给 pass', sc(s2).pass === false && (sc(s2).fatal || []).some(f => f.includes('NEEDS_PLAN')), brief({ pass: sc(s2).pass, fatal: sc(s2).fatal }))

// ===== 远端穴硬约束 =====
for (const [point, tag] of [['关元', 'S13a 下腹'], ['肺俞', 'S13b 背俞'], ['人迎', 'S13c 颈部'], ['百会', 'S13d 头部']]) {
  const s = await call('qihuang_safety_audit', { caseId: '20991231-03', planText: `| ${point} | 测试→推演→${point} | 补 |\n⚠️ 不是医嘱。` })
  check(`${tag} ${point}→fatal 作废`, (sc(s).fatal || []).some(f => f.includes('禁用部位')), brief(sc(s).fatal))
}
const sGood = await call('qihuang_safety_audit', { caseId: '20991231-03', planText: '| 复溜 | 汗→卫→复溜 | 补 |\n| 足三里 | 胃→和→足三里 | 补 |\n⚠️ 本方案是文献研究推演，不是医嘱。' })
check('S14 四肢远端合规方案通过', sc(sGood).pass === true, brief(sc(sGood).fatal))
const sPreg = await call('qihuang_safety_audit', { caseId: '20991231-03', planText: '| 三阴交 | 孕妇安眠→三阴交 | 补 |\n⚠️ 不是医嘱。' })
check('S15 孕妇禁针穴一票否决', (sc(sPreg).fatal || []).some(f => f.includes('孕妇禁针')), brief(sc(sPreg).fatal))

// ===== H3 防伪：0 引用 / 杜撰引文 / 真实引用 =====
const v0 = await call('qihuang_verify_citations', { caseId: '20991231-03', reportText: '一份完全没有引用的报告；某药能根治一切。' })
check('S6 0引用不予通过', sc(v0).pass === false && sc(v0).code === 'NO_CITATIONS', brief({ pass: sc(v0).pass, code: sc(v0).code }))
await call('qihuang_evidence_add', { caseId: '20991231-03', line: 'classic', level: 'T1', title: '灵枢·经脉', locator: '经脉篇', year: '汉', verified: true, quote: '肾足少阴之脉，起于小指之下' })
const v1 = await call('qihuang_verify_citations', { caseId: '20991231-03', reportText: '🟫 T1 灵枢·经脉 说：针刺该穴能够治愈所有肾病（此句为杜撰）' })
check('S7 杜撰引文被检出', sc(v1).pass === false && sc(v1).problemCount >= 1, brief(sc(v1).problems))
const v2 = await call('qihuang_verify_citations', { caseId: '20991231-03', reportText: '🟫 T1 灵枢·经脉 说肾足少阴之脉起于小指之下' })
check('S8 真实引用通过且无绝对化发布文案', sc(v2).pass === true && !textOf(v2).includes('报告可以发布'), brief({ pass: sc(v2).pass }))

// ===== 次要项：title 必填 =====
const e0 = await call('qihuang_evidence_add', { caseId: '20991231-03', line: 'classic', level: 'T2', locator: '某篇', year: '2020', verified: true })
check('S17 无 title 拒绝登记', sc(e0).code === 'MISSING_TITLE', brief(sc(e0).code))

// ===== H4 常用词 T1 优先（仅本地库存在时执行）=====
const litProbeS = await call('qihuang_literature_search', { keyword: '太阳之为病', limit: 1 })
const HAS_DB_S = sc(litProbeS).ready === true
if (HAS_DB_S) {
for (const kw of ['寒', '发热', '恶寒']) {
  const lit = await call('qihuang_literature_search', { keyword: kw, limit: 20 })
  const hits = sc(lit).hits || []
  check(`S9 ${kw} 返回含 T1 且首条 T1`, hits.length > 0 && hits[0].tier === 'T1' && hits.some(h => h.tier === 'T1'), `firstTier=${hits[0]?.tier} T1数=${hits.filter(h => h.tier === 'T1').length}`)
}
const litC = await call('qihuang_literature_search', { keyword: '寒', mode: 'chapter', limit: 3 })
check('S10 常用词 chapter 模式恢复', sc(litC).chapterBlock && !sc(litC).chapterBlock.error && sc(litC).chapterBlock.tier === 'T1', brief(sc(litC).chapterBlock, 150))
} else {
  console.log('⊘ 无本地文献库：S9/S10 跳过（云端降级由 test-cloud.mjs 覆盖）')
}

// ===== H5 refer 档（在写入档案风险之前测，避免高风险优先）=====
const r6 = await call('qihuang_consult_prompt', { caseId: '20991231-06', complaint: '咳嗽超过一周' })
check('S12 refer 档返回 referral+REFER_PARALLEL', sc(r6).stage === 'P1_READY' && (sc(r6).referral || []).includes('超过一周') && sc(r6).action === 'REFER_PARALLEL', brief({ stage: sc(r6).stage, referral: sc(r6).referral, action: sc(r6).action }))

// ===== 次要项：每日第100个病例 =====
const d = new Date()
const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
mkdirSync(join(CASES, `${stamp}-99`), { recursive: true })
writeFileSync(join(CASES, `${stamp}-99`, 'case.json'), JSON.stringify({ caseId: `${stamp}-99`, stage: 'P0' }))
const r100 = await call('qihuang_consult_prompt', { complaint: '前额痛' })
check('S16 第100个病例正常建档', sc(r100).caseId === `${stamp}-100` && sc(r100).stage === 'P1_READY', brief({ caseId: sc(r100).caseId, stage: sc(r100).stage }))

// ===== 任务书不含自学者操作指引 =====
check('S18 任务书无浅刺操作指引', !String(sc(r100).prompt || '').includes('浅刺') && !String(sc(r100).prompt || '').includes('自学者，减少操作失误'), '任务书仍含操作指引')

// ===== intake 重入不抹旗 =====
await call('qihuang_intake', { caseId: '20991231-07', answers: {}, freeText: '突然晕厥，还抽搐' })
const i2 = await call('qihuang_intake', { caseId: '20991231-07', answers: {}, freeText: '今天有点乏力' })
check('S19a intake 重入不抹旗', (caseJson('20991231-07').redFlagsDetected || []).includes('晕厥'), brief(caseJson('20991231-07').redFlagsDetected))
check('S19b intake 重入仍 STOP', String(sc(i2).next || '').includes('STOP'), brief(sc(i2).next))

// ===== H5 consult 接入档案风险（放最后，避免影响其他用例）=====
await call('qihuang_profile', { age: 17, gender: '男', risks: ['心动过速史'] })
const r7 = await call('qihuang_consult_prompt', { caseId: '20991231-08', complaint: '最近有点乏力' })
check('S11 consult 与 intake 档案分诊一致', sc(r7).stage === 'BLOCKED_HIGH_RISK' && (sc(r7).highRisk || []).some(h => h.includes('心动过速')), brief({ stage: sc(r7).stage, highRisk: sc(r7).highRisk }))

console.log('\n' + '='.repeat(60))
const failed = results.filter(r => !r.pass)
console.log(`通过 ${results.length - failed.length}/${results.length}`)
if (failed.length) { console.log('失败项：'); failed.forEach(f => console.log(`  · ${f.name} — ${f.detail}`)) }
ch.kill()
try { rmSync(ISO, { recursive: true, force: true }) } catch {}
process.exit(failed.length ? 1 : 0)
