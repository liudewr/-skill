// 实际安装：备份原配置后写入，不静默覆盖。
// 用法：
//   node integrate/install.mjs --client dsh           # 更新 qihuang-bundle 指向桌面新版 + 安装 skill
//   node integrate/install.mjs --client antigravity   # 合并 mcp_config.json（不存在则新建）
// 可选：--skill-dir <DSH技能目录>（默认 D:\dsh\skills） --config <antigravity配置路径>
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d }
const CLIENT = opt('client', '')
if (!['dsh', 'antigravity'].includes(CLIENT)) {
  console.error('用法：node integrate/install.mjs --client dsh|antigravity')
  process.exit(1)
}

const PROJECT = resolve(__dirname, '..', '..')
const SERVER = join(PROJECT, 'qihuang-mcp', 'src', 'server.js')
const SKILL_SRC = join(PROJECT, 'SKILL.md')
const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '')
const backup = (p) => { if (existsSync(p)) { copyFileSync(p, p + `.bak-${stamp}`); console.log(`  备份：${p}.bak-${stamp}`) } }

// 生成 dsh 片段（与 generate.mjs 同一内容，单一事实源：直接调 generate 输出到临时目录太绕，这里复用其函数逻辑）
// 注意：以下默认值是作者本机的 DSH 安装位置（Windows D 盘）。
// 开源使用者请按自己的 DSH 实际安装路径修改，或用 --skill-dir / --bundle 参数覆盖。
const DSH_NODE = 'D:\\dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\node\\bin\\node.exe'
function dshPatch() {
  return `# 岐黄双典研究系统 —— DSH MCP 接入（integrate/install.mjs 写入，指向桌面新版）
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

if (CLIENT === 'dsh') {
  if (!existsSync(DSH_NODE)) { console.error('✗ 未找到 DSH 运行时 Node，先确认 DSH 安装'); process.exit(1) }
  const BUNDLE = opt('bundle', 'D:\\dsh-个人健康\\qihuang-bundle\\cordis.patch.yml')
  console.log(`1) 更新 bundle：${BUNDLE}`)
  if (!existsSync(BUNDLE)) { console.error('✗ bundle 不存在。若改用 profile patch 接入，请用 generate.mjs 生成片段手动合并。'); process.exit(1) }
  backup(BUNDLE)
  writeFileSync(BUNDLE, dshPatch(), 'utf8')
  console.log('  ✓ 已指向桌面新版（21 工具）')

  const skillDir = opt('skill-dir', 'D:\\dsh\\skills')
  const dest = join(skillDir, 'qihuang-shuangdian')
  console.log(`2) 安装技能：${dest}\\SKILL.md`)
  mkdirSync(dest, { recursive: true })
  if (existsSync(join(dest, 'SKILL.md'))) backup(join(dest, 'SKILL.md'))
  copyFileSync(SKILL_SRC, join(dest, 'SKILL.md'))
  console.log('  ✓ 技能已安装')

  console.log('\n完成。重启 DSH 会话后应出现 21 个 mcp__qihuang__* 工具（旧会话挂的是旧副本，必须重启）。')
  console.log('验证：在新会话里 tools/list 或问"列出 qihuang 工具"，数量应为 21。')
}

if (CLIENT === 'antigravity') {
  const cfg = opt('config', join(homedir(), '.gemini', 'antigravity', 'mcp_config.json'))
  console.log(`写入：${cfg}`)
  const cur = existsSync(cfg) ? JSON.parse(readFileSync(cfg, 'utf8')) : {}
  backup(cfg)
  cur.mcpServers ||= {}
  cur.mcpServers.qihuang = { command: 'node', args: [SERVER], cwd: PROJECT }
  mkdirSync(dirname(cfg), { recursive: true })
  writeFileSync(cfg, JSON.stringify(cur, null, 2) + '\n', 'utf8')
  console.log('✓ 已合并 mcpServers.qihuang。重启 Antigravity 的 agent 会话生效。')
}
