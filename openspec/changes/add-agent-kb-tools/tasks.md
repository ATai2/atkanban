# Tasks

## 1. 数据契约与规格同步

- [x] 1.1 扩展 `src/types.ts`：`ToolName` 增加 `kb.create`、`kb.update_fields`、`kb.append`、`kb.edit`、`kb.move`、`kb.delete`；工具状态增加 `awaiting_approval`/`denied`（或等价枚举）；`ChatSession` 增加可选 `agentSessionId`、`toolPermissionMode`（默认 `ask`）；`WorkbenchSettings` 增加 `enableAgentTools` 开关；验证：`bun run typecheck` 通过且旧会话加载兼容
- [x] 1.2 更新 `openspec/changes/add-agent-kb-tools/specs/ai-conversation/spec.md` 与 `docs/design/系统设计文档.md`、`docs/design/AI工作入口设计方案.md` 中的 AI 调用边界/写入契约/工具契约描述，验证：文档描述与实现任务一致
- [x] 1.3 同步更新 `README.md` 功能说明与验收项（工具权限模式、受控写入）；验证：文档存在且无“AI 一律只读”矛盾表述

## 2. pi RPC 运行时与扩展

- [x] 2.1 新增 pi RPC 适配层（如 `src/agent/rpcRuntime.ts`）：按会话启动 `pi --mode rpc --no-extensions --extension <guard> --no-mcp --no-builtin-tools` 子进程，支持 `prompt`/`abort`/`get_state`、JSONL 行解析、事件流（`message_update`/`tool_execution_start|update|end`/`extension_ui_request`/`agent_settled`）与进程清理（切换/卸载/超时/停止）；验证：fake process 单测覆盖事件映射与中止
- [x] 2.2 新增随插件打包的 pi 扩展（guard/tools 扩展）：通过 `registerTool` 注册 `kb.list_scope`、`kb.search`、`kb.read`、`kb.aggregate`、`kb.create`、`kb.update_fields`、`kb.append`、`kb.edit`、`kb.move`、`kb.delete`，全部经本地桥调用插件；`tool_call` 阶段做基础路径拦截与确认回调；验证：扩展可被 pi `-e` 加载且工具清单不含 bash/网络/MCP
- [x] 2.3 实现插件本地回环桥（仅 127.0.0.1 随机端口 + 会话 token）：端点携带工具名/参数，统一返回结构化成功/失败结果；进程/插件关闭时关闭桥；验证：未携带 token 或非法方法被拒绝
- [x] 2.4 在 `ChatPane.execute`/Agent 模式接入 RPC 工具循环替代预排工具链：根据事件实时更新工具卡片与流式文本；最终回复基于工具结果生成并汇总变更文件；保留 `planTools` 仅用于规则兼容/CLI 路径；验证：mock RPC 单测覆盖多步工具循环与最终回复
- [x] 2.5 启用 pi 原生工具与用户 pi 配置：`buildAgentRpcArgs` 移除 `--no-extensions`/`--no-mcp`/`--no-builtin-tools`/`--no-skills`/`--no-context-files`/`--no-prompt-templates`，改为 `--tools +grep,+find,+ls` 启用 `read/bash/edit/write/grep/find/ls` 原生工具，验证：RPC 参数单测与真实 Obsidian 工具调用通过
- [x] 2.6 扩展 `tool_call` 与本地桥新增 `/approve` 端点：原生/MCP/第三方工具经扩展回调插件审批并返回 allow/block，KB 工具继续走 `/tool`，验证：bridge/extension 与 AgentRuntime 权限矩阵单测通过

## 3. 知识库工具与安全写入

