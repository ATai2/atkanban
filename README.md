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
- **知识库 Agent 对话**：基于只读白名单快照做检索、汇总、要点总结与问答；回答附可点击来源，依据不足或口径冲突时显式提示，不编造结论。
- **草稿写入**：Agent 生成的任务草稿先落在对话中，二次确认令牌校验通过后才写入 `00_Inbox/`（目录可在设置中修改），不自动改写既有笔记。
- **pi-agent CLI 任务**：可在设置中开启或关闭，调用本机 `pi` 可执行文件执行任务，流式展示输出、退出码与耗时，支持中止与会话续接。
- **真实模型与规则兜底**：Agent 对话默认经本机 pi-agent 调用真实模型，仅注入白名单知识库快照并核验来源；可关闭开关回退本地可解释规则引擎，模型不可用或超时也会自动兜底（实现见 `src/agent/modelResponder.ts`）。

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

前置条件：Node.js 22 及以上。

```bash
npm install
npm run build     # 类型检查 + 生产构建，输出 main.js
npm test          # 运行全部测试（测试在仓库根目录执行）
npm run dev       # 监听源码变化并重新构建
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

- 插件不主动发起遥测或广告；启用真实模型回答或 CLI 任务后，仅由本机 pi-agent 按其自身配置访问模型服务，认证凭据由 pi-agent 管理，不写入插件数据或 vault。
- 仅当用户在设置中启用 **启用 pi-agent CLI 任务** 并主动发起任务时，才会通过子进程调用本机 `pi` 可执行文件；该路径可由用户自行修改，认证由 pi-agent 自行管理。
- 只在用户确认后写入知识库，且写入范围受白名单与字段校验约束。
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
