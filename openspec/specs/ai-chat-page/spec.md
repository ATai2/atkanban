# ai-chat-page Specification

## Purpose

定义 AI 对话页作为默认落页时的界面布局、视觉一致性、真实 CLI 输出展示、可访问性与响应式契约，确保桌面与窄屏下控件不错位、主次清晰，且 CLI 模式展示真实子进程结果。

## Requirements

### Requirement: 默认打开 AI 对话页

工作台打开时 SHALL 默认激活 AI 对话页（左栏导航、中栏会话栏、右栏对话区三栏融合），并在左栏「知识库 Agent 对话」标注 `aria-current="page"`；点击任一历史会话 MUST 保持或切换到 AI 对话页；驾驶舱等工作台视图 MUST 仅通过左栏菜单进入。

#### Scenario: 打开工作台默认落页
- **WHEN** 用户在 Obsidian 中打开或重载工作台视图
- **THEN** 左侧激活项为「知识库 Agent 对话」，中栏会话列表与右栏对话区同时显示，不显示驾驶舱 KPI/图表

#### Scenario: 点击历史会话回到 AI 对话
- **WHEN** 用户当前位于驾驶舱或其他工作台视图并点击一个历史会话
- **THEN** 视图切回 AI 对话页并加载该会话消息

### Requirement: 对话页控件不受宿主样式破坏

对话页 SHALL 中和 Obsidian 宿主对 button/input/textarea 的默认高度、阴影、背景与不换行样式；会话条目标题 MUST 完整单行显示且不被纵向裁剪；重命名与删除按钮 MUST 使用内联 SVG 图标、保持方形居中并与标题行对齐，在活动项、悬停与键盘聚焦时可见；空态 6 张启动卡 MUST 保持最小高度且互不重叠。

#### Scenario: 会话标题与操作按钮对齐
- **WHEN** 会话栏展示多条历史会话（含当前活动项与悬停项）
- **THEN** 每条标题完整显示并在过长时单行省略，铅笔与垃圾桶图标为 14px SVG、位于 26×26 居中按钮内且与标题行对齐，不与标题文字重叠

#### Scenario: 空态启动卡不重叠
- **WHEN** 当前会话为空并显示 6 张任务启动卡
- **THEN** 卡片按 3 列（窄屏 1 列）网格排布，每张高度不小于 76px，标题与说明分行且各行不重叠

#### Scenario: 主次按钮清晰
- **WHEN** 用户查看会话栏与顶栏操作
- **THEN** 「+ 新建对话」为实心强调色主按钮，「清空全部/清空当前/清空对话」为透明底文字级操作，发送按钮禁用态使用 surface-2 底与可读文字而非低透明度灰

### Requirement: 对话页信息层级与来源卡片

顶栏 SHALL 与正文 860px 列对齐，会话标题 MUST 单行省略且不挤掉右侧 CLI 状态与清空按钮，CLI 状态 MUST 带就绪/错误状态点；依据来源 MUST 以自适应等宽卡片网格展示，标题与路径有字号/字重主次且为可点击卡片；输入区 MUST 在聚焦时整框高亮（边框 + 柔光环），工具栏按钮为轻量幽灵样式，无输入时隐藏「0 字」。

#### Scenario: 长会话标题不挤出操作
- **WHEN** 当前会话标题为 80 字长标题
- **THEN** 顶栏标题以省略号收束，右侧「本机 CLI 已检测 vX」与「清空对话」仍完整显示且不换行重叠

#### Scenario: 来源卡片与键盘打开
- **WHEN** Agent 回答完成并附带 3 条依据来源
- **THEN** 来源区域以等宽卡片网格展示标题与单行省略路径，每条来源为原生 button，Enter 或 Space 可打开溯源抽屉

#### Scenario: 输入区聚焦反馈
- **WHEN** 用户点击或 Tab 聚焦到输入框
- **THEN** 整个 composer 显示强调色边框与柔光环，textarea 不出现额外的内部矩形焦点框，工具栏与发送按钮不重叠

### Requirement: CLI 模式展示真实子进程输出

CLI 模式 SHALL 通过本机 pi 子进程执行任务并把真实 stdout（stdout 为空时用 stderr）作为消息正文流式或最终展示；消息 MUST 标记「CLI 任务已完成」并记录退出码、耗时与 CLI 版本；首轮 MUST 使用 `--session-id` 且续聊 MUST 使用同一会话标识 `--session`；MUST NOT 用本地规则引擎答案替代 CLI 输出；遇到 `content_filter` 等失败时 MUST 给出可读错误提示。

#### Scenario: CLI 任务显示真实输出
- **WHEN** 用户发起 CLI 任务且 pi 子进程返回退出码 0 与输出文本
- **THEN** 工具链显示 `cli.run 已完成` 与退出码/CLI 版本，消息标记为「CLI 任务已完成」，正文为该子进程真实输出而非规则引擎生成的建议

#### Scenario: 继续会话复用会话标识
- **WHEN** 用户在同一 CLI 会话中发送第二条消息
- **THEN** 首轮持久化的 `cliSessionId` 被复用为 `--session <id>`，CLI 会话标记显示在顶栏

#### Scenario: 内容过滤错误可读
- **WHEN** pi 子进程输出包含 `Provider finish_reason: content_filter` 并以非零码退出
- **THEN** 工具与错误横幅提示「模型服务触发了内容过滤（content_filter），请换一种问法或稍后重试」，而不是笼统的退出码错误

### Requirement: 对话页可访问性与响应式

对话页 popover MUST 具备 `role="dialog"`、`aria-haspopup`、`aria-expanded`、打开聚焦首项与 Esc 关闭回焦；模式按钮 MUST 暴露 `aria-pressed`；消息状态变化 MUST 通过 `aria-live="polite"` 播报；窗口 ≤640px 时顶栏 MUST 换行、启动卡单列，390px 下工具栏、字数与发送 MUST 不重叠且页面无横向溢出。

#### Scenario: 键盘操作 popover
- **WHEN** 用户点击或激活「@ 引用」后按 Esc
- **THEN** 弹出面板打开时焦点进入首项且 `aria-expanded="true"`，Esc 关闭面板、`aria-expanded="false"` 且焦点回到触发按钮

#### Scenario: 390px 窄屏可用
- **WHEN** 视口宽度为 390px 打开 AI 对话页
- **THEN** 页面无横向滚动，会话栏变为横向条，顶栏可换行，启动卡单列，composer 工具栏与发送按钮不重叠

### Requirement: 对话页回归验证

本变更 SHALL 提供自动化回归断言与真实 Obsidian 最大化窗口截图证据（空态/对话态、深/浅主题与 390px 窄屏），类型检查、构建与全部测试 MUST 通过。

#### Scenario: 真实窗口截图核对
- **WHEN** 在最大化 Obsidian 窗口（1280×716 @2x）打开 AI 对话页
- **THEN** 空态、有对话态、浅色主题与 390px 截图保存于 `docs/acceptance/assets/2026-12-31/`，会话标题、操作图标与启动卡均无裁剪或重叠

#### Scenario: 自动化测试通过
- **WHEN** 执行 `bun run typecheck`、`bun run build` 与 `bun test`
- **THEN** 全部通过，且测试覆盖宿主样式中和、会话与启动卡尺寸、SVG 图标、默认落页、真实 CLI 输出展示与 popover/来源可访问性断言
