# My Note Tools

将选中的文本快速包装为 Obsidian callout 块，方便在笔记中标注重点。

## 功能

- 在命令面板运行 **Wrap selection in callout**，把当前选中的文本转换为 `> [!note]` 引用块。
- 多行文本会自动为每一行添加 `>` 前缀，保持 Markdown 结构完整。
- 未选中文本时给出提示，不修改笔记内容。

## 安装

### 从社区插件安装

插件通过 Obsidian 社区目录审核后，可在 **设置 → 第三方插件 → 浏览** 中搜索 `My Note Tools` 并安装。

### 手动安装

1. 从 GitHub Release 下载 `main.js`、`manifest.json`、`styles.css`。
2. 放入 `<Vault>/.obsidian/plugins/my-note-tools/`。
3. 在 **设置 → 第三方插件** 中启用该插件。

## 本地开发

前置条件：Node.js 18 及以上。

```bash
npm install
npm run dev
```

`npm run dev` 会监听 `src/main.ts` 变化并重新构建 `main.js`。在独立的测试库中启用插件，配合 Hot Reload 插件可自动加载最新构建产物。

生产构建：

```bash
npm run build
```

该命令会先执行 TypeScript 类型检查，再输出未包含 sourcemap 的 `main.js`。

## 发布

1. 将 `manifest.json` 中的 `id`、`name`、`description`、`author` 替换为正式信息。`id` 必须全局唯一且不能包含 `obsidian`，发布后不可修改。
2. 确认 `minAppVersion` 为实际验证过的最低 Obsidian 版本；如插件使用 Node.js 或 Electron API，将 `isDesktopOnly` 设为 `true`。
3. 提交并推送代码到公开 GitHub 仓库。
4. 执行 `git tag 0.1.0 && git push origin 0.1.0` 推送首个版本 tag，GitHub Actions 会自动构建并创建草稿 Release。后续升级执行 `npm version patch`（或 `minor` / `major`），脚本会同步 `package.json`、`manifest.json` 与 `versions.json` 并生成新 tag。
5. 在 GitHub 上将草稿 Release 发布，确认附件包含 `main.js`、`manifest.json`、`styles.css`。
6. 登录 [community.obsidian.md](https://community.obsidian.md)，关联 GitHub 账号后提交插件；按自动审核提示修复问题。
7. 首次上架后，后续更新只需推送新的版本 tag，无需重新提交目录条目。

## 许可

Apache License 2.0，详见 [LICENSE](./LICENSE)。
