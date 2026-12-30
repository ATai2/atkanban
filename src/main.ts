import { Notice, Plugin, PluginSettingTab, Setting, type TAbstractFile, type TFile } from "obsidian";
import { buildSnapshot } from "./kb/scope";
import { createDraftCard, draftConfirmToken, safeUpdateFields, type VaultLike } from "./kb/writer";
import { detectCli } from "./cli/command";
import { runCliTask } from "./cli/runner";
import type {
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
  cliPath: "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy",
  draftInboxDir: "00_Inbox/",
  wipLimit: 3,
  enableCli: true,
  cliAuthToken: "",
  cliApiKey: "",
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
    return runCliTask(
      {
        ...options,
        auth: {
          authToken: this.settings.cliAuthToken,
          apiKey: this.settings.cliApiKey,
        },
      },
      { cliPath: this.settings.cliPath },
    );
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

  async loadSettings(): Promise<void> {
    const data = (await this.loadData()) as { settings?: Partial<WorkbenchSettings>; sessions?: unknown } | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data?.settings ?? {});
    this.sessionCache = data?.sessions ?? [];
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
      .setName("启用 WorkBuddy CLI 任务")
      .setDesc("关闭后仅使用本地知识库规则引擎，不启动外部进程")
      .addToggle((t) => t.setValue(this.plugin.settings.enableCli).onChange(async (v) => {
        this.plugin.settings.enableCli = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("WorkBuddy CLI 路径")
      .setDesc("本机 codebuddy 可执行文件路径，仅用于发起任务")
      .addText((t) => t.setValue(this.plugin.settings.cliPath).onChange(async (v) => {
        this.plugin.settings.cliPath = v.trim();
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("CLI 登录令牌（AUTH_TOKEN）")
      .setDesc("可选。注入到 CLI 子进程的 CODEBUDDY_AUTH_TOKEN；留空则沿用 CLI 本机登录态。以明文保存在本插件 data.json，请仅在可信本机使用")
      .addText((t) => {
        t.inputEl.type = "password";
        t.inputEl.autocomplete = "off";
        t.setPlaceholder("留空表示不注入")
          .setValue(this.plugin.settings.cliAuthToken)
          .onChange(async (v) => {
            this.plugin.settings.cliAuthToken = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("CLI API Key")
      .setDesc("可选。注入到 CLI 子进程的 CODEBUDDY_API_KEY；与登录令牌二选一或按厂商要求填写。以明文保存在本插件 data.json")
      .addText((t) => {
        t.inputEl.type = "password";
        t.inputEl.autocomplete = "off";
        t.setPlaceholder("留空表示不注入")
          .setValue(this.plugin.settings.cliApiKey)
          .onChange(async (v) => {
            this.plugin.settings.cliApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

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
  }
}
