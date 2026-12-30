# Design

## Context

- 现状：`src/agent/tools.ts` 的 `planTools` 按问题类型预排工具展示；`ChatPane.execute()` 对 `kb.list_scope`/`kb.search`/`kb.read`/`kb.aggregate`/`draft.create`/`model.answer`/`cli.run` 是硬编码分支；`modelResponder.ts` 用 `pi --no-session --no-tools ... -p` 做一次性回答，系统提示禁止写入。Agent 模式没有真实工具调用循环，无法管理知识库。
- `src/kb/writer.ts` 已有 `safeUpdateFields`（`Vault.process` 只改 frontmatter）、`createDraftCard`/`createQuickCapture`（稳定 id、模板、白名单校验）等写入基础。
- 本机 pi-agent（v1.12.0）支持：`--mode rpc` 双向 JSONL 协议（`prompt`/`abort`/`get_state` 等命令 + `message_update`/`tool_execution_*` 事件）、扩展 API（`registerTool` 自定义工具、`pi.on("tool_call")` 可拦截/确认、`ctx.ui.confirm` 通过 RPC `extension_ui_request/response` 进行对话框交互）、`--no-extensions` 配合显式 `-e <path>` 加载扩展、`--no-builtin-tools`/`--no-mcp`/`--tools` 精确控制可用工具。
- 安全基线：系统设计文档 4.2 写入契约（`kb_*` 经统一写入口、保留未知字段与正文、失败回滚）、5.1 工具契约（工具字段 `id/name/args/status/duration/detail/error`）、6 非功能要求（离线、数据安全、可测试）。用户在实施后明确要求 Agent 具备 pi 原生工具能力并给予自由度，因此原生工具（含 `bash`/`write`/`edit`）与用户 pi 配置的扩展/MCP/技能启用，由权限模式与 `/approve` 审批网关约束，而非只暴露 `kb_*` 工具。
- 相关规格：`openspec/specs/ai-conversation/spec.md`、`openspec/specs/ai-chat-page/spec.md`、`openspec/specs/workbench-visual-design/spec.md`。

## Goals / Non-Goals

**Goals:**

- 用真实模型 + 工具循环替代预排工具展示，让 Agent 能读、建、改、整理知识库笔记，并可使用 pi 原生工具自由完成文件与命令任务。
- 提供对标 Claudian 的代理体验：工具卡片、写入/命令 diff 与确认、四档权限模式（只读/询问/自动编辑/完全允许）、可中止、审计与失败回滚。
- `kb_*` 工具严格守住知识库白名单与写入契约；原生工具经统一审批网关按权限模式运行。
- 保持现有 CLI 模式、草稿采纳、快捷捕获与通用问答能力不回归；工具运行不可用时优雅回退。

**Non-Goals:**

- 不对原生 `bash`/MCP/用户扩展施加插件级路径白名单（完全允许模式下由用户承担操作风险，其他模式通过确认卡片预览）。
- 不做多 Agent 协作、远程同步、完整 checkpoint/undo 时间线（仅做单次 `kb_*` 写入前快照/失败回滚）。
- 不修改现有规则引擎检索/冲突算法与 CLI 子进程展示契约；不改动 Obsidian 主题与视觉体系。

## Decisions

### D1. 以 pi RPC 模式作为 Agent 工具运行时（启用原生工具）

- Agent 模式不再使用一次性 `--no-tools` 调用：插件为当前对话会话启动 `pi --mode rpc --extension <plugin-extension> --tools +grep,+find,+ls --thinking off` 子进程，启用 pi 原生 `read`/`bash`/`edit`/`write` + `grep`/`find`/`ls`，并按用户 pi 配置加载扩展/MCP/技能/上下文/提示模板（不再传 `--no-*` 限制）；同时显式加载插件生成的扩展（注册 `kb_*` 工具并通过 `tool_call` 做原生工具审批），通过 JSONL 收发。
- 命令：`prompt` 发送用户问题与上下文摘要（工作台将知识库快照/白名单/系统指令注入系统提示或首条消息）；`abort` 或 `SIGTERM` 中止当前运行；监听 `message_update` 流式文本、`tool_execution_start/update/end`、`extension_ui_request`、`agent_settled` 等事件并映射为消息/工具卡片状态。
- 进程生命周期：每个活动会话按需启动并在切换/卸载/空闲超时后清理；持久化 `agentSessionId`（可选字段）以便恢复对话；解析失败/启动失败/设置关闭时回退现有一次性模型或规则引擎并给出告警。
- 理由：复用 pi 的模型认证、多步工具循环与 RPC 事件流，无需在插件内重造 LLM 工具调用协议；同时用扩展/桥接把工具执行收回插件侧。

