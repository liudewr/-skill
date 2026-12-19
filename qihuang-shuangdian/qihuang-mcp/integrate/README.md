# 通用接入层（integrate/）

一句话：**核心只有一个（`src/server.js`，标准 MCP stdio），接入只是给不同客户端生成一小段配置。**不为任何客户端单独写服务端代码。

## 嵌套结构

```
DeepSeek(DSH) ─┐
Antigravity ───┤  ① 配置适配层（本目录 generate/install 生成的小段配置）
Claude Desktop ┤     · DSH：cordis.patch.yml / bundle 片段（DSH 运行时 Node 启动）
任意 MCP 宿主 ─┘     · 其他：标准 mcpServers JSON（系统 node 启动）
                    ↓
              ② 统一接口层 src/server.js（MCP JSON-RPC 2.0 over stdio，21 工具）
                    ↓
              ③ 规则引擎 src/modules/ + 规则数据 src/data/*.json + 文献库 data/index.db
```

- 每个工具的完整结果都写 `content.text`（`structuredContent` 同步保留），只投射 content 的宿主（DSH 等）也能拿全信息，无需 proxy。
- 依赖只有 Node ≥22.5（内置 node:sqlite），零 npm 依赖。

## 三个命令

```bash
# 1) 可选检测（不做这步也能直接用）：查看各客户端现状，只读不写
node integrate/detect.mjs

# 2) 生成配置（--client generic / dsh / antigravity / claude / all）
node integrate/generate.mjs --client all
#    产物在 integrate/dist/：generic-mcp.json、dsh-cordis.patch.yml、
#    antigravity-mcp_config.json、claude_desktop_config.json

# 3) 实际安装（自动备份原配置，.bak-日期 后缀）
node integrate/install.mjs --client dsh           # 更新 qihuang-bundle 指向桌面新版 + 装 skill 到 <DSH技能目录>
node integrate/install.mjs --client antigravity   # 合并 ~/.gemini/antigravity/mcp_config.json
```

## 各客户端说明

### DeepSeek（DSH）

- 本机旧接入是 `<DSH工作区>\qihuang-bundle`（plugin_manager bundle），指向 2026-12-02 旧副本（11 工具）。`install --client dsh` 把它改为指向桌面新版（21 工具），并把 `SKILL.md` 装到 `<DSH技能目录>\qihuang-shuangdian\`。
- 若你的环境没有 bundle，改用 profile patch：`generate --client dsh` 生成片段，合并进 `<DSH目录>\profiles\<profile>\cordis.patch.yml`。
- **装完必须重启 DSH 会话**，旧会话仍挂旧副本。验证：新会话里工具数应为 21（`mcp__qihuang__*`）。

### Antigravity

- `install --client antigravity` 合并全局 `mcp_config.json`；或手动把 `dist/antigravity-mcp_config.json` 的 `mcpServers.qihuang` 合并进项目级 `.antigravity/config.json`。重启 agent 会话生效。

### Claude Desktop / 其他 MCP 宿主

- 用 `dist/generic-mcp.json`（标准 `mcpServers` 结构）合并进各自配置。Claude Desktop 配置在 `%APPDATA%\Claude\claude_desktop_config.json`。
- 若宿主没有 PATH 上的 node，把 `command` 改成 Node 绝对路径即可，其余不变。

## 数据目录（多客户端共存时注意）

病例、档案、日常记录默认写项目内真实目录（`03-病例/`、`src/data/profile.json` 等），多个客户端共用同一份数据。如需隔离某个客户端的数据，在其配置里加 env：

```json
"env": {
  "QIHUANG_CASES_DIR": "D:\\qihuang-data\\cases",
  "QIHUANG_PROFILE_FILE": "D:\\qihuang-data\\profile.json",
  "QIHUANG_DAILY_INDEX": "D:\\qihuang-data\\daily_log.json",
  "QIHUANG_DAILY_DIR": "D:\\qihuang-data\\daily"
}
```

## 接入后自检

新会话里让模型执行：症状描述 → `qihuang_consult_prompt`（急诊门禁）→ `qihuang_intake` → `qihuang_reconcile` → 需要时 `qihuang_acupoint_reason`（仅四肢远端穴）→ `qihuang_safety_audit` → 文献 `qihuang_literature_search/get` → 报告前 `qihuang_verify_citations`。
命令行自检（不经客户端）：`node test-rpc.mjs src/server.js` 等四套件应全绿。
