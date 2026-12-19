// 云端降级测试：无本地库时检索走 CLOUD_FALLBACK 而非报错；有库时不受影响。
// 跑法：node test-cloud.mjs src/server.js
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SERVER = process.argv[2]
const results = []
const check = (name, cond, detail) => {
  results.push({ name, pass: !!cond, detail })
  console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ← ' + detail}`)
}

async function boot(envExtra) {
  const ISO = mkdtempSync(join(tmpdir(), 'qihuang-test-'))
  const env = {
    ...process.env,
    QIHUANG_CASES_DIR: join(ISO, 'cases'),
    QIHUANG_PROFILE_FILE: join(ISO, 'profile.json'),
    QIHUANG_DAILY_INDEX: join(ISO, 'daily_log.json'),
    QIHUANG_DAILY_DIR: join(ISO, 'daily'),
    ...envExtra,
  }
  const ch = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'], env })
  const rl = createInterface({ input: ch.stdout, crlfDelay: Infinity })
  const pend = new Map(); let id = 1
  rl.on('line', (l) => { try { const m = JSON.parse(l); const r = pend.get(m.id); if (r) { pend.delete(m.id); r(m) } } catch {} })
  const rpc = (method, params) => new Promise((res) => {
    const i = id++; pend.set(i, res)
    ch.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n')
    setTimeout(() => res({ timeout: true }), 8000)
  })
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cloud-test', version: '1' } })
  return { ch, rpc, ISO }
}

// A. 无本地库（QIHUANG_DB_FILE 指向不存在路径）
{
  const { ch, rpc, ISO } = await boot({ QIHUANG_DB_FILE: join(tmpdir(), 'no-such-db-xyz', 'index.db') })
  const s = (await rpc('tools/call', { name: 'qihuang_literature_search', arguments: { keyword: '针灸甲乙经' } })).result
  check('无库检索返回 CLOUD_FALLBACK', s.structuredContent?.mode === 'CLOUD_FALLBACK' && s.isError !== true, JSON.stringify(s.structuredContent).slice(0, 120))
  check('降级指令含未核验标注', String(s.structuredContent?.instructions || '').includes('未经本地校勘库核验'), '')
  check('降级指令禁止冒充古籍原文', String(s.structuredContent?.instructions || '').includes('不得把模型记忆冒充古籍原文'), '')
  const g = (await rpc('tools/call', { name: 'qihuang_literature_get', arguments: { book: '针灸甲乙经', chapter: '卷一' } })).result
  check('无库取原文同样降级', g.structuredContent?.mode === 'CLOUD_FALLBACK', JSON.stringify(g.structuredContent).slice(0, 120))
  ch.kill()
  try { rmSync(ISO, { recursive: true, force: true }) } catch {}
}

// B. 有本地库（默认路径）不受影响；无库时跳过（A 段已验证降级）
{
  const { ch, rpc, ISO } = await boot({})
  const probe = (await rpc('tools/call', { name: 'qihuang_literature_search', arguments: { keyword: '太阳之为病', limit: 1 } })).result
  if (probe.structuredContent?.ready === true) {
    const s = (await rpc('tools/call', { name: 'qihuang_literature_search', arguments: { keyword: '太阳之为病', limit: 3 } })).result
    check('有库检索正常 T1 命中', s.structuredContent?.hits?.[0]?.tier === 'T1' && !s.structuredContent?.mode, JSON.stringify(s.structuredContent?.hits?.[0]?.tier))
  } else {
    console.log('⊘ 默认无本地库：B 段跳过（A 段已验证降级行为）')
  }
  ch.kill()
  try { rmSync(ISO, { recursive: true, force: true }) } catch {}
}

console.log('\n' + '='.repeat(50))
const failed = results.filter(r => !r.pass)
console.log(`通过 ${results.length - failed.length}/${results.length}`)
if (failed.length) failed.forEach(f => console.log(`  · ${f.name} — ${f.detail}`))
process.exit(failed.length ? 1 : 0)
