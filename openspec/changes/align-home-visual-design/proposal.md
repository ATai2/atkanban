# Proposal

## Why

驾驶舱首页（`overview`）的实现视觉观感明显弱于 `docs/prototype/工作台界面原型.html` 的设计稿：配色依赖 Obsidian 主题变量而偏离原型的固定调色板，状态徽章只是变色文字，缺少 hover、过渡与层级细节，导致首页看起来「不像设计的」。本次变更在不引入新依赖的前提下，把首页视觉对齐设计稿，并保留设计稿与实现之间的可追溯对照。

## What Changes

- 为工作台建立一套以原型 `:root` 调色板为基准的 `--wb-*` 视觉 token（颜色、圆角、间距、字号、阴影），并明确 Obsidian 明暗主题下的取值策略。
- 状态徽章改为原型风格的胶囊样式（柔和底色 + 语义色），覆盖 `todo` / `doing` / `blocked` / `done` / 逾期 / 收件箱等状态。
- 为卡片、面板、按钮、导航项补齐 hover、过渡与 focus-visible 状态，还原原型的交互反馈。
- 对齐原型的面板/卡片内边距、字号层级与圆角，使首页区块的视觉节奏与设计稿一致。
- 增加一份「原型 ↔ 实现」视觉对照检查项，作为后续样式回归的验收依据。

**Out of scope**：补齐原型中存在但实现缺失的内容区块（时间范围筛选栏、待办清单、今日日程、本周完成），以及首页卡片由 4 张改为 5 张的结构性差异，本次仅处理视觉与样式层面。

## Capabilities

### New Capabilities

- `workbench-visual-design`: 工作台的视觉样式体系，包括设计 token 基准、状态徽章的语义配色、组件交互反馈与 Obsidian 主题适配要求。

### Modified Capabilities

（无，仓库此前没有 spec。）

## Impact

- 主要影响 `styles.css`（视觉 token 与组件样式）。
- 可能涉及 `src/views/WorkbenchPane.ts` / `src/views/WorkbenchView.ts` 中的内联样式与类名调整。
- 不新增 npm 依赖；不改变数据模型与 `src/kb/*` 逻辑。
- `tests/ui.test.ts` 中的渲染快照断言可能需要随之更新。
