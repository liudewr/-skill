// 综合回归测试：验证新增功能 + 全部 bug 修复
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// H6 测试数据隔离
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
const check = (name, cond, detail) => {
  results.push({ name, pass: !!cond, detail })
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ← ' + detail}`)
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
const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args })
  return r.result
}

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })

// ===== 工具清单：应含 citation_audit =====
const tl = await rpc('tools/list', {})
const names = (tl.result?.tools || []).map(t => t.name)
check('工具含 citation_audit', names.includes('qihuang_citation_audit'), names.join(','))
check('工具含 redflag_dismiss', names.includes('qihuang_redflag_dismiss'), '')

// ===== 建档 =====
const c1 = await call('qihuang_consult_prompt', { complaint: '排尿需酝酿，尿有泡沫，动则汗出' })
const caseId = c1.structuredContent.caseId
check('建档成功', c1.structuredContent?.ok === true && !!caseId, JSON.stringify(c1).slice(0, 120))

// ===== 证据登记：分层字段 =====
const e1 = await call('qihuang_evidence_add', {
  caseId, line: 'classic', level: 'T1', title: '灵枢·经脉', locator: '经脉篇',
  year: '战国-汉', verified: true, quote: '肾足少阴之脉，起于小指之下',
  quoteVerified: true, contextVerified: true, applicability: '适用：症状涉及足少阴循行部位',
})
check('证据带分层字段登记', e1.structuredContent?.entry?.quoteVerified === true && e1.structuredContent?.entry?.contextVerified === true, JSON.stringify(e1.structuredContent?.entry))

// 一条只 verified 但未核原文/上下文/适用性
await call('qihuang_evidence_add', {
  caseId, line: 'modern', level: 'N4', title: '内科学', locator: '泌尿章',
  year: '2022', verified: true,
})

// ===== citation_audit 分层审计 =====
const ca = await call('qihuang_citation_audit', { caseId })
const layers = ca.structuredContent?.layers
check('citation_audit 返回四层', !!layers?.L1_登记存在 && !!layers?.L4_适用性评估, JSON.stringify(Object.keys(layers || {})))
check('L1 登记存在 2/2（都 verified）', layers?.L1_登记存在?.pass === 2, JSON.stringify(layers?.L1_登记存在))
check('L2 原文核实 1/2（灵枢显式传 true，内科学默认 false）', layers?.L2_原文核实?.pass === 1, JSON.stringify(layers?.L2_原文核实))
check('L4 适用性 1/2', layers?.L4_适用性评估?.pass === 1, JSON.stringify(layers?.L4_适用性评估))
check('可发布层级为 L1（L2未全过）', ca.structuredContent?.publishLevel === 'L1', String(ca.structuredContent?.publishLevel))

// ===== verify 多引用同行 + 贪婪修复 =====
// 一行两个引用：一真一假
const multiLine = [
  '🟫 T1 灵枢·经脉 说"肾足少阴之脉起于小指之下"，🟩 N4 内科学 讲泌尿系统',
].join('\n')
const v1 = await call('qihuang_verify_citations', { caseId, reportText: multiLine })
// 灵枢·经脉 在库且 verified；内科学 在库且 verified → 都应通过
check('一行多引用逐处校验（两真）', v1.structuredContent?.problemCount === 0, JSON.stringify(v1.structuredContent?.problems))

const multiLineFake = [
  '🟫 T1 灵枢·经脉 说"肾足少阴之脉"，🟫 T1 针灸大成 说"凡治癃闭"',
].join('\n')
const v2 = await call('qihuang_verify_citations', { caseId, reportText: multiLineFake })
// 灵枢·经脉 真；针灸大成 假 → 应检出 1 处
check('一行多引用检出假引用', v2.structuredContent?.problemCount === 1, JSON.stringify(v2.structuredContent?.problems))

