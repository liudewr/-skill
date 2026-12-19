# 岐黄双典 · 初学者针灸学习安全推演系统

> 一个跑在你自己电脑上的中医针灸**学习研究辅助框架**：由你常用的 AI（DeepSeek / Antigravity / Claude 等）驱动，完成「急诊门禁 → 问诊 → 三审辨证 → 正交合成 → 归经取穴推演 → 安全审查 → 文献证据追溯」全流程。
>
> **它不是医生**：输出是文献推演，不是诊断、不是医嘱、不是针刺操作指导。实际针刺必须找持证医师，自学者不得自行针刺。

零 npm 依赖（Node ≥22.5 内置 `node:sqlite`），规则全部外置 JSON，改规则不改代码。

## 特性

- **安全优先的工程设计**
  - 急诊红旗硬拦截：命中即只输出就医指引；未豁免前**换主诉也不能洗白**，任何分支不覆盖红旗
  - **方案仅允许四肢远端穴**（大臂/小臂/小腿/大腿/手/足）：躯干、头、颈部穴位 safety_audit 一律 fatal 作废；孕妇禁针穴（合谷/三阴交/肩井/昆仑/至阴）一票否决；邻血管穴（太渊/内关/列缺等）警告"远端≠安全"
  - 不开方药（剂量+给药动词双检测）、无方案正文不出具通过结论、0 引用不予发布
- **严谨的辨证推演，而非症状→穴位映射**
  - 三审多数决：医A 八纲 / 医B 六经 / 医C 气血津液独立投票；分歧出鉴别追问，两轮仍分歧→保守降级禁针灸
  - 正交合成：寒热/表里/虚实独立评估（不混投票池），互斥指标（喜按+拒按等）同现一律禁止定论
  - 脏腑 38 证型只出候选（带定义/鉴别/退出条件），证据不足明说不足
- **有出处的取穴逻辑**：归经依《灵枢·经脉》，子母补泻依《难经·六十九难》，异经配穴取母经/子经**本穴**（五行自洽），60 五输穴全部附定位（按 GB/T 12346-2021 与教材整理）
- **文献证据可追溯**：T1 校勘本/T2 扩展语料分层，locator 精确到"书名·篇名"（伤寒论到条），引用内容级防伪（连续 6 字重合比对），证据四层验证（登记/原文/上下文/适用性）
- **本地库 / 云端降级双模式**：有库精细检索，无库时宿主 AI 用知识或联网回答并强制"未核验"标注，**服务器不自行联网**
- **通用 MCP 接入**：一个核心适配所有宿主，配置自动生成；全部测试临时目录隔离，不碰你的数据

## 架构讲解图

![总体架构](docs/architecture.svg)

## 标准工作流程

![工作流程](docs/workflow.svg)

## 快速开始

```bash
# 环境：Node ≥22.5，克隆本仓库后进入 qihuang-mcp/
node test-cloud.mjs src/server.js        # 自检（无库也能跑，六套件全绿）

# 生成并安装你用的客户端配置（自动备份原配置）
node integrate/detect.mjs                # 可选：检测本机客户端
node integrate/generate.mjs --client all # 生成 generic/dsh/antigravity/claude 配置
node integrate/install.mjs --client dsh          # DeepSeek 用户（按你的 DSH 路径改默认值）
node integrate/install.mjs --client antigravity  # Antigravity 用户
# 其他宿主：把 integrate/dist/generic-mcp.json 中的 mcpServers.qihuang 合并进它的配置

# 重启客户端会话，直接对 AI 描述症状即可
```

日常使用：告诉 AI 你的症状，它会先过急诊门禁（危险症状直接劝就医），再辨证推演，需要时给出取穴思路（仅四肢远端穴），所有文献引用可追溯。

## 两种文献模式

| | 本地库模式（精细） | 云端降级模式（无库即用） |
|---|---|---|
| 前提 | `qihuang-mcp/data/index.db` 存在 | 无需下载任何数据 |
| 能力 | 18,072 条检索、T1 优先、整章还原、locator 追溯 | 宿主 AI 知识/联网回答，费 token，无精细能力 |
| 效力 | T1 可引证，T2 标"未精校" | 强制"未经本地校勘库核验"，证据 verified=false，发布前须人工核对 |

数据为何不随仓库分发：T1 来源（classical-tcm-canon 标 proprietary-commercial、TCM-Ancient-Books 无 LICENSE）**不可再分发**；T2（SylvanL，Apache-2.0）可自行下载。需要精细模式时，按 `NOTICE.md` 到原平台获取数据放 `data/raw/`，用 `scripts/` 管线建库。

## 工具速查（21 个）

| 分组 | 工具 | 用途 |
|---|---|---|
| 门禁/建档 | consult_prompt, emergency_check, intake, profile | 三档分诊+档案风险、问诊、健康档案 |
| 辨证 | diagnose, reconcile | 寒热三审 + 正交合成 + 脏腑候选 |
| 针灸 | acupoint_reason, special_points, safety_audit | 归经子母补泻、特定穴六类、安全审查 |
| 文献 | literature_search, literature_get | T1 优先检索、按定位取原文/整章 |
| 证据/报告 | evidence_add, quota_check, verify_citations, citation_audit | 双线登记、内容级防伪 |
| 病例/档案 | case_list, case_show, daily_log, redflag_dismiss | 研究管理、红旗豁免留痕 |
| 来源 | source_search, source_status | 书目索引与状态 |

## 测试

六套件，全部临时目录隔离（`QIHUANG_CASES_DIR` 等 env），不写生产数据：

| 套件 | 覆盖 |
|---|---|
| test-rpc | 协议/门禁/问诊/三审/检索/安全/回归 |
| test-new | 红旗豁免/分层审计/边界 |
| test-medical | 急诊安全/辨证建议/针灸推演/时间针法/安全防伪 |
| test-safety | 对抗回归：红旗重入/空方案/杜撰引文/常用词 T1/远端穴/病例号 100 |
| test-clinical | 技术正确性：五行配属/子母补泻/手法方向/异经配穴五行一致性/定位 |
| test-cloud | 云端降级：无库返回 CLOUD_FALLBACK，禁止冒充古籍原文 |

跑法：`node test-rpc.mjs src/server.js`（其余同法）。文献相关断言在有库时执行、无库时跳过。

## 与同类项目的区别

| 同类 | 它们做什么 | 本项目的不同 |
|---|---|---|
| tongren-acupuncture-mcp | 3D 铜人认穴 + 配穴查询可视化 | 本项目做辨证→推演→安全约束全链路，无 3D，但多了门禁与防伪 |
| AcuGPT-Agent | 针灸专用微调模型（单病种） | 不训模型，任意通用 AI 宿主即可驱动 |
| AcuiQ | 症状→已发表文献配穴方检索 | 不做症状→穴位映射，做规则化五行推演 |
| 辨证云等诊断开方类 | AI 辅助诊断与开方 | 明确不做诊断结论、不开方药，安全边界为设计核心 |

## 许可与免责

- 代码：MIT（见 `LICENSE`）；数据许可与再分发限制见 `NOTICE.md`
- 输出为文献推演，不构成医疗建议、诊断或操作指令；穴位定位按教材整理，正式引用前须核对 GB/T 12346-2021 原文
- 详细使用与边界说明见 `开源版使用与边界说明.md`；各阶段测试/评估报告见仓库根目录
