// 通用配置生成器：同一 MCP 核心，按客户端生成接入配置。
// 用法：
//   node integrate/generate.mjs --client all                 # 生成全部客户端配置到 integrate/dist/
//   node integrate/generate.mjs --client generic             # 仅通用 mcpServers JSON
//   node integrate/generate.mjs --client dsh --out D:\some\dir
// 可选：--project <项目根>（默认自动推算） --node <node路径>（仅 dsh 用，默认 DSH 运行时）
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d }

const PROJECT = resolve(opt('project', join(__dirname, '..', '..')))
const SERVER = join(PROJECT, 'qihuang-mcp', 'src', 'server.js')
const CLIENT = opt('client', 'all')
const OUT = resolve(opt('out', join(__dirname, 'dist')))
const DSH_NODE = opt('node', 'D:\\dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\node\\bin\\node.exe')

// 通用结构：mcpServers 标准 JSON（Antigravity / Claude Desktop / 任意 MCP 宿主共用）
function genericConfig() {
  return {
    mcpServers: {
      qihuang: {
        command: 'node',
        args: [SERVER],
        cwd: PROJECT,
      },
    },
  }
}

// DSH 片段：cordis.patch.yml 的 - insert 条目（用 DSH 运行时 Node，不依赖 PATH）
function dshPatch() {
  return `# 岐黄双典研究系统 —— DSH MCP 接入（由 integrate/generate.mjs 生成）
# 工具以 mcp__qihuang__<tool> 形式出现（serverName: qihuang）。
# failOnStartupError: true —— 启动失败必须报错，不允许"装了但没生效"时静默。
- insert:
    - id: qihuang-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: qihuang
        transport: stdio
        command: '${DSH_NODE}'
        args:
          - '${SERVER}'
        cwd: '${PROJECT}'
        startupTimeoutMs: 30000
        toolCallTimeoutMs: 120000
        failOnStartupError: true
`
}

const targets = {
  generic: { file: 'generic-mcp.json', content: () => JSON.stringify(genericConfig(), null, 2) + '\n' },
  dsh: { file: 'dsh-cordis.patch.yml', content: dshPatch },
  antigravity: { file: 'antigravity-mcp_config.json', content: () => JSON.stringify(genericConfig(), null, 2) + '\n' },
  claude: { file: 'claude_desktop_config.json', content: () => JSON.stringify(genericConfig(), null, 2) + '\n' },
}

const names = CLIENT === 'all' ? Object.keys(targets) : [CLIENT]
if (!names.every(n => targets[n])) {
  console.error(`未知客户端：${CLIENT}。可选 generic / dsh / antigravity / claude / all`)
  process.exit(1)
}

mkdirSync(OUT, { recursive: true })
for (const n of names) {
  const t = targets[n]
  const p = join(OUT, t.file)
  writeFileSync(p, t.content(), 'utf8')
  console.log(`✓ ${n} → ${p}`)
}
console.log(`\n服务器：${SERVER}`)
console.log('提示：generic/antigravity/claude 均为标准 mcpServers 结构，合并进各宿主配置即可；dsh 片段用于 cordis.patch.yml 或 bundle。')
