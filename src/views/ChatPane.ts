import { answer as generateAnswer } from "../agent/responder";
import type { ModelAnswerResult } from "../agent/modelResponder";
import type { AgentContext, ToolPermissionMode } from "../types";
import { planTools } from "../agent/tools";
import { draftConfirmToken } from "../kb/writer";
import type { AgentRunRequest, AgentRunResult } from "../agent/agentRuntime";
import type { RpcToolEndEvent, RpcToolStartEvent, RpcToolUpdateEvent } from "../agent/rpcRuntime";
import type { ApprovalDecision, ToolApprovalRequest } from "../agent/kbTools";
import type {
  Answer,
  ChatMessage,
  ChatSession,
  ChatTurn,
  CliDetection,
  CliRunOptions,
  CliResult,
  KbRef,
  KbSnapshot,
  TaskDraft,
  ToolCall,
  ToolName,
  ToolStatus,
  WorkbenchSettings,
} from "../types";
import { escapeHtml } from "./SessionSidebar";

export interface ChatPaneCallbacks {
  getSession(): ChatSession | undefined;
  getSnapshot(): KbSnapshot;
  getCliDetection(): CliDetection;
  readonly settings: WorkbenchSettings;
  runCli(options: CliRunOptions): Promise<CliResult>;
  answerWithModel(
    snapshot: KbSnapshot,
    question: string,
    ctx?: AgentContext,
    signal?: AbortSignal,
    history?: ChatTurn[],
  ): Promise<ModelAnswerResult>;
  adoptDraft(draft: TaskDraft, token: string): Promise<string>;
  onChange(): void;
  openRef(ref: string): void;
  /** Optional: real pi RPC tool loop (omitted by legacy tests/rule-only mode). */
  runAgentTools?(request: AgentRunRequest): Promise<AgentRunResult>;
  releaseAgentSession?(chatSessionId: string): void;
  approvalTimeoutMs?: number;
}

const TOOL_ICON: Record<string, string> = {
  "kb.list_scope": "S",
  "kb.search": "F",
  "kb.read": "R",
  "kb.aggregate": "A",
  "kb.create": "+",
  "kb.update_fields": "U",
  "kb.append": "P",
  "kb.edit": "E",
  "kb.move": "→",
  "kb.delete": "×",
  "cli.run": "$",
  "draft.create": "D",
  "model.answer": "M",
  read: "R",
  write: "W",
  edit: "E",
  bash: "$",
  powershell: "$",
  grep: "G",
  find: "F",
  ls: "L",
};

const PERMISSION_LABELS: Record<ToolPermissionMode, string> = {
  "read-only": "只读",
  ask: "询问",
  "auto-edit": "自动编辑",
  "full-access": "完全允许",
};

const PERMISSION_CYCLE: readonly ToolPermissionMode[] = ["ask", "auto-edit", "full-access", "read-only"];

const DEFAULT_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

export function sessionPermissionMode(session: ChatSession | undefined): ToolPermissionMode {
  const mode = session?.toolPermissionMode;
  return mode === "read-only" || mode === "auto-edit" || mode === "full-access" || mode === "ask" ? mode : "ask";
}

function permissionLabel(mode: ToolPermissionMode): string {
  return PERMISSION_LABELS[mode] ?? mode;
}

function clock(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `今天 ${hh}:${mm}`;
}

