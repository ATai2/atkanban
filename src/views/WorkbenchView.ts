import { ItemView, setIcon, type WorkspaceLeaf } from "obsidian";
import type { ChatSession, KbEntry, KbRef } from "../types";
import type { WorkbenchHost } from "./host";
import { ChatPane } from "./ChatPane";
import { escapeHtml, SessionSidebar } from "./SessionSidebar";
import { normalizeSessions } from "./sessionState";
import { DEFAULT_VIEW, WorkbenchPane } from "./WorkbenchPane";

export const WORKBENCH_VIEW_TYPE = "obsidian-workbench-view";

const NAV_ICONS: Record<string, string> = {
  overview: "layout-dashboard",
  ai: "message-square",
  tasks: "list-checks",
  projects: "folder",
  knowledge: "book-open",
  review: "refresh-cw",
  board: "columns",
  topics: "lightbulb",
  "doc-design": "file-text",
  "doc-decision": "file-check",
};

const NAV_GROUPS: Array<{ title: string; items: Array<[string, string]> }> = [
  { title: "驾驶舱", items: [["overview", "总览与预警"]] },
  { title: "AI 工作入口", items: [["ai", "知识库 Agent 对话"]] },
  {
    title: "管理闭环 · 四模块",
    items: [
      ["tasks", "任务收口"],
      ["projects", "项目跟进"],
      ["knowledge", "资料归集"],
      ["review", "成果复盘"],
    ],
  },
  { title: "Obsidian 数据库（.base）", items: [["board", "任务看板"], ["topics", "选题库"]] },
  {
    title: "叙述文档（.md）",
    items: [["doc-design", "方案-数据存储设计"], ["doc-decision", "决策-采用原生Bases"]],
  },
];

