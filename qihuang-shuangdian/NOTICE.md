# 第三方数据与许可声明（NOTICE）

本项目的文献数据与代码分离管理：数据文件（`qihuang-mcp/data/index.db`、`data/raw/`）**不随 git 仓库分发**，由使用者用 `scripts/` 下管线自行重建。数据的来源与许可如下。

## T1 校勘层

| 来源 | 内容 | 许可/权利状态（2026-12-19 核实） |
|---|---|---|
| GitHub `xiaopangxia/TCM-Ancient-Books` | 针灸古籍 20+ 部全文（甲乙经、大成、资生经等），单源文本未多源校勘 | 古籍原文属公有领域；**仓库未见明确 LICENSE**——录入汇编成果权利不明，**仅本地研究使用，不再分发** |
| HuggingFace `wangekxy/classical-tcm-canon` | 伤寒论 398 条（多源验证本）及其他经典 | **数据集页面标注 `proprietary-commercial`**（原文虽有 PD basis，但汇编数据集有使用限制）——**仅本地研究使用，不得再分发**；请自行到原平台获取并遵守其协议 |

**结论：T1 原始数据与由其构建的 index.db 一律不进仓库、不做 Release 数据包。** 使用者须自行到上述平台下载数据、各自承担其使用协议，再用 `scripts/` 管线本地重建。

## T2 扩展语料（Apache-2.0）

| 来源 | 内容 | 许可 |
|---|---|---|
| HuggingFace `SylvanL/Traditional-Chinese-Medicine-Dataset-Pretrain`（CPT_tcmBooks / CPT_tcmKnowledge） | 素问/灵枢/金匮/伤寒/难经等筛选 11,014 条 + 针灸专题二次筛选 1,239 条 | Apache-2.0，公开可下载（非申请制），可再分发但须保留来源声明。**未精校，仅供线索，不可作定论引文**；其中教材转述内容版权属原出版方，仅限个人学习研究，不对外再发布 |

## 使用义务

1. 重建数据库时保留上述来源与许可标注（`passages.edition` / `passages.license` 字段）。
2. T2 内容引用时必须带"未精校"警示，不得冒充校勘原文。
3. T1 中 proprietary-commercial 与无 LICENSE 来源的内容，不得上传任何公开仓库或数据包。
4. 本仓库不包含任何个人健康数据（病例、档案、日常记录），请勿提交此类数据（见 .gitignore）。
