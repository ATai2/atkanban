import { Notice, Plugin, PluginSettingTab, Setting, type TAbstractFile, type TFile } from "obsidian";
import { buildSnapshot } from "./kb/scope";
import { answer } from "./agent/responder";
import { createDraftCard, createQuickCapture, draftConfirmToken, safeUpdateFields, type VaultLike } from "./kb/writer";
import { initKbDirectories as initKbDirectoriesInVault, summarizeInitResult, type InitDirsResult } from "./kb/init";
import { detectCli } from "./cli/command";
import { answerWithModel as answerWithModelInCli, type ModelAnswerResult } from "./agent/modelResponder";
import { runCliTask } from "./cli/runner";
import type {
  AgentContext,
  ChatTurn,
  CliDetection,
  CliResult,
  CliRunOptions,
  KbSnapshot,
  TaskDraft,
  WorkbenchSettings,
} from "./types";
import type { WorkbenchHost } from "./views/host";
import { WORKBENCH_VIEW_TYPE, WorkbenchView } from "./views/WorkbenchView";

const DEFAULT_SETTINGS: WorkbenchSettings = {
  cliPath: "/Users/atai/.bun/bin/pi",
  draftInboxDir: "00_Inbox/",
  wipLimit: 3,
  enableCli: true,
  enableModelAnswer: true,
};

export default class ObsidianWorkbenchPlugin extends Plugin implements WorkbenchHost {
  settings: WorkbenchSettings = { ...DEFAULT_SETTINGS };
  private sessionCache: unknown = [];
  private contentCache = new Map<string, string>();
  private snapshot: KbSnapshot = buildSnapshot([], { read: () => null });
  private cli: CliDetection = {
    available: false, path: DEFAULT_SETTINGS.cliPath, version: "", reason: "尚未检测",
  };
  private view: WorkbenchView | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.cli = detectCli(this.settings.cliPath);
    await this.loadAllContent();
    this.rebuildSnapshot();

    this.registerView(WORKBENCH_VIEW_TYPE, (leaf) => {
      this.view = new WorkbenchView(leaf, this);
      return this.view;
    });

    this.addRibbonIcon("layout-dashboard", "打开 Obsidian 工作台", () => {
      void this.activateView();
    });

    this.addCommand({
      id: "open-workbench",
      name: "打开三栏工作台与 AI 对话",
      callback: () => { void this.activateView(); },
    });

    this.addCommand({
      id: "refresh-workbench-snapshot",
      name: "刷新知识库只读快照",
      callback: () => { this.rebuildSnapshot(); this.refreshView(); new Notice("知识库快照已刷新"); },
    });

    const onChange = (file: TAbstractFile) => {
      if ("extension" in file && (file as { extension?: string }).extension !== "md") return;
      const path = file.path;
      if (this.app.vault.getAbstractFileByPath(path) === null) {
        this.contentCache.delete(path);
        this.rebuildSnapshot();
        this.refreshView();
        return;
      }
      void this.refreshFileContent(file as TFile);
    };
    this.registerEvent(this.app.vault.on("create", onChange));
    this.registerEvent(this.app.vault.on("modify", onChange));
    this.registerEvent(this.app.vault.on("delete", onChange));
    this.registerEvent(this.app.vault.on("rename", onChange));