function clock(): string {
  const d = new Date();
  return `今天 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}


export class WorkbenchView extends ItemView {
  private sessions: ChatSession[] = [];
  private activeId = "";
  private currentView = DEFAULT_VIEW;
  private drawerTrigger: HTMLElement | null = null;
  private sidebar!: SessionSidebar;
  private chatPane!: ChatPane;
  private workbenchPane!: WorkbenchPane;
  private drawerEl!: HTMLElement;
  private maskEl!: HTMLElement;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: WorkbenchHost,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return WORKBENCH_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Obsidian 工作台";
  }

  getIcon(): string {
    return "layout-dashboard";
  }

  async onOpen(): Promise<void> {
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass("wb-view");
    root.innerHTML = [
      '<aside class="wb-nav" data-role="nav" aria-label="工作台导航"></aside>',
      '<aside class="wb-sessions" data-role="sessions"></aside>',
      '<main class="wb-main"><div class="wb-pane" data-role="ai-pane"></div><div class="wb-pane wb-wb-pane hidden" data-role="wb-pane"></div></main>',
      '<div class="wb-drawer-mask hidden" data-role="mask"></div>',
      '<div class="wb-drawer hidden" data-role="drawer"></div>',
    ].join("");

    this.renderNav(root.querySelector<HTMLElement>('[data-role="nav"]')!);
    const sessions = normalizeSessions(this.host.loadSessions());
    this.sessions = sessions.length ? sessions : [this.createSession("新对话")];
    this.activeId = this.sessions[0].id;
    this.save();

    this.sidebar = new SessionSidebar(root.querySelector<HTMLElement>('[data-role="sessions"]')!, {
      getSessions: () => this.sessions,
      getActiveId: () => this.activeId,
      select: (id) => this.selectSession(id),
      create: () => this.createAndSwitch(),
      rename: (id, title) => this.renameSession(id, title),
      remove: (id) => this.removeSession(id),
      clearCurrent: () => this.chatPane.clearCurrent(),
      clearAll: () => this.clearAll(),
    });

    this.chatPane = new ChatPane(root.querySelector<HTMLElement>('[data-role="ai-pane"]')!, {
      getSession: () => this.activeSession(),
      getSnapshot: () => this.host.getSnapshot(),
      getCliDetection: () => this.host.detectCli(),
      settings: this.host.settings,
      runCli: (opts) => this.host.runCli(opts),
      answerWithModel: (snap, q, ctx, signal, history) => this.host.answerWithModel(snap, q, ctx, signal, history),
      adoptDraft: (draft, token) => this.host.adoptDraft(draft, token),
      runAgentTools: this.host.runAgentTools ? (req) => this.host.runAgentTools!(req) : undefined,
      releaseAgentSession: this.host.releaseAgentSession ? (id) => this.host.releaseAgentSession!(id) : undefined,
      onChange: () => this.saveAndRefreshSidebar(),
      openRef: (ref) => this.openRef(ref),
    });
    const adapter = this.host.app.vault.adapter as { basePath?: string };
    if (adapter.basePath) this.chatPane.setCwd(adapter.basePath);

    this.workbenchPane = new WorkbenchPane(root.querySelector<HTMLElement>('[data-role="wb-pane"]')!, {
      getSnapshot: () => this.host.getSnapshot(),
      getWipLimit: () => this.host.settings.wipLimit,
      updateField: (ref, field, value) => this.updateField(ref, field, value),
      openRef: (ref) => this.openRef(ref),
      askAI: (ref) => this.askAI(ref),
      quickCapture: (title) => this.host.quickCapture(title),
    });

    this.maskEl = root.querySelector<HTMLElement>('[data-role="mask"]')!;
    this.drawerEl = root.querySelector<HTMLElement>('[data-role="drawer"]')!;
    this.drawerEl.setAttribute("role", "dialog");
    this.drawerEl.setAttribute("aria-modal", "true");
    this.drawerEl.setAttribute("aria-labelledby", "wb-drawer-title");
    this.drawerEl.setAttribute("tabindex", "-1");
    this.maskEl.addEventListener("click", () => this.closeRef());
    root.addEventListener("keydown", (ev) => {
      const event = ev as KeyboardEvent;
      if (this.drawerEl.classList.contains("hidden")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeRef();
      } else if (event.key === "Tab") {
        this.trapFocus(event, this.drawerEl);
      }
    });
    this.drawerEl.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement;
      if (target.closest('[data-act="close-drawer"]')) return this.closeRef();
      const ask = target.closest<HTMLElement>("[data-drawer-ask]")?.dataset.drawerAsk;
      if (ask) return this.askAI(ask);
      const ref = target.closest<HTMLElement>("[data-drawer-ref]")?.dataset.drawerRef;
      if (ref) return this.openRef(ref);
    });

    this.switchView(DEFAULT_VIEW);
  }

  async onClose(): Promise<void> {
    this.chatPane?.stop();
    await this.host.disposeAgentRuntime?.();
    this.save();
  }

  private renderNav(nav: HTMLElement): void {
    nav.innerHTML = '<div class="wb-brand"><div class="wb-brand-title">Obsidian 工作台</div><div class="wb-brand-sub">存储设计实例 · 本地知识库</div></div>' +
      NAV_GROUPS.map((g) => '<div class="wb-nav-group"><div class="wb-nav-group-title">' + escapeHtml(g.title) + "</div>" +
        g.items.map(([key, label]) =>
          `<button type="button" class="wb-nav-item" data-view="${key}">` +
          `<span class="wb-nav-icon" data-icon="${NAV_ICONS[key] ?? "file"}" aria-hidden="true"></span>` +
          `<span class="wb-nav-label">${escapeHtml(label)}</span></button>`,
        ).join("") +
        "</div>").join("") +
      '<details class="wb-dir-details"><summary>目录与命名约定</summary><div class="wb-dir-list">' +
      "<span>00_Inbox/</span><span>01_项目/</span><span><b>02_任务/</b> 记录卡</span>" +
      "<span><b>03_知识条目/</b> 记录卡</span><span><b>04_选题/</b> 记录卡</span>" +
      "<span><b>05_方案文档/</b> 叙述</span><span><b>06_数据库/</b> .base</span><span>07_复盘/</span>" +
      "<span>_templates/</span></div></details>";

    nav.querySelectorAll<HTMLElement>("[data-icon]").forEach((node) => {
      const name = node.dataset.icon;
      if (name && typeof setIcon === "function") setIcon(node, name);
    });

    nav.addEventListener("click", (ev) => {
      const view = (ev.target as HTMLElement).closest<HTMLElement>("[data-view]")?.dataset.view;
      if (view) this.switchView(view);
    });
  }

  private createSession(title = "新对话"): ChatSession {
    return {
      id: uid("sess"),
      title,
      time: clock(),
      cliSessionId: "",
      toolPermissionMode: "ask",
      messages: [],
    };
  }

  private activeSession(): ChatSession | undefined {
    return this.sessions.find((s) => s.id === this.activeId);
  }

  private save(): void {
    this.host.saveSessions(this.sessions);
  }

  private saveAndRefreshSidebar(): void {
    this.save();
    this.sidebar.render();
  }

  private createAndSwitch(): void {
    const previous = this.activeId;
    this.chatPane.stop();
    if (previous) this.host.releaseAgentSession?.(previous);
    const s = this.createSession();
    this.sessions.unshift(s);
    this.activeId = s.id;
    this.switchView("ai");
    this.saveAndRefreshSidebar();
    this.chatPane.render();
  }

  private selectSession(id: string): void {
    if (id === this.activeId) return;
    const previous = this.activeId;
    this.chatPane.stop();
    if (previous) this.host.releaseAgentSession?.(previous);
    this.activeId = id;
    this.switchView("ai");
    this.sidebar.render();
    this.chatPane.render();
  }

  private renameSession(id: string, title: string): void {
    const s = this.sessions.find((x) => x.id === id);
    if (s) s.title = title;
    this.saveAndRefreshSidebar();
    if (this.currentView === "ai") this.chatPane.render();
  }

  private removeSession(id: string): void {
    this.chatPane.stop();
    this.host.releaseAgentSession?.(id);
    this.sessions = this.sessions.filter((s) => s.id !== id);
    if (!this.sessions.length) this.sessions.push(this.createSession());
    if (this.activeId === id) this.activeId = this.sessions[0].id;
    this.saveAndRefreshSidebar();
    this.chatPane.render();
  }

  private clearAll(): void {
    this.chatPane.stop();
    this.sessions = [this.createSession()];
    this.activeId = this.sessions[0].id;
    this.switchView("ai");
    this.saveAndRefreshSidebar();
  }

  switchView(view: string): void {
    this.currentView = view === "ai" ? "ai" : view;
    const root = this.containerEl.children[1] as HTMLElement;
    const aiPane = root.querySelector<HTMLElement>('[data-role="ai-pane"]')!;
    const wbPane = root.querySelector<HTMLElement>('[data-role="wb-pane"]')!;
    const sess = root.querySelector<HTMLElement>('[data-role="sessions"]')!;
    const nav = root.querySelector<HTMLElement>('[data-role="nav"]')!;
    nav.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => {
      const active = b.dataset.view === this.currentView;
      b.classList.toggle("active", active);
      if (active) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    if (view === "ai") {
      sess.removeClass("hidden");
      aiPane.removeClass("hidden");
      wbPane.addClass("hidden");
      this.sidebar?.render();
      this.chatPane?.render();
    } else {
      sess.addClass("hidden");
      aiPane.addClass("hidden");
      wbPane.removeClass("hidden");
      this.workbenchPane?.setView(view);
    }
  }

  refresh(): void {
    if (this.currentView === "ai") this.chatPane?.render();
    else this.workbenchPane?.render();
  }

  private openDrawer(html: string): void {
    this.drawerTrigger = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
    this.drawerEl.innerHTML = html;
    this.maskEl.removeClass("hidden");
    this.drawerEl.removeClass("hidden");
    this.setDrawerBackgroundInert(true);
    const closeBtn = this.drawerEl.querySelector<HTMLElement>('[data-act="close-drawer"]');
    closeBtn?.focus?.();
  }

  private openRef(ref: string): void {
    const snap = this.host.getSnapshot();
    const entry: KbEntry | undefined = snap.byRef[ref] ?? snap.byPath[ref];
    if (!entry) {
      this.openDrawer('<div class="wb-drawer-head"><div class="wb-drawer-title" id="wb-drawer-title">未找到来源</div>' +
        '<button type="button" class="wb-btn" data-act="close-drawer">关闭</button></div>' +
        `<div class="wb-mono">${escapeHtml(ref)}</div><div class="wb-warn">该引用不在只读白名单内，或对应文件已不存在。</div>`);
      return;
    }
    const fm = Object.entries(entry.frontmatter).slice(0, 10)
      .map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(Array.isArray(v) ? v.join(", ") : v)}</td></tr>`).join("");
    this.openDrawer('<div class="wb-drawer-head"><div><div class="wb-drawer-title" id="wb-drawer-title">' + escapeHtml(entry.title) +
      '</div><div class="wb-mono">' + escapeHtml(entry.path) + '</div></div><button type="button" class="wb-btn" data-act="close-drawer">关闭</button></div>' +
      '<div class="wb-drawer-section"><h3>frontmatter</h3><table class="wb-fm-table">' + fm + "</table></div>" +
      '<div class="wb-drawer-section"><h3>正文</h3><div class="wb-body-text">' +
      (entry.body ? escapeHtml(entry.body).replace(/\n/g, "<br>") : "（正文为空）") + "</div></div>" +
      '<div class="wb-drawer-section"><button type="button" class="wb-btn primary" data-drawer-ask="' + escapeHtml(entry.ref) + '">就这条记录向 AI 提问</button></div>');
  }

  private setDrawerBackgroundInert(on: boolean): void {
    const root = this.containerEl.children[1] as HTMLElement;
    root.querySelectorAll<HTMLElement>(".wb-nav, .wb-sessions, .wb-main").forEach((node) => {
      if (on) {
        node.setAttribute("inert", "");
        node.setAttribute("aria-hidden", "true");
      } else {
        node.removeAttribute("inert");
        node.removeAttribute("aria-hidden");
      }
    });
  }

  private trapFocus(event: KeyboardEvent, dialog: HTMLElement): void {
    const items = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    )).filter((node) => !node.classList.contains("hidden") && !node.closest?.(".hidden"));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const outside = !dialog.contains(active as Node);
    if (event.shiftKey) {
      if (active === first || outside) {
        event.preventDefault();
        last.focus?.();
      }
    } else if (active === last || outside) {
      event.preventDefault();
      first.focus?.();
    }
  }

  private closeRef(): void {
    if (this.drawerEl.classList.contains("hidden")) return;
    this.maskEl.addClass("hidden");
    this.drawerEl.addClass("hidden");
    this.setDrawerBackgroundInert(false);
    const trigger = this.drawerTrigger;
    this.drawerTrigger = null;
    trigger?.focus?.();
  }

  askAI(ref: string): void {
    this.closeRef();
    this.switchView("ai");
    const snap = this.host.getSnapshot();
    const entry: KbRef | undefined = ref ? (snap.byRef[ref] ?? snap.byPath[ref]) : undefined;
    this.chatPane.setFocus(entry);
    if (entry) {
      this.chatPane.submit(`总结「${entry.title}」并说明关联`, { focus: entry });
    }
  }

  private updateField(ref: string, field: string, value: string): void {
    const snap = this.host.getSnapshot();
    const entry = snap.byRef[ref] ?? snap.byPath[ref];
    if (!entry) return;
    void this.host.updateEntryField(entry.path, field, value);
  }
}
