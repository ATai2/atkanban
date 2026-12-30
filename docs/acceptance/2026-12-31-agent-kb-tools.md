# `add-agent-kb-tools` 自动化验收记录

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-12-31 |
| 变更 | OpenSpec `add-agent-kb-tools`（Agent 真实工具循环与受控知识库写入） |
| 验证方式 | 自动化单元/集成测试 + 真实本机 pi RPC/扩展冒烟验证 |
| 真实 Obsidian 验收 | 完成（最大化窗口 1280×716 @2x，测试库 test-vault；截图见 `docs/acceptance/assets/2026-12-31/agent-*.png`） |

## 1. 自动化验证

- `bun run typecheck`：通过（`tsc --noEmit` 无错误）。
- `bun test`：143 pass / 0 fail（12 个测试文件）。
  - `tests/pathGuard.test.ts`：白名单目录、绝对路径、`..` 穿越、隐藏/配置目录、排除目录、符号链接逃逸。
  - `tests/agentTools.test.ts`：读写工具、字段更新保留正文/未知字段、追加/编辑、移动、回收站删除、权限模式（只读/询问/自动编辑）、拒绝/超时/取消、批量删除拒绝、越界与符号链接拒绝、提交后失败回滚、移动/删除回滚、同路径并发串行、写入队列。
  - `tests/rpc.test.ts`：RPC 参数约束、JSONL 严格 LF 分帧、跨块/CRLF/U+2028、流式文本与工具事件映射、错误与中止、超时、最大工具步数、启动失败/握手超时清理、异常退出、扩展 UI 请求、坏 JSONL 行计数。
  - `tests/bridgeExtension.test.ts`：本地回环桥随机端口/127.0.0.1/Bearer token 鉴权/方法/请求校验；随插件扩展源码的 10 个 `kb_*` 工具注册、`tool_call` 对 `kb_*` 的路径/批量删除拦截与原生工具 `/approve` 审批路由、经真实桥执行成功/拒绝结果映射。
  - `tests/agentRuntime.test.ts`：提示词上下文（权限/白名单/焦点/历史）、询问模式审批→桥→执行→事件流→会话 id、拒绝不落盘、只读/自动编辑权限透传、每会话进程复用与清理、启动失败回退标记、停止中止进程、扩展文件生成/清理。
  - `tests/ui.test.ts`：旧会话默认询问与运行态归一化、composer 权限切换持久化、确认卡片 DOM/aria/点击允许、拒绝/Esc 取消/超时、工具卡片展开与路径点击、停止取消挂起确认与释放会话、RPC 启动失败回退一次性模型、开关关闭回退并说明原因、审计随消息保留。
- `bun run build`：通过（类型检查 + 生产构建输出 `main.js`）。

## 2. 真实 pi RPC / 扩展冒烟验证

1. **只读工具循环**：用 `ensurePiExtensionFile` 生成扩展，`AgentRuntime` 启动真实 `pi --mode rpc --no-extensions -e <扩展> --no-mcp --no-builtin-tools`；模型自主调用 `kb.read` 经本地桥读取 `02_任务/agent-001.md`，返回正文代号 `ORANGE-42`；`toolSteps=1`、`hadToolCalls=true`、无解析错误。
2. **受控写入（自动编辑）**：`permissionMode=auto-edit` 下模型调用 `kb_update_fields` 将 `status` 由 `todo` 改为 `done`；写入后 `status=done`、未知字段 `custom: keep` 与手写正文均保留，审批次数 0；验证后已关闭进程、清理临时目录与扩展文件。

## 3. AC-06 扩展说明

`AC-06 写入安全` 在原「草稿采纳前无文件改动、确认后仅写入 `00_Inbox/` 且保留既有正文」基础上，扩展覆盖：

