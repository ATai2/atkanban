# Obsidian Workbench Agent

面向个人知识管理的 Obsidian 三栏融合工作台插件：把驾驶舱、AI 工作入口、任务 / 项目 / 资料 / 复盘管理、Obsidian Bases 视图与叙述文档收在同一个侧边视图里，并提供带来源约束的知识库 Agent 对话与 pi-agent CLI 任务执行能力。

- 插件 ID：`atkanban`
- 版本：`0.2.0`
- 最低 Obsidian 版本：`1.9.0`
- 仅支持桌面端（依赖本机 CLI 子进程与文件访问）

## 功能

- **三栏融合视图**：左栏固定菜单分组导航（驾驶舱、AI 工作入口、管理闭环四模块、数据库视图、叙述文档），中栏会话列表，右栏工作台或对话区，支持明暗主题与窄屏抽屉。
- **驾驶舱与四模块**：展示总览与预警，围绕任务收口、项目跟进、资料归集、成果复盘提供筛选与字段维护。
- **Obsidian 数据库视图**：读取测试库中的 `.base` 看板与条目数据，展示任务看板和选题库。
- **驾驶舱与图表**：任务状态甜甜圈、近 10 日新建与完成柱状图、项目进度条、WIP 容量仪表、优先级堆叠条与 `blocked_by` 阻塞依赖链节点图，全部由 frontmatter 实时派生。
- **快速捕获**：顶栏「快速捕获」一键新建任务记录卡到 `00_Inbox/`，并在「任务收口」展示收件箱待整理清单。
- **知识库 Agent 对话**：基于白名单快照做检索、汇总、要点总结与问答；回答附可点击来源，依据不足或口径冲突时显式提示，不编造结论。
- **Agent 真实工具循环（原生工具 + 受控知识库工具）**：Agent 模式通过本机 pi-agent RPC 驱动多步工具循环，模型可自由使用 pi 原生工具（`read` / `bash` / `edit` / `write` / `grep` / `find` / `ls`，并按 pi 自身配置加载扩展/MCP/技能）以及知识库工具（列出范围、检索、读取、聚合、创建、更新字段、追加、编辑、移动、移至回收站）。`kb_*` 写入回到插件统一写入口，具备白名单、符号链接逃逸拦截、写入前快照与失败回滚、同路径串行队列、写入后快照/视图刷新与会话审计持久化；原生工具调用经扩展 `tool_call` 回调→本地桥 `/approve` 统一审批预览。
- **工具权限模式与确认卡片**：每个会话可选择「只读 / 询问（默认）/ 自动编辑 / 完全允许」；只读仅允许读取类工具（`read`/`grep`/`find`/`ls` 与 `kb_*` 读取），询问对所有非读取工具（原生 `write`/`edit`/`bash`、`kb_*` 写入及第三方/MCP 工具）展示路径/命令/diff 预览并等待允许/拒绝（Esc 取消、超时视为拒绝、焦点陷阱与 aria），自动编辑自动放行 `kb_*` 常规写入与原生 `write`/`edit`，命令、移动和删除仍需确认，完全允许则所有工具自动执行无需确认；`kb.delete` 只移至 Obsidian 回收站或 `.trash`，禁止物理删除与批量删除；单轮限制最大工具步数与超时，运行中可停止并取消挂起确认。
- **composer 工具体验**：工具卡片实时呈现等待中/等待确认/执行中/已完成/执行失败/已拒绝/已停止、耗时与结果摘要，支持展开参数/结果与点击文件路径打开笔记；最终回复汇总本次变更文件，拒绝/失败会明确说明未修改且不声称成功。
- **草稿写入**：规则引擎生成的任务草稿先落在对话中，二次确认令牌校验通过后才写入 `00_Inbox/`（目录可在设置中修改）；快速捕获与草稿采纳流程保持兼容。
- **pi-agent CLI 任务**：可在设置中开启或关闭，调用本机 `pi` 可执行文件执行任务，流式展示输出、退出码与耗时，支持中止与会话续接；CLI 结果仅作回执展示，不自动回写知识库。
- **真实模型、Agent 工具与规则兜底**：Agent 工具循环使用 pi RPC 原生工具与随插件生成的扩展（注册 `kb_*` 知识库工具）；`kb_*` 工具与原生工具审批均经本地 127.0.0.1 随机端口回环桥（每会话一次性 token 鉴权）回到插件执行/确认。`enableAgentTools`/`enableCli`/`enableModelAnswer` 关闭、RPC 启动/握手失败或运行时不可用时，回退一次性模型或本地可解释规则引擎并在告警中说明原因，不执行任何工具调用（实现见 `src/agent/` 与 `src/agent/modelResponder.ts`）。

## 目录结构

