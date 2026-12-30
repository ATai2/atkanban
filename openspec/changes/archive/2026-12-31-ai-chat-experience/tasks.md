# Tasks

## 1. 默认落页与宿主样式隔离

- [x] 1.1 将默认视图恢复为 AI 对话页（`DEFAULT_VIEW = "ai"`），同步 `WorkbenchView` 初始化/`onOpen` 与系统设计文档 D-03、视图切换矩阵，验证：重载后默认激活「知识库 Agent 对话」且点击会话回到 AI 视图
- [x] 1.2 在 `.wb-view` 下新增宿主控件重置（`box-shadow`/`background-image`/`text-shadow` 去除，`height:auto`、`line-height:inherit`、`white-space:normal`、`text-align:inherit`），并修正 `.wb-sess-op`/`.wb-search-clear` 固定高度优先级，验证：`tests/ui.test.ts` 断言重置规则存在
- [x] 1.3 提高组件级选择器优先级恢复主次按钮（`.wb-btn-new` 实心强调色 36px、`.wb-link-btn` 透明文字操作、`.wb-top-action` 透明底、`.wb-send-btn:disabled` 高对比），验证：源码/CSS 断言与真实截图通过

## 2. 会话栏、启动卡与图标

- [x] 2.1 修复会话条目裁剪：`.wb-sess-select` 设为 `height:auto; min-height:58px; padding:9px 72px 9px 10px; flex column`，`.wb-sess-title`/`.wb-sess-meta` 设 `flex:none` 与单行省略，验证：真实截图中标题完整显示且无重叠
- [x] 2.2 会话操作按钮改为 `top:6px; right:6px` 的 26×26 方形按钮，`icons.ts` 新增 `pencil`/`trash` 路径，`SessionSidebar.ts` 替换文本图标并保留 `data-*`/`aria-label`，活动项、hover、focus-within 与触屏常显，验证：放大截图图标居中且与标题行对齐
- [x] 2.3 修复空态 6 张启动卡：`height:auto; min-height:76px; padding:14px 16px`，`b`/`span` 显式 block 与行高，hover 抬升，缩短首卡文案避免单字换行，验证：真实截图中两行卡片不重叠且行高一致
- [x] 2.4 会话栏细节统一：激活态左侧 2px 强调线 + 600 字重、搜索框 34px 聚焦边框 + 柔光环、空态使用 `emptyState()`、间距基线统一，验证：渲染断言与截图通过

## 3. 顶栏、来源、输入区与可访问性

- [x] 3.1 顶栏包裹 `.wb-topbar-inner` 限宽 860px 对齐正文，标题 14px 单行省略，CLI 状态增加就绪/错误状态点，≤640px 允许换行，验证：80 字长标题实测不挤出右侧按钮
- [x] 3.2 依据来源改为自适应网格与原生 `<button class="wb-cite">` 卡片（标题/路径主次，路径单行省略），支持 Enter/Space 打开抽屉，验证：真实 Obsidian 键盘 Enter 实测打开溯源抽屉
- [x] 3.3 composer 整框 `:focus-within` 高亮并移除 textarea 内部 outline；工具栏按钮改幽灵样式 28px、gap 6px，模式 `.cli` 淡强调底；无输入隐藏「0 字」并精简底部提示，验证：`tests/ui.test.ts` 断言通过
- [x] 3.4 补齐 popover dialog 语义、`aria-haspopup`/`aria-expanded`、Esc 关闭回焦；模式按钮 `aria-pressed`；新增 `aria-live="polite"` 状态播报；`wb-flag.general` 样式，验证：真实交互与单测通过
- [x] 3.5 补齐 980/640/390 响应式规则（横向会话操作按钮 36px、启动卡单列紧凑、顶栏换行），验证：390px 实测无横向溢出、工具栏与发送不重叠

## 4. CLI 真实输出与错误提示

- [x] 4.1 修复 CLI 模式误显示规则引擎答案：`submit()` 使用 CLI 占位答案，`execute()` 通过 `onChunk` 流式累积并以真实 stdout/stderr 作为消息正文，完成后标记「CLI 任务已完成」并跳过 Agent 打字回放，验证：`tests/ui.test.ts` 新增用例断言真实 CLI 输出覆盖
- [x] 4.2 `runner.ts` 识别 `Provider finish_reason: content_filter` 并返回可读中文错误，验证：真实失败用例与单测通过
- [x] 4.3 真实 Obsidian + demo 库实测「发起 CLI 任务」展示真实 pi 输出（9.4s、退出码 0、CLI v1.12.0、`cliSessionId` 持久化），验证：截图 `ai-chat-cli-real-output-dark-1280.png` 已留档

## 5. 验证与留档

- [x] 5.1 更新 `docs/design/系统设计文档.md`（默认入口、对话区规范、CLI 展示与可访问性），验证：文档与实现一致
- [x] 5.2 运行 `bun run typecheck`、`bun run build` 与 `bun test`，验证：全部通过（93 项测试通过）
- [x] 5.3 在最大化 Obsidian 窗口截取 AI 对话页空态/对话态（深/浅 1280px）与 390px 截图，保存至 `docs/acceptance/assets/2026-12-31/`，验证：会话标题、操作图标、启动卡、来源与输入区逐项核对通过