- [x] 3.1 扩展 `src/kb/writer.ts`/`src/main.ts`：实现 `create`（复用草稿创建的模板/稳定 id/白名单逻辑）、`append`、`edit`（按片段替换或内容更新，保留其余内容）、`move`（白名单内移动/重命名并保持可解析）、`delete`（移至 Obsidian 回收站或 `.trash`，拒绝物理删除）；验证：内存 Vault 单测覆盖各操作与 `safeUpdateFields` 行为一致
- [x] 3.2 实现 `kb_*` 路径与操作边界校验：规范化路径、白名单目录（含模板/复盘等）、拒绝绝对路径/`..`/`.obsidian`/插件数据/vault 外路径/符号链接逃逸；拒绝批量删除；原生 pi 工具经 `/approve` 权限网关按模式放行/确认/阻止（见 2.5/2.6/4.5）；验证：路径穿越/符号链接/越界与原生审批单测均通过
- [x] 3.3 实现写入审计、回滚与并发队列：写入前保存原内容快照、失败时回滚/保持原样、同路径写入串行化、成功后刷新快照与视图；工具调用记录随 `ChatMessage.tools` 持久化；验证：失败回滚/并发串行/重载后审计保留单测通过

## 4. 权限模式与确认交互

- [x] 4.1 实现会话级工具权限模式（`read-only`/`ask`/`auto-edit`，默认 `ask`），并在 composer 显示当前模式与切换控件（Agent · 只读/询问/自动编辑）；权限模式持久化到会话数据；验证：旧会话默认 `ask`，切换后重载保持
- [x] 4.2 实现确认卡片/弹窗：展示工具名、目标路径、操作类型、字段变更或 diff 预览（移动/删除显示源与目标），提供允许/拒绝按钮并支持 Esc 取消、焦点陷阱与 aria 语义；实现超时视为拒绝；验证：DOM 测试 + 真实键盘操作通过
- [x] 4.3 按模式执行权限规则：只读阻止所有写工具；询问每次写入需确认；自动编辑放行白名单内 create/update_fields/append/edit，move/delete 仍需确认；拒绝返回明确工具错误给模型并使其如实说明未执行；验证：各模式单测与真机交互通过
- [x] 4.4 工具卡片状态完善：支持等待确认/执行中/已完成/已失败/已拒绝/已停止，可展开参数与结果、点击文件路径打开笔记；工具执行期间显示停止按钮并阻止重复发送；停止时中止 RPC/进程并取消挂起确认；验证：UI 单测与真实停止用例通过
- [x] 4.5 新增「完全允许」（`full-access`）权限模式并调整各模式对原生工具的策略（只读允许 read/grep/find/ls；询问确认 write/edit/bash/第三方工具；自动编辑放行 write/edit、仍确认 bash/move/delete）与 composer 按钮样式/持久化，验证：权限矩阵单测与真实 Obsidian 四档模式实测通过

## 5. 回退与兼容

- [x] 5.1 实现运行时不可用/关闭时的回退：RPC 启动或握手失败、`enableCli`/`enableModelAnswer`/`enableAgentTools` 关闭时回退现有一次性模型/规则引擎，并在告警中说明原因，不发起任何工具写入；验证：回退单测与开关关闭场景通过
- [x] 5.2 保持 CLI 模式、草稿采纳、快速捕获、规则引擎冲突/拒绝路径可用；同步调整既有测试中对预排工具链的断言；验证：既有测试全部通过且新增 Agent 工具循环测试覆盖

## 6. 测试、文档与真实验收

- [x] 6.1 补充自动化测试：路径/权限/写入/回滚/并发/RPC 事件/工具卡片与确认交互/回退；运行 `bun run typecheck`、`bun run build`、`bun test`；验证：全部通过且无回归
- [x] 6.2 在真实 Obsidian 最大化窗口验收：创建任务卡、更新 frontmatter、追加/编辑正文、移动/删除确认、只读拒绝、询问拒绝/允许、越界路径拒绝、停止中止、重载后审计持久化；验证：截图保存至 `docs/acceptance/assets/<date>/` 并记录验收结果
- [x] 6.3 更新系统设计文档 AC/验收记录（AC-06 写入安全扩展为受控 Agent 工具写入）与 README；验证：文档与实现一致，提交并推送
- [x] 6.4 原生工具真实 Obsidian 最大化窗口验收：`read`/`ls` 自动读取、询问模式 `bash`/`write` 确认卡片与允许执行、`full-access` 无确认执行 `bash`、`read-only` 阻止 `bash`，并留档截图；验证：截图 `docs/acceptance/assets/2026-12-31/native-*.png` 与验收记录更新
