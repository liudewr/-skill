// 接入自检：读取 integrate/dist/generic-mcp.json，按其 command/args 实际启动服务器，
// 验证 initialize → tools/list（应 21）→ 一次 reconcile 真实调用。
// 用法：node integrate/verify.mjs
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const cfg = JSON.parse(readFileSync(join(__dirname, 'dist', 'generic-mcp.json'), 'utf8'))
const q = cfg.mcpServers.qihuang
console.log(`按 generic 配置启动：${q.command} ${q.args[0]}`)

const child = spawn(q.command, q.args, { stdio: ['pipe', 'pipe', 'inherit'], cwd: q.cwd })
const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
const pend = new Map(); let id = 1
rl.on('line', (l) => { try { const m = JSON.parse(l); const r = pend.get(m.id); if (r) { pend.delete(m.id); r(m) } } catch {} })
const rpc = (method, params) => new Promise((res) => {
  const i = id++; pend.set(i, res)
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n')
  setTimeout(() => res({ timeout: true }), 10000)
})

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'integrate-verify', version: '1' } })
const tl = await rpc('tools/list', {})
const tools = tl.result?.tools || []
console.log(`tools/list → ${tools.length} 个工具 ${tools.length === 21 ? '✓' : '✗ 应为 21'}`)

const rc = await rpc('tools/call', { name: 'qihuang_reconcile', arguments: { text: '畏寒肢冷，大便稀溏，小便清长，舌淡苔白' } })
const conclusion = rc.result?.structuredContent?.conclusion
console.log(`reconcile 虚寒主诉 → conclusion=${conclusion} ${conclusion === '寒' ? '✓' : '✗'}`)

child.kill()
const ok = tools.length === 21 && conclusion === '寒'
console.log(ok ? '\n接入自检通过：配置可直接用于任意 MCP 宿主。' : '\n接入自检失败')
process.exit(ok ? 0 : 1)
