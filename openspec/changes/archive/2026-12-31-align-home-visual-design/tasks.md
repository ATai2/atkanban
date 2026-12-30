# Tasks

## 1. Token 层与主题适配

- [x] 1.1 在 `styles.css` 的 `.wb-view` 下建立基于 Obsidian 主题变量的表面、文本、语义与分类色 token（`--wb-canvas`、`--wb-surface`、`--wb-border`、`--wb-status-*`、`--wb-cat-1..5` 等），验证：`bun run typecheck` 与样式检查通过、明暗主题均走变量
- [x] 1.2 移除 `.wb-forest` 硬编码覆盖与页头「墨绿主题」按钮，消除硬编码遮罩/阴影色，验证：工作台随 Obsidian 明暗主题切换且无残留 `wb-forest`/「墨绿主题」引用
- [x] 1.3 建立间距（4–24px）、圆角（6/10/12/pill）、字号（20/28/14/13/12/11.5）、阴影与动效（120/180ms）token，验证：`styles.css` 中 token 定义完整，数字统一 `tabular-nums`，辅助文字不低于 11.5px

## 2. 首页信息架构与 KPI 语义

- [x] 2.1 重排驾驶舱为「需要处理」置顶 → KPI → 可展开解析告警 → 12 列仪表盘 → `<details>` 默认折叠规则卡，验证：`tests/ui.test.ts` 断言顺序且阻塞/逾期条目不截断
- [x] 2.2 重做 KPI：删除任意分母圆环，仅进行中保留真实 WIP 容量进度条，阻塞/逾期增加图标 + 语义色 + 「需处理」双编码，标签改为「7 天内到期」，验证：渲染与单测通过
- [x] 2.3 状态徽章胶囊化（语义色 + 12% 透明底 + 28% 透明边框），阻塞与逾期独立徽章并显示逾期天数，验证：渲染 HTML 含对应徽章与图标且对比度在深/浅主题可读

## 3. 图表、导航与组件

- [x] 3.1 图表状态色与分类色分离，项目进度统一强调色，甜甜圈分段增加 2px 间隙与图例数值，验证：`charts.ts`/`styles.css` 断言通过
- [x] 3.2 依赖图外层改为 `role="group"`，节点支持 Enter/Space 并提供等价 HTML 任务列表，验证：`tests/ui.test.ts` 断言 `role="button"`、`tabindex`、`wb-dep-list` 与 `<title>`
- [x] 3.3 左栏导航使用 `--nav-item-*`、淡强调激活底 + 左侧指示条、16px 图标与 `aria-current="page"`，目录约定默认折叠；会话栏激活态、hover/focus-within 操作按钮与 `aria-label` 对齐，验证：渲染断言与真实截图通过
- [x] 3.4 快速捕获弹窗与溯源抽屉补齐焦点陷阱、Esc/遮罩关闭、焦点归还、背景 `inert`、提交禁用与 `aria-busy`、错误 `role="alert"`，验证：`tests/ui.test.ts` 断言与真实键盘操作通过
- [x] 3.5 清理 `src/views/` 内联样式与旧 `--wb-c1..c7` 变量债（保留兼容别名），新增 `src/views/icons.ts` 统一图标与空态，验证：`grep "style=" src/views` 无结果，测试通过

## 4. 响应式与可访问性

- [x] 4.1 实现容器查询 900/640/380px 回退规则与主内容 1200px 限宽 + 12 列仪表盘，验证：`styles.css` 含 `@container` 规则且卡片不被强制拉伸
- [x] 4.2 修复 ≤980px 窄屏布局：顶部横向滚动导航、会话栏横向条、主区内部滚动、隐藏目录/品牌副标题、触控目标 ≥40px，验证：900px 与 390px 实测无横向溢出、主内容高度正常
- [x] 4.3 全局补齐 `:focus-visible` 焦点环、表格 select `aria-label`、视图标题 `aria-live`、依赖节点键盘操作与 `prefers-reduced-motion` 覆盖，验证：源码与 CSS 断言通过

## 5. 对照检查与验证

- [x] 5.1 记录视觉设计方案与系统设计文档更新（`docs/design/界面美化设计方案.md`、`docs/design/系统设计文档.md`），验证：文档存在且与实现一致
- [x] 5.2 运行 `bun run typecheck`、`bun run build` 与 `bun test`，验证：全部通过（93 项测试通过）
- [x] 5.3 在真实 Obsidian 最大化窗口下截取深/浅主题 1280px、900px、390px 驾驶舱截图并保存至 `docs/acceptance/assets/2026-12-31/`，验证：五类检查项（颜色/徽章/交互/尺寸/主题适配）逐条核对通过