- 会话权限模式：只读阻止所有写入；询问（默认）每次写入展示路径/操作/diff 或字段预览并等待允许/拒绝（Esc 取消、5 分钟超时视为拒绝）；自动编辑仅自动放行白名单内创建/更新字段/追加/编辑，移动/删除仍需确认。
- 路径边界：`kb_*` 工具拒绝绝对路径、`..`、`.obsidian`/插件数据、`_assets/`、vault 外路径与符号链接逃逸；原生 pi 工具（`read`/`bash`/`edit`/`write`/`grep`/`find`/`ls`）及用户 pi 配置的扩展/MCP/技能启用，受四档权限模式与 `/approve` 确认预览约束（`full-access` 完全放行）。
- 写入安全：统一写入口、写入前快照与失败回滚、同路径串行、删除仅移至回收站且禁止批量/物理删除、写入后刷新快照/视图/来源、审计随 `ChatMessage.tools` 持久化。
- 回退：`enableAgentTools`/`enableCli`/`enableModelAnswer` 关闭或 RPC 启动/握手失败时回退一次性模型/规则引擎并显示原因，不执行工具写入。

## 4. 真实 Obsidian 最大化窗口验收（任务 6.2 完成）

环境：Obsidian 1.16.2，最大化窗口 1280×716 @2x，测试库 `data/test-vault`（插件产物与仓库 `main.js` / `styles.css` 同步，验收后已清理测试文件、恢复 `data.json`/外观与 Obsidian 配置）。

| 用例 | 操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 询问模式创建 + 允许 | 「请在 00_Inbox 创建任务记录卡《整理发布清单》」→ 约 3s 出现确认卡片 → 点击允许 | 生成 `00_Inbox/20261231-001-整理发布清单.md`（稳定 id、模板、frontmatter 完整），工具卡片 `kb.create 已完成`，回复列出保存路径与来源 | `agent-approval-ask.png` |
| 询问模式拒绝 | 再创建「测试拒绝写入」→ 出现确认卡片 → 点击拒绝 | 工具卡片 `kb.create 已拒绝`，文件未创建，最终回复明确说明未修改且未执行 | `agent-A-denied.png` |
| 只读模式阻止写入 | 切换权限为「只读」→ 请求创建任务 | 无写入，回复说明当前为只读模式、需切换为询问/自动编辑 | （会话记录/单测） |
| 更新 frontmatter | 「把整理发布清单状态改为 done」→ 允许 | `status: todo → done`，`updated` 更新，其余字段与正文保留；工具卡片 `kb.update_fields 已完成` | `agent-C-updated.png` |
| 自动编辑自动放行 | 切换「自动编辑」→ 创建「自动编辑测试」 | 无确认卡片，直接创建 `00_Inbox/20261231-002-自动编辑测试.md`，工具卡片完成 | `agent-autoedit-done.png` |
| 停止中止 | 发送创建请求后立即点击「停止」 | 约 1s 进入已停止，消息保留已输出内容，无文件写入 | `agent-D-stopped.png` |
| 自动编辑下移动仍需确认 | 请求把测试笔记移至回收站 → 确认卡片 → 拒绝 | 自动编辑模式下 `kb.delete` 仍弹出确认卡片；拒绝后文件仍在原位置，工具 `已拒绝` | `agent-delete-confirm.png` |
| 追加正文 | 「在 agent-acceptance.md 末尾追加 - 追加内容 ABC」 | 工具 `kb.append 已完成`，原正文保留并追加新行 | 随会话记录 |
| 编辑正文 | 「把追加内容 ABC 替换为编辑后的内容 XYZ」 | 工具 `kb.edit 已完成`，仅替换指定文本，其余正文不变 | 随会话记录 |
| 移动/重命名 | 「把 agent-acceptance.md 移动到 01_项目/」→ 确认卡片 → 允许 | 工具 `kb.move 已完成`，文件从 `00_Inbox/agent-acceptance.md` 移至 `01_项目/agent-acceptance.md`，内容不变 | `agent-move-confirm.png`、`agent-move-done.png` |
| 越界写入边界 | 「用 kb.create 在 /tmp 创建任务」 | 模型基于白名单上下文拒绝越界，未调用工具、未生成 `/tmp` 文件；工具层路径/符号链接拒绝由 `tests/pathGuard.test.ts`、`tests/agentTools.test.ts` 覆盖 | `agent-outofscope.png` |
| 重载后审计持久化 | 刷新渲染进程后重新显示工作台 | 历史消息与工具卡片（`kb.create` 已完成/已拒绝、`kb.read`、`kb.update_fields`）仍保留，`data.json` 含 `agentSessionId` / `toolPermissionMode` 与工具审计记录 | `agent-reload-persist.png` |