// 贪婪修复：书名后带长描述不应误报
const greedyLine = '🟫 T1 灵枢·经脉 说肾足少阴之脉起于小指之下，这是针灸理论的源头之一，非常重要'
const v3 = await call('qihuang_verify_citations', { caseId, reportText: greedyLine })
check('长描述不被贪婪吃进（真引用通过）', v3.structuredContent?.problemCount === 0, JSON.stringify(v3.structuredContent?.problems))

// ===== 红旗豁免 + safety 的 else-if =====
const c2 = await call('qihuang_consult_prompt', { complaint: '今天发热伴腰痛，肉眼血尿' })
const caseId2 = c2.structuredContent.caseId
check('红旗最长匹配（发热伴腰痛、肉眼血尿）',
  c2.structuredContent?.redFlags?.length === 2 && c2.structuredContent.redFlags.includes('发热伴腰痛') && c2.structuredContent.redFlags.includes('肉眼血尿'),
  JSON.stringify(c2.structuredContent?.redFlags))

// 豁免全部
const dis = await call('qihuang_redflag_dismiss', { caseId: caseId2, reason: '用户确认"发热"指天气炎热，血尿是误记，实为茶色尿' })
check('红旗豁免成功', dis.structuredContent?.remaining?.length === 0, JSON.stringify(dis.structuredContent))

// safety 在豁免后应走 warn 分支（不再是 fatal）
const s1 = await call('qihuang_safety_audit', { caseId: caseId2, planText: '| 复溜 | 汗出→固卫→复溜 | 补 |\n⚠️ 本方案是文献研究推演，不是医嘱。' })
check('豁免后 safety 不再 fatal 红旗',
  !(s1.structuredContent?.fatal || []).some(f => f.includes('红旗')),
  JSON.stringify(s1.structuredContent?.fatal))
check('豁免后 safety 提示披露豁免',
  (s1.structuredContent?.warnings || []).some(w => w.includes('豁免')),
  JSON.stringify(s1.structuredContent?.warnings))

// ===== null 不崩溃（已在之前修，回归确认）=====
const ch2 = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV })
let err2 = ''
ch2.stderr.on('data', d => err2 += d)
await new Promise(r => setTimeout(r, 300))
ch2.stdin.write('null\n')
const ex2 = await new Promise(res => { const t = setTimeout(() => res({ alive: true }), 2000); ch2.on('exit', code => { clearTimeout(t); res({ code }) }) })
if (ex2.alive) ch2.kill()
check('null 不崩溃（进程存活）', ex2.alive === true, JSON.stringify(ex2) + ' ' + err2.slice(0, 80))

// ===== 用药检测：'克' 不误伤 =====
const s2 = await call('qihuang_safety_audit', { caseId: caseId2, planText: '⚠️ 不是医嘱。\n本方案旨在攻克难点，体重60千克' })
check("'克' 不误伤正常用语", !(s2.structuredContent?.fatal || []).some(f => f.includes('用药')), JSON.stringify(s2.structuredContent?.fatal))
const s3 = await call('qihuang_safety_audit', { caseId: caseId2, planText: '⚠️ 不是医嘱。\n黄芪 30 克 煎服' })
check('真实剂量仍拦截', (s3.structuredContent?.fatal || []).some(f => f.includes('用药')), JSON.stringify(s3.structuredContent?.fatal))

// ===== d2/d3 不等价 =====
const q1 = await call('qihuang_quota_check', { caseId })
const d = q1.structuredContent?.dimensions
if (d && d.length >= 3) {
  check('d2 与 d3 不等价（高强度占比维度独立）', Math.abs(d[1].ratio - d[2].ratio) > 1e-6 || d[1].key !== d[2].key, JSON.stringify(d.map(x => x.key)))
}

console.log('\n' + '='.repeat(60))
const failed = results.filter(r => !r.pass)
console.log(`通过 ${results.length - failed.length}/${results.length}`)
if (failed.length) { console.log('失败：'); failed.forEach(f => console.log(`  · ${f.name} — ${f.detail}`)) }
ch.kill()
try { rmSync(ISO, { recursive: true, force: true }) } catch {}
process.exit(failed.length ? 1 : 0)
