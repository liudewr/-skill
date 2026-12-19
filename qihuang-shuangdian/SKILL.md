---
name: qihuang-shuangdian
description: 岐黄双典——中医经典与现代医学双体系研究系统。八纲辨证（寒热三审投票 + 表里虚实正交合成 + 脏腑候选鉴别）、针灸辨证推演（归经、五输子母补泻、原络/俞募/八脉交会等特定穴）、29 部典籍全文本地检索与引用追溯（伤寒论/黄帝内经/难经/温病条辨/针灸甲乙经/针灸大成等）、急诊红旗分诊、病例研究管理。当用户描述症状需要中医辨证分析、进行针灸理论研究与配穴推演、查询中医古籍原文、核验典籍引用出处、管理病例研究记录时使用。不做症状→穴位简单映射，不开药方，不做自动诊断与针刺操作指令。
---

# 岐黄双典研究系统

以针灸为核心的中医辨证理论研究与文献推演系统。Node.js MCP 服务器（标准 stdio），规则全部外置为 JSON 数据，文献入本地 SQLite。

## 启动与接入

服务器位于 `qihuang-mcp/`，Node ≥22（内置 node:sqlite）。无需 npm install（零依赖）。

```json
{
  "mcpServers": {
    "qihuang": {
      "command": "node",
      "args": ["qihuang-mcp/src/server.js"]
    }
  }
}
```

（`args` 为相对项目根的路径，接入时按实际位置展开为绝对路径；也可用 `integrate/generate.mjs` 自动生成本机配置。）

DSH / Antigravity 等任意支持 stdio MCP 的客户端按上述配置接入。自检（四套件）：`node qihuang-mcp/test-rpc.mjs qihuang-mcp/src/server.js` 等，应 72/72 + 20/20 + 69/69 + 30/30。全部测试在临时目录隔离运行（QIHUANG_CASES_DIR 等 env），不写生产数据。

## 标准工作流（必须按序，禁止跳步）

```
症状输入 → ① 急诊门禁 → ② 问诊补全 → ③ 三审寒热 → ④ 正交合成 → ⑤ 归经取穴 → ⑥ 安全审查 → ⑦ 文献挂证据
```

1. **急诊门禁**：`qihuang_consult_prompt`（complaint 必填）——自动建档并分流。命中急诊红旗→只输出就医指引，禁止辨证输出。
2. **问诊**：`qihuang_intake`（answers 结构化）——生成症状文本；结构化选项已与辨证词表对齐，正常项自动排除。
3. **三审寒热**：`qihuang_reconcile`（text）——医A八纲/医B六经/医C气血津液独立投票，多数决；分歧出追问，两轮分歧保守降级禁针灸。返回已含④⑤所需的 extra/synthesis。
4. **正交合成**：随 reconcile 返回 `synthesis` 字段——表里/虚实独立评估后组合（虚寒/实热/虚热等七型）；**互斥指标（喜按+拒按、便溏+便秘、畏寒+恶热、喜冷+喜热饮）同现一律禁止定论**，须先向用户澄清。
5. **归经取穴**：`qihuang_acupoint_reason`（symptomText + xuShi 虚/实/不明）——归经依据《灵枢·经脉》，子母补泻依《难经·六十九难》，补泻手法有规范。配穴查 `qihuang_special_points`（原络/俞募/八脉交会/下合/八会/郄穴）。
6. **安全审查**：`qihuang_safety_audit`——任何针灸方案输出前必须调用，危险穴位/红旗/推导链/免责声明逐项过。
7. **文献挂证据**：`qihuang_literature_search`（keyword，mode=chapter 取整章）定位 → `qihuang_literature_get`（id 或 book+chapter）取原文 → `qihuang_evidence_add` 登记（locator 必填，登错线会被拒）→ 发布前 `qihuang_verify_citations` + `qihuang_citation_audit`。

## 工具速查（21 个，以 tools/list 为准）

| 分组 | 工具 | 用途 |
|---|---|---|
| 门禁/建档 | consult_prompt, emergency_check, intake, profile | 分诊（急诊/高风险/就医指征三档+档案风险）、问诊、健康档案 |
| 辨证 | diagnose, reconcile | 寒热三审 + 表里虚实正交合成 + 脏腑候选 |
| 针灸 | acupoint_reason, special_points, safety_audit | 归经子母补泻、特定穴配穴、安全审查（含远端穴硬约束） |
| 文献 | literature_search, literature_get | 检索（SQL 内 T1 优先）、按定位取原文/整章 |
| 证据/报告 | evidence_add, quota_check, verify_citations, citation_audit | 双线登记、内容级防伪核验 |
| 病例/档案 | case_list, case_show, daily_log, redflag_dismiss | 研究管理、红旗豁免留痕 |
| 来源 | source_search, source_status | 书目索引与状态 |

## 数据资产（data/index.db，passages 表）

- **T1 校勘层 5819 段**：伤寒论 398（多源验证）、素问/灵枢/难经/金匮、温病条辨/温热经纬/温热逢源/湿热病篇、针灸 20 部全文（甲乙经/大成/神应经/资生经/琼瑶神书/聚英/集成等）。检索 T1 优先。
- **T2 扩展语料 12253 条**：SylvanL 筛选 + 针灸专题（经络腧穴教材 650、配穴 354、手法 122、时间针法 113）。**T2 结果标注"未精校，仅供线索，不可作定论引文"**。
- 定位格式：`书名·篇名`（伤寒论精确到条：篇·条N）；证据分层标签【原文】/【整理】/【推论】。

## 规则数据（src/data/）

emergency.json（急诊红旗）/ syndrome_rules*.json（寒热三审）/ bagang_rules.json（表里虚实）/ zangfu_rules.json（脏腑 38 证型，含定义/主症/鉴别/易混/退出条件）/ wushu_points.json（60 五输穴+补泻手法）/ meridian_patterns.json（归经 8 类）/ special_points.json（特定穴六类）/ questionnaire.json（问诊）/ rules.json（危险穴）/ textbooks.json（书目状态）。改规则=改 JSON，不动代码。

## 不可协商的边界

- 不做症状→穴位映射；不开药方；不做自动诊断与针刺操作指令——输出为文献推演，实际针刺须持证医师，自学者不得自行针刺。
- **学习者方案仅允许四肢远端穴**（大臂/小臂/小腿/大腿/手/足，规则见 `src/data/distal_rules.json`，定位对照 GB/T 12346-2021、刺法禁忌对照 GB/T 21709.20-2009）；躯干、头、颈部穴位 safety_audit 一律 fatal 作废；孕妇禁针穴（合谷/三阴交/肩井/昆仑/至阴）一票否决；远端穴≠无风险，太渊/内关/列缺等邻血管穴须警告。
- 急诊红旗未豁免前，同病例更换主诉不能解除拦截（须 redflag_dismiss 留痕或新建病例）；任何分支不得覆盖红旗；safety_audit 无方案正文不出具通过结论，高风险信号阻断通过。
- 证据不足就说不足，多候选并列，禁止强行唯一答案；脏腑候选非定论。
- 寒热/表里/虚实正交独立，禁止混入同一投票池。
- 测试只增不减：72/72 + 20/20 + 69/69 + 30/30 是底线。

## 详细文档（需要时再读）

- `项目基准-状态.md` — 当前架构/资产/测试状态（恢复项目认知先读它）
- `系统方案-V0.4.md` — 知识底座建设方案与执行纪律
- `知识资产与理论体系审计报告-20261218.md` — 资产审计基线
- `02-流程/研究流程.md`、`00-规则/总规则.md` — 研究规范