    this.addSettingTab(new WorkbenchSettingTab(this.app, this));
  }

  onunload(): void {
    this.view = null;
  }

  private async activateView(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(WORKBENCH_VIEW_TYPE);
    const existingLeaf = existing[0];
    // 旧版本把工作台放在右侧栏；只有位于主编辑区（标签页）时才复用，否则迁移到主区域
    const existingInMain = existingLeaf !== undefined && existingLeaf.getRoot() === this.app.workspace.rootSplit;
    if (existingInMain) {
      await this.app.workspace.revealLeaf(existingLeaf);
      this.app.workspace.requestSaveLayout();
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: WORKBENCH_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
    if (existingLeaf && !existingInMain) existingLeaf.detach();
    this.app.workspace.requestSaveLayout();
  }

  private async loadAllContent(): Promise<void> {
    const files = this.app.vault.getMarkdownFiles();
    await Promise.all(files.map(async (file) => {
      try {
        this.contentCache.set(file.path, await this.app.vault.cachedRead(file));
      } catch {
        this.contentCache.delete(file.path);
      }
    }));
  }

  private async refreshFileContent(file: TFile): Promise<void> {
    try {
      this.contentCache.set(file.path, await this.app.vault.cachedRead(file));
    } catch {
      this.contentCache.delete(file.path);
    }
    this.rebuildSnapshot();
    this.refreshView();
  }

  private rebuildSnapshot(): void {
    const vault = this.app.vault;
    this.snapshot = buildSnapshot(vault.getMarkdownFiles(), {
      read: (path) => this.contentCache.get(path) ?? null,
      getFile: (path) => vault.getAbstractFileByPath(path) as TFile | undefined,
    });
  }

  private refreshView(): void {
    this.view?.refresh();
  }

  private get vaultAdapter(): VaultLike {
    const vault = this.app.vault;
    return {
      read: (path) => vault.cachedRead(vault.getAbstractFileByPath(path) as never),
      process: (path, fn) => {
        const file = vault.getAbstractFileByPath(path);
        if (!file) return Promise.reject(new Error(`文件不存在：${path}`));
        return vault.process(file as never, (content) => fn(content));
      },
      create: (path, content) => vault.create(path, content).then(() => undefined),
      exists: (path) => vault.getAbstractFileByPath(path) !== null,
    };
  }

  getSnapshot(): KbSnapshot {
    return this.snapshot;
  }

  detectCli(): CliDetection {
    return this.cli;
  }

  async runCli(options: CliRunOptions): Promise<CliResult> {
    if (!this.settings.enableCli) {
      return { command: "", exitCode: null, durationMs: 0, output: "", stderr: "", aborted: false, error: "CLI 已在设置中禁用" };
    }
    return runCliTask(options, { cliPath: this.settings.cliPath });
  }

  async answerWithModel(
    snapshot: KbSnapshot,
    question: string,
    ctx?: AgentContext,
    signal?: AbortSignal,
    history?: ChatTurn[],
  ): Promise<ModelAnswerResult> {
    if (!this.settings.enableCli || !this.settings.enableModelAnswer) {
      return { answer: answer(snapshot, question, ctx), usedModel: false, fallbackReason: "未启用" };
    }
    const adapter = this.app.vault.adapter as { getBasePath?: () => string; basePath?: string };
    const cwd = adapter.getBasePath?.() ?? adapter.basePath ?? "";
    return answerWithModelInCli(snapshot, question, ctx, {
      enabled: true,
      cliPath: this.settings.cliPath,
      cwd,
      signal,
      history,
    });
  }

  async adoptDraft(draft: TaskDraft, confirmToken: string): Promise<string> {
    if (confirmToken !== draftConfirmToken(draft)) {
      throw new Error("缺少或错误的二次确认令牌，草稿未写入知识库");
    }
    const path = await createDraftCard(this.vaultAdapter, draft, {
      draftInboxDir: this.settings.draftInboxDir,
    });
    await this.syncFile(path);
    new Notice(`已写入 ${path}`);
    return path;
  }

  /** Creates the missing whitelisted KB folders; existing folders and files are untouched. */
  async initKbDirectories(): Promise<InitDirsResult> {
    const vault = this.app.vault;
    const result = await initKbDirectoriesInVault({
      lookup: (path) => {
        const entry = vault.getAbstractFileByPath(path);
        if (!entry) return null;
        return "children" in entry ? "folder" : "file";
      },
      createFolder: (path) => vault.createFolder(path).then(() => undefined),
    });
    if (result.created.length > 0) {
      this.rebuildSnapshot();
      this.refreshView();
    }
    return result;
  }

  async quickCapture(title: string): Promise<string> {
    const path = await createQuickCapture(this.vaultAdapter, title, {
      draftInboxDir: this.settings.draftInboxDir,
    });
    await this.syncFile(path);
    new Notice(`已捕获任务到 ${path}`);
    return path;
  }

  private async syncFile(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file) await this.refreshFileContent(file as TFile);
    else {
      this.rebuildSnapshot();
      this.refreshView();
    }
  }

  async updateEntryField(path: string, field: string, value: string): Promise<void> {
    try {
      await safeUpdateFields(this.vaultAdapter, path, { [field]: value });
      await this.syncFile(path);
    } catch (err) {
      new Notice(`写入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  loadSessions(): unknown {
    return this.sessionCache;
  }

  saveSessions(sessions: unknown): void {
    this.sessionCache = sessions;
    void this.saveData({ settings: this.settings, sessions });
  }

  /**
   * Runs a minimal one-shot pi-agent prompt. Explicit user action only: this
   * consumes a single short model call and uses pi-agent's own authentication.
   */
  async probeCli(): Promise<{ ok: boolean; message: string }> {
    if (!this.settings.enableCli) {
      return { ok: false, message: "CLI 已在设置中禁用，无法测试" };
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 60000);
    try {
      const adapter = this.app.vault.adapter as { getBasePath?: () => string; basePath?: string };
      const cwd = adapter.getBasePath?.() ?? adapter.basePath ?? "";
      const result = await runCliTask(
        {
          prompt: "只回复 OK",
          sessionId: `atkanban-probe-${Date.now().toString(36)}`,
          cwd,
          signal: controller.signal,
        },
        { cliPath: this.settings.cliPath },
      );
      if (timedOut) {
        return { ok: false, message: "CLI 测试超时（60 秒），请检查网络或 pi-agent 状态" };
      }
      if (result.error) {
        return { ok: false, message: result.error };
      }
      return { ok: true, message: `pi-agent 正常返回（耗时 ${(result.durationMs / 1000).toFixed(1)}s）` };
    } finally {
      clearTimeout(timer);
    }
  }

  async loadSettings(): Promise<void> {
    const data = (await this.loadData()) as { settings?: Record<string, unknown>; sessions?: unknown } | null;
    const raw = data?.settings ?? {};
    const storedPath = typeof raw.cliPath === "string" ? raw.cliPath.trim() : "";
    // Migrate the previous CodeBuddy default; pi-agent manages authentication itself.
    const cliPath = !storedPath || /codebuddy/i.test(storedPath) ? DEFAULT_SETTINGS.cliPath : storedPath;
    const wip = Number(raw.wipLimit);
    this.settings = {
      cliPath,
      draftInboxDir: typeof raw.draftInboxDir === "string" && raw.draftInboxDir.trim()
        ? raw.draftInboxDir.trim()
        : DEFAULT_SETTINGS.draftInboxDir,
      wipLimit: Number.isFinite(wip) && wip > 0 ? Math.floor(wip) : DEFAULT_SETTINGS.wipLimit,
      enableCli: typeof raw.enableCli === "boolean" ? raw.enableCli : DEFAULT_SETTINGS.enableCli,
      enableModelAnswer: typeof raw.enableModelAnswer === "boolean" ? raw.enableModelAnswer : DEFAULT_SETTINGS.enableModelAnswer,
    };
    this.sessionCache = data?.sessions ?? [];
    await this.saveData({ settings: this.settings, sessions: this.sessionCache });
  }

  async saveSettings(): Promise<void> {
    await this.saveData({ settings: this.settings, sessions: this.sessionCache });
    this.cli = detectCli(this.settings.cliPath);
  }

  openSource(ref: string): void {
    const entry = this.snapshot.byRef[ref] ?? this.snapshot.byPath[ref];
    if (entry?.file) void this.app.workspace.getLeaf(false).openFile(entry.file);
  }
}

class WorkbenchSettingTab extends PluginSettingTab {
  constructor(
    app: ObsidianWorkbenchPlugin["app"],
    private readonly plugin: ObsidianWorkbenchPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Obsidian 工作台设置" });

    new Setting(containerEl)
      .setName("启用 pi-agent CLI 任务")
      .setDesc("关闭后仅使用本地知识库规则引擎，不启动外部进程")
      .addToggle((t) => t.setValue(this.plugin.settings.enableCli).onChange(async (v) => {
        this.plugin.settings.enableCli = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("Agent 对话使用真实模型")
      .setDesc("开启后由本机 pi-agent 依据只读白名单快照生成对话回答，并校验来源；模型不可用或超时自动回退本地规则引擎")
      .addToggle((t) => t.setValue(this.plugin.settings.enableModelAnswer).onChange(async (v) => {
        this.plugin.settings.enableModelAnswer = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("pi-agent CLI 路径")
      .setDesc("本机 pi 可执行文件路径，仅用于发起任务")
      .addText((t) => t.setValue(this.plugin.settings.cliPath).onChange(async (v) => {
        this.plugin.settings.cliPath = v.trim();
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("pi-agent 认证")
      .setDesc("认证由 pi-agent 自行管理，凭据保存在 ~/.pi/agent/auth.json，插件不读取或保存凭据。首次使用请在终端执行 pi auth login，或用 pi auth login <provider> --api-key 配置服务商 Key");

    new Setting(containerEl)
      .setName("测试 pi-agent")
      .setDesc("发起一次最小 CLI 请求验证当前安装与认证，会消耗一次短模型调用")
      .addButton((b) => b
        .setButtonText("测试 CLI")
        .onClick(async () => {
          new Notice("正在测试 pi-agent…");
          const result = await this.plugin.probeCli();
          new Notice(result.message, 8000);
        }));

    new Setting(containerEl)
      .setName("草稿采纳目录")
      .setDesc("二次确认后新建记录卡的落盘目录，默认 00_Inbox/")
      .addText((t) => t.setValue(this.plugin.settings.draftInboxDir).onChange(async (v) => {
        this.plugin.settings.draftInboxDir = v.trim() || "00_Inbox/";
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("WIP 上限")
      .setDesc("进行中任务数高于该值时在驾驶舱告警")
      .addText((t) => t.setValue(String(this.plugin.settings.wipLimit)).onChange(async (v) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) {
          this.plugin.settings.wipLimit = Math.floor(n);
          await this.plugin.saveSettings();
        }
      }));

    new Setting(containerEl)
      .setName("初始化知识库目录")
      .setDesc("在当前库中创建看板插件需要的目录结构：00_Inbox、01_项目、02_任务、03_知识条目、04_选题、05_方案文档、06_数据库、07_复盘、_templates、_assets。已存在的目录不会改动，同名文件不会被覆盖。")
      .addButton((b) => b
        .setButtonText("初始化知识库目录")
        .setCta()
        .onClick(async () => {
          const result = await this.plugin.initKbDirectories();
          const summary = summarizeInitResult(result);
          new Notice(`知识库目录初始化完成：${summary}`, result.conflicts.length + result.failed.length > 0 ? 10000 : 6000);
        }));
  }
}