### D2. 本地桥 + 扩展：`kb_*` 走统一写入层，原生工具走审批网关

- 插件启动仅监听 `127.0.0.1` 随机端口的本地 HTTP/JSON 桥，每次会话生成一次性 Bearer token；扩展注册 `kb_*` 工具并通过 `/tool` 调用桥（不直接读写 KB 文件系统）；同时通过 `pi.on("tool_call")` 将原生 `read`/`bash`/`edit`/`write`/`grep`/`find`/`ls` 及 MCP/扩展工具路由到 `/approve` 端点按权限模式审批（原生工具本身由 pi 进程执行）。
- 桥暴露工具端点（工具名沿用并扩展现有命名）：
  - 读取类：`kb.list_scope`、`kb.search`、`kb.read`、`kb.aggregate`（基于快照/白名单读取，与现有契约一致）。
  - 写入类：`kb.create`（调用 `createDraftCard` 同类逻辑，模板 + 稳定 id + 白名单目录）、`kb.update_fields`（`safeUpdateFields`/`Vault.process` 仅改指定字段）、`kb.append`（追加正文）、`kb.edit`（按 `oldText`/`newText` 或替换片段编辑，保留其余正文）、`kb.move`（白名单内移动/重命名）、`kb.delete`（移至 Obsidian 回收站/`.trash`，不物理删除）。
  - 原生工具与用户 pi 配置的扩展/MCP/技能保持启用；`draft.create` 保留给规则引擎兼容路径。
- 路径校验：`kb_*` 工具使用 `path.posix` 规范化后必须位于白名单目录/模板目录，拒绝绝对路径、`..`、`.obsidian`、插件数据、vault 外路径、符号链接逃逸、批量/物理删除；原生工具不做插件级路径白名单，改由权限模式与 `/approve` 确认卡片把关（`read-only` 阻止写与命令、`ask`/`auto-edit` 对写入/命令/第三方工具确认、`full-access` 放行）。
- 理由：`kb_*` 写入必须走 Obsidian `Vault` API 才能保持元数据缓存、`Vault.process` 原子性、模板/稳定 id 与一致性；原生工具提供 Claudian 式自由度（bash、任意文件读写、grep/find/ls、MCP），通过插件审批网关保持透明与可控。

### D3. 权限模式与确认交互（对标 Claudian）

- 会话级 `toolPermissionMode: "read-only" | "ask" | "auto-edit" | "full-access"`（默认 `ask`），持久化在 `ChatSession` 可选字段；composer 权限按钮显示「权限：只读/询问/自动编辑/完全允许」并循环切换；旧会话缺省视为 `ask`。
- 执行规则：
  - `read-only`：允许原生 `read`/`grep`/`find`/`ls` 与 `kb_*` 读取；阻止 `write`/`edit`/`bash`、`kb_*` 写入、MCP/第三方工具。
  - `ask`：读取自动放行；原生 `write`/`edit`/`bash` 与未知/第三方/MCP 工具在 `tool_call` 阶段经 `/approve` 请求审批，插件渲染确认卡片（路径/命令、操作类型、内容或 diff 预览）；`kb_*` 写入同样确认。允许后执行，拒绝/超时/取消返回明确错误给模型。
  - `auto-edit`：自动放行白名单内 `kb.create`/`kb.update_fields`/`kb.append`/`kb.edit` 与原生 `write`/`edit`；`kb.move`/`kb.delete`、原生 `bash` 与第三方/MCP 工具仍需确认。
  - `full-access`：所有工具自动执行无需确认（`kb_*` 仍执行白名单/批量删除拦截与审计；原生 `bash` 可执行任意命令）。
  - 确认超时（5 分钟）视为拒绝；用户点击停止时挂起确认一并取消。
- 确认实现：插件桥在工具执行请求上挂起 Promise，扩展侧 `tool_call` 可用 `ctx.ui.confirm`/插件确认卡片通道等待；实际以插件 UI 卡片为主（便于展示 diff），RPC `extension_ui_request` 仅用于必要的简单提示。
- 理由：Claudian/Claude Code 的核心体验是可感知的工具调用 + 写入前许可；三档模式覆盖安全默认与高频编辑效率。

### D4. 审计、回滚、并发与快照刷新

