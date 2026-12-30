import { Notice, Plugin, PluginSettingTab, Setting, type TAbstractFile, type TFile } from "obsidian";
import { buildSnapshot } from "./kb/scope";
import { createDraftCard, draftConfirmToken, safeUpdateFields, type VaultLike } from "./kb/writer";
import { detectCli } from "./cli/command";
import {
  checkCliCompat,
  repairCliCompat as applyCliCompatRepair,
  type CliCompatRepairResult,
  type CliCompatStatus,
} from "./cli/compat";
import {
  clearCliCredentials,
  getCredentialStatus,
  migrateLegacyCredentials,
  readCliAuth,
  saveCliCredential,
  type CliCredentialStatus,
  type CredentialKind,
  type SecretStore,
} from "./cli/credentials";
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
  cliBaseUrl: "",
};

export default class ObsidianWorkbenchPlugin extends Plugin implements WorkbenchHost {
  settings: WorkbenchSettings = { ...DEFAULT_SETTINGS };
  private sessionCache: unknown = [];
  private contentCache = new Map<string, string>();
  private snapshot: KbSnapshot = buildSnapshot([], { read: () => null });
  private cli: CliDetection = {
    available: false, path: DEFAULT_SETTINGS.cliPath, version: "", reason: "尚未检测",
  };
  private compat: CliCompatStatus = checkCliCompat("");
  private view: WorkbenchView | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.cli = detectCli(this.settings.cliPath);
    this.compat = checkCliCompat(this.settings.cliPath);
    if (this.compat.needsRepair) {
      new Notice(
        `WorkBuddy CLI 缺少兼容入口：${this.compat.missing.join("、")}。可在设置页点击「修复 CLI 入口」`,
        10000,
      );
    }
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
      id: "repair-cli-compat",
      name: "修复 WorkBuddy CLI 兼容入口",
      callback: () => {
        const result = this.repairCliCompat();
        new Notice(result.message, 8000);
      },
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

  getCliCompatStatus(): CliCompatStatus {
    return this.compat;
  }

  /** Re-checks the CLI compatibility shims against the configured CLI path. */
  refreshCliCompat(): CliCompatStatus {
    this.compat = checkCliCompat(this.settings.cliPath);
    return this.compat;
  }

  /** Rewrites missing shims, then refreshes detection and compat status. */
  repairCliCompat(): CliCompatRepairResult {
    const result = applyCliCompatRepair(this.settings.cliPath);
    this.compat = checkCliCompat(this.settings.cliPath);
    if (result.ok) {
      this.cli = detectCli(this.settings.cliPath);
    }
    return result;
  }

