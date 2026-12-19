# 接入说明（DSH / Antigravity 通用）

本服务是标准 MCP stdio 服务器（JSON-RPC 2.0 over stdio，按行分隔），任何支持 MCP 的宿主都能接。
关键设计：**每个工具的完整结果都写在 `content.text` 字段里**（`structuredContent` 同步保留）。
这样 DS H / Antigravity / Claude Code 等只投射 `content` 的宿主也能拿到全部信息，不需要 proxy 中转（命语为这个专门写了 proxy.mjs，本服务在源头解决了）。

## 接入 DSH（DeepSeek Harness）

把 `cordis.patch.yml` 插入 profile 的 cordis.patch.yml，或经 plugin_manager 装成 bundle。
接入后工具名为 `mcp__qihuang__<tool>`，例如 `mcp__qihuang__qihuang_reconcile`。

## 接入 Antigravity

把 `samples/antigravity-mcp_config.json` 的内容合并进 Antigravity 的 MCP 配置：

- 全局配置：`C:\Users\<用户>\.gemini\antigravity\mcp_config.json`（Windows）
- 项目级配置：项目根目录 `.antigravity/config.json` 的 `mcp_servers` 键

合并后重启 Antigravity 的 agent 会话即可看到 `qihuang` 工具组。

## 通用性约束（写新工具时遵守）

1. 所有工具返回必须走 `jsonResult(structured, { text })`，text 是给人/模型读的完整版，不许只写占位符
2. 规则、问卷、红旗全部外置 `src/data/*.json`，改数据不改代码
3. 引擎在 `src/modules/`，注册在 `src/server.js`，测试在 `test-rpc.mjs`
4. 依赖只有 Node 22+（内置 node:sqlite），不需要 npm install

## 工具清单（18 个）

| 工具 | 用途 |
|---|---|
| qihuang_emergency_check | 急诊门禁三档分流（先行） |
| qihuang_intake | 结构化问诊 + 症状包生成 |
| qihuang_diagnose | 单规则表辨证（调试用） |
| qihuang_reconcile | 三审多数决会诊（主入口） |
| qihuang_literature_search | 本地典籍全文检索 |
| qihuang_profile | 健康档案读写 |
| qihuang_daily_log | 日常记录（落盘+标签+摘要） |
| qihuang_consult_prompt | 研究任务书（旧流程入口） |
| qihuang_evidence_add / quota_check / verify_citations / citation_audit / safety_audit | 证据链与安全守门 |
| qihuang_case_list / case_show / redflag_dismiss | 病例管理 |
| qihuang_source_search / source_status | 来源索引 |

## 推荐调用顺序（宿主侧）

1. `qihuang_emergency_check` → 急诊/高风险直接转介，normal 才继续
2. `qihuang_intake`（answers + freeText）→ 拿症状包和缺项
3. `qihuang_reconcile` → 三审结论或追问清单；分歧时补问后 round=2 重跑
4. 需要引证/取穴时 `qihuang_literature_search` → 拿原文
5. 出针灸方案前 `qihuang_safety_audit`，出报告前 `qihuang_verify_citations`
