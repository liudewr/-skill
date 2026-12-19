[开源版使用与边界说明.md](https://github.com/user-attachments/files/36597335/default.md)
# 岐黄双典・开源版使用与边界说明（简要）

## 这是什么

初学者中医针灸**学习研究辅助框架**：急诊门禁 → 问诊 → 三审辨证 → 归经取穴推演 → 安全审查 → 文献证据追溯。以 MCP 服务器形式运行，由你常用的 AI（DeepSeek / Antigravity / Claude 等）驱动，**零 npm 依赖，只要 Node ≥22.5**。

**它不是医生**：输出是文献推演，不是诊断、不是医嘱、不是针刺操作指导。实际针刺必须找持证医师，自学者不得自行针刺。

## 两种工作模式（有库 / 无库都能用）



|      | 本地库模式（精细）                            | 云端降级模式（无库也能用）                                              |
| ---- | ------------------------------------ | ---------------------------------------------------------- |
| 前提   | `qihuang-mcp/data/index.db` 存在       | 什么都不下载，开箱即用                                                |
| 文献检索 | 本地 18,072 条，T1 校勘本优先、整章还原、locator 追溯 | 返回 CLOUD\_FALLBACK 降级包，宿主 AI 用自身知识或联网搜索回答                  |
| 结果效力 | T1 可引证，T2 标 "未精校"                    | **强制标注 "未经本地校勘库核验"，不得冒充古籍原文；证据登记 verified=false，发布前须人工核对** |
| 成本   | 零 token 检索                           | 文献部分靠模型，费 token，且无整章还原等精细能力                                |

数据为什么不随仓库发：T1 来源（classical-tcm-canon 标 proprietary-commercial、TCM-Ancient-Books 无 LICENSE）**不能再分发**；T2（SylvanL，Apache-2.0）可自行下载。需要精细模式时，自己到原平台下载数据放 `data/raw/`，跑 `scripts/` 管线建库（见 NOTICE.md）。

## 三分钟上手



```
# 1) 装 Node ≥22.5，克隆仓库后进入 qihuang-mcp/
# 2) 一键自检（六套件应全绿，无库时文献相关自动走降级）
node test-cloud.mjs src/server.js

# 3) 生成并安装你用的客户端配置（自动备份）
node integrate/detect.mjs                 # 可选：看看本机有哪些客户端
node integrate/generate.mjs --client all  # 生成 generic/dsh/antigravity/claude 配置
node integrate/install.mjs --client dsh           # DeepSeek 用户（按你的 DSH 路径改默认值）
node integrate/install.mjs --client antigravity   # Antigravity 用户
# 其他宿主：把 integrate/dist/generic-mcp.json 里的 mcpServers.qihuang 合并进它的配置

# 4) 重启客户端会话，让 AI 描述症状即可开始
```

日常使用就一句话跟 AI 说症状，它会按流程走：先急诊门禁（危险症状直接劝就医），再辨证推演，需要时给取穴思路（**只出四肢远端穴**，躯干 / 头 / 颈穴一律作废），所有引用可追溯。

## 边界（务必读）



* **不做诊断**：只给辨证候选 + 依据 + 不确定性；证据不足它会直说，不硬答。

* **不开方药**：剂量和给药动词会被安全审查一票否决。

* **不做操作指令**：补泻手·法仅为理论推演；实际针刺找持证医师。

* **安全硬约束**：仅四肢远端穴；孕妇禁针穴（合谷 / 三阴交等）一票否决；急诊红旗未豁免前换主诉也拦截。

* **云端降级 ≠ 免核验**：无库时模型给的 "原文" 必须人工核对后才能当引用。

* **隐私**：病例、健康档案、日常记录都在你自己电脑里，别提交进 git（已配置 .gitignore）。

## 许可

代码 MIT（见 LICENSE）；数据各自许可见 NOTICE.md（T1 不可再分发，T2 Apache-2.0）。项目内测试：`test-rpc / test-new / test-medical / test-safety / test-clinical / test-cloud`，全部临时目录隔离，不碰你的数据。
