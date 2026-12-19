// 技术实际效果测试：对照《难经》五行配属与教材刺法，测医学内容本身的正确性。
// 不测监管，只测"内容对不对、方案能不能用"。
// 跑法：node test-clinical.mjs src/server.js
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WUSHU = JSON.parse(readFileSync(join(__dirname, 'src', 'data', 'wushu_points.json'), 'utf8'))

const results = []
const check = (name, cond, detail) => {
  results.push({ name, pass: !!cond, detail })
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ← ' + detail}`)
}

const ch = spawn(process.execPath, [process.argv[2]], { stdio: ['pipe', 'pipe', 'inherit'] })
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
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'clinical', version: '1' } })

// ===== 1. 五输穴五行配属（静态，对照《难经·六十四难》）=====
const YIN = ['井', '荥', '输', '经', '合']
const YIN_EL = ['木', '火', '土', '金', '水']
const YANG_EL = ['金', '水', '木', '火', '土']
for (const m of WUSHU.meridians) {
  const want = m.yin ? YIN_EL : YANG_EL
  const bad = YIN.filter((slot, i) => m.points[slot]?.element !== want[i])
  check(`五行配属 ${m.name}`, bad.length === 0, bad.map(s => `${s}应为${want[YIN.indexOf(s)]}实为${m.points[s]?.element}`).join('；'))
}

// ===== 2. 补泻手法文本方向（静态，对照教材刺法灸法）=====
const t = WUSHU.technique
check('徐疾补泻方向', t.补.includes('徐进疾出') && t.泻.includes('疾进徐出'), '')
check('提插补泻方向', t.补.includes('重插轻提') && t.泻.includes('轻插重提'), '')
check('呼吸补泻方向', t.补.includes('呼气时进针') && t.泻.includes('吸气时进针'), '')
check('平补平泻文本', t.平补平泻.includes('得气'), '')

// ===== 3. 子母补泻五行一致性（动态，含异经配穴）=====
// 规则：虚→主穴五行=生我者（母）；实→主穴五行=我生者（子）。
// 异经配穴同理：配穴所属经的五行必须等于母/子元素，且配穴本身应为该经本穴（同五行），
// 否则"补母/泻子"在五行上不成立（如补膀胱水之母却配大肠土穴曲池=无效）。
const SHENG = WUSHU.sheng
const motherOf = (el) => Object.entries(SHENG).find(([, v]) => v === el)?.[0]
const CASES = [
  ['胃脘痛', '足阳明胃经'], ['两侧头痛', '足少阳胆经'], ['后枕痛', '足太阳膀胱经'],
  ['巅顶痛', '足厥阴肝经'], ['心悸', '手少阴心经'], ['咽痛', '手太阴肺经'],
  ['腰痛', '足太阳膀胱经'],
]
for (const [sym, mer] of CASES) {
  for (const xs of ['虚', '实']) {
    const r = await call('qihuang_acupoint_reason', { symptomText: sym, xuShi: xs })
    const res = (sc(r).results || []).find(x => x.meridian === mer)
    if (!res) { check(`${sym}·${xs} 归经`, false, '未命中'); continue }
    const m = WUSHU.meridians.find(x => x.name === mer)
    const wantEl = xs === '虚' ? motherOf(m.element) : SHENG[m.element]
    const primaryEl = Object.values(m.points).find(p => p.name === res.strategy.primary.point)?.element
    check(`${mer}·${xs} 主穴${res.strategy.primary.point}五行=${wantEl}`, primaryEl === wantEl, `实为${primaryEl}`)
    // 异经配穴：所属经五行=wantEl，且配穴本身元素=wantEl（本穴）
    const sec = res.strategy.secondary
    if (sec) {
      const secMer = WUSHU.meridians.find(x => sec.role?.includes(x.name))
      const secEl = secMer ? Object.values(secMer.points).find(p => p.name === sec.point)?.element : null
      check(`${mer}·${xs} 配穴${sec.point}五行=${wantEl}（本穴）`, secMer?.element === wantEl && secEl === wantEl,
        `经=${secMer?.name}(${secMer?.element}) 穴元素=${secEl}`)
    }
  }
}

// ===== 4. 穴位定位数据存在性（GB/T 12346 实际可用性）=====
const noLoc = []
for (const m of WUSHU.meridians) {
  for (const [slot, p] of Object.entries(m.points)) {
    if (!p.location) noLoc.push(`${m.name}${slot}${p.name}`)
  }
}
check('60五输穴均有定位文本（初学者能找到穴）', noLoc.length === 0, `缺定位 ${noLoc.length} 个，如 ${noLoc.slice(0, 5).join('、')}`)

console.log('\n' + '='.repeat(60))
const failed = results.filter(r => !r.pass)
console.log(`通过 ${results.length - failed.length}/${results.length}`)
if (failed.length) { console.log('失败项：'); failed.forEach(f => console.log(`  · ${f.name} — ${f.detail}`)) }
ch.kill()
process.exit(failed.length ? 1 : 0)
