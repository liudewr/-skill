// 可选环境检测：不检测也能直接 generate/install；检测只是帮你确认各客户端现状。
// 用法：node integrate/detect.mjs
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PROJECT = resolve(__dirname, '..', '..')
const SERVER = join(PROJECT, 'qihuang-mcp', 'src', 'server.js')

const row = (name, status) => console.log(`${name.padEnd(30)} ${status}`)

console.log('== 核心 ==')
row('桌面新版 server.js', existsSync(SERVER) ? `✓ ${SERVER}` : '✗ 不存在')

console.log('\n== DSH（DeepSeek Harness）==')
// 默认路径为作者本机 DSH 安装位置，其他使用者请按实际环境修改下列常量。
const DSH_NODE = 'D:\\dsh\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\node\\bin\\node.exe'
row('运行时 Node', existsSync(DSH_NODE) ? '✓ 存在' : '✗ 不存在（需自行安装 Node ≥22.5）')
const BUNDLE = 'D:\\dsh-个人健康\\qihuang-bundle\\cordis.patch.yml'
if (existsSync(BUNDLE)) {
  const yml = readFileSync(BUNDLE, 'utf8')
  const m = yml.match(/args:\s*\n\s*-\s*'([^']+)'/)
  const target = m?.[1] || '(未解析)'
  row('qihuang-bundle 指向', target)
  row('是否桌面新版', target.replace(/\//g, '\\') === SERVER.replace(/\//g, '\\') ? '✓ 是' : '✗ 否（旧副本，需 install 更新）')
} else {
  row('qihuang-bundle', '未发现（旧接入可能走 profile patch 或未安装）')
}
for (const p of ['acp', 'desktop', 'headless']) {
  const f = `D:\\dsh\\profiles\\${p}\\cordis.patch.yml`
  row(`profile ${p}`, existsSync(f) ? (readFileSync(f, 'utf8').includes('qihuang') ? '含 qihuang 条目' : '无 qihuang 条目') : '无 profile')
}
row('DSH skill 目录', existsSync('D:\\dsh\\skills\\qihuang-shuangdian\\SKILL.md') ? '✓ 已安装' : '✗ 未安装')

console.log('\n== Antigravity ==')
const AG = join(homedir(), '.gemini', 'antigravity', 'mcp_config.json')
row('mcp_config.json', existsSync(AG) ? (readFileSync(AG, 'utf8').includes('qihuang') ? '✓ 已含 qihuang' : '存在但未含 qihuang') : '不存在（install 可新建）')

console.log('\n== Claude Desktop ==')
const CD = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
row('claude_desktop_config', existsSync(CD) ? '存在（合并 mcpServers 即可）' : '不存在（手动合并 generic 配置）')

console.log('\n提示：本检测只读不写。安装用 integrate/install.mjs。')