function shortTime(): string {
  return clock().replace(/^今天 /, "");
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function cliAnswer(): Answer {
  return {
    title: "",
    level: "ok",
    flag: "CLI 任务已完成",
    paragraphs: [],
    bullets: [],
    warnings: [],
    sources: [],
    intent: "qa",
  };
}

function answerToText(a: Answer): string {
  const out: string[] = [];
  if (a.title) out.push(a.title);
  if (a.paragraphs.length) out.push("", a.paragraphs.join("\n"));
  if (a.bullets.length) out.push("", a.bullets.map((b) => `• ${b}`).join("\n"));
  if (a.warnings.length) out.push("", a.warnings.map((w) => `! ${w}`).join("\n"));
  return out.join("\n").trim();
}

function rpcAnswer(sources: KbRef[], toolCount: number, changedCount: number): Answer {
  const hasSources = sources.length > 0;
  return {
    title: "",
    level: hasSources ? "ok" : "general",
    flag: hasSources
      ? "已由真实模型依据知识库回答"
      : toolCount > 0
        ? (changedCount > 0 ? "Agent 工具执行完成（已修改知识库）" : "Agent 工具执行完成（未引用知识库）")
        : "通用回答（未引用知识库）",
    paragraphs: [],
    bullets: [],
    warnings: [],
    sources,
    intent: "qa",
  };
}

function formatDurationMs(ms: number): string {
  const value = Number.isFinite(ms) && ms > 0 ? ms : 0;
  return `${(value / 1000).toFixed(1)}s`;
}

export function draftTitleFromAnswer(prompt: string, answer?: Answer | null): string {
  const explicit = (answer?.bullets ?? [])
    .map((line) => line.trim())
    .find((line) => /^标题\s*[:：]/.test(line));
  if (explicit) {
    const title = explicit.replace(/^标题\s*[:：]\s*/, "").trim();
    if (title) return title.slice(0, 60);
  }
  return prompt
    .replace(/^(帮我|请|给我)?(生成|新建|创建|拆解)/, "")
    .replace(/一条?任务草稿?|草稿/g, "")
    .trim()
    .slice(0, 60) || "待确认任务草稿";
}

export class ChatPane {
  private mode: "agent" | "cli" = "agent";
  private running = false;
  private runToken = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private abort: AbortController | null = null;
  private banner: { text: string; retry?: boolean } | null = null;
  private focus: KbRef | undefined;
  private popoverOpen = false;
  private popoverKind: "at" | "slash" | null = null;
  private cwd = "";
  private modalConfirm: (() => void) | null = null;
  private modalTrigger: HTMLElement | null = null;
  private pendingFallbackReason = "";
  private pendingApproval: {
    toolId: string;
    request: ToolApprovalRequest;
    resolve: (decision: ApprovalDecision) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private approvalQueue: Array<{ request: ToolApprovalRequest; resolve: (decision: ApprovalDecision) => void }> = [];

  constructor(
    private readonly el: HTMLElement,
    private readonly cb: ChatPaneCallbacks,
  ) {
    this.el.innerHTML = [
      '<div class="wb-topbar"><div class="wb-topbar-inner">' +
      '<div class="wb-top-left"><span class="wb-top-title" data-role="title">新对话</span><span class="wb-top-tag" data-role="tag">Agent</span></div>' +
      '<div class="wb-top-right"><span class="wb-pill" data-role="cli">本机 CLI 检测中</span><button type="button" class="wb-top-action danger" data-act="clear">清空对话</button></div>' +
      '</div></div>',
      '<div class="wb-chat-scroll" data-role="scroll"><div class="wb-chat-inner" data-role="messages"></div></div>',
      '<div class="wb-composer-wrap"><div class="wb-composer">',
      '<textarea rows="2" data-role="prompt" placeholder="输入任务，回车发送；Shift+Enter 换行" aria-label="对话输入框"></textarea>',
      '<div class="wb-composer-bar"><div>',
      '<button type="button" class="wb-tool-btn" data-act="at" aria-haspopup="dialog" aria-expanded="false">@ 引用</button>',
      '<button type="button" class="wb-tool-btn" data-act="slash" aria-haspopup="dialog" aria-expanded="false">/ 命令</button>',
      '<button type="button" class="wb-mode-btn" data-act="mode" aria-pressed="false" title="切换 Agent / CLI 执行模式">Agent 模式</button>',
      '<button type="button" class="wb-mode-btn wb-permission-btn" data-act="permission" aria-haspopup="menu" aria-expanded="false" title="切换工具权限模式（只读/询问/自动编辑）">权限：询问</button>',
      '</div><div><span class="wb-char-hint hidden" data-role="hint"></span>',
      '<button type="button" class="wb-send-btn" data-act="send" disabled>发送</button>',
      '<button type="button" class="wb-stop-btn hidden" data-act="stop">停止</button></div></div></div>',
      '<div class="wb-composer-hint">知识库受控读写 · 依据来源可点击溯源 · 写入前按权限确认</div></div>',
      '<div data-role="popover"></div>',
      '<div class="wb-sr-only" data-role="live" role="status" aria-live="polite"></div>',
      '<div class="wb-modal-mask hidden" data-role="chat-modal-mask">',
      '<div class="wb-capture-dialog wb-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="wb-chat-modal-title">',
      '<h2 class="wb-capture-title" id="wb-chat-modal-title" data-role="chat-modal-title">确认操作</h2>',
      '<div class="wb-capture-hint" data-role="chat-modal-hint"></div>',
      '<div class="wb-capture-actions">',
      '<button type="button" class="wb-btn" data-act="chat-modal-cancel">取消</button>',
      '<button type="button" class="wb-btn primary" data-act="chat-modal-confirm">确认</button>',
      '</div></div></div>',
    ].join("");

    const prompt = this.promptEl;
    prompt.addEventListener("input", () => this.renderControls());
    prompt.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        this.submit();
      }
    });

    this.el.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement;
      const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "chat-modal-cancel") return this.closeModal();
      if (act === "chat-modal-confirm") return this.confirmModal();
      if (act === "send") return this.submit();
      if (act === "stop") return this.stop();
      if (act === "clear") {
        this.openConfirm(
          "确认清空当前会话消息？",
          "当前会话的消息记录将被清空，会话本身保留。",
          "清空",
          () => this.clearCurrent(),
          target.closest<HTMLElement>('[data-act="clear"]'),
        );
        return;
      }
      if (act === "mode") {
        this.mode = this.mode === "agent" ? "cli" : "agent";
        this.renderControls();
        return;
      }
      if (act === "permission") {
        this.cyclePermission();
        return;
      }
      const approvalTool = target.closest<HTMLElement>("[data-approval-allow],[data-approval-deny]");
      if (approvalTool) {
        const allow = approvalTool.hasAttribute?.("data-approval-allow") || Boolean(approvalTool.dataset?.approvalAllow);
        const toolId = approvalTool.dataset?.approvalAllow || approvalTool.dataset?.approvalDeny || "";
        const attr = approvalTool.getAttribute?.("data-approval-allow") || approvalTool.getAttribute?.("data-approval-deny") || "";
        return this.resolveToolApproval(toolId || attr, allow ? "allow" : "deny");
      }
      const openPath = target.closest<HTMLElement>("[data-open-path]")?.dataset.openPath;
      if (openPath) return this.cb.openRef(openPath);
      if (act === "at") return this.openAtPopover();
      if (act === "slash") return this.openSlashPopover();
      if (act === "close-popover") {
        this.closePopover();
        return;
      }

      const start = target.closest<HTMLElement>("[data-start]")?.dataset.start;
      if (start) return this.submit(start);
      const cliStart = target.closest<HTMLElement>("[data-start-cli]")?.dataset.startCli;
      if (cliStart) return this.submit(cliStart, { mode: "cli" });

      const cite = target.closest<HTMLElement>("[data-cite]")?.dataset.cite;
      if (cite) return this.cb.openRef(cite);

      const copy = target.closest<HTMLElement>("[data-copy]")?.dataset.copy;
      if (copy) {
        const msg = this.cb.getSession()?.messages.find((m) => m.id === copy);
        if (msg && navigator.clipboard) void navigator.clipboard.writeText(msg.text);
        return;
      }
      const adopt = target.closest<HTMLElement>("[data-adopt]")?.dataset.adopt;
      if (adopt) return void this.adoptDraft(adopt);
      const retry = target.closest<HTMLElement>("[data-retry]")?.dataset.retry;
      if (retry) return this.retry(retry);
      if (target.closest("[data-banner-retry]")) {
        this.banner = null;
        const s = this.cb.getSession();
        const last = s?.messages.filter((m) => m.role === "agent").slice(-1)[0];
        if (last) this.retry(last.id);
        return;
      }
      if (target.closest("[data-banner-close]")) {
        this.banner = null;
        this.render();
        return;
      }
      if (target.classList?.contains("wb-modal-mask")) {
        this.closeModal();
        return;
      }
      const pick = target.closest<HTMLElement>("[data-pick]")?.dataset.pick;
      if (pick) {
        const value = target.closest<HTMLElement>("[data-item]")?.dataset.item ?? "";
        this.promptEl.value = `${this.promptEl.value}${this.promptEl.value ? " " : ""}@${value} `;
        this.closePopover();
        this.promptEl.focus();
        this.renderControls();
      }
    });

    this.el.addEventListener("keydown", (ev) => {
      const event = ev as KeyboardEvent;
      if (this.pendingApproval) {
        if (event.key === "Escape") {
          event.preventDefault?.();
          this.resolveToolApproval(this.pendingApproval.toolId, "cancel");
          return;
        }
        if (event.key === "Tab") {
          this.trapApprovalFocus(event);
          return;
        }
      }
      if (this.isModalOpen()) {
        if (event.key === "Escape") {
          event.preventDefault?.();
          this.closeModal();
        } else if (event.key === "Tab") {
          this.trapModalFocus(event);
        }
        return;
      }
      if (event.key === "Escape" && this.popoverOpen) {
        event.preventDefault?.();
        this.closePopover(true);
      }
    });
  }

  private modalEls() {
    return {
      mask: this.el.querySelector<HTMLElement>('[data-role="chat-modal-mask"]'),
      dialog: this.el.querySelector<HTMLElement>('[data-role="chat-modal-mask"] .wb-confirm-dialog'),
      title: this.el.querySelector<HTMLElement>('[data-role="chat-modal-title"]'),
      hint: this.el.querySelector<HTMLElement>('[data-role="chat-modal-hint"]'),
      confirm: this.el.querySelector<HTMLButtonElement>('[data-act="chat-modal-confirm"]'),
    };
  }

  private isModalOpen(): boolean {
    const mask = this.el.querySelector<HTMLElement>('[data-role="chat-modal-mask"]');
    return Boolean(mask && !mask.classList.contains("hidden"));
  }

  private openConfirm(
    title: string,
    message: string,
    confirmLabel: string,
    onConfirm: () => void,
    trigger?: HTMLElement | null,
  ): void {
    const els = this.modalEls();
    this.modalConfirm = onConfirm;
    this.modalTrigger = trigger ?? (typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null);
    if (els.title) els.title.textContent = title;
    if (els.hint) els.hint.textContent = message;
    if (els.confirm) els.confirm.textContent = confirmLabel;
    els.mask?.classList.remove("hidden");
    this.setModalBackgroundInert(true);
    els.confirm?.focus?.();
  }

  private closeModal(): void {
    this.el.querySelector<HTMLElement>('[data-role="chat-modal-mask"]')?.classList.add("hidden");
    this.modalConfirm = null;
    this.setModalBackgroundInert(false);
    const trigger = this.modalTrigger;
    this.modalTrigger = null;
    trigger?.focus?.();
  }

  private confirmModal(): void {
    const action = this.modalConfirm;
    if (!action) return;
    this.closeModal();
    action();
  }

  private setModalBackgroundInert(on: boolean): void {
    const nodes: HTMLElement[] = [];
    for (const selector of [".wb-topbar", ".wb-chat-scroll", ".wb-composer-wrap", '[data-role="popover"]']) {
      const node = this.el.querySelector<HTMLElement>(selector);
      if (node) nodes.push(node);
    }
    const root = this.el.closest?.<HTMLElement>(".wb-view") ?? null;
    if (root) {
      root.querySelectorAll<HTMLElement>(".wb-nav, .wb-sessions, .wb-wb-pane").forEach((node) => nodes.push(node));
    }
    for (const node of nodes) {
      if (on) {
        node.setAttribute("inert", "");
        node.setAttribute("aria-hidden", "true");
      } else if (typeof node.removeAttribute === "function") {
        node.removeAttribute("inert");
        node.removeAttribute("aria-hidden");
      }
    }
  }

  private trapModalFocus(event: KeyboardEvent): void {
    const { dialog } = this.modalEls();
    if (!dialog) return;
    const items = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const outside = !dialog.contains(active as Node);
    if (event.shiftKey) {
      if (active === first || outside) {
        event.preventDefault?.();
        last.focus?.();
      }
    } else if (active === last || outside) {
      event.preventDefault?.();
      first.focus?.();
    }
  }

  private trapApprovalFocus(event: KeyboardEvent): void {
    const pending = this.pendingApproval;
    if (!pending) return;
    const card = this.el.querySelector<HTMLElement>(`[data-approval-card="${pending.toolId}"]`);
    if (!card) return;
    const buttons = Array.from(card.querySelectorAll<HTMLElement>("button:not([disabled])"));
    if (!buttons.length) return;
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const outside = !card.contains(active as Node);
    if (event.shiftKey) {
      if (active === first || outside) {
        event.preventDefault?.();
        last.focus?.();
      }
    } else if (active === last || outside) {
      event.preventDefault?.();
      first.focus?.();
    }
  }

  private cyclePermission(): void {
    const session = this.cb.getSession();
    if (!session || this.running) return;
    const current = sessionPermissionMode(session);
    const index = PERMISSION_CYCLE.indexOf(current);
    const next = PERMISSION_CYCLE[(index + 1) % PERMISSION_CYCLE.length];
    session.toolPermissionMode = next;
    this.cb.onChange();
    this.renderControls();
    const live = this.el.querySelector<HTMLElement>('[data-role="live"]');
    if (live) live.textContent = `工具权限已切换为${permissionLabel(next)}`;
  }

  private updateToolCall(toolId: string, patch: Partial<ToolCall>): ToolCall | null {
    const session = this.cb.getSession();
    if (!session) return null;
    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
      const msg = session.messages[i];
      if (msg.role !== "agent") continue;
      const tool = (msg.tools ?? []).find((item) => item.id === toolId);
      if (tool) {
        Object.assign(tool, patch);
        return tool;
      }
    }
    return null;
  }

  private enqueueApproval(request: ToolApprovalRequest): Promise<ApprovalDecision> {
    return new Promise<ApprovalDecision>((resolve) => {
      this.approvalQueue.push({ request, resolve });
      this.pumpApprovalQueue();
    });
  }

  private pumpApprovalQueue(): void {
    if (this.pendingApproval || this.approvalQueue.length === 0) return;
    const next = this.approvalQueue.shift()!;
    const tool = this.updateToolCall(next.request.toolCallId, {
      status: "awaiting_approval",
      operation: next.request.operation,
      path: next.request.path,
      targetPath: next.request.targetPath,
      preview: next.request.preview,
      fields: next.request.fields,
      error: "",
    });
    if (!tool) {
      // Tool event may not have arrived yet; still schedule so the bridge never hangs.
    }
    const timeoutMs = this.cb.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    const timer = setTimeout(() => {
      if (!this.pendingApproval || this.pendingApproval.toolId !== next.request.toolCallId) return;
      this.resolveToolApproval(next.request.toolCallId, "timeout");
    }, timeoutMs);
    this.pendingApproval = {
      toolId: next.request.toolCallId,
      request: next.request,
      resolve: next.resolve,
      timer,
    };
    this.cb.onChange();
    this.render();
    const live = this.el.querySelector<HTMLElement>('[data-role="live"]');
    if (live) live.textContent = `等待确认写入：${next.request.name} ${next.request.path ?? ""}`;
    const allow = this.el.querySelector<HTMLElement>(`[data-approval-allow="${next.request.toolCallId}"]`);
    allow?.focus?.();
  }

  /** Resolves the active inline approval card (also called by delegated click/Esc handlers). */
  resolveToolApproval(toolId: string, decision: "allow" | "deny" | "cancel" | "timeout"): void {
    const pending = this.pendingApproval;
    if (!pending) return;
    if (toolId && pending.toolId !== toolId) return;
    clearTimeout(pending.timer);
    this.pendingApproval = null;
    const mapped: ApprovalDecision =
      decision === "allow" ? "allow" : decision === "timeout" ? "timeout" : decision === "cancel" ? "cancelled" : "deny";
    if (mapped === "allow") {
      this.updateToolCall(pending.toolId, { status: "running", error: "" });
    } else {
      const reason =
        mapped === "timeout"
          ? "等待用户确认超时，已视为拒绝，未修改任何文件。"
          : mapped === "cancelled"
            ? "确认已取消，未修改任何文件。"
            : "用户拒绝执行，未修改任何文件。";
      this.updateToolCall(pending.toolId, { status: "denied", error: reason });
    }
    pending.resolve(mapped);
    this.cb.onChange();
    this.render();
    this.pumpApprovalQueue();
  }

  private cancelPendingApprovals(): void {
    if (this.pendingApproval) {
      const pending = this.pendingApproval;
      clearTimeout(pending.timer);
      this.pendingApproval = null;
      pending.resolve("cancelled");
    }
    for (const item of this.approvalQueue) {
      item.resolve("cancelled");
    }
    this.approvalQueue = [];
  }

  private get promptEl(): HTMLTextAreaElement {
    return this.el.querySelector<HTMLTextAreaElement>('[data-role="prompt"]')!;
  }

  private get messagesEl(): HTMLElement {
    return this.el.querySelector<HTMLElement>('[data-role="messages"]')!;
  }

  private renderControls(): void {
    const ta = this.promptEl;
    const len = ta.value.length;
    const has = ta.value.trim().length > 0;
    const send = this.el.querySelector<HTMLButtonElement>('[data-act="send"]')!;
    const stop = this.el.querySelector<HTMLButtonElement>('[data-act="stop"]')!;
    const modeBtn = this.el.querySelector<HTMLButtonElement>('[data-act="mode"]')!;
    const permissionBtn = this.el.querySelector<HTMLButtonElement>('[data-act="permission"]');
    const hint = this.el.querySelector<HTMLElement>('[data-role="hint"]')!;
    hint.textContent = len ? `${len} 字` : "";
    hint.classList.toggle("hidden", !len);
    send.disabled = !has || this.running;
    send.classList.toggle("hidden", this.running);
    stop.classList.toggle("hidden", !this.running);
    modeBtn.textContent = this.mode === "cli" ? "CLI 任务" : "Agent 模式";
    modeBtn.classList.toggle("cli", this.mode === "cli");
    modeBtn.setAttribute("aria-pressed", this.mode === "cli" ? "true" : "false");
    const permission = sessionPermissionMode(this.cb.getSession());
    if (permissionBtn) {
      permissionBtn.textContent = `权限：${permissionLabel(permission)}`;
      permissionBtn.title = `工具权限：${permissionLabel(permission)}（点击切换）`;
      permissionBtn.setAttribute("aria-label", `工具权限：${permissionLabel(permission)}`);
      permissionBtn.classList.toggle("read-only", permission === "read-only");
      permissionBtn.classList.toggle("auto-edit", permission === "auto-edit");
      permissionBtn.classList.toggle("full-access", permission === "full-access");
      permissionBtn.disabled = this.running;
    }
    ta.placeholder = this.running ? "正在生成回复，可点击「停止」中止…" : "输入任务，回车发送；Shift+Enter 换行";
  }

  private openAtPopover(): void {
    const entries = this.cb.getSnapshot().entries.filter((e) => e.type !== "base").slice(0, 12);
    const box = this.el.querySelector<HTMLElement>('[data-role="popover"]')!;
    box.innerHTML = '<div class="wb-panel wb-popover-panel" role="dialog" aria-label="引用知识库对象"><div class="wb-panel-head"><span class="wb-panel-title">引用知识库对象</span><button type="button" class="wb-link-btn" data-act="close-popover">关闭</button></div><div class="wb-panel-body">' +
      (entries.map((e) => `<button type="button" class="wb-popover-row" data-pick="1" data-item="${escapeHtml(e.title)}"><span class="wb-popover-label">${escapeHtml(e.title)}</span> <span class="wb-mono">${escapeHtml(e.path)}</span></button>`).join("") || '<div class="wb-empty">知识库暂无对象</div>') +
      "</div></div>";
    this.popoverOpen = true;
    this.popoverKind = "at";
    this.syncPopoverState();
    box.querySelector<HTMLElement>(".wb-popover-row")?.focus?.();
  }

  private openSlashPopover(): void {
    const cmds = [
      ["排查阻塞", "现在有哪些阻塞任务？"],
      ["总结方案", "总结《方案-数据存储设计》要点"],
      ["检索资料", "检索 Bases 相关资料"],
      ["下周安排", "下周优先做什么？"],
      ["验证依据不足", "把这个月工时统计出来"],
    ];
    const box = this.el.querySelector<HTMLElement>('[data-role="popover"]')!;
    box.innerHTML = '<div class="wb-panel wb-popover-panel" role="dialog" aria-label="命令模板"><div class="wb-panel-head"><span class="wb-panel-title">命令模板</span><button type="button" class="wb-link-btn" data-act="close-popover">关闭</button></div><div class="wb-panel-body">' +
      cmds.map(([label, text]) => `<button type="button" class="wb-popover-row" data-start="${escapeHtml(text)}"><span class="wb-popover-label">/${escapeHtml(label)}</span> <span class="wb-mono">${escapeHtml(text)}</span></button>`).join("") +
      "</div></div>";
    this.popoverOpen = true;
    this.popoverKind = "slash";
    this.syncPopoverState();
    box.querySelector<HTMLElement>(".wb-popover-row")?.focus?.();
  }

  private syncPopoverState(): void {
    for (const kind of ["at", "slash"] as const) {
      const btn = this.el.querySelector<HTMLElement>(`[data-act="${kind}"]`);
      if (!btn) continue;
      btn.setAttribute("aria-expanded", this.popoverOpen && this.popoverKind === kind ? "true" : "false");
    }
  }

  private closePopover(restoreFocus = false): void {
    const kind = this.popoverKind;
    this.popoverOpen = false;
    this.popoverKind = null;
    const box = this.el.querySelector<HTMLElement>('[data-role="popover"]');
    if (box) box.innerHTML = "";
    this.syncPopoverState();
    if (restoreFocus && kind) {
      this.el.querySelector<HTMLElement>(`[data-act="${kind}"]`)?.focus?.();
    }
  }

  private renderApprovalCard(t: ToolCall): string {
    if (t.status !== "awaiting_approval") return "";
    const fieldsHtml = t.fields && Object.keys(t.fields).length > 0
      ? `<div class="wb-approval-fields"><span>字段变更</span><pre>${escapeHtml(Object.entries(t.fields).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join("\n"))}</pre></div>`
      : "";
    const targetHtml = t.path
      ? `<div class="wb-approval-path"><span>目标路径</span><button type="button" class="wb-link" data-open-path="${escapeHtml(t.path)}">${escapeHtml(t.path)}</button>` +
        (t.targetPath ? `<span class="wb-approval-arrow">→</span><button type="button" class="wb-link" data-open-path="${escapeHtml(t.targetPath)}">${escapeHtml(t.targetPath)}</button>` : "") +
        "</div>"
      : "";
    return `<div class="wb-approval-card" data-approval-card="${escapeHtml(t.id)}" role="alertdialog" aria-modal="false" aria-label="工具调用确认：${escapeHtml(t.name)}">` +
      `<div class="wb-approval-head"><strong>${escapeHtml(t.name)}</strong><span>${escapeHtml(t.operation || "写入")}</span></div>` +
      targetHtml +
      fieldsHtml +
      (t.preview ? `<div class="wb-approval-preview"><span>变更预览</span><pre>${escapeHtml(t.preview)}</pre></div>` : "") +
      '<div class="wb-approval-actions">' +
      `<button type="button" class="wb-btn" data-approval-deny="${escapeHtml(t.id)}" aria-label="拒绝执行 ${escapeHtml(t.name)}">拒绝</button>` +
      `<button type="button" class="wb-btn primary" data-approval-allow="${escapeHtml(t.id)}" aria-label="允许执行 ${escapeHtml(t.name)}">允许</button>` +
      "</div></div>";
  }

  private renderTools(tools: ToolCall[]): string {
    if (!tools.length) return "";
    const label: Record<ToolStatus, string> = {
      queued: "等待中",
      running: "执行中…",
      awaiting_approval: "等待确认",
      success: "已完成",
      error: "执行失败",
      denied: "已拒绝",
      stopped: "已停止",
    };
    const icons: Record<ToolStatus, string> = {
      queued: "•",
      running: "•",
      awaiting_approval: "?",
      success: "✓",
      error: "!",
      denied: "×",
      stopped: "—",
    };
    return '<div class="wb-tool-list">' + tools.map((t) => {
      const icon = t.status === "running" || t.status === "queued" ? (TOOL_ICON[t.name] ?? "•") : icons[t.status] ?? "•";
      const pathHtml = t.path
        ? `<button type="button" class="wb-tool-path" data-open-path="${escapeHtml(t.path)}" title="打开笔记">${escapeHtml(t.path)}</button>` +
          (t.targetPath ? `<span class="wb-tool-path-arrow">→</span><button type="button" class="wb-tool-path" data-open-path="${escapeHtml(t.targetPath)}" title="打开笔记">${escapeHtml(t.targetPath)}</button>` : "")
        : "";
      return `<div class="wb-tool-item" data-tool-id="${escapeHtml(t.id)}"><div class="wb-tool-row">` +
        `<span class="wb-tool-icon ${t.status}">${escapeHtml(icon)}</span>` +
        `<span class="wb-tool-name">${escapeHtml(t.name)}</span>` +
        `<span class="wb-tool-status ${t.status}">${label[t.status] ?? t.status}</span>` +
        (t.duration && t.status !== "running" && t.status !== "queued" && t.status !== "awaiting_approval" ? `<span class="wb-tool-time">${escapeHtml(t.duration)}</span>` : "") +
        "</div>" +
        (pathHtml ? `<div class="wb-tool-paths">${pathHtml}</div>` : "") +
        `<details class="wb-tool-args"><summary>参数</summary><code>${escapeHtml(t.args || "{}")}</code></details>` +
        (t.detail ? `<div class="wb-tool-detail">${escapeHtml(t.detail)}</div>` : "") +
        (t.error ? `<div class="wb-tool-error">${escapeHtml(t.error)}</div>` : "") +
        this.renderApprovalCard(t) +
        "</div>";
    }).join("") + "</div>";
  }

  private renderSources(sources: KbRef[]): string {
    const seen = new Set<string>();
    const unique = sources.filter((s) => s?.ref && !seen.has(s.ref) && seen.add(s.ref));
    if (!unique.length) return "";
    return '<div class="wb-sources"><span class="wb-sources-label">依据来源</span>' +
      unique.map((s) => `<button type="button" class="wb-cite" data-cite="${escapeHtml(s.ref)}">${escapeHtml(s.title)}<small>${escapeHtml(s.path)}</small></button>`).join("") +
      "</div>";
  }

  private renderFlag(m: ChatMessage): string {
    if (m.status === "streaming" || m.status === "queued") return '<span class="wb-flag running">生成中…</span>';
    if (m.status === "stopped") return '<span class="wb-flag stopped">已停止</span>';
    if (m.status === "error") return '<span class="wb-flag error">执行错误</span>';
    return `<span class="wb-flag ${escapeHtml(m.answer?.level ?? "ok")}">${escapeHtml(m.answer?.flag ?? "已依据知识库回答")}</span>`;
  }

  private renderBody(m: ChatMessage): string {
    const a = m.answer;
    if ((m.status === "streaming" || m.status === "queued") && (!m.text || m.text.length < 2)) {
      return this.renderTools(m.tools ?? []) +
        '<div class="wb-skeleton"><div class="wb-sk-line wb-sk-62"></div><div class="wb-sk-line wb-sk-88"></div><div class="wb-sk-line wb-sk-44"></div></div>' +
        '<div class="wb-load-bar"><i></i></div>';
    }
    const blocks = String(m.text ?? "").split("\n\n").map((b) => b.trim()).filter(Boolean);
    const body = blocks.map((b) => {
      if (b.startsWith("• ")) {
        return '<ul class="wb-agent-body">' + b.split("\n").map((l) => `<li>${escapeHtml(l.replace(/^• /, ""))}</li>`).join("") + "</ul>";
      }
      if (b.startsWith("! ")) {
        return b.split("\n").map((l) => `<div class="wb-warn${a?.level === "conflict" ? " conflict" : ""}">${escapeHtml(l.replace(/^! /, ""))}</div>`).join("");
      }
      return `<p>${escapeHtml(b).replace(/\n/g, "<br>")}</p>`;
    }).join("");
    return this.renderTools(m.tools ?? []) +
      (m.status === "error" ? `<div class="wb-tool-error">${escapeHtml(m.error || "工具调用失败，执行已中断")}</div><button class="wb-retry-btn" data-retry="${escapeHtml(m.id)}">重新执行</button>` : "") +
      `<div class="wb-agent-body">${body}${m.status === "streaming" ? '<span class="wb-stream-cursor"></span>' : ""}</div>` +
      (m.status === "done" && a
        ? this.renderSources(a.sources) +
          (a.intent === "task" && a.level === "ok"
            ? `<div class="wb-adopt-row"><button type="button" class="wb-btn primary" data-adopt="${escapeHtml(m.id)}">采纳草稿并写入 00_Inbox/</button></div>`
            : "")
        : "") +
      (m.status === "stopped" ? '<div class="wb-warn">已停止生成，以上为已输出内容。可继续提问或重新生成。</div>' : "") +
      (m.mode === "cli" && m.status === "done"
        ? '<div class="wb-warn">CLI 执行结果仅作任务回执，不构成知识库依据；如需依据来源请使用 Agent 模式提问。</div>'
        : "");
  }

  render(): void {
    const s = this.cb.getSession();
    const title = this.el.querySelector<HTMLElement>('[data-role="title"]')!;
    const tag = this.el.querySelector<HTMLElement>('[data-role="tag"]')!;
    const cli = this.cb.getCliDetection();
    const cliEl = this.el.querySelector<HTMLElement>('[data-role="cli"]')!;
    title.textContent = s?.title ?? "新对话";
    tag.textContent = s?.cliSessionId ? "CLI 会话" : "Agent";
    cliEl.textContent = cli.available ? `本机 CLI 已检测 v${cli.version}` : "本机 CLI 不可用";
    if (cli.available) {
      cliEl.setAttribute("data-ok", "true");
      cliEl.removeAttribute("data-err");
    } else {
      cliEl.setAttribute("data-err", "true");
      cliEl.removeAttribute("data-ok");
    }

    const banner = this.banner
      ? `<div class="wb-banner"><span>${escapeHtml(this.banner.text)}</span>` +
        (this.banner.retry ? '<button class="wb-mini-btn" data-banner-retry="1">重试</button>' : "") +
        '<button class="wb-mini-btn" data-banner-close="1">关闭</button></div>'
      : "";

    if (!s || !s.messages.length) {
      this.messagesEl.innerHTML = banner +
        '<div class="wb-welcome"><div class="wb-welcome-mark">A</div><h1>今天想做什么？</h1><p>直接输入任务开始工作，历史会话在左侧随时切换和继续。</p>' +
        '<div class="wb-start-grid">' +
        '<button class="wb-start-card" data-start="现在有哪些阻塞任务？"><b>排查阻塞与逾期</b><span>列出阻塞链与优先处理项</span></button>' +
        '<button class="wb-start-card" data-start="总结《方案-数据存储设计》要点"><b>总结方案文档</b><span>提炼叙述文档要点并标注路径</span></button>' +
        '<button class="wb-start-card" data-start="检索 Bases 相关资料"><b>检索知识条目</b><span>按关键词定位记录卡与叙述文档</span></button>' +
        '<button class="wb-start-card" data-start="这个月花了多少工时？"><b>验证依据不足</b><span>缺少字段时明确提示，不编造结论</span></button>' +
        '<button class="wb-start-card" data-start-cli="整理本周阻塞项并给出下周优先安排"><b>发起 CLI 任务</b><span>通过 pi-agent 执行并展示结果</span></button>' +
        '<button class="wb-start-card" data-start="下周优先做什么？"><b>下周优先安排</b><span>按阻塞、逾期与 WIP 给出建议</span></button>' +
        "</div></div>";
    } else {
      this.messagesEl.innerHTML = banner + s.messages.map((m) => {
        if (m.role === "user") {
          return `<div class="wb-msg user"><div class="wb-user-wrap"><div class="wb-user-bubble">${escapeHtml(m.text)}</div><div class="wb-msg-time">${escapeHtml(m.time)}</div></div></div>`;
        }
        return '<div class="wb-msg agent"><div class="wb-avatar">A</div><div class="wb-agent-main">' +
          `<div class="wb-msg-head"><span class="wb-agent-name">${m.mode === "cli" ? "pi-agent" : "知识库 Agent"}</span>${this.renderFlag(m)}` +
          `<span class="wb-msg-time">${escapeHtml(m.time)}</span>` +
          `<span class="wb-msg-actions"><button class="wb-mini-btn" data-copy="${escapeHtml(m.id)}">复制</button>` +
          (m.status !== "streaming" ? `<button class="wb-mini-btn" data-retry="${escapeHtml(m.id)}">重试</button>` : "") +
          "</span></div>" + this.renderBody(m) + "</div></div>";
      }).join("");
    }
    const sc = this.el.querySelector<HTMLElement>('[data-role="scroll"]')!;
    sc.scrollTop = sc.scrollHeight;
    const live = this.el.querySelector<HTMLElement>('[data-role="live"]');
    if (live) {
      const lastAgent = s?.messages.filter((m) => m.role === "agent").slice(-1)[0];
      live.textContent = this.running
        ? "正在生成回复"
        : lastAgent?.status === "error"
          ? "回复执行错误"
          : lastAgent?.status === "stopped"
            ? "回复已停止"
            : lastAgent?.status === "done"
              ? "回复已完成"
              : "";
    }
    this.renderControls();
  }

  setFocus(ref: KbRef | undefined): void {
    this.focus = ref;
  }

  setCwd(path: string): void {
    this.cwd = path;
  }

  clearCurrent(): void {
    const s = this.cb.getSession();
    if (s) s.messages = [];
    this.banner = null;
    this.cb.onChange();
    this.render();
  }

  private wait(ms: number, token: number): Promise<boolean> {
    return new Promise((resolve) => {
      const id = setTimeout(() => {
        this.timers = this.timers.filter((t) => t !== id);
        resolve(token === this.runToken);
      }, ms);
      this.timers.push(id);
    });
  }

  private clearTimers(): void {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  stop(): void {
    if (!this.running) return;
    this.runToken++;
    this.clearTimers();
    this.cancelPendingApprovals();
    const s = this.cb.getSession();
    this.abort?.abort();
    this.abort = null;
    this.running = false;
    if (s) {
      s.messages.forEach((m) => {
        if (m.role === "agent" && (m.status === "streaming" || m.status === "queued")) {
          m.status = "stopped";
          (m.tools ?? []).forEach((t) => {
            if (t.status === "running" || t.status === "queued" || t.status === "awaiting_approval") {
              t.status = "stopped";
              if (t.status === "stopped" && !t.duration) t.duration = "—";
            }
          });
        }
      });
      this.cb.releaseAgentSession?.(s.id);
    }
    this.cb.onChange();
    this.render();
  }

  submit(text?: string, opts?: { mode?: "agent" | "cli"; focus?: KbRef }): void {
    const value = String(text ?? this.promptEl.value).trim();
    if (!value || this.running) return;
    this.closePopover();
    this.promptEl.value = "";
    const s = this.cb.getSession();
    if (!s) return;
    const mode = opts?.mode ?? this.mode;
    const time = shortTime();
    const history: ChatTurn[] = s.messages
      .flatMap((m): ChatTurn[] => {
        if (m.role === "user" && m.text) return [{ role: "user", text: m.text }];
        if (m.role === "agent" && m.status === "done" && m.text) return [{ role: "assistant", text: m.text }];
        return [];
      })
      .slice(-8);
    s.messages.push({ id: uid("u"), role: "user", text: value, time });
    if (s.title === "新对话") s.title = value.slice(0, 20);
    s.time = clock();
    const snapshot = this.cb.getSnapshot();
    const ctx = { focus: opts?.focus ?? this.focus };
    const ans = mode === "cli" ? cliAnswer() : generateAnswer(snapshot, value, ctx);
    const useModel = mode === "agent" && this.cb.settings.enableCli && this.cb.settings.enableModelAnswer;
    const useAgentRuntime = mode === "agent" && this.shouldUseAgentRuntime();
    const tools = useAgentRuntime ? [] : planTools(value, mode, s.cliSessionId, snapshot.scope, useModel);
    if (mode === "agent" && !useAgentRuntime) {
      this.pendingFallbackReason = this.agentFallbackReason();
      s.toolPermissionMode = sessionPermissionMode(s);
    }
    const msg: ChatMessage = {
      id: uid("a"), role: "agent", mode, status: "queued", time,
      tools, text: "", answer: ans, focus: ctx.focus, error: "",
    };
    s.messages.push(msg);
    this.focus = undefined;
    this.cb.onChange();
    void this.execute(msg, value, mode, history);
  }

  private shouldUseAgentRuntime(): boolean {
    return (
      typeof this.cb.runAgentTools === "function" &&
      (this.cb.settings.enableAgentTools ?? true) &&
      this.cb.settings.enableCli &&
      this.cb.settings.enableModelAnswer
    );
  }

  private agentFallbackReason(): string {
    if ((this.cb.settings.enableAgentTools ?? true) === false) return "Agent 工具循环已在设置中关闭";
    if (!this.cb.settings.enableCli) return "本机 CLI 已禁用";
    if (!this.cb.settings.enableModelAnswer) return "真实模型回答已禁用";
    if (typeof this.cb.runAgentTools !== "function") return "Agent 工具运行时不可用";
    return "";
  }

  retry(messageId: string): void {
    if (this.running) return;
    const s = this.cb.getSession();
    if (!s) return;
    const idx = s.messages.findIndex((m) => m.id === messageId && m.role === "agent");
    if (idx < 0) return;
    let prompt = "";
    for (let i = idx - 1; i >= 0; i--) {
      if (s.messages[i].role === "user") { prompt = s.messages[i].text; break; }
    }
    if (!prompt) return;
    const mode = s.messages[idx].mode ?? "agent";
    s.messages.splice(idx, 1);
    this.submit(prompt, { mode });
  }

  private async adoptDraft(messageId: string): Promise<void> {
    const s = this.cb.getSession();
    if (!s) return;
    const idx = s.messages.findIndex((m) => m.id === messageId);
    if (idx < 0) return;
    let prompt = "";
    for (let i = idx - 1; i >= 0; i--) {
      if (s.messages[i].role === "user") { prompt = s.messages[i].text; break; }
    }
    const title = draftTitleFromAnswer(prompt, s.messages[idx].answer);
    const draft: TaskDraft = {
      title,
      targetDir: "00_Inbox/",
      fields: { status: "todo", priority: "P2", dod: "待补充" },
      basis: s.messages[idx].answer?.sources ?? [],
    };
    this.openConfirm(
      `确认将「${draft.title}」写入 00_Inbox/？`,
      "确认后新建一条带稳定 id 的记录卡，既有正文不受影响。",
      "写入 00_Inbox/",
      () => void this.commitDraft(draft),
      this.el.querySelector<HTMLElement>(`[data-adopt="${messageId}"]`),
    );
  }

  private async commitDraft(draft: TaskDraft): Promise<void> {
    try {
      const path = await this.cb.adoptDraft(draft, draftConfirmToken(draft));
      this.banner = { text: `草稿已写入 ${path}` };
    } catch (err) {
      this.banner = { text: `写入失败：${err instanceof Error ? err.message : String(err)}` };
    }
    this.render();
  }

  private async execute(msg: ChatMessage, question: string, mode: "agent" | "cli", history: ChatTurn[] = []): Promise<void> {
    if (mode === "agent" && this.shouldUseAgentRuntime()) {
      return this.executeAgent(msg, question, mode, history);
    }
    return this.executeLegacy(msg, question, mode, history);
  }

  private async executeLegacy(msg: ChatMessage, question: string, mode: "agent" | "cli", history: ChatTurn[] = []): Promise<void> {
    const token = ++this.runToken;
    this.running = true;
    this.abort = new AbortController();
    const fallbackReason = this.pendingFallbackReason;
    this.pendingFallbackReason = "";
    this.banner = fallbackReason ? { text: `已回退原有回答路径：${fallbackReason}` } : null;
    msg.status = "streaming";
    this.render();
    const snapshot = this.cb.getSnapshot();
    const session = this.cb.getSession();

    const toolStarted = new Map<ToolCall, number>();
    const elapsed = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)}s`;
    try {
      for (const tool of msg.tools ?? []) {
        if (token !== this.runToken) return;
        toolStarted.set(tool, Date.now());
        tool.status = "running";
        this.render();
        const started = Date.now();
        if (tool.name === "kb.list_scope") {
          tool.detail = `目录 ${snapshot.scope.length} 个 · 记录卡 ${snapshot.entries.length} 篇`;
        } else if (tool.name === "kb.search") {
          tool.detail = "已按关键词与属性完成检索";
        } else if (tool.name === "kb.read") {
          tool.detail = "已读取 frontmatter 与正文，未解析行内字段";
        } else if (tool.name === "kb.aggregate") {
          tool.detail = "已聚合任务状态、阻塞链与截止日";
        } else if (tool.name === "draft.create") {
          tool.detail = "生成草稿文本 1 份，未执行写入";
        } else if (tool.name === "model.answer") {
          const modelResult = await this.cb.answerWithModel(
            snapshot,
            question,
            { focus: msg.focus },
            this.abort.signal,
            history,
          );
          if (token !== this.runToken) return;
          if (this.abort.signal.aborted) {
            tool.status = "stopped";
            tool.detail = "执行已中止";
            return;
          }
          msg.answer = modelResult.answer;
          tool.detail = modelResult.usedModel
            ? (modelResult.answer.sources.length > 0
                ? `真实模型完成 · 核验来源 ${modelResult.answer.sources.length} 条`
                : "真实模型完成 · 通用回答（未引用知识库）")
            : `本地规则兜底 · ${modelResult.fallbackReason ?? "未启用"}`;
        } else if (tool.name === "cli.run") {
          const detection = this.cb.getCliDetection();
          if (!detection.available) {
            tool.status = "error";
            tool.error = detection.reason || "本机未检测到 pi-agent";
            throw new Error(tool.error);
          }
          // The first turn must start the CLI with the exact id later used by -r;
          // using a different generated id makes resume fail with "No conversation found".
          const cliSessionId = session?.cliSessionId || uid("cli");
          let streamed = "";
          let lastStreamRender = 0;
          const cliOpts: CliRunOptions = {
            prompt: question,
            sessionId: cliSessionId,
            cliSessionId: session?.cliSessionId || undefined,
            cwd: this.cwd,
            signal: this.abort.signal,
            onSpawn: (command) => { tool.args = command; },
            onChunk: (chunk) => {
              if (token !== this.runToken) return;
              streamed += chunk;
              const now = Date.now();
              if (now - lastStreamRender >= 80) {
                lastStreamRender = now;
                msg.text = streamed;
                this.render();
              }
            },
          };
          const result = await this.cb.runCli(cliOpts);
          if (token !== this.runToken) return;
          if (result.aborted) {
            tool.status = "stopped";
            tool.detail = "执行已中止";
            msg.text = streamed.trim();
            return;
          }
          if (result.error || (result.exitCode !== null && result.exitCode !== 0)) {
            if (session?.cliSessionId && /CLI 会话不存在或已失效/.test(result.error)) {
              // Let the next attempt start a fresh CLI session instead of failing forever.
              session.cliSessionId = "";
              this.cb.onChange();
            }
            tool.status = "error";
            tool.error = result.error || `退出码 ${result.exitCode}`;
            throw new Error(tool.error);
          }
          // Display the real CLI stdout (stderr only when stdout is empty).
          msg.text = (result.output || result.stderr || streamed).trim();
          msg.answer = cliAnswer();
          tool.detail = `退出码 ${result.exitCode} · CLI v${detection.version}`;
          if (session && !session.cliSessionId) session.cliSessionId = cliSessionId;
          this.cb.onChange();
        }
        tool.duration = elapsed(started);
        tool.status = "success";
        this.render();
        if (!(await this.wait(140, token))) return;
      }

      if (fallbackReason && msg.answer && !msg.answer.warnings.some((w) => w.includes(fallbackReason))) {
        msg.answer.warnings.push(`已回退原有回答路径：${fallbackReason}`);
      }
      if (mode === "cli") {
        // CLI output was streamed/collected from the real subprocess above.
        if (!String(msg.text ?? "").trim()) msg.text = "CLI 未返回输出";
      } else {
        const full = answerToText(msg.answer!);
        const chunks = full.match(/[\s\S]{1,24}/g) ?? [];
        msg.text = "";
        for (const chunk of chunks) {
          if (!(await this.wait(24, token))) return;
          msg.text += chunk;
          this.render();
        }
      }
      msg.status = "done";
      this.running = false;
      this.abort = null;
      this.cb.onChange();
      this.render();
    } catch (err) {
      if (token !== this.runToken) return;
      for (const tool of msg.tools ?? []) {
        const since = toolStarted.get(tool);
        if (since !== undefined && tool.status === "error" && !tool.duration) {
          tool.duration = elapsed(since);
        }
      }
      msg.status = "error";
      msg.error = err instanceof Error ? err.message : String(err);
      this.banner = { text: `执行异常：${msg.error}`, retry: true };
      this.running = false;
      this.abort = null;
      this.cb.onChange();
      this.render();
    }
  }

  private async executeAgent(
    msg: ChatMessage,
    question: string,
    _mode: "agent" | "cli",
    history: ChatTurn[] = [],
  ): Promise<void> {
    const token = ++this.runToken;
    this.running = true;
    this.abort = new AbortController();
    const session = this.cb.getSession();
    const snapshot = this.cb.getSnapshot();
    const permissionMode = sessionPermissionMode(session);
    this.banner = null;
    msg.status = "streaming";
    msg.tools = msg.tools ?? [];
    msg.error = "";
    const tools = msg.tools;
    const toolById = new Map<string, ToolCall>();
    const startedAt = new Map<string, number>();
    const sourcePaths = new Set<string>();
    const changed: Array<{ operation: string; path: string; targetPath?: string }> = [];
    const writeNames: readonly string[] = [
      "kb.create",
      "kb.update_fields",
      "kb.append",
      "kb.edit",
      "kb.move",
      "kb.delete",
      "write",
      "edit",
    ];
    let lastRender = 0;
    const scheduleRender = (force = false): void => {
      const now = Date.now();
      if (!force && now - lastRender < 60) return;
      lastRender = now;
      this.render();
    };
    const addSourcePath = (pathValue: unknown): void => {
      if (typeof pathValue === "string" && pathValue.trim()) sourcePaths.add(pathValue.trim());
    };
    const argsPath = (args: unknown, keys: string[]): string => {
      if (!args || typeof args !== "object") return "";
      const record = args as Record<string, unknown>;
      for (const key of keys) {
        const value = record[key];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
      return "";
    };
    const ensureTool = (id: string, name: ToolName | string, argsText: string, argsObj?: unknown): ToolCall => {
      const existing = toolById.get(id);
      if (existing) return existing;
      const tool: ToolCall = {
        id,
        name: name as ToolName,
        args: argsText.length > 800 ? `${argsText.slice(0, 800)}…` : argsText,
        status: "running",
        duration: "",
        detail: "",
        error: "",
      };
      const path = argsPath(argsObj, ["path", "file", "file_path"]);
      const target = argsPath(argsObj, ["to", "newPath", "targetPath"]);
      if (path) tool.path = path;
      if (target) tool.targetPath = target;
      if (tool.name === "kb.create") {
        const dir = argsPath(argsObj, ["dir", "directory"]);
        if (dir) tool.path = dir;
      }
      if (this.pendingApproval && this.pendingApproval.toolId === id) {
        const req = this.pendingApproval.request;
        tool.status = "awaiting_approval";
        tool.operation = req.operation;
        if (req.path) tool.path = req.path;
        if (req.targetPath) tool.targetPath = req.targetPath;
        if (req.fields) tool.fields = req.fields;
        if (req.preview) tool.preview = req.preview;
      }
      tools.push(tool);
      toolById.set(id, tool);
      return tool;
    };

    try {
      const request: AgentRunRequest = {
        chatSessionId: session?.id ?? "session",
        question,
        history,
        focus: msg.focus,
        scope: snapshot.scope,
        entryCount: snapshot.entries.length,
        permissionMode,
        agentSessionId: session?.agentSessionId,
        signal: this.abort.signal,
        requestApproval: (req) => this.enqueueApproval(req),
        approvalTimeoutMs: this.cb.approvalTimeoutMs,
        onAgentSessionId: (id) => {
          if (session && id && session.agentSessionId !== id) {
            session.agentSessionId = id;
            this.cb.onChange();
          }
        },
        onTextDelta: (_delta, fullText) => {
          if (token !== this.runToken) return;
          msg.text = fullText;
          scheduleRender();
        },
        onToolStart: (event: RpcToolStartEvent) => {
          if (token !== this.runToken) return;
          const tool = ensureTool(event.id, event.name, event.argsText || "{}", event.args);
          tool.status = this.pendingApproval?.toolId === event.id ? "awaiting_approval" : "running";
          startedAt.set(event.id, Date.now());
          const pathValue = argsPath(event.args, ["path", "file", "file_path"]);
          const targetValue = argsPath(event.args, ["to", "newPath", "targetPath"]);
          if (pathValue) {
            tool.path = pathValue;
            addSourcePath(pathValue);
          }
          if (targetValue) tool.targetPath = targetValue;
          if (tool.name === "kb.create") {
            const dir = argsPath(event.args, ["dir", "directory"]);
            if (dir) tool.path = dir;
          }
          this.cb.onChange();
          scheduleRender(true);
        },
        onToolUpdate: (event: RpcToolUpdateEvent) => {
          if (token !== this.runToken) return;
          const tool = toolById.get(event.id);
          if (tool && event.text) {
            tool.detail = event.text.length > 600 ? `${event.text.slice(0, 600)}…` : event.text;
            scheduleRender();
          }
        },
        onToolEnd: (event: RpcToolEndEvent) => {
          if (token !== this.runToken) return;
          const tool = ensureTool(event.id, event.name, event.argsText || "{}", event.args);
          const details = event.details ?? {};
          const rawStatus = typeof details.status === "string" ? details.status : "";
          const valid: readonly ToolStatus[] = ["success", "error", "denied", "stopped", "awaiting_approval"];
          let status: ToolStatus = valid.includes(rawStatus as ToolStatus)
            ? (rawStatus as ToolStatus)
            : event.isError
              ? (tool.status === "denied" ? "denied" : "error")
              : "success";
          if (event.isError && status === "success") status = "error";
          const since = startedAt.get(event.id);
          const durationMs = event.durationMs > 0
            ? event.durationMs
            : since
              ? Date.now() - since
              : 0;
          tool.status = status;
          tool.duration = formatDurationMs(durationMs);
          const text = String(event.text ?? "").trim();
          if (text) tool.detail = text.length > 800 ? `${text.slice(0, 800)}…` : text;
          if (event.isError) tool.error = text || "执行失败";
          else tool.error = "";
          if (typeof details.path === "string" && details.path.trim()) {
            tool.path = details.path.trim();
            addSourcePath(tool.path);
          }
          if (typeof details.targetPath === "string" && details.targetPath.trim()) {
            tool.targetPath = details.targetPath.trim();
            addSourcePath(tool.targetPath);
          }
          if (typeof details.operation === "string" && details.operation.trim()) {
            tool.operation = details.operation.trim();
          }
          if (typeof details.preview === "string" && details.preview.trim()) {
            tool.preview = details.preview;
          }
          if (Array.isArray(details.paths)) {
            for (const pathValue of details.paths) addSourcePath(pathValue);
          }
          if (status === "success" && writeNames.includes(tool.name)) {
            const changedPath = tool.path || (typeof details.path === "string" ? details.path : "");
            if (changedPath) {
              changed.push({
                operation: tool.operation || tool.name,
                path: changedPath,
                targetPath: tool.targetPath,
              });
            }
            // Refresh snapshot-backed sources after writes.
            addSourcePath(changedPath);
            if (tool.targetPath) addSourcePath(tool.targetPath);
          }
          startedAt.delete(event.id);
          this.cb.onChange();
          scheduleRender(true);
        },
      };
      let result: AgentRunResult;
      try {
        result = await this.cb.runAgentTools!(request);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result = {
          ok: false,
          text: "",
          finalText: "",
          aborted: this.abort.signal.aborted,
          error: message,
          startupFailed: tools.length === 0,
          toolSteps: tools.length,
          agentSessionId: session?.agentSessionId,
          hadToolCalls: tools.length > 0,
        };
      }
      if (token !== this.runToken) return;
      if (session && result.agentSessionId && session.agentSessionId !== result.agentSessionId) {
        session.agentSessionId = result.agentSessionId;
        this.cb.onChange();
      }

      if (result.startupFailed && !result.hadToolCalls) {
        const reason = result.error || "Agent RPC 启动或握手失败";
        this.cancelPendingApprovals();
        this.pendingFallbackReason = `Agent 工具运行时不可用（${reason}）`;
        this.running = false;
        this.abort = null;
        const latest = this.cb.getSnapshot();
        msg.tools = planTools(
          question,
          "agent",
          session?.cliSessionId,
          latest.scope,
          this.cb.settings.enableCli && this.cb.settings.enableModelAnswer,
        );
        msg.text = "";
        msg.error = "";
        msg.status = "queued";
        msg.answer = generateAnswer(latest, question, { focus: msg.focus });
        await this.executeLegacy(msg, question, "agent", history);
        return;
      }

      if (result.aborted || this.abort.signal.aborted) {
        for (const tool of tools) {
          if (tool.status === "running" || tool.status === "queued" || tool.status === "awaiting_approval") {
            tool.status = "stopped";
            if (!tool.duration) tool.duration = "—";
          }
        }
        this.cancelPendingApprovals();
        msg.status = "stopped";
        msg.text = result.text || msg.text;
        this.running = false;
        this.abort = null;
        this.cb.onChange();
        this.render();
        return;
      }

      if (!result.ok) {
        for (const tool of tools) {
          if (tool.status === "running" || tool.status === "queued" || tool.status === "awaiting_approval") {
            tool.status = "error";
            if (!tool.error) tool.error = result.error || "Agent 运行中断";
          }
        }
        this.cancelPendingApprovals();
        msg.status = "error";
        msg.error = result.error || "Agent 运行失败";
        this.banner = { text: `执行异常：${msg.error}`, retry: true };
        this.running = false;
        this.abort = null;
        this.cb.onChange();
        this.render();
        return;
      }

      let finalText = (result.text || result.finalText || msg.text || "").trim();
      if (!finalText) finalText = "Agent 已完成，但未返回文本内容。";
      const changedLines = changed.map((item) =>
        `- ${item.operation}：${item.path}${item.targetPath ? ` → ${item.targetPath}` : ""}`,
      );
      if (changedLines.length > 0 && !changed.every((item) => finalText.includes(item.path))) {
        finalText += `\n\n变更文件：\n${changedLines.join("\n")}`;
      }
      const deniedCount = tools.filter((tool) => tool.status === "denied").length;
      const errorCount = tools.filter((tool) => tool.status === "error").length;
      if (deniedCount > 0) {
        finalText += `\n\n! 有 ${deniedCount} 次工具调用被拒绝或取消，相关文件未修改。`;
      }
      if (errorCount > 0) {
        finalText += `\n\n! 有 ${errorCount} 次工具调用失败，相关文件未修改或已回滚。`;
      }
      const latestSnapshot = this.cb.getSnapshot();
      const sources: KbRef[] = [];
      const seenSources = new Set<string>();
      for (const pathValue of sourcePaths) {
        const entry = latestSnapshot.byPath[pathValue] ?? Object.values(latestSnapshot.byPath).find((item) => item.path === pathValue);
        if (entry && !seenSources.has(entry.ref)) {
          seenSources.add(entry.ref);
          sources.push({ ref: entry.ref, title: entry.title, path: entry.path });
        }
      }
      msg.text = finalText;
      msg.answer = rpcAnswer(sources, tools.length, changed.length);
      msg.status = "done";
      msg.error = "";
      this.running = false;
      this.abort = null;
      this.cancelPendingApprovals();
      this.cb.onChange();
      this.render();
    } catch (err) {
      if (token !== this.runToken) return;
      this.cancelPendingApprovals();
      msg.status = "error";
      msg.error = err instanceof Error ? err.message : String(err);
      this.banner = { text: `执行异常：${msg.error}`, retry: true };
      this.running = false;
      this.abort = null;
      this.cb.onChange();
      this.render();
    }
  }
}
