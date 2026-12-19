# LoopForge 的产品定位与取舍

**LoopForge 是面向开发者和小团队的本机研发交付工作台。** 如果你已有 Git 仓库，正在用 Codex 或 Claude Code，可以用一张交付单跟踪一项需求。开发者可多次运行工作流，评审人能查到选择方案的理由、实际改动和验证结果，最终由人确认哪些要求已经满足。

## 用户为什么需要一张交付单

以统一发布渠道标签为例。产品要求新标签统一小写，老客户端仍能提交混合大小写，历史重名记录不能被覆盖。一次语法检查即使成功，也无法回答老客户端还能不能用、重名数据有没有丢。

今天，维护者往往要从聊天记录里找兼容约定，对照终端输出和 Git 差异，再回到工单补验收结论。第二次修复或回滚后，还得判断哪些证据仍然有效。LoopForge 优先减少这部分重复核对。团队可以保留现有编辑器、编程助手和代码托管平台。引入成本是接入仓库、写清验收条件，并在关键变更后复核。

## 与腾讯同名项目的差距

本项目与 [Tencent/LoopForge](https://github.com/Tencent/LoopForge/blob/main/README.zh-CN.md) 独立开发。对照基线为本项目 [999c88e](https://github.com/yuhangwu97/loopforge/tree/999c88e)。竞品信息来自公开文档和源码，未做同环境性能实测。

| 用户问题 | 腾讯平台 | 本项目基线 |
|---|---|---|
| 同一需求跑了几次 | [需求记录](https://github.com/Tencent/LoopForge/blob/main/docs/api/collaboration.md)关联项目、澄清、运行与交付状态 | 任务可追踪重试，架构决策记录（ADR）可生成实施草稿，跨任务仍靠人核对 |
| 谁来决定下一步 | [流程设计器](https://github.com/Tencent/LoopForge/blob/main/README.zh-CN.md#loop-如何运行)支持中间人工关口和指定环节返工 | 支持单任务逐轮审批、工作流最终写回审批和预设返工 |
| 修改是否已合入 | [支持提交 PR/MR 和跟踪合入](https://github.com/Tencent/LoopForge/blob/main/README.zh-CN.md#功能一览) | 接入本地仓库或公开 GitHub 副本，可接收已鉴权的 PR 事件，写回止于本地 |
| 需求花了多少钱 | [成本统计](https://github.com/Tencent/LoopForge/blob/main/docs/token-pricing.md)区分实报、估算和缺失 | 记录任务 Token 用量，无法据此还原账单 |

## 本轮目标与借鉴

1. **按需求串起多次运行。** 借鉴腾讯[派发时核对项目归属、保留需求上下文](https://github.com/Tencent/LoopForge/blob/main/internal/httpapi/dispatch.go#L120-L205)的做法，显式关联交付单、ADR 和实施任务。同名任务可能服务于不同需求，不能靠标题猜测。
2. **先写清怎么验。** [Kiro Specs](https://kiro.dev/docs/specs/) 把验收条件、设计和任务分开。常规修复可直接写预期结果和必须保留的行为。涉及架构取舍时再引入 ADR 或 AI-DLC 五阶段规划，避免每次小改动都要生成全套文档。
3. **按变更组织证据。** [OpenSpec](https://github.com/Fission-AI/OpenSpec/blob/main/docs/concepts.md) 将现有规范与本次变更分开保存。交付单汇集本次运行、决策和检查证据，保留人工验收记录。相关写入回滚后提示复核，历史结论只说明当时验过什么。

## 后续优先级与衡量方式

先借鉴 [Vibe Kanban 的逐行评审](https://www.vibekanban.com/docs/reviewing-code)，把未通过的验收条件定位到差异和返工反馈。再参考 [GitHub Copilot 的 Issue 与 PR 工作流](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github)，先关联已有工单和合入回执，再考虑经授权创建 PR。独立聊天客户端、远程执行集群和自动合入暂缓，优先复用团队已有工具。

建议按项目、按月观察三项指标。首次验收耗时取建单到首次人工确认通过的中位数。证据覆盖率取有可回查证据的验收条件占全部已通过条件的比例。回滚复核率取回滚后完成人工复核的交付单占需复核交付单的比例。先积累基线，样本不足时列出数量，分母为空时标为无数据。
