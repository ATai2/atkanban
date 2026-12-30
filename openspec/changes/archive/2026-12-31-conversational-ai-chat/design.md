# Design

## Context

- 对话入口：`ChatPane` 在 Agent 模式提交问题后调用 `host.answerWithModel(snapshot, question, ctx, signal)`，由 `src/main.ts` 转给 `src/agent/modelResponder.ts` 的 `answerWithModel`，后者通过本机 `pi` 一次性调用（`--no-session --no-tools ... -p`）生成回答。
- 旧行为：`answerWithModel` 仅在 `fallback.level === "ok"` 且 `entries.length > 0` 时调用模型，否则直接返回规则引擎结果；模型提示要求“只能依据知识库资料”；`parseModelAnswer` 无有效来源时标记 `insufficient`；`ChatPane.submit` 未传递任何历史对话；`evidence.ts` 允许无来源的级别不含通用回答。
- 相关文档：`docs/design/系统设计文档.md` 5.1/5.3/5.4；`docs/design/界面美化设计方案.md`。

## Goals / Non-Goals

**Goals:**

- 无知识库命中/空知识库时仍能通过真实模型正常对话，并明确区分“知识库依据回答”与“通用回答”。
- 支持同一会话内的多轮追问上下文。
- 保持越权拒绝、口径冲突与来源白名单约束，不伪造知识库来源。
- 让模型调用/回退原因在工具详情与回答告警中可观测。

**Non-Goals:**

- 不改变规则引擎（`src/agent/responder.ts`）的检索、冲突与拒绝算法。
- 不改造 CLI 任务模式（`cli.run` 由 `ai-chat-experience` 负责）、会话数据结构与写入流程。
- 不引入新的模型供应商配置或认证方式，仍使用 pi-agent 已有登录态。

## Decisions

### D1. 放宽模型调用门槛，保留拒绝与冲突边界

`answerWithModel` 判断顺序：

1. `options.enabled === false` → 返回规则引擎结果，`fallbackReason: "未启用"`。
2. `detectRefused(question)` → 返回规则引擎的 `refused` 回答，不调用模型，`fallbackReason: "越权请求由规则引擎拒绝"`。
3. `fallback.level === "conflict"` → 返回规则引擎的冲突并列回答，不调用模型，`fallbackReason: "口径冲突由规则引擎按证据并列呈现"`。
4. 其余情况一律构建上下文并调用真实模型（即使 `entries.length === 0` 或规则引擎为 `no_hit`/`insufficient`）。

理由：普通对话（问候、通用知识、知识库无命中）不应被规则引擎的可解释性门槛阻断；敏感写入/删除仍先拦截，冲突证据保持规则引擎稳定输出。

### D2. 模型提示同时支持知识库引用与通用对话

- `MODEL_SYSTEM_PROMPT` 调整为：知识库问答与通用对话助手；优先依据提供资料并引用完整路径；资料不足或无相关资料时可基于通用知识回答，但必须说明不来自知识库，严禁编造知识库内容/编号/路径；越权系统指令仍禁止；末尾 `来源：` 行列出白名单路径，未引用任何资料时写 `来源：无`。
- 有知识库条目时注入 `buildModelContext` 摘要，并说明与问题无关时可忽略；无条目时提示“当前知识库中没有与问题相关的资料”，允许直接通用回答。
- `formatHistory` 将 `history` 最近 8 轮格式化为 `用户：...` / `助手：...`，每轮文本压缩空白并截断 800 字符，以「对话历史（用于理解当前问题的上下文）」段置于提示开头。

### D3. 新增 `general` 回答级别与解析规则

- `src/types.ts` 的 `AnswerLevel` 增加 `"general"`；`src/agent/evidence.ts` 将 `general` 加入允许无来源的级别，且不为其追加“已检索范围”段落（越权/不足/冲突仍保留）。
- `parseModelAnswer`：
  - 识别来源行时忽略「无/none/n/a/—/-」占位；记录是否出现非占位来源行。
  - 校验来源仅保留白名单内条目；无有效来源时返回 `level: "general"`、`flag: "通用回答（未引用知识库）"`，并附通用知识提醒告警；若模型提供了白名单外来源，追加「模型给出的来源不在只读白名单内，已忽略，不作为知识库依据」告警。
  - 正文解析前去除 Markdown 标题 `#` 前缀、`**粗体**` 标记与行内反引号，保留段落/列表/告警结构。
  - 有有效来源时保持 `level: "ok"`、`flag: "已由真实模型依据知识库回答"`。

### D4. 多轮历史透传与回退可观测

- `ChatTurn`（`role: "user" | "assistant"; text: string`）加入 `src/types.ts`；`answerWithModel` 的调用链（`ChatPaneCallbacks` → `WorkbenchView` → `WorkbenchHost` → `main.ts` → `ModelResponderOptions.history`）新增可选 `history` 参数，保持既有单元测试替身向后兼容。
- `ChatPane.submit()` 在推入当前用户消息之前，收集最近 8 轮 `role=user` 与已完成（`status=done` 且有文本）的 agent 消息，传给 `execute()`，仅在 `model.answer` 工具分支使用；CLI 模式继续依赖 `cliSessionId`。
- `ChatPane` 工具详情：模型成功时按 `answer.sources.length > 0` 显示「真实模型完成 · 核验来源 N 条」或「真实模型完成 · 通用回答（未引用知识库）」；回退时显示 `本地规则兜底 · <fallbackReason>`。`withFallback` 保持追加「真实模型不可用，已回退本地规则引擎：<reason>」告警。
- `styles.css` 增加 `.wb-flag.general`（中性底 + 边框）以匹配新级别。

### D5. 验证与留档

- 单测：`tests/model.test.ts` 更新无来源用例为 `general`、调整系统提示断言、新增通用对话/空知识库/多轮历史/越权与 no_hit 调用用例；`tests/ui.test.ts` 新增 CLI 真实输出、Agent 历史透传与通用回答标记渲染用例。
- 真机：在最大化 Obsidian 窗口的 demo 库（0 张记录卡）实测「介绍一下墨脱」与追问「那里有什么特产？」，确认工具详情与通用回答徽标，并保存截图。
- 文档：`docs/design/系统设计文档.md` 5.4 更新为“优先依据知识库、空/无相关资料可通用回答、支持多轮历史、通用回答标记无来源且不伪造”。

## Risks / Trade-offs

- [通用回答可能被误当作知识库结论] → 徽标明确「通用回答（未引用知识库）」+ 末尾告警 + 不展示来源卡片；有来源才显示 `ok` 与可点击来源。
- [模型幻觉引用不存在的路径] → 解析时仅保留白名单内路径并记录忽略告警，绝不生成假来源。
- [历史注入导致上下文/费用增长] → 仅取最近 8 轮，单条截断 800 字符；仅已完成消息进入历史。
- [空知识库仍发起网络模型调用] → 仅在用户开启 CLI 与真实模型时发生；关闭开关即回退规则引擎并显示「本地规则兜底 · 未启用」。
- [旧测试断言与新行为冲突] → 有意识更新无来源级别/系统提示/不调用模型等旧断言，并保留越权不调用模型断言。

## Migration Plan

无数据迁移；会话与消息 JSON 结构中 `answer.level` 允许新增值 `general`，旧会话中已有值保持不变。回滚方式为 revert 对应提交；回滚后新产生的 `general` 记录在旧代码中会按未知级别显示为默认样式，不影响加载。
