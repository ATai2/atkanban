# Design

## Context

- AI 对话页是工作台默认落页（三栏：左栏导航、中栏会话栏、右栏对话区），实现位于 `src/views/ChatPane.ts`、`src/views/SessionSidebar.ts`、`src/views/WorkbenchView.ts` 与 `styles.css`。
- 视觉基线：`docs/design/界面美化设计方案.md` 的 token 体系与 `docs/prototype/工作台界面原型.html`；验收环境为 Obsidian 1.16.2 桌面端，需在最大化窗口（1280×716 @2x）与 390px 视口核对。
- 关键事实：Obsidian 宿主 `app.css` 对 `button` 设置固定 `height: var(--input-height)`、背景、阴影与 `white-space: nowrap`，优先级高于单类选择器；此前 `styles.css` 只重置了 `font/color/cursor`，导致自定义按钮内容溢出。

## Goals / Non-Goals

**Goals:**

- 默认落页稳定为 AI 对话页，并修复所有可见错位/裁剪/重叠。
- 明确视觉主次（唯一实心主 CTA、文字级清空操作、可读禁用态）。
- CLI 模式展示真实 pi 子进程输出，错误提示可读。
- 对话页支持键盘、读屏与 390px 窄屏使用。

**Non-Goals:**

- 不改造 Agent 模式的通用对话与多轮上下文（由 `conversational-ai-chat` 负责）。
- 不改动会话持久化结构、知识库写入逻辑与 pi-agent 认证。
- 不重写 Obsidian 宿主组件，只在 `.wb-view` 范围内隔离样式。

## Decisions

### D1. 默认落页恢复为 AI 对话页

- `DEFAULT_VIEW = "ai"`（`src/views/WorkbenchPane.ts`），`WorkbenchView` 初始化与 `onOpen` 使用 `DEFAULT_VIEW`。
- 点击历史会话继续 `switchView("ai")`；驾驶舱通过左栏「总览与预警」进入。同步更新 `docs/design/系统设计文档.md` 的 D-03 与视图切换矩阵。

### D2. 中和宿主控件样式而非逐处对抗

- 在 `.wb-view` 下统一重置 `button:not(.clickable-icon)`：`box-shadow: none; background-image: none; text-shadow: none; height: auto; line-height: inherit; white-space: normal; text-align: inherit;`；不写 `min-height/background-color/padding` 以免压过组件类。
- `input:not(.clickable-icon)`、`textarea` 去除宿主阴影；组件级用 `.wb-view button.wb-btn-new`、`.wb-view button.wb-send-btn`、`.wb-view button.wb-sess-op` 等提高优先级并显式声明尺寸/背景。
- 修复 `.wb-sess-op`、`.wb-search-clear` 的固定 `height` 被全局 `height:auto` 覆盖的问题。

### D3. 会话条目与空态启动卡尺寸契约

- `.wb-view button.wb-sess-select`：`display:flex; flex-direction:column; gap:4px; width:100%; height:auto; min-height:58px; padding:9px 72px 9px 10px; border:0; background:transparent; text-align:left; line-height:1.45`。
- `.wb-sess-title`：`flex:none; display:block; font-size:13px; font-weight:500; line-height:1.45; overflow:hidden; text-overflow:ellipsis; white-space:nowrap`；`.wb-sess-meta` 同样 `flex:none`，消除 flex 压缩导致的标题裁剪。
- `.wb-sess-ops` 绝对定位 `right:6px; top:6px`、`transform:none`；活动项/hover/focus-within 与 `@media (hover:none)` 时显示；`.wb-view button.wb-sess-op` 26×26 居中，内联 14px `pencil`/`trash` SVG（`src/views/icons.ts`），保留 `data-rename`/`data-del`/`title`/`aria-label`。
- `.wb-view button.wb-start-card`：`display:flex; flex-direction:column; align-items:flex-start; gap:6px; height:auto; min-height:76px; padding:14px 16px; white-space:normal; line-height:1.45`；`b`/`span` 设为 block 并分别设 13px/1.45 与 12px/1.55；hover 仅边框强调色 + 1px 上移 + 标题强调色。
- 首张启动卡说明文案缩短为「列出阻塞链与优先处理项」，避免单字换行破坏卡片高度。

### D4. 主次按钮、顶栏、来源与输入区