```text
.
├── manifest.json、versions.json      插件清单与最低版本映射
├── src/                              插件源码（views / kb / agent / cli）
├── tests/                            契约、集成与 UI 测试（node:test + tsx）
├── styles.css                        三栏工作台样式，颜色全部使用 Obsidian CSS 变量
├── data/test-vault/                  示例知识库与测试夹具（也是手动验收用的库）
├── docs/design/                      需求、系统设计、数据存储、AI 入口与 WBS 文档
├── docs/prototype/                   交互原型（单文件 HTML）
├── scripts/version-bump.mjs          发版时同步 manifest 与 versions.json
└── .github/workflows/                CI 与 tag 触发的发布工作流
```

`main.js` 是构建产物，已被 `.gitignore` 忽略，仅在发布时作为 Release 附件上传。

## 本地开发

前置条件：Node.js 22 及以上（本机也可使用 Bun 执行同等脚本）。

```bash
npm install       # 或 bun install
npm run build     # 或 bun run build：类型检查 + 生产构建，输出 main.js
npm test          # 或 bun test：运行全部测试（测试在仓库根目录执行）
npm run dev       # 或 bun run dev：监听源码变化并重新构建
npm run typecheck # 或 bun run typecheck
```

> 本机 npm 默认源失效时，安装依赖请追加 `--registry=https://registry.npmmirror.com`。

### 在测试库中加载

构建后把产物同步到示例测试库：

```bash
mkdir -p data/test-vault/.obsidian/plugins/atkanban
cp main.js manifest.json styles.css data/test-vault/.obsidian/plugins/atkanban/
```

用 Obsidian 打开 `data/test-vault`，在 **设置 → 第三方插件** 开启社区插件并启用 **Obsidian Workbench Agent**。也可以在命令面板执行 **打开三栏工作台与 AI 对话**。

## 隐私与权限说明

- 插件不主动发起遥测或广告；启用真实模型回答、Agent 工具循环或 CLI 任务后，仅由本机 pi-agent 按其自身配置访问模型服务，认证凭据由 pi-agent 管理，不写入插件数据或 vault。
- Agent 工具循环仅监听 `127.0.0.1` 随机端口的本地回环桥，按会话/进程使用一次性 Bearer token；pi 子进程启用原生工具（`read`/`bash`/`edit`/`write`/`grep`/`find`/`ls`）并按 pi 自身配置加载扩展/MCP/技能，同时加载插件生成的扩展（注册 `kb_*` 知识库工具）。原生工具由扩展 `tool_call` 调用 `/approve` 审批（只读/询问/自动编辑/完全允许），`kb_*` 工具经 `/tool` 在插件内执行；工具名使用服务商兼容的下划线形式并在 UI/审计中映射回规范名。
- 工具调用按会话权限模式（只读/询问（默认）/自动编辑/完全允许）受控：询问模式对写入、编辑、命令与第三方工具要求用户确认；只读模式仅允许读取类工具；自动编辑仍对命令、移动/删除要求确认；完全允许模式下所有工具自动执行，请仅在可信任务中使用。`kb_*` 工具路径守卫拒绝绝对路径、`..` 穿越、`.obsidian`/插件数据、vault 外路径与符号链接逃逸；`kb.delete` 只移至回收站并禁止物理/批量删除；写入前保存快照、失败回滚、同路径串行并随会话记录审计；原生工具（含 `bash`）可访问 vault 及其他路径，由权限模式与确认卡片把控。
- CLI 模式仍使用本机 `pi` 子进程（可在设置中修改路径），其输出仅作任务回执展示，不自动回写知识库。
- 会话历史与插件设置保存在本机 Obsidian 插件数据目录，不随仓库分发。

## 文档

- [需求文档](docs/design/需求文档.md)
- [系统设计文档](docs/design/系统设计文档.md)
- [数据存储设计方案](docs/design/数据存储设计方案.md)
- [AI 工作入口设计方案](docs/design/AI工作入口设计方案.md)
- [任务规划与 WBS](docs/design/任务规划与WBS.md)
- [交互原型](docs/prototype/工作台界面原型.html)

## 发布

1. 首次提交前确认 `manifest.json` 的 `id`（已固定为 `atkanban`，发布后不可改）、`name`、`description`、`author`。
2. 推送 `main` 后，`.github/workflows/ci.yml` 会自动执行类型检查、测试与构建。
3. 发布新版本执行 `npm version patch`（或 `minor` / `major`），`scripts/version-bump.mjs` 会同步 `package.json`、`manifest.json`、`versions.json` 并生成 tag；推送 tag 后 `.github/workflows/release.yml` 会构建、运行测试并创建草稿 Release。
4. 在 GitHub 上检查草稿 Release 的 `main.js`、`manifest.json`、`styles.css` 后发布，再到 [community.obsidian.md](https://community.obsidian.md) 提交插件。

## 许可

Apache License 2.0，详见 [LICENSE](./LICENSE)。
