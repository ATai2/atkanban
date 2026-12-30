# Design

## Context

- 设计依据：视觉设计师诊断与方案 `docs/design/界面美化设计方案.md`，此前原型 `docs/prototype/工作台界面原型.html` 仅作为字号/留白参考。
- 实现：Obsidian 插件（`src/views/*` 输出 HTML 字符串，`styles.css` 提供样式），运行在 Obsidian 1.16.2 桌面端。
- 约束：必须使用 Obsidian 主题变量并兼容明暗主题；不新增 npm 依赖；`tests/ui.test.ts` 基于 HTML/CSS 字符串断言，需要同步更新；真实界面验收需在最大化窗口（1280×716 @2x）截图。

## Goals / Non-Goals

**Goals:**

- 以 Obsidian 原生变量建立一致的表面、文本、语义与分类色 token，并统一间距、圆角、字号、阴影与动效尺度。
- 驾驶舱按“行动优先”重排信息，修正 KPI 与状态语义，补齐键盘/ARIA 与弹窗焦点闭环。
- 用容器查询与窄屏规则消除横向溢出和高度为 0 的响应式缺陷。
- 移除硬编码主题、内联样式与旧变量债，保留真实截图与测试证据。

**Non-Goals:**

- 不引入固定品牌色板或第三方 CSS 框架。
- 不改变默认落页（保持 AI 对话页）；不改动知识库数据模型、写入流程与 AI 对话逻辑。
- 不重写 Obsidian 宿主组件；只对工作台内部控件显式声明样式。

## Decisions

### D1. 全部视觉 token 基于 Obsidian 主题变量

- 在 `.wb-view` 下定义 `--wb-canvas/surface/surface-2/border/text/muted/accent/danger/warn/ok` 等别名，映射到 `--background-*`、`--text-*`、`--interactive-accent`、`--nav-item-*`、`--background-modifier-*`。
- 放弃“原型固定调色板”与 `wb-forest` 覆盖，删除“墨绿主题”按钮与 `.wb-forest` 硬编码；明暗主题通过变量自动适配。
- 状态色与分类色分离：状态使用 `--wb-status-*`，图表分类使用 `--wb-cat-1..5`。

### D2. 统一设计尺度与轻量动效

- 间距 4/8/12/16/20/24，圆角 6/10/12/pill，字号 20/28/14/13/12/11.5，数字统一 `tabular-nums`。
- 动效 token 120ms/180ms + `cubic-bezier(0.2, 0, 0, 1)`；全局 `prefers-reduced-motion: reduce` 关闭持续动画与过渡。

### D3. 行动优先的信息架构与语义化 KPI

- 驾驶舱顺序：需要处理（阻塞/逾期，不截断）→ KPI → 解析失败告警（可展开）→ 12 列仪表盘（近 10 日、状态分布、项目进度、WIP/优先级、依赖链）→ `<details>` 折叠规则卡。
- 仅在「进行中」保留真实 WIP 容量进度条；删除其他任意分母圆环；告警卡使用语义色 + 图标 + 「需处理」；「7 天内到期」与 `withinDays(7)` 一致。
- 徽章使用语义色文字 + 12% 透明底 + 28% 透明边框；阻塞与逾期独立徽章并保留原状态，逾期显示「逾期 N 天」。

### D4. 可访问性与宿主隔离

- 工作台内按钮/输入框/select/textarea 使用 `:focus-visible` 2px 强调色焦点环，不再用 `outline: 0` 去掉焦点态。
- 可点击文本改为原生 `<button class="wb-link">`；表格状态 `select` 带 `aria-label`；导航激活项 `aria-current="page"`；视图标题 `aria-live="polite"`。
- 快速捕获弹窗与溯源抽屉：`role="dialog"`、`aria-modal="true"`、焦点陷阱、Esc/遮罩关闭、关闭后焦点归还触发元素、背景 `inert`/`aria-hidden`。
- 依赖图外层改为 `role="group"`，节点支持 Enter/Space 并提供等价 HTML 任务列表；甜甜圈分段 2px 间隙、图例含数值。

### D5. 响应式与窄屏

- `.wb-content` 使用 `container-type: inline-size`：<900px KPI 3 列、面板 6/6；<640px KPI 2 列、面板单列；<380px KPI 单列。
- 窗口 ≤980px：左栏转顶部横向滚动条，会话栏转横向条，`.wb-view` 高度固定、主区内部滚动，隐藏目录与品牌副标题，触控目标 ≥40px。

### D6. 样式隔离与可验证性

- 清理 `src/views/` 内联样式，移除 `--wb-c1..c7` 旧变量（仅在 `styles.css` 保留兼容别名）；所有动态样式由类与 token 表达。
- 验收：`bun run typecheck`、`bun run build`、`bun test` 通过；在最大化 Obsidian 窗口截取深/浅主题 1280 桌面、900 与 390 窄屏截图存于 `docs/acceptance/assets/2026-12-31/`。

## Risks / Trade-offs

- [不同 Obsidian 主题变量取值差异] → 全部通过变量派生，禁硬编码；明暗主题分别截图核对对比度。
- [旧测试断言固化旧文案/结构] → 有意识更新行为相关断言并补充 CSS/ARIA 断言，不削弱覆盖。
- [`color-mix()` 兼容性] → 先声明普通回退背景再声明 `color-mix()`。
- [旧变量迁移] → 保留兼容别名一轮，避免一次性大改引入回归。

## Migration Plan

纯 UI/样式变更，无数据迁移；回滚方式为 revert 对应提交（`91a0502` 及其后续包含 workbench 视觉调整的提交）。验收证据与设计文档随代码一并保留。
