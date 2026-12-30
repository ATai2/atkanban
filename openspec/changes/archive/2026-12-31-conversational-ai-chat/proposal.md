# Proposal

## Why

Agent 模式此前的真实模型入口被规则引擎门槛卡住：只有规则引擎返回 `ok`（知识库命中且可作答）才调用真实模型，且知识库为空时直接返回「未检索到匹配资料」。在 `demo` 库（白名单记录卡 0 篇）中，用户问「介绍一下墨脱」这类普通问题永远得不到模型回答，看起来“无法正常对话”；同时每次请求都是独立 one-shot、不携带历史上下文，追问会失去上文，失败原因还显示为笼统的「本地规则兜底 · 未启用」。

## What Changes

- 放开 Agent 模式的模型调用门槛：只要启用 CLI 与真实模型，除越权请求与口径冲突外，任何用户问题都会调用真实模型，即使知识库为空或规则引擎未命中。
- 调整模型系统提示与解析逻辑：知识库资料优先引用；没有相关资料时允许基于通用知识回答，并标记为新的 `general` 级别与「通用回答（未引用知识库）」徽标；未引用任何有效来源时给出明确告警，忽略白名单外的伪造来源。
- 支持多轮上下文：提交问题时提取最近 8 轮已完成的用户/助手消息文本，随知识库快照一并注入模型提示；运行中/失败/停止的消息不进入历史。
- 保留证据边界：越权请求（写入、删除、系统命令等）由规则引擎直接拒绝且不调用模型；口径冲突由规则引擎并列呈现；模型关闭、失败、超时或返回不可解析结果时回退规则引擎并提示原因。
- 可观测性：`model.answer` 工具详情区分「真实模型完成 · 核验来源 N 条」「真实模型完成 · 通用回答（未引用知识库）」与「本地规则兜底 · 具体原因」。
- 同步系统设计文档、更新/新增自动化测试与真实 Obsidian 截图证据。

**Out of scope**：AI 对话页视觉、默认落页与 CLI 子进程展示（由 `ai-chat-experience` 跟踪）；知识库写入/草稿采纳；pi-agent 认证与模型选择；检索/冲突规则引擎自身算法（`src/agent/responder.ts` 保持不变）。

## Capabilities

### New Capabilities

- `ai-conversation`: Agent 模式下真实模型对话的行为契约，包括通用对话、知识库引用与通用回答标记、多轮上下文、失败回退与回归验证。

### Modified Capabilities

（无。）

## Impact

- 主要影响 `src/agent/modelResponder.ts`、`src/agent/evidence.ts`、`src/types.ts`、`src/views/ChatPane.ts`、`src/views/WorkbenchView.ts`、`src/views/host.ts`、`src/main.ts`。
- 文档与证据：`docs/design/系统设计文档.md`、`docs/acceptance/assets/2026-12-31/ai-chat-general-*.png`。
- 测试：`tests/model.test.ts`（更新旧断言并新增通用回答、空知识库、多轮历史、越权/无命中用例）与 `tests/ui.test.ts`（新增历史透传与通用回答渲染用例）。
- 兼容性：`AnswerLevel` 新增 `general`；`general` 无来源回答不追加“已检索范围”提示；无新增 npm 依赖。
