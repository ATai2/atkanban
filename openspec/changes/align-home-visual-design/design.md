# Design

## Context

- 设计稿：`docs/prototype/工作台界面原型.html`，自带一套 `:root` 固定调色板（`--primary:#2f5fd0`、`--red`、`--accent` 等）与组件样式，观感精致。
- 实现：Obsidian 插件（原生 DOM 渲染，`src/views/WorkbenchPane.ts` 输出 HTML 字符串，`styles.css` 提供样式）。`styles.css:3-25` 把 `--wb-*` 全部绑定到 Obsidian 主题变量（如 `--background-primary`），导致颜色随用户主题变化、偏离原型；`.wb-badge`（`styles.css:683`）仅是变色文字；缺少 hover/过渡/focus 样式。
- 约束：不新增 npm 依赖；CSS 需兼容 Obsidian 明暗主题；`tests/ui.test.ts` 存在基于 HTML 字符串的断言。
- 相关需求见 `proposal.md` 与 `specs/workbench-visual-design/spec.md`。

## Goals / Non-Goals

**Goals:**
- 建立 `styles.css` 内的 token 层：原型调色板作为默认浅色值，深色主题给对应暗色值。
- 徽章胶囊化、交互反馈、尺寸层级对齐原型。

**Non-Goals:**
- 不改动首页的区块内容与数量（rangeBar、待办清单、今日日程、本周完成、卡片 4→5 张），只改样式。
- 不改 `src/kb/*`、数据模型与业务逻辑。
- 不引入 CSS 框架或预处理器。

## Decisions

### D1. token 采用「原型为默认、Obsidian 变量兜底」而非全量绑定 Obsidian
- 方案 A（选中）：在 `.wb-view` 下按明暗主题（`body.theme-dark` / `[data-theme="dark"]`）给 `--wb-*` 赋原型色值，保留 `--wb-*` 变量名不变，使现有规则与 `wb-forest` 主题覆盖继续生效。
- 方案 B（放弃）：继续绑定 Obsidian 变量 → 永远跟主题走，观感不可控。
- 方案 C（放弃）：直接改用原型类名 → 改动面过大，还会破坏现有测试。
- 理由：只改 token 取值、不动选择器结构，改动集中、可回滚，且 `wb-forest` 等主题能继续覆盖。

### D2. 状态徽章用底色 + 语义色，颜色走 `color-mix` 或预置淡色变量
- 预置 `--wb-*-soft` 淡色变量（对应原型 `--red-soft` 等），避免 `color-mix` 在旧版 Electron 渲染器下不支持。
- 徽章改为 `display:inline-flex; padding:2px 8px; border-radius:999px; background:var(--wb-*-soft); color:var(--wb-*)`。

### D3. 交互反馈用 `:hover` + `transition`，焦点用 `:focus-visible`
- 过渡时长 120–180ms，符合 spec 的 ≤200ms。
- `:focus-visible` 用 `outline: 2px solid var(--wb-accent); outline-offset: 2px`，不干扰鼠标点击。

### D4. 深色主题的对比度控制
- 深色主题下 surface 与背景用 Obsidian 的 `--background-secondary` 语义但压深，文字用近白；对比度按 spec AA 4.5:1 校核（人工/脚本各核对一次）。

## Risks / Trade-offs

- [测试断言依赖 HTML 字符串或类名] → 改动前先读 `tests/ui.test.ts`，尽量只改 `styles.css`；若动了类名同步更新断言。
- [硬编码颜色在 Obsidian 主题切换时不自适应] → 以 `body.theme-dark` / `body.theme-light` 两种选择器分别赋值，并在两主题各截图验证。
- [原型调色板深色化后对比度不达标] → 每个前景/背景组合用公式校核 ≥4.5:1，不达标调深色值。
- [Electron 版本对 CSS 新特性支持] → 不使用 `color-mix`/`@layer` 等新特性，只用传统 CSS。

## Migration Plan

纯样式改动，无数据迁移。回滚方式为 revert 本次提交；不涉及 vault 文件。