- 主 CTA：`+ 新建对话` 36px 高实心强调色按钮；清空类 `.wb-link-btn` 透明底、hover 危险淡底；顶栏清空 `.wb-top-action` 透明底 30px 高；发送按钮 32px 高，禁用态用 `surface-2` + `muted` + 边框 + `opacity:1`。
- 顶栏：`ChatPane` 包裹 `.wb-topbar-inner`，限宽 `--wb-chat-max: 860px` 对齐正文；标题 14px 单行省略，左组 `min-width:0; flex:1 1 auto`；CLI 状态 `data-ok`/`data-err` 渲染 6px 圆点。
- 来源：`.wb-sources` 改 `grid-template-columns: repeat(auto-fill, minmax(200px, 1fr))`，标签跨列；`.wb-cite` 改为原生 `<button>` 卡片（标题 12px/500，路径 11.5px mono muted 单行省略）。
- 输入区：`.wb-composer:focus-within` 显示强调色边框 + `--wb-focus-ring`，textarea 自身取消 outline；工具栏按钮 28px 高幽灵样式、gap 6px（去掉 margin-right）；模式 `.cli` 使用强调色淡底。
- 新增 token：`--wb-chat-max`、`--wb-radius-chat`、`--wb-focus-ring`、`--wb-tint-accent/ok/warn/danger`；语义 flag 使用淡色底；`.wb-flag.general` 中性底 + 边框。

### D5. CLI 模式真实输出展示

- `ChatPane.submit()` 在 CLI 模式下不预先生成规则答案，使用占位 `cliAnswer()`（flag「CLI 任务已完成」）。
- `execute()` 的 `cli.run` 分支向 `runCli` 传入 `onChunk` 累积流式输出并在间隔 ≥80ms 时更新 `msg.text` 与渲染；完成后以 `result.output || result.stderr || streamed` 作为消息正文，跳过 Agent 模式的字符打字回放。
- 保留首轮 `--session-id`、续聊 `--session <cliSessionId>` 逻辑与 `cliSessionId` 持久化；错误提示改为可读文案，不再展示规则答案伪装 CLI 结果。
- `src/cli/runner.ts` 在退出码错误之前识别 `Provider finish_reason: content_filter`，返回「模型服务触发了内容过滤（content_filter），请换一种问法或稍后重试」。

### D6. 对话页可访问性与响应式

- `@ 引用` / `/ 命令` 增加 `aria-haspopup="dialog"` 与 `aria-expanded`（打开/关闭同步）；popover 面板 `role="dialog"`、打开聚焦首项、Esc 关闭并回焦触发按钮。
- 模式按钮增加 `aria-pressed`；消息区增加隐藏 `role="status" aria-live="polite"` 节点播报「正在生成/已完成/已停止/执行错误」；无输入时给字数提示加 `hidden`；底部提示精简。
- ≤640px：顶栏 `flex-wrap:wrap`、启动卡单列 `min-height:64px; padding:12px 14px`；≤980px 横向会话模式：会话条目 `min-height:56px; padding-right:92px`，操作按钮 36px、`top:10px; right:8px`。
- 验收采用真实 Obsidian 最大化窗口（截图证据存于 `docs/acceptance/assets/2026-12-31/ai-chat-*.png`）加 `tests/ui.test.ts` 回归断言。

## Risks / Trade-offs

- [全局按钮重置影响现有组件] → 重置不写 `min-height/background-color/padding`，组件类用 `.wb-view button.<class>` 提高优先级并显式声明尺寸。
- [宿主 `white-space:nowrap` 同样作用于 `<button class="wb-link">`] → 对 `.wb-issue-link` 等文本按钮显式 `white-space:normal` 并允许换行。
- [长标题/窄屏操作按钮占位] → 会话标题预留 72px 右内边距，顶栏标题 `min-width:0 + ellipsis`。
- [CLI 输出可能含 Markdown 标记] → 以纯文本转义渲染，不执行 HTML；模型/服务端内容过滤错误映射为可读提示，不重试或伪造结果。
- [旧测试断言固化旧行为] → 合理更新旧断言并新增回归用例，不削弱覆盖。

## Migration Plan

纯前端界面与 CLI 展示逻辑调整，无数据迁移；会话数据字段不变。回滚方式为 revert 对应提交。部署到本机测试库/演示库时需运行 `bun run build` 并复制 `main.js`、`manifest.json`、`styles.css`、`versions.json` 后完全重启 Obsidian。