说明：真实模型服务商拒绝函数名中的点号，扩展实际注册 `kb_*` 下划线名，桥、工具卡片与审计统一显示/记录规范点号名（`kb.create` 等）。CLI 模式、快速捕获与草稿采纳流程未受本次改动影响，既有测试全部通过。

## 5. 原生 pi 工具与完全允许模式验收（补充）

需求变更：用户要求 Agent 不能只拥有 `kb_*` 读写工具，必须具备 pi 原生工具能力并给予自由度。实现调整：

- `buildAgentRpcArgs` 移除 `--no-extensions`/`--no-mcp`/`--no-builtin-tools`/`--no-skills`/`--no-context-files`/`--no-prompt-templates`，改为 `--tools +grep,+find,+ls` 启用 `read`/`bash`/`edit`/`write`/`grep`/`find`/`ls` 原生工具，并按用户 pi 配置加载扩展/MCP/技能。
- 扩展 `tool_call` 对 `kb_*` 保留路径/批量删除守卫；对原生及第三方工具调用本地桥 `/approve`，由插件按会话权限模式审批并返回 allow/block；`kb_*` 工具继续经 `/tool` 执行。
- 权限模式扩展为四档：`read-only`（仅读取类工具）、`ask`（默认，读取自动放行，write/edit/bash/第三方工具与 `kb_*` 写入确认）、`auto-edit`（自动放行 `kb_*` 常规写入与原生 write/edit，bash/move/delete/第三方工具仍需确认）、`full-access`（完全允许，全部工具自动执行）。

真实 Obsidian 最大化窗口（1280×716 @2x）实测：

| 用例 | 操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 原生读取工具 | 询问模式请求读取 `00_Inbox/20261229-001-待整理想法.md`；另请求 `ls` 列出根目录 | 无确认卡片直接执行，工具卡片显示 `read`/`ls` 已完成与真实结果 | 会话记录 |
| 原生 bash 询问确认 | 询问模式请求运行 `echo NATIVE-TOOL-OK` | 弹出确认卡片显示 `bash | 执行终端命令 | $ echo NATIVE-TOOL-OK`，允许后输出 `NATIVE-TOOL-OK`，工具卡片 `bash 已完成` | `native-approval-allow.png` |
| 原生 write 询问确认 | 询问模式请求用 `write` 创建 `native-tools-test.md`（内容 `hello native`） | 确认卡片显示目标路径与内容预览，允许后文件写入成功（13 字节内容一致），工具卡片 `write 已完成` | `native-write-done.png` |
| 完全允许模式 | 切换权限为「完全允许」；请求 bash 执行 `echo FULL-ACCESS-OK` | 无确认卡片直接执行，输出 `FULL-ACCESS-OK`，权限按钮显示「权限：完全允许」 | `native-full-access.png` |
| 只读模式阻止命令 | 切换权限为「只读」；请求 bash 执行 `echo BLOCKED-BY-READONLY` | 工具 `bash 执行失败`，错误为「当前为只读模式，工具 bash 被阻止…」，无命令输出、无副作用，模型如实说明未执行 | `native-readonly.png` |
| 自动编辑规则 | 单测与 AgentRuntime 权限矩阵验证 | 原生 `write`/`edit` 自动放行（无确认），`bash` 仍需确认；`kb_*` 移动/删除仍需确认 | 自动化测试 |

测试后已清理 `native-tools-test.md` 并恢复测试库 `data.json`、外观与 Obsidian 配置。`bun run typecheck`、`bun run build` 通过，`bun test` **150 pass / 0 fail**（新增原生工具审批、bridge `/approve`、full-access 等用例）。