- 每次工具调用生成/更新 `ToolCall`（扩展 `ToolName` 类型：新增 `kb.create`、`kb.update_fields`、`kb.append`、`kb.edit`、`kb.move`、`kb.delete` 等；增加 `awaiting_approval`、`denied` 状态或等价状态枚举），持久化到 `ChatMessage.tools`。
- `kb_*` 写入前读取并保存原内容快照；写操作通过插件内单飞队列按路径串行；写入失败时恢复原内容（或依赖 `Vault.process` 失败不提交），错误写入工具卡片并返回模型；成功后调用 `getSnapshot`/刷新视图/更新 sidebars；原生写入/命令由 Obsidian vault 事件自动触发快照刷新与视图更新。
- 工具结果返回摘要而非全文件内容，防止上下文膨胀；长度截断策略与现有工具结果保持一致。
- 停止/中止：`abort` 命令 + 终止子进程 + 取消挂起确认；未完成工具标记 `stopped`，已完成写入保留并记录。

### D5. 兼容与回退

- 保留 `enableCli`/`enableModelAnswer` 开关语义：关闭时走现有一次性模型或规则引擎；新增可选设置/开关（如 `enableAgentTools`，默认开启）用于在 RPC 扩展不可用时禁用新运行时并回退。
- CLI 模式（`cli.run` 子进程）保持现有实现与展示契约；草稿采纳、快速捕获、规则引擎回答均保持原路径。
- `ai-conversation` 规格的变更：原「越权请求由规则引擎直接拒绝且不调用模型」更新为「超出工具边界或高风险操作由工具层拒绝并给出合法替代；普通知识库写入通过受控工具执行」，保留空知识库/无命中通用对话与口径冲突规则引擎并列呈现。
- 文档同步：`docs/design/系统设计文档.md`（D-06 AI 调用边界、4.2 写入契约、5.1 工具契约、5.4 模型替换点、AC/待确认事项）与 `docs/design/AI工作入口设计方案.md` 中“默认只读”表述更新为“默认只读 + 可授权工具写入”。

### D6. 可测试性设计

- 桥与工具执行层注入 `VaultLike`/模型运行时接口，使用内存 Vault 测试 create/update/append/edit/move/delete 与路径校验、回滚、并发、四档权限模式；`/approve` 端点与原生工具（read/write/edit/bash/grep/find/ls）审批矩阵单测覆盖；真实 Obsidian 验收验证原生 `ls`/`bash`/`write` 与四档权限行为。
- RPC 运行时支持注入 fake process/事件流（JSONL fixture），测试 `prompt`/`abort`、工具事件映射、扩展确认、错误/超时与回退。
- 真实 Obsidian 验收：最大化窗口覆盖创建/编辑/拒绝/越界/停止/重载持久化，并截图留档。

## Risks / Trade-offs

- [pi RPC/扩展版本兼容性] → 启动时探测 `pi --version`/RPC 握手失败则回退旧模式；扩展接口按当前 v1.12.0 文档实现并加版本兼容测试。
- [本地桥被本机其他进程访问] → 仅绑定 127.0.0.1 随机端口 + 一次性 token + Origin/路径校验；插件卸载/会话结束立即关闭并清空 token。
- [确认卡片与工具执行竞态/超时] → 挂起 Promise 带超时与取消信号；拒绝/超时/中止都返回明确工具错误，不留下悬挂状态。
- [写入绕过 Vault 导致缓存不一致] → 不启用 pi 内置 write/edit/bash，所有写入经桥调用插件 Vault API；写入后刷新快照并监听 vault 事件。
- [工具循环成本与失控] → 每轮限制最大工具步数（如 20 步）与超时；展示工具卡片供用户随时停止；拒绝/失败结果回传模型避免死循环。
- [旧测试依赖 planTools 静态链] → 保留规则模式兼容路径与既有测试，新增测试覆盖模型驱动工具选择；有意识更新相应 UI 断言。
- [用户对安全边界的预期] → 默认 `ask` 模式、删除/移动强制确认、批量删除拒绝，并在文档/设置中明确说明能力边界。

## Migration Plan

无破坏性数据迁移；`ChatSession` 新增可选字段（`agentSessionId`、`toolPermissionMode`，缺省视为旧会话默认值），`ToolName`/工具状态新增枚举值向后兼容旧会话展示（未知状态渲染为默认/已停止）。可先通过 `enableAgentTools` 开关灰度并保留回退路径。回滚方式为 revert 对应提交并关闭开关，既有会话数据仍可被旧版本读取（忽略未知字段）。