  async runCli(options: CliRunOptions): Promise<CliResult> {
    if (!this.settings.enableCli) {
      return { command: "", exitCode: null, durationMs: 0, output: "", stderr: "", aborted: false, error: "CLI 已在设置中禁用" };
    }
    return runCliTask(
      {
        ...options,
        auth: readCliAuth(this.secretStore()),
        baseUrl: this.settings.cliBaseUrl,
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

  /** Obsidian's OS-backed secret storage; null on runtimes older than 1.11.4. */
  private secretStore(): SecretStore | null {
    const storage = (this.app as { secretStorage?: SecretStore }).secretStorage;
    return storage && typeof storage.getSecret === "function" && typeof storage.setSecret === "function"
      ? storage
      : null;
  }

  getCliCredentialStatus(): CliCredentialStatus {
    return getCredentialStatus(this.secretStore());
  }

  saveCliCredential(kind: CredentialKind, value: string): boolean {
    return saveCliCredential(this.secretStore(), kind, value);
  }

  clearCliCredentials(): void {
    clearCliCredentials(this.secretStore());
  }

  /**
   * Runs a minimal one-shot CLI prompt with the stored credentials to verify
   * they are accepted. Explicit user action only: with valid credentials this
   * consumes a single short model call.
   */
  async probeCliCredentials(): Promise<{ ok: boolean; message: string }> {
    if (!this.settings.enableCli) {
      return { ok: false, message: "CLI 已在设置中禁用，无法测试凭据" };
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
          auth: readCliAuth(this.secretStore()),
          baseUrl: this.settings.cliBaseUrl,
          signal: controller.signal,
        },
        { cliPath: this.settings.cliPath },
      );
      if (timedOut) {
        return { ok: false, message: "凭据测试超时（60 秒），请检查网络或 CLI 状态" };
      }
      if (result.error) {
        return { ok: false, message: result.error };
      }
      return { ok: true, message: `凭据可用，CLI 正常返回（耗时 ${(result.durationMs / 1000).toFixed(1)}s）` };
    } finally {
      clearTimeout(timer);
    }
  }

  async loadSettings(): Promise<void> {
    const data = (await this.loadData()) as { settings?: Record<string, unknown>; sessions?: unknown } | null;
    const raw: Record<string, unknown> = { ...(data?.settings ?? {}) };
    // Credentials are never persisted in data.json: migrate any legacy plaintext
    // values into secret storage and strip them from the settings object.
    const cleaned = migrateLegacyCredentials(this.secretStore(), raw);
    this.settings = Object.assign({}, DEFAULT_SETTINGS, raw as Partial<WorkbenchSettings>);
    this.sessionCache = data?.sessions ?? [];
    if (cleaned) {
      await this.saveData({ settings: this.settings, sessions: this.sessionCache });
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData({ settings: this.settings, sessions: this.sessionCache });
    this.cli = detectCli(this.settings.cliPath);
    this.compat = checkCliCompat(this.settings.cliPath);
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
      .setName("CLI 服务地址（高级）")
      .setDesc("可选。注入到 CLI 子进程的 CODEBUDDY_BASE_URL，用于私有网关或本地代理；须为 http(s) 地址，留空使用 CLI 默认服务")
      .addText((t) => t.setValue(this.plugin.settings.cliBaseUrl).setPlaceholder("留空使用默认服务").onChange(async (v) => {
        this.plugin.settings.cliBaseUrl = v.trim();
        await this.plugin.saveSettings();
      }));

    const compat = this.plugin.refreshCliCompat();
    new Setting(containerEl)
      .setName("CLI 兼容入口")
      .setDesc(`${compat.summary}。仅适用于只带 lite-wb 包的 WorkBuddy 安装；入口文件位于 CLI 安装目录，应用更新后可能被移除，届时可重新写入`)
      .addButton((b) => {
        b.setButtonText("重新检测").onClick(() => this.display());
        if (compat.needsRepair) {
          b.setButtonText("修复 CLI 入口").setCta().onClick(() => {
            const result = this.plugin.repairCliCompat();
            new Notice(result.message, 8000);
            this.display();
          });
        }
      });

    const credentialStatus = this.plugin.getCliCredentialStatus();
    const storeNote = credentialStatus.available
      ? "凭据保存在系统密钥存储（Obsidian SecretStorage），不写入插件 data.json"
      : "当前 Obsidian 版本不支持密钥存储（需 1.11.4 及以上），无法保存凭据";
    let tokenDraft = "";
    let apiKeyDraft = "";
    let authFileDraft = "";

    new Setting(containerEl)
      .setName("CLI 登录令牌（AUTH_TOKEN）")
      .setDesc(`可选。注入到 CLI 子进程的 CODEBUDDY_AUTH_TOKEN；留空沿用 CLI 本机登录态。当前状态：${credentialStatus.authToken ? "已配置" : "未配置"}。${storeNote}`)
      .addText((t) => {
        t.inputEl.type = "password";
        t.inputEl.autocomplete = "off";
        t.setPlaceholder(credentialStatus.authToken ? "已配置，留空保持不变" : "未配置")
          .onChange((v) => {
            tokenDraft = v;
          });
      });

    new Setting(containerEl)
      .setName("CLI API Key")
      .setDesc(`可选。注入到 CLI 子进程的 CODEBUDDY_API_KEY；与登录令牌二选一或按服务端要求填写。当前状态：${credentialStatus.apiKey ? "已配置" : "未配置"}。${storeNote}`)
      .addText((t) => {
        t.inputEl.type = "password";
        t.inputEl.autocomplete = "off";
        t.setPlaceholder(credentialStatus.apiKey ? "已配置，留空保持不变" : "未配置")
          .onChange((v) => {
            apiKeyDraft = v;
          });
      });

    new Setting(containerEl)
      .setName("CLI 凭据文件路径")
      .setDesc(`可选。注入到 CLI 子进程的 CODEBUDDY_AUTH_FILE_PATH，须为绝对路径；CLI 自行读取该文件，插件不读取或复制文件内容。当前状态：${credentialStatus.authFile ? "已配置" : "未配置"}。与令牌/API Key 同时配置时由 CLI 决定优先级`)
      .addText((t) => {
        t.inputEl.autocomplete = "off";
        t.setPlaceholder(credentialStatus.authFile ? "已配置，留空保持不变" : "例如 /Users/you/.workbuddy/auth.json")
          .onChange((v) => {
            authFileDraft = v;
          });
      });

    new Setting(containerEl)
      .setName("凭据保存")
      .setDesc("保存后仅写入系统密钥存储；插件 data.json 与会话记录不包含凭据原文。「测试凭据」会发起一次最小 CLI 请求验证是否可用，有效凭据下会消耗一次短模型调用")
      .addButton((b) => b
        .setButtonText("保存凭据")
        .setCta()
        .onClick(() => {
          if (!credentialStatus.available) {
            new Notice("当前 Obsidian 版本不支持密钥存储，凭据未保存");
            return;
          }
          const saved: string[] = [];
          try {
            if (this.plugin.saveCliCredential("token", tokenDraft)) saved.push("登录令牌");
            if (this.plugin.saveCliCredential("apiKey", apiKeyDraft)) saved.push("API Key");
            if (this.plugin.saveCliCredential("authFile", authFileDraft)) saved.push("凭据文件路径");
          } catch (err) {
            new Notice(`凭据保存失败：${err instanceof Error ? err.message : String(err)}`);
            return;
          }
          if (saved.length === 0) {
            new Notice("未填写新的凭据，已存凭据保持不变");
            return;
          }
          new Notice(`已保存：${saved.join("、")}`);
          this.display();
        }))
      .addButton((b) => b
        .setButtonText("测试凭据")
        .onClick(async () => {
          new Notice("正在测试 CLI 凭据…");
          const result = await this.plugin.probeCliCredentials();
          new Notice(result.message, 8000);
        }))
      .addButton((b) => b
        .setButtonText("清除凭据")
        .onClick(() => {
          if (!credentialStatus.available) {
            new Notice("当前 Obsidian 版本不支持密钥存储");
            return;
          }
          this.plugin.clearCliCredentials();
          new Notice("已清除 CLI 凭据");
          this.display();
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
  }
}
