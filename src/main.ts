import { Notice, Plugin, PluginSettingTab, Setting, type TAbstractFile, type TFile } from "obsidian";
import { promises as fs, realpathSync } from "node:fs";
import path from "node:path";
import { buildSnapshot } from "./kb/scope";
import { answer } from "./agent/responder";
import { createDraftCard, createQuickCapture, draftConfirmToken, safeUpdateFields, type VaultLike } from "./kb/writer";
import { initKbDirectories as initKbDirectoriesInVault, summarizeInitResult, type InitDirsResult } from "./kb/init";
import { detectCli } from "./cli/command";
import { answerWithModel as answerWithModelInCli, type ModelAnswerResult } from "./agent/modelResponder";
import { runCliTask } from "./cli/runner";
import { AgentRuntime, ensurePiExtensionFile, removePiExtensionFile, type AgentRunRequest, type AgentRunResult } from "./agent/agentRuntime";
import { AgentToolExecutor } from "./agent/kbTools";
import { TOOL_ALLOWED_DIRS } from "./kb/pathGuard";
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
  enableAgentTools: true,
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
  private adapterImpl: VaultLike | null = null;
  private agentRuntime: AgentRuntime | null = null;
  private agentToolExecutor: AgentToolExecutor | null = null;
  private extensionFilePath = "";
  private runtimeInitError = "";

  async onload(): Promise<void> {
    await this.loadSettings();
    this.cli = detectCli(this.settings.cliPath);
    await this.loadAllContent();
    this.rebuildSnapshot();
    await this.initAgentRuntime();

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

    const onChange = (file: TAbstractFile, oldPath?: string) => {
      if (oldPath) this.contentCache.delete(oldPath);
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
    void this.disposeAgentRuntime().then(() => {
      if (this.extensionFilePath) void removePiExtensionFile(this.extensionFilePath);
    });
  }

  private get vaultBasePath(): string {
    const adapter = this.app.vault.adapter as { getBasePath?: () => string; basePath?: string };
    return adapter.getBasePath?.() ?? adapter.basePath ?? "";
  }

  private realVaultBasePath(): string {
    const base = this.vaultBasePath;
    if (!base) return "";
    try {
      return realpathSync(base);
    } catch {
      return path.resolve(base);
    }
  }

  /** Resolves existing targets (or nearest existing ancestor) through symlinks. */
  private async resolveVaultRealPath(relativePath: string): Promise<string | null> {
    const base = this.vaultBasePath;
    if (!base) return null;
    const absolute = path.resolve(base, relativePath);
    let current = absolute;
    const tail: string[] = [];
    for (let depth = 0; depth < 64; depth += 1) {
      try {
        await fs.lstat(current);
        break;
      } catch {
        const parent = path.dirname(current);
        if (parent === current) break;
        tail.unshift(path.basename(current));
        current = parent;
      }
    }
    try {
      const realBase = await fs.realpath(current);
      return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
    } catch {
      return null;
    }
  }

  private createVaultAdapter(): VaultLike {
    const vault = this.app.vault;
    const fileManager = (this.app as unknown as {
      fileManager?: {
        renameFile?: (file: TFile, newPath: string) => Promise<void>;
        trashFile?: (file: TAbstractFile) => Promise<void>;
      };
    }).fileManager;
    return {
      read: (pathValue) => {
        const file = vault.getAbstractFileByPath(pathValue);
        if (!file) return Promise.reject(new Error(`文件不存在：${pathValue}`));
        return vault.cachedRead(file as TFile);
      },
      process: (pathValue, fn) => {
        const file = vault.getAbstractFileByPath(pathValue);
        if (!file) return Promise.reject(new Error(`文件不存在：${pathValue}`));
        return vault.process(file as TFile, (content) => fn(content));
      },
      create: (pathValue, content) => vault.create(pathValue, content).then(() => undefined),
      exists: (pathValue) => vault.getAbstractFileByPath(pathValue) !== null,
      createFolder: (pathValue) => vault.createFolder(pathValue).then(() => undefined),
      list: async (dir) => {
        const prefix = dir.endsWith("/") ? dir : `${dir}/`;
        return vault.getMarkdownFiles().filter((file) => file.path.startsWith(prefix)).map((file) => file.path);
      },
      rename: async (oldPath, newPath) => {
        const file = vault.getAbstractFileByPath(oldPath);
        if (!file) throw new Error(`文件不存在：${oldPath}`);
        if (fileManager?.renameFile) {
          await fileManager.renameFile(file as TFile, newPath);
          return;
        }
        await vault.rename(file, newPath);
      },
      trash: async (pathValue) => {
        const file = vault.getAbstractFileByPath(pathValue);
        if (!file) throw new Error(`文件不存在：${pathValue}`);
        if (fileManager?.trashFile) {
          await fileManager.trashFile(file);
          return `.trash/${pathValue}`;
        }
        await (vault as unknown as { trash: (target: TAbstractFile, system: boolean) => Promise<void> })
          .trash(file, true);
        return `.trash/${pathValue}`;
      },
      resolveRealPath: (relativePath) => this.resolveVaultRealPath(relativePath),
    };
  }

  private get vaultAdapter(): VaultLike {
    if (!this.adapterImpl) this.adapterImpl = this.createVaultAdapter();
    return this.adapterImpl;
  }

  private async initAgentRuntime(): Promise<void> {
    const base = this.vaultBasePath;
    if (!base) {
      this.runtimeInitError = "无法确定当前 vault 路径";
      return;
    }
    try {
      const pluginDir = this.manifest.dir
        ? path.join(base, this.manifest.dir)
        : path.join(base, this.app.vault.configDir, "plugins", this.manifest.id);
      this.extensionFilePath = await ensurePiExtensionFile(pluginDir);
      const realBase = this.realVaultBasePath() || base;
      this.agentToolExecutor = new AgentToolExecutor({
        vault: this.vaultAdapter,
        getSnapshot: () => this.snapshot,
        refresh: (paths) => this.refreshAfterTool(paths),
        draftInboxDir: () => this.settings.draftInboxDir,
        scope: TOOL_ALLOWED_DIRS,
        basePath: realBase,
        resolveRealPath: (relativePath) => this.resolveVaultRealPath(relativePath),
        now: () => new Date(),
      });
      this.agentRuntime = new AgentRuntime({
        cliPath: this.settings.cliPath,
        cwd: base,
        extensionPath: this.extensionFilePath,
        scope: TOOL_ALLOWED_DIRS,
        executeTool: (name, args, ctx) => {
          if (!this.agentToolExecutor) {
            return Promise.resolve({ ok: false, status: "error", text: "工具执行器不可用", error: "工具执行器不可用" });
          }
          return this.agentToolExecutor.execute(name, args, ctx);
        },
      });
      await this.agentRuntime.start();
      this.runtimeInitError = "";
    } catch (err) {
      this.runtimeInitError = err instanceof Error ? err.message : String(err);
      this.agentRuntime = null;
    }
  }

  private async refreshAfterTool(paths: string[]): Promise<void> {
    const vault = this.app.vault;
    for (const filePath of paths) {
      this.contentCache.delete(filePath);
      const file = vault.getAbstractFileByPath(filePath);
      if (file) {
        try {
          this.contentCache.set(filePath, await vault.cachedRead(file as TFile));
        } catch {
          this.contentCache.delete(filePath);
        }
      }
    }
    this.rebuildSnapshot();
    this.refreshView();
  }

  async runAgentTools(request: AgentRunRequest): Promise<AgentRunResult> {
    if (!this.settings.enableAgentTools || !this.settings.enableCli || !this.settings.enableModelAnswer) {
      const reason = !this.settings.enableAgentTools
        ? "Agent 工具循环已在设置中关闭"
        : !this.settings.enableCli
          ? "本机 CLI 已禁用"
          : "真实模型回答已禁用";
      return {
        ok: false, text: "", finalText: "", aborted: false, error: reason,
        startupFailed: true, toolSteps: 0, agentSessionId: request.agentSessionId, hadToolCalls: false,
      };
    }
    if (!this.agentRuntime) {
      await this.initAgentRuntime();
    }
    if (!this.agentRuntime) {
      const reason = this.runtimeInitError || "Agent 工具运行时不可用";
      return {
        ok: false, text: "", finalText: "", aborted: false, error: reason,
        startupFailed: true, toolSteps: 0, agentSessionId: request.agentSessionId, hadToolCalls: false,
      };
    }
    try {
      await this.agentRuntime.start();
    } catch (err) {
      const reason = `本地工具桥启动失败：${err instanceof Error ? err.message : String(err)}`;
      return {
        ok: false, text: "", finalText: "", aborted: false, error: reason,
        startupFailed: true, toolSteps: 0, agentSessionId: request.agentSessionId, hadToolCalls: false,
      };
    }
    return this.agentRuntime.run(request);
  }

  releaseAgentSession(chatSessionId: string): void {
    this.agentRuntime?.releaseSession(chatSessionId);
  }

  async disposeAgentRuntime(): Promise<void> {
    const runtime = this.agentRuntime;
    this.agentRuntime = null;
    if (runtime) await runtime.disposeAll();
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
      enableAgentTools: typeof raw.enableAgentTools === "boolean" ? raw.enableAgentTools : DEFAULT_SETTINGS.enableAgentTools,
    };
    this.sessionCache = data?.sessions ?? [];
    await this.saveData({ settings: this.settings, sessions: this.sessionCache });
  }

  async saveSettings(): Promise<void> {
    const previousCliPath = this.cli.path;
    await this.saveData({ settings: this.settings, sessions: this.sessionCache });
    this.cli = detectCli(this.settings.cliPath);
    if (previousCliPath !== this.settings.cliPath && this.agentRuntime) {
      await this.disposeAgentRuntime();
      await this.initAgentRuntime();
    }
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
      .setDesc("开启后由本机 pi-agent 依据白名单快照生成对话回答并校验来源；模型不可用或超时自动回退本地规则引擎")
      .addToggle((t) => t.setValue(this.plugin.settings.enableModelAnswer).onChange(async (v) => {
        this.plugin.settings.enableModelAnswer = v;
        await this.plugin.saveSettings();
      }));

    new Setting(containerEl)
      .setName("启用 Agent 工具循环（知识库受控读写）")
      .setDesc("开启后 Agent 模式通过 pi RPC + 受控知识库工具读写白名单笔记，写入前按会话权限（只读/询问/自动编辑）确认；关闭后回退一次性模型/规则引擎，不执行任何工具写入")
      .addToggle((t) => t.setValue(this.plugin.settings.enableAgentTools).onChange(async (v) => {
        this.plugin.settings.enableAgentTools = v;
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
      .setDesc("认证由 pi-agent 自行管理，凭据保存在 ~/.pi/agent/auth.json，插件不读取或保存凭据。首次使用请在终端执行 pi auth login，或用 pi auth login <provider> --api-key 配置服务商 Key；Agent 工具循环仅加载插件自带的只读/受控写入工具，不启用内置 bash/MCP");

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
