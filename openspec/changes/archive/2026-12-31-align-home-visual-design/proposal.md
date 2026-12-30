# Proposal

## Why

工作台驾驶舱（`overview`）与工作台各视图此前的视觉层级偏弱、信息顺序与“阻塞与逾期置顶”目标相悖、KPI 圆环语义误导、缺少键盘与可访问性支持，且存在硬编码配色与内联样式，未随 Obsidian 明暗主题保持一致。本次变更按已确认的视觉设计方案 `docs/design/界面美化设计方案.md` 重做工作台视觉与交互体系，并保留可追溯的视觉验收证据。

## What Changes

- 全面改用 Obsidian 主题变量派生 `--wb-*` token（表面、文本、边框、强调色、语义色、图表分类色、间距、圆角、字号、阴影、动效），移除 `.wb-forest` 与“墨绿主题”硬编码覆盖。
- 重排驾驶舱信息顺序为「需要处理」置顶 → KPI → 可展开解析告警 → 12 列仪表盘 → 默认折叠的规则卡。
- 重做 KPI 语义：仅「进行中」使用真实 WIP 容量进度条，删除任意分母圆环；告警卡使用语义色 + 图标 + 「需处理」双编码；「本周到期」改为「7 天内到期」。
- 状态徽章胶囊化（语义色 + 淡底 + 边框），状态色与图表分类色分离，项目进度统一强调色，甜甜圈增加分段间隙。
- 补齐交互反馈与无障碍：`:focus-visible` 焦点环、可点击文本按钮化、表格 select `aria-label`、导航 `aria-current`、`aria-live`、弹窗/抽屉焦点陷阱、Esc/遮罩关闭、焦点归还与背景 `inert`；支持 `prefers-reduced-motion`。
- 建立统一设计尺度（标题 20px / KPI 28px / 正文 13px / 辅助不低于 11.5px / `tabular-nums`）、主内容限宽 1200px、12 列仪表盘与容器查询（900/640/380px）；窗口 ≤980px 时导航改为顶部横向滚动条、主区内部滚动、触控目标不小于 40px。
- 移除 `src/views/` 内联样式与旧 `--wb-c1..c7` 变量债；新增 `src/views/icons.ts` 图标与空态构造器；同步设计文档、验收截图与自动化测试。

**Out of scope**：默认落页（按用户要求保持 AI 对话页，见 `ai-chat-experience`）；AI 对话页界面与对话能力（由 `ai-chat-experience` 与 `conversational-ai-chat` 跟踪）；知识库写入与数据模型。

## Capabilities

### New Capabilities

- `workbench-visual-design`: 工作台视觉与交互契约，包括基于 Obsidian 主题变量的视觉 token、行动优先的驾驶舱信息架构、KPI 与状态语义、组件交互反馈、可访问性、响应式布局与视觉回归验证。

### Modified Capabilities

（无，仓库此前没有主 spec。）

## Impact

- 主要影响 `styles.css`、`src/views/WorkbenchPane.ts`、`src/views/WorkbenchView.ts`、`src/views/SessionSidebar.ts`、`src/views/charts.ts`，新增 `src/views/icons.ts`。
- 文档与证据：`docs/design/界面美化设计方案.md`、`docs/design/系统设计文档.md`、`docs/acceptance/assets/2026-12-31/`。
- 测试：`tests/ui.test.ts`（更新旧断言并新增布局、语义、无障碍、CSS 约束用例）；不新增 npm 依赖，不改变数据模型与 `src/kb/*` 逻辑。
