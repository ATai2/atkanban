# Proposal

## Why

用户明确要求默认落页保持 AI 对话页，但对话页此前存在多处可用性与信任问题：Obsidian 宿主 button 默认样式未被中和，导致会话历史标题纵向裁剪、编辑/删除图标错位、空态 6 张启动卡互相重叠；「新建对话」「清空」等按钮主次颠倒；顶栏、来源与输入区层级偏弱且缺少响应式；CLI 模式虽然真实启动了本机 `pi` 子进程，但界面展示的是本地规则引擎答案，真实 stdout 被丢弃。这些问题使 AI 对话页看起来“不好看”且让人怀疑 CLI 对话是假的。

## What Changes

- 默认落页固定回 AI 对话页（`DEFAULT_VIEW = "ai"`）：打开工作台即显示三栏融合的 AI 对话界面，点击历史会话保持/切回 AI；驾驶舱等作为二级工作台视图通过左栏进入。
- 中和 Obsidian 宿主对 `button` / `input` / `textarea` 的默认高度、阴影、背景与 `white-space: nowrap`，修复会话条目、启动卡与页面按钮的错位和裁剪。
- 修复会话栏：标题完整单行显示，重命名/删除按钮改为对齐的 26px 方形按钮与内联 SVG（铅笔/垃圾桶），活动项及 hover/键盘聚焦可见；「新建对话」恢复实心强调色主按钮，清空类恢复透明文字操作。
- 修复空态 6 张启动卡：`height: auto`、最小高度 76px、明确标题/说明行高，互不重叠并带 hover 抬升。
- 重做对话页层级：顶栏与正文 860px 列对齐、长标题省略、CLI 状态点；依据来源改为自适应网格与原生 `<button>` 卡片；composer 整框 `:focus-within` 高亮；发送禁用态高对比。
- CLI 模式展示真实 `pi` 子进程输出（流式/最终 stdout，空时用 stderr）作为消息正文，标记「CLI 任务已完成」并展示退出码、耗时与 CLI 版本；`content_filter` 失败给出可读错误提示。
- 补齐对话页可访问性与 390px 响应式：popover dialog 语义 / `aria-expanded` / Esc / 首项聚焦、模式按钮 `aria-pressed`、`aria-live` 状态播报、无输入时隐藏「0 字」。

**Out of scope**：Agent 模式通用对话、多轮上下文与来源标记（由 `conversational-ai-chat` 跟踪）；驾驶舱视觉与响应式（由 `align-home-visual-design` 跟踪）；知识库写入与草稿采纳逻辑；pi-agent 本身的认证与模型配置。

## Capabilities

### New Capabilities

- `ai-chat-page`: AI 对话页的默认落页、界面布局与错位修复、真实 CLI 输出展示、可访问性与响应式契约。

### Modified Capabilities

（无。）

## Impact

- 主要影响 `src/views/ChatPane.ts`、`src/views/SessionSidebar.ts`、`src/views/icons.ts`、`styles.css`、`src/cli/runner.ts`，以及 `tests/ui.test.ts`。
- 文档与证据：`docs/design/系统设计文档.md`、`docs/acceptance/assets/2026-12-31/ai-chat-*.png`。
- 不新增 npm 依赖；不改变会话数据字段结构（仍为 `id`/`title`/`time`/`cliSessionId`/`messages[]`）；默认落页变更需同步系统设计文档 D-03。
