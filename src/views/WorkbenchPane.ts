import type { KbEntry, KbSnapshot } from "../types";
import { escapeHtml } from "./SessionSidebar";
import { iconSvg, emptyState } from "./icons";
import {
  colorAt,
  columnChart,
  depGraph,
  donutChart,
  hBarChart,
  ring,
  stackedBar,
  stackedSegmentSvg,
  swatchClass,
  trailingDays,
} from "./charts";

export interface WorkbenchPaneCallbacks {
  getSnapshot(): KbSnapshot;
  getWipLimit(): number;
  updateField(ref: string, field: string, value: string): void;
  openRef(ref: string): void;
  askAI(ref: string): void;
  quickCapture(title: string): Promise<string>;
}

export const DEFAULT_VIEW = "ai";

const VIEW_META: Record<string, [string, string]> = {
  overview: ["总览与预警", ""],
  tasks: ["任务收口", "02_任务/ 记录卡 · 数据库-任务.base"],
  projects: ["项目跟进", "01_项目/ 项目笔记 · 里程碑、风险与决策记录"],
  knowledge: ["资料归集", "03_知识条目/ 记录卡 · 叙述文档与规则卡"],
  review: ["成果复盘", "07_复盘/ 周复盘检查清单"],
  board: ["任务看板", "按状态分组的任务记录卡"],
  topics: ["选题库", "04_选题/ 记录卡 · 数据库-选题.base"],
  "doc-design": ["方案-数据存储设计", "05_方案文档/ 叙述文档"],
  "doc-decision": ["决策-采用原生Bases", "05_方案文档/ 叙述文档"],
};

const STATUS_LABEL: Record<string, string> = {
  todo: "待办", doing: "进行中", blocked: "阻塞", done: "已完成",
  idea: "构思", writing: "撰写", review: "评审", published: "已发布",
  inbox: "待整理", reading: "阅读中", structured: "已结构化",
};

function field(entry: KbEntry, key: string): string {
  const v = entry.frontmatter[key];
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.join(", ");
  return String(v);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isoDate(now = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function parseIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function daysBetween(from: string, to: string): number {
  const a = parseIsoDate(from);
  const b = parseIsoDate(to);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

function isLate(entry: KbEntry, now = new Date()): boolean {
  const due = field(entry, "due");
  return Boolean(due && entry.status !== "done" && due < isoDate(now));
}

function overdueDays(entry: KbEntry, now = new Date()): number {
  if (!isLate(entry, now)) return 0;
  return Math.max(1, daysBetween(field(entry, "due"), isoDate(now)));
}

function withinDays(entry: KbEntry, days: number, now = new Date()): boolean {
  const due = field(entry, "due");
  if (!due || entry.status === "done") return false;
  const today = isoDate(now);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const limit = isoDate(end);
  return due >= today && due <= limit;
}

function statusParts(tasks: readonly KbEntry[]) {
  return [
    { label: "待办", value: tasks.filter((t) => t.status === "todo").length, color: "--wb-status-idle" },
    { label: "进行中", value: tasks.filter((t) => t.status === "doing").length, color: "--wb-status-doing" },
    { label: "阻塞", value: tasks.filter((t) => t.status === "blocked").length, color: "--wb-status-blocked" },
    { label: "已完成", value: tasks.filter((t) => t.status === "done").length, color: "--wb-status-done" },
  ];
}

function priorityParts(tasks: readonly KbEntry[]) {
  return [
    { label: "P0", value: tasks.filter((t) => field(t, "priority") === "P0").length, color: "--wb-status-blocked" },
    { label: "P1", value: tasks.filter((t) => field(t, "priority") === "P1").length, color: "--wb-status-warn" },
    { label: "P2", value: tasks.filter((t) => field(t, "priority") === "P2").length, color: "--wb-status-idle" },
  ];
}

function progressBar(value: number): string {
  const pct = Math.max(0, Math.min(100, Number(value) || 0));
  return `<span class="wb-pbar"><progress class="wb-progress${pct >= 100 ? " is-done" : ""}" max="100" value="${pct}" aria-label="进度 ${pct}%"></progress></span>` +
    `<span class="wb-pbar-label">${pct}%</span>`;
}

function resolveEntry(snap: KbSnapshot, raw: string): KbEntry | undefined {
  if (!raw) return undefined;
  return snap.byRef[raw] ?? snap.byPath[raw] ?? snap.entries.find((e) => e.id === raw || e.ref === raw);
}

function upstreamOf(entry: KbEntry): string {
  return field(entry, "blocked_by").trim();
}

function linkButton(ref: string, label: string, className = "wb-link"): string {
  return `<button type="button" class="${className}" data-ref="${escapeHtml(ref)}">${escapeHtml(label)}</button>`;
}

function statusBadge(status: string, withIcon = false): string {
  const label = STATUS_LABEL[status] ?? status;
  const icon = withIcon && status === "blocked" ? iconSvg("alert", "wb-badge-icon") : "";
  return `<span class="wb-badge ${escapeHtml(status)}">${icon}${escapeHtml(label)}</span>`;
}

function lateBadge(entry: KbEntry): string {
  const days = overdueDays(entry);
  if (!days) return "";
  return `<span class="wb-badge late">${iconSvg("clock", "wb-badge-icon")}逾期 ${days} 天</span>`;
}

function rulesCard(): string {
  return '<details class="wb-rules"><summary>资料与命名规则（6 条）</summary>' +
    '<p class="wb-rules-intro">本地 Markdown 为唯一物理存储，Bases 负责结构化组织与编辑入口。</p>' +
    '<ul class="wb-rule-list">' +
    "<li>记录卡命名：YYYYMMDD-NNN-简短标题.md，创建后冻结路径</li>" +
    "<li>叙述文档命名：类型-主题.md，可自由改名并由双链维护</li>" +
    "<li>结构化字段只写 frontmatter，不写行内字段</li>" +
    "<li>状态、优先级、渠道与领域取固定枚举，不自由填写</li>" +
    "<li>blocked 状态必须填写 blocked_by 与 block_reason</li>" +
    "<li>AI 写入受会话权限控制（只读/询问/自动编辑），默认须确认；草稿采纳前不落盘</li>" +
    "</ul></details>";
}

function parseWarning(snap: KbSnapshot): string {
  if (!snap.parseErrors.length) return "";
  const items = snap.parseErrors.map((p) =>
    `<li><span class="wb-mono">${escapeHtml(p.path)}</span>${p.reason ? ` — ${escapeHtml(p.reason)}` : ""}</li>`,
  ).join("");
  return `<details class="wb-parse-warn"><summary>${iconSvg("alert", "wb-badge-icon")}有 ${snap.parseErrors.length} 个文件未能解析，未纳入依据</summary>` +
    `<ul class="wb-parse-list">${items}</ul></details>`;
}

function wipWarning(doing: number, wip: number): string {
  if (doing <= wip) return "";
  return `<div class="wb-notice wb-notice-warn" role="status">${iconSvg("alert", "wb-badge-icon")}` +
    `<span>WIP 告警：进行中 ${doing} 条，高于阈值 ${wip} 条，建议先收尾再开工。</span></div>`;
}

function runSummary(tasks: readonly KbEntry[]): string {
  const now = new Date();
  const doing = tasks.filter((t) => t.status === "doing").length;
  const blocked = tasks.filter((t) => t.status === "blocked").length;
  const parts = [`${now.getMonth() + 1} 月 ${now.getDate()} 日`, `${doing} 条进行中`];
  if (blocked > 0) parts.push(`${blocked} 条阻塞需先处理`);
  else parts.push("无阻塞");
  return parts.join(" · ");
}

export class WorkbenchPane {
  private view = DEFAULT_VIEW;
  private search = "";
  private pendingSearch = "";
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private statusFilter = "all";
  private capturing = false;
  private captureTrigger: HTMLElement | null = null;

  constructor(
    private readonly el: HTMLElement,
    private readonly cb: WorkbenchPaneCallbacks,
  ) {
    this.el.innerHTML = [
      '<div class="wb-wb-header">',
      '<div class="wb-header-text"><h1 class="wb-header-title" data-role="title" aria-live="polite">总览与预警</h1>',
      '<div class="wb-header-sub" data-role="sub"></div></div>',
      '<div class="wb-header-actions">',
      '<div class="wb-search-wrap">',
      `<span class="wb-search-icon">${iconSvg("search")}</span>`,
      '<input data-role="search" type="search" autocomplete="off" aria-label="搜索标题、id 与标签" placeholder="搜索标题、id 与标签">',
      `<button type="button" class="wb-search-clear hidden" data-act="search-clear" aria-label="清除搜索" title="清除搜索">${iconSvg("x")}</button>`,
      '</div>',
      `<button type="button" class="wb-btn" data-act="ask">${iconSvg("sparkles")}问 AI</button>`,
      `<button type="button" class="wb-btn primary" data-act="capture">${iconSvg("plus")}快速捕获</button>`,
      '</div></div>',
      '<div class="wb-content" data-role="content"></div>',
      '<div class="wb-capture-mask hidden" data-role="capture-mask">',
      '<div class="wb-capture-dialog" data-role="capture-dialog" role="dialog" aria-modal="true" aria-labelledby="wb-capture-title">',
      '<h2 class="wb-capture-title" id="wb-capture-title">快速捕获任务</h2>',
      '<div class="wb-capture-hint">新建任务记录卡并保存至收件箱，后续可在「任务收口」补齐项目、优先级与截止日。</div>',
      '<label class="wb-sr-only" for="wb-capture-input">任务标题</label>',
      '<input id="wb-capture-input" data-role="capture-title" maxlength="80" aria-label="任务标题" placeholder="输入新任务标题，例如：核对本周阻塞项清单">',
      '<div class="wb-capture-error" data-role="capture-error" role="alert" aria-live="assertive"></div>',
      '<div class="wb-capture-actions"><button type="button" class="wb-btn" data-act="capture-cancel">取消</button>',
      '<button type="button" class="wb-btn primary" data-act="capture-confirm">确认捕获</button></div>',
      '</div></div>',
    ].join("");

    const search = this.el.querySelector<HTMLInputElement>('[data-role="search"]');
    search?.addEventListener("input", (ev) => {
      const value = (ev.target as HTMLInputElement).value ?? "";
      this.pendingSearch = value.trim().toLowerCase();
      this.el.querySelector('[data-act="search-clear"]')?.classList.toggle("hidden", !value.trim());
      if (this.searchTimer) clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => {
        this.searchTimer = null;
        this.search = this.pendingSearch;
        this.render();
      }, 100);
    });

    this.el.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement;
      const actEl = target.closest<HTMLElement>("[data-act]");
      const act = actEl?.dataset.act;
      if (act === "search-clear") {
        this.clearSearch();
        return;
      }
      if (act === "ask") {
        this.cb.askAI("");
        return;
      }
      if (act === "ask-issues") {
        this.cb.askAI("");
        return;
      }
      if (act === "capture") {
        this.openCapture(actEl);
        return;
      }
      if (act === "capture-cancel") {
        this.closeCapture();
        return;
      }
      if (act === "capture-confirm") {
        void this.confirmCapture();
        return;
      }
      if (act === "filter") {
        this.statusFilter = actEl?.dataset.value ?? "all";
        this.render();
        return;
      }
      if (act === "review") {
        this.renderReviewSummary();
        return;
      }
      if (target.classList?.contains("wb-capture-mask")) {
        this.closeCapture();
        return;
      }
      const ref = target.closest<HTMLElement>("[data-ref]")?.dataset.ref;
      if (ref) return this.cb.openRef(ref);
      const askRef = target.closest<HTMLElement>("[data-ask-ref]")?.dataset.askRef;
      if (askRef) return this.cb.askAI(askRef);
    });

    this.el.addEventListener("keydown", (ev) => {
      const event = ev as KeyboardEvent;
      const target = event.target as HTMLElement;
      const mask = this.el.querySelector<HTMLElement>('[data-role="capture-mask"]');
      const open = Boolean(mask && !mask.classList.contains("hidden"));
      if (open) {
        if (event.key === "Escape") {
          event.preventDefault?.();
          this.closeCapture();
          return;
        }
        if (event.key === "Tab") {
          this.trapCaptureFocus(event);
          return;
        }
      }
      if (target?.dataset?.role === "capture-title") {
        if (event.key === "Enter") {
          event.preventDefault?.();
          void this.confirmCapture();
        }
      }
      if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
        const depNode = target.closest?.<HTMLElement>('[role="button"][data-ref]');
        if (depNode && depNode.tagName?.toLowerCase() !== "button") {
          event.preventDefault?.();
          const ref = depNode.dataset.ref;
          if (ref) this.cb.openRef(ref);
        }
      }
    });

    this.el.addEventListener("change", (ev) => {
      const sel = ev.target as HTMLSelectElement;
      const id = sel.dataset.statusId;
      if (id) this.cb.updateField(id, "status", sel.value);
    });

    this.renderSkeleton();
  }

  setView(view: string): void {
    this.view = VIEW_META[view] ? view : DEFAULT_VIEW;
    this.statusFilter = "all";
    this.render();
  }

  private wipLimit(): number {
    const value = Number(this.cb.getWipLimit?.() ?? 3);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 3;
  }

  private clearSearch(): void {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.search = "";
    this.pendingSearch = "";
    const input = this.el.querySelector<HTMLInputElement>('[data-role="search"]');
    if (input) input.value = "";
    this.el.querySelector('[data-act="search-clear"]')?.classList.add("hidden");
    this.render();
  }

  private setBackgroundInert(on: boolean): void {
    const nodes: HTMLElement[] = [];
    const header = this.el.querySelector<HTMLElement>(".wb-wb-header");
    const content = this.el.querySelector<HTMLElement>(".wb-content");
    if (header) nodes.push(header);
    if (content) nodes.push(content);
    const root = this.el.closest?.<HTMLElement>(".wb-view") ?? null;
    if (root) {
      root.querySelectorAll<HTMLElement>(".wb-nav, .wb-sessions").forEach((node) => nodes.push(node));
    }
    for (const node of nodes) {
      if (on) {
        node.setAttribute("inert", "");
        node.setAttribute("aria-hidden", "true");
      } else if (typeof node.removeAttribute === "function") {
        node.removeAttribute("inert");
        node.removeAttribute("aria-hidden");
      } else {
        node.setAttribute("inert", "false");
        node.setAttribute("aria-hidden", "false");
      }
    }
  }

  private focusables(root: HTMLElement): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    )).filter((node) => !node.classList.contains("hidden") && !node.closest?.(".hidden"));
  }

  private trapCaptureFocus(event: KeyboardEvent): void {
    const dialog = this.el.querySelector<HTMLElement>('[data-role="capture-dialog"]');
    if (!dialog) return;
    const items = this.focusables(dialog);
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

  private openCapture(trigger?: HTMLElement | null): void {
    this.captureTrigger = trigger ?? null;
    const mask = this.el.querySelector<HTMLElement>('[data-role="capture-mask"]');
    const input = this.el.querySelector<HTMLInputElement>('[data-role="capture-title"]');
    const error = this.el.querySelector<HTMLElement>('[data-role="capture-error"]');
    if (input) input.value = "";
    if (error) error.textContent = "";
    mask?.classList.remove("hidden");
    this.setBackgroundInert(true);
    input?.focus?.();
  }

  private closeCapture(): void {
    this.el.querySelector<HTMLElement>('[data-role="capture-mask"]')?.classList.add("hidden");
    this.setBackgroundInert(false);
    const trigger = this.captureTrigger ?? this.el.querySelector<HTMLElement>('[data-act="capture"]');
    this.captureTrigger = null;
    trigger?.focus?.();
  }

  private async confirmCapture(): Promise<void> {
    if (this.capturing) return;
    const input = this.el.querySelector<HTMLInputElement>('[data-role="capture-title"]');
    const errorBox = this.el.querySelector<HTMLElement>('[data-role="capture-error"]');
    const confirm = this.el.querySelector<HTMLButtonElement>('[data-act="capture-confirm"]');
    const title = (input?.value ?? "").trim();
    if (!title) {
      if (errorBox) errorBox.textContent = "请输入任务标题";
      input?.setAttribute?.("aria-invalid", "true");
      input?.focus?.();
      return;
    }
    if (errorBox) errorBox.textContent = "";
    input?.removeAttribute?.("aria-invalid");
    this.capturing = true;
    if (confirm) {
      confirm.disabled = true;
      confirm.textContent = "捕获中…";
      confirm.setAttribute("aria-busy", "true");
    }
    try {
      await this.cb.quickCapture(title);
      this.closeCapture();
      this.render();
    } catch (err) {
      if (errorBox) errorBox.textContent = `捕获失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.capturing = false;
      if (confirm) {
        confirm.disabled = false;
        confirm.textContent = "确认捕获";
        confirm.setAttribute("aria-busy", "false");
      }
    }
  }

  private matches(e: KbEntry): boolean {
    if (!this.search) return true;
    const hay = `${e.title} ${e.id} ${e.path} ${e.tags.join(" ")} ${e.body}`.toLowerCase();
    return hay.includes(this.search);
  }

  private renderReviewSummary(): void {
    const box = this.el.querySelector<HTMLElement>('[data-role="content"]')!;
    const tasks = this.cb.getSnapshot().entries.filter((e) => e.type === "task");
    const done = tasks.filter((t) => t.status === "done");
    const blocked = tasks.filter((t) => t.status === "blocked");
    const late = tasks.filter((t) => isLate(t));
    box.insertAdjacentHTML("afterbegin",
      '<div class="wb-panel wb-review-preview"><div class="wb-panel-head"><span class="wb-panel-title">周复盘摘要（预览，未写入文件）</span><span class="wb-panel-sub">07_复盘/YYYY-Www.md</span></div>' +
      '<div class="wb-panel-body"><p>本周完成 ' + done.length + ' 项，阻塞 ' + blocked.length + ' 项，逾期 ' + late.length + ' 项。</p>' +
      "<ul><li>重点成果：" + (done.map((d) => escapeHtml(d.title)).join("、") || "暂无") + "</li>" +
      "<li>待解阻塞：" + (blocked.map((d) => escapeHtml(d.title)).join("、") || "暂无") + "</li>" +
      "<li>下周优先：先解除阻塞与逾期项，再推进进行中任务收尾。</li></ul></div></div>");
  }

  renderSkeleton(): void {
    const box = this.el.querySelector<HTMLElement>('[data-role="content"]');
    if (!box) return;
    const kpi = Array.from({ length: 5 }, () => '<div class="wb-kpi wb-kpi-skeleton" aria-hidden="true">' +
      '<span class="wb-sk-line wb-sk-40"></span><span class="wb-sk-line wb-sk-64 wb-sk-tall"></span><span class="wb-sk-line wb-sk-76"></span></div>').join("");
    box.innerHTML = '<div class="wb-content-inner" role="status" aria-label="正在加载驾驶舱">' +
      `<div class="wb-kpis">${kpi}</div>` +
      '<div class="wb-dashboard">' +
      '<div class="wb-panel wb-span-7 wb-panel-skeleton" aria-hidden="true"><div class="wb-sk-line wb-sk-34"></div><div class="wb-sk-block"></div></div>' +
      '<div class="wb-panel wb-span-5 wb-panel-skeleton" aria-hidden="true"><div class="wb-sk-line wb-sk-34"></div><div class="wb-sk-block"></div></div>' +
      '</div></div>';
  }

  render(): void {
    const box = this.el.querySelector<HTMLElement>('[data-role="content"]')!;
    const snap = this.cb.getSnapshot();
    const tasks = snap.entries.filter((e) => e.type === "task" && this.matches(e));
    const projects = snap.entries.filter((e) => e.type === "project" && this.matches(e));
    const knowledge = snap.entries.filter((e) => e.type === "knowledge" && this.matches(e));
    const topics = snap.entries.filter((e) => e.type === "topic" && this.matches(e));
    const docs = snap.entries.filter((e) => e.type === "doc" && this.matches(e));
    const allTasks = snap.entries.filter((e) => e.type === "task");

    const titleEl = this.el.querySelector<HTMLElement>('[data-role="title"]');
    const subEl = this.el.querySelector<HTMLElement>('[data-role="sub"]');
    const meta = VIEW_META[this.view] ?? VIEW_META[DEFAULT_VIEW];
    if (titleEl) titleEl.textContent = meta[0];
    if (subEl) subEl.textContent = this.view === "overview" ? runSummary(allTasks) : meta[1];

    const searchClear = this.el.querySelector<HTMLElement>('[data-act="search-clear"]');
    if (searchClear) searchClear.classList.toggle("hidden", !this.search);

    const filteredCount = snap.entries.filter((e) => e.type !== "base" && this.matches(e)).length;
    const filterBar = this.search
      ? `<div class="wb-filter-bar" role="status"><span>筛选：<strong>${escapeHtml(this.search)}</strong> · 共 ${filteredCount} 条结果</span>` +
        `<button type="button" class="wb-btn ghost" data-act="search-clear">${iconSvg("x")}清除</button></div>`
      : "";

    let body = "";
    if (this.view === "overview") body = this.renderOverview(tasks, projects, topics, snap);
    else if (this.view === "tasks") body = this.renderTasks(tasks, snap);
    else if (this.view === "projects") body = this.renderProjects(projects, snap);
    else if (this.view === "knowledge") body = this.renderKnowledge(knowledge, docs, snap);
    else if (this.view === "review") body = this.renderReview(tasks, projects, snap);
    else if (this.view === "board") body = this.renderBoard(tasks);
    else if (this.view === "topics") body = this.renderTopics(topics);
    else if (this.view === "doc-design" || this.view === "doc-decision") {
      body = this.renderDoc(this.view === "doc-design" ? "方案-数据存储设计" : "决策-采用原生Bases", docs, snap);
    }
    box.innerHTML = `<div class="wb-content-inner">${filterBar}${body}</div>`;
  }

  private activitySeries(days: readonly string[], tasks: readonly KbEntry[], snap: KbSnapshot) {
    const all = snap.entries.filter((e) => e.type === "task" || e.type === "knowledge" || e.type === "topic");
    return [
      { name: "新建记录", color: "--wb-cat-1", values: days.map((d) => all.filter((x) => x.created === d).length) },
      { name: "完成任务", color: "--wb-status-done", values: days.map((d) => tasks.filter((x) => field(x, "completed") === d).length) },
    ];
  }

  private renderIssueRow(t: KbEntry, snap: KbSnapshot): string {
    const due = field(t, "due");
    const reason = field(t, "block_reason");
    const upstream = upstreamOf(t);
    const upEntry = upstream ? resolveEntry(snap, upstream) : undefined;
    const meta: string[] = [];
    if (reason) meta.push(`原因：${escapeHtml(reason)}`);
    if (upstream) {
      meta.push(`上游：${upEntry ? linkButton(upEntry.ref, upEntry.title) : linkButton(upstream, upstream)}`);
    }
    if (due) meta.push(`截止 ${escapeHtml(due)}`);
    return `<div class="wb-issue-row${t.status === "blocked" ? " is-blocked" : ""}">` +
      `<div class="wb-issue-badges">${statusBadge(t.status, true)}${lateBadge(t)}</div>` +
      `<div class="wb-issue-main">` +
      `<div class="wb-issue-title">${linkButton(t.ref, t.title, "wb-link wb-issue-link")}</div>` +
      `<div class="wb-issue-path wb-mono" title="${escapeHtml(t.path)}">${escapeHtml(t.path)}</div>` +
      (meta.length ? `<div class="wb-issue-meta">${meta.join(" · ")}</div>` : "") +
      `</div>` +
      `<button type="button" class="wb-btn ghost wb-issue-action" data-ask-ref="${escapeHtml(t.ref)}">问 AI</button>` +
      `</div>`;
  }

  private renderOverview(tasks: KbEntry[], projects: KbEntry[], topics: KbEntry[], snap: KbSnapshot): string {
    const doing = tasks.filter((t) => t.status === "doing").length;
    const blocked = tasks.filter((t) => t.status === "blocked");
    const late = tasks.filter((t) => isLate(t));
    const dueSoon = tasks.filter((t) => withinDays(t, 7));
    const pendingTopics = topics.filter((t) => t.status !== "published");
    const wip = this.wipLimit();
    const over = doing > wip;
    const issues = blocked.concat(late.filter((t) => t.status !== "blocked"));

    const issuesHtml = `<section class="wb-panel wb-issues" aria-labelledby="wb-issues-title">` +
      `<div class="wb-panel-head"><div class="wb-panel-head-main">` +
      `<span class="wb-panel-title" id="wb-issues-title">需要处理</span>` +
      `<span class="wb-badge count">${issues.length}</span>` +
      `<span class="wb-panel-sub">阻塞 ${blocked.length} · 逾期 ${late.length}</span>` +
      `</div><button type="button" class="wb-btn ghost" data-act="ask-issues">${iconSvg("sparkles")}让 AI 排优先级</button></div>` +
      `<div class="wb-panel-body">` +
      (issues.length
        ? issues.map((t) => this.renderIssueRow(t, snap)).join("")
        : emptyState("check", "当前没有阻塞或逾期项", "进行中任务按计划推进即可", "", "success")) +
      `</div></section>`;

    const kpis = `<div class="wb-kpis" aria-label="关键指标">` +
      `<article class="wb-kpi${over ? " is-alert" : ""}">` +
      `<div class="wb-kpi-label">进行中</div>` +
      `<div class="wb-kpi-value">${doing}<span class="wb-kpi-unit">/ ${wip}</span></div>` +
      `<div class="wb-kpi-progress"><progress class="wb-progress${over ? " is-danger" : ""}" max="${wip}" value="${Math.max(0, doing)}" aria-label="进行中 ${doing} 条，WIP 上限 ${wip} 条"></progress></div>` +
      `<div class="wb-kpi-hint">${over ? "已超限 · " : ""}WIP 阈值 ${wip} 条</div></article>` +
      `<article class="wb-kpi${blocked.length ? " is-alert is-danger" : ""}">` +
      `<div class="wb-kpi-label">阻塞</div>` +
      `<div class="wb-kpi-value${blocked.length ? " text-danger" : ""}">${blocked.length ? iconSvg("alert", "wb-kpi-icon") : ""}${blocked.length}</div>` +
      `<div class="wb-kpi-hint">${blocked.length ? '<span class="wb-kpi-flag">需处理</span> · ' : ""}先解除上游依赖</div></article>` +
      `<article class="wb-kpi${late.length ? " is-alert is-warn" : ""}">` +
      `<div class="wb-kpi-label">逾期</div>` +
      `<div class="wb-kpi-value${late.length ? " text-warn" : ""}">${late.length ? iconSvg("clock", "wb-kpi-icon") : ""}${late.length}</div>` +
      `<div class="wb-kpi-hint">${late.length ? '<span class="wb-kpi-flag">需处理</span> · ' : ""}按截止日与状态派生</div></article>` +
      `<article class="wb-kpi">` +
      `<div class="wb-kpi-label">7 天内到期</div>` +
      `<div class="wb-kpi-value">${dueSoon.length}</div>` +
      `<div class="wb-kpi-hint">今天起未来 7 天内截止</div></article>` +
      `<article class="wb-kpi">` +
      `<div class="wb-kpi-label">待发选题</div>` +
      `<div class="wb-kpi-value">${pendingTopics.length}</div>` +
      `<div class="wb-kpi-hint">尚未发布的选题记录</div></article>` +
      `</div>`;

    const days = trailingDays(10);
    const hasDeps = tasks.some((t) => {
      const up = upstreamOf(t);
      return Boolean(up && tasks.some((x) => x.id === up));
    });
    const depPanel = hasDeps
      ? `<section class="wb-panel wb-span-12"><div class="wb-panel-head"><span class="wb-panel-title">阻塞依赖链</span>` +
        `<span class="wb-panel-sub">由 blocked_by 自动生成</span></div><div class="wb-panel-body">${depGraph(tasks)}</div></section>`
      : "";
    const dashboard = `<div class="wb-dashboard">` +
      `<section class="wb-panel wb-span-7"><div class="wb-panel-head"><span class="wb-panel-title">近 10 日新建与完成</span>` +
      `<span class="wb-panel-sub">每天新建与完成任务记录数</span></div><div class="wb-panel-body">${columnChart(days, this.activitySeries(days, tasks, snap))}</div></section>` +
      `<section class="wb-panel wb-span-5"><div class="wb-panel-head"><span class="wb-panel-title">任务状态分布</span>` +
      `<span class="wb-panel-sub">任务按状态分布</span></div><div class="wb-panel-body">${donutChart(statusParts(tasks), "条任务")}</div></section>` +
      `<section class="wb-panel wb-span-7"><div class="wb-panel-head"><span class="wb-panel-title">项目进度对比</span>` +
      `<span class="wb-panel-sub">项目笔记填报进度</span></div><div class="wb-panel-body">` +
      hBarChart(projects.map((p) => {
        const prog = Number(field(p, "progress")) || 0;
        return { label: p.title, value: prog, display: `${prog}%`, color: "--wb-accent", ref: p.ref };
      })) + `</div></section>` +
      `<section class="wb-panel wb-span-5"><div class="wb-panel-head"><span class="wb-panel-title">WIP 容量与优先级结构</span>` +
      `<span class="wb-panel-sub">进行中任务与 P0/P1/P2 分布</span></div><div class="wb-panel-body">` +
      `<div class="wb-wip-summary"><div class="wb-wip-head"><span class="wb-panel-sub">进行中 / 上限</span>` +
      `<strong class="wb-wip-value">${doing} / ${wip}</strong></div>` +
      `<progress class="wb-progress${over ? " is-danger" : ""}" max="${wip}" value="${Math.max(0, doing)}" aria-label="进行中 ${doing} 条，WIP 上限 ${wip} 条"></progress>` +
      `<div class="wb-wip-state${over ? " is-danger" : ""}">${over ? `${iconSvg("alert", "wb-badge-icon")}已超限，先收尾再开工` : `${iconSvg("check", "wb-badge-icon")}在容量范围内`}</div></div>` +
      `<div class="wb-chart-divider"><div class="wb-section-title">优先级分布</div>${stackedBar(priorityParts(tasks))}</div>` +
      `</div></section>` + depPanel + `</div>`;

    return issuesHtml + kpis + wipWarning(doing, wip) + parseWarning(snap) + dashboard + rulesCard();
  }

  private renderTasks(tasks: KbEntry[], snap: KbSnapshot): string {
    const filters = ["all", "todo", "doing", "blocked", "done"];
    const list = this.statusFilter === "all" ? tasks : tasks.filter((t) => t.status === this.statusFilter);
    const inbox = snap.entries.filter((e) => e.path.startsWith("00_Inbox/") && e.type === "task" && this.matches(e));
    const upstreamCell = (t: KbEntry): string => {
      const up = upstreamOf(t);
      if (!up) return "—";
      const entry = resolveEntry(snap, up);
      return entry ? linkButton(entry.ref, entry.title) : linkButton(up, up);
    };
    return `<div class="wb-filter-row">` +
      filters.map((f) => `<button type="button" class="wb-btn${this.statusFilter === f ? " primary" : " ghost"}" data-act="filter" ` +
        `data-value="${f}" aria-pressed="${this.statusFilter === f}">${f === "all" ? "全部" : STATUS_LABEL[f]}</button>`).join("") +
      `</div>` +
      '<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">任务状态分布</span>' +
      '<span class="wb-panel-sub">随单元格状态修改实时联动</span></div><div class="wb-panel-body">' + stackedBar(statusParts(tasks)) + '</div></section>' +
      (inbox.length ? '<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">收件箱待整理（' + inbox.length + '）</span>' +
        '<span class="wb-panel-sub">00_Inbox/ · 补齐项目、截止日与验收标准后可归档至 02_任务/</span></div><div class="wb-panel-body">' +
        inbox.map((t) => `<div class="wb-issue-row"><div class="wb-issue-badges"><span class="wb-badge inbox">待整理</span></div>` +
          `<div class="wb-issue-main"><div class="wb-issue-title">${linkButton(t.ref, t.title, "wb-link wb-issue-link")}</div>` +
          `<div class="wb-issue-path wb-mono" title="${escapeHtml(t.path)}">${escapeHtml(t.path)}</div>` +
          `<div class="wb-issue-meta">优先级 ${escapeHtml(field(t, "priority") || "未填写")} · 截止日 ${escapeHtml(field(t, "due") || "未填写")} · ` +
          `<button type="button" class="wb-link" data-ask-ref="${escapeHtml(t.ref)}">让 AI 给出整理建议</button></div></div></div>`).join("") +
        '</div></section>' : "") +
      '<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">任务记录卡</span>' +
      '<span class="wb-panel-sub">表格单元格改状态将写回记录卡</span></div>' +
      '<div class="wb-table-wrap"><table class="wb-table"><thead><tr><th>标题</th><th>id</th><th>状态</th><th>项目</th><th>优先级</th>' +
      '<th class="wb-num">进度</th><th>截止日</th><th>阻塞链</th></tr></thead><tbody>' +
      (list.map((t) => `<tr><td>${linkButton(t.ref, t.title)}</td>` +
        `<td class="wb-mono">${escapeHtml(t.id)}</td>` +
        `<td><select data-status-id="${escapeHtml(t.id)}" aria-label="状态：${escapeHtml(t.title)}">${["todo", "doing", "blocked", "done"].map((s) => `<option value="${s}"${t.status === s ? " selected" : ""}>${STATUS_LABEL[s]}</option>`).join("")}</select></td>` +
        `<td>${escapeHtml(field(t, "project"))}</td><td>${escapeHtml(field(t, "priority"))}</td>` +
        `<td class="wb-num">${progressBar(Number(field(t, "progress")) || 0)}</td>` +
        `<td>${escapeHtml(field(t, "due"))}${isLate(t) ? ` ${lateBadge(t)}` : ""}</td>` +
        `<td>${upstreamCell(t)}</td></tr>`).join("") ||
        `<tr><td colspan="8" class="wb-empty-cell">${emptyState("inbox", "无匹配记录", "调整筛选或搜索条件后重试")}</td></tr>`) +
      "</tbody></table></div></section>" + rulesCard();
  }

  private renderProjects(projects: KbEntry[], snap: KbSnapshot): string {
    const allTasks = snap.entries.filter((e) => e.type === "task");
    const legend = '<div class="wb-legend wb-legend-inline">' + [
      ["待办", "--wb-status-idle"], ["进行中", "--wb-status-doing"], ["阻塞", "--wb-status-blocked"], ["已完成", "--wb-status-done"],
    ].map(([label, color]) => `<div class="wb-legend-row"><span class="wb-legend-dot ${swatchClass(color)}"></span><span class="wb-legend-name">${label}</span></div>`).join("") + "</div>";
    const composition = '<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">项目任务状态构成</span>' +
      '<span class="wb-panel-sub">按任务所属项目分组</span></div><div class="wb-panel-body"><div class="wb-chart-bars">' +
      (projects.map((p) => {
        const key = field(p, "key") || field(p, "project") || p.title;
        const list = allTasks.filter((t) => field(t, "project") === key);
        const parts = statusParts(list);
        return '<div class="wb-hbar-row"><span class="wb-hbar-name">' + escapeHtml(p.title) +
          '</span><span class="wb-hbar-track wb-hbar-track-tall">' + stackedSegmentSvg(parts, `${p.title} 任务状态`) +
          `</span><span class="wb-hbar-val">${list.length} 条</span></div>`;
      }).join("") || emptyState("folder", "暂无项目记录卡", "在 01_项目/ 创建项目笔记后展示")) + "</div>" + legend + "</div></section>";
    return composition + '<div class="wb-split-3">' + (projects.map((p) => {
      const key = field(p, "key") || field(p, "project") || p.title;
      const related = allTasks.filter((e) => field(e, "project") === key);
      const progress = Number(field(p, "progress")) || 0;
      return `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">${escapeHtml(p.title)}</span>` +
        `<span class="wb-panel-sub">${escapeHtml(field(p, "status"))}</span></div>` +
        `<div class="wb-panel-body"><div class="wb-chart-box">${ring(progress, 100, "--wb-accent")}<div><div class="wb-card-label">进度 ${progress}%</div>` +
        `<div class="wb-card-hint">目标 ${escapeHtml(field(p, "due") || "未填写")}</div></div></div>` +
        `<div class="wb-project-progress">${progressBar(progress)}</div>` +
        `<div class="wb-project-field"><b>里程碑</b><div>${escapeHtml(field(p, "milestone"))}</div></div>` +
        `<div class="wb-project-field"><b>风险</b><div>${escapeHtml(field(p, "risk"))}</div></div>` +
        `<div class="wb-project-field"><b>决策记录</b><div>${escapeHtml(field(p, "decision"))}</div></div>` +
        `<div class="wb-project-field"><b>关联任务（${related.length}）</b><div class="wb-project-tasks">` +
        (related.map((t) => `<div class="wb-project-task">${linkButton(t.ref, t.title)} ${statusBadge(t.status)}</div>`).join("") || "无") +
        `</div></div></div></section>`;
    }).join("") || emptyState("folder", "暂无项目记录卡", "在 01_项目/ 创建项目笔记后展示")) + "</div>";
  }

  private renderKnowledge(knowledge: KbEntry[], docs: KbEntry[], snap: KbSnapshot): string {
    const groups = new Map<string, number>();
    knowledge.forEach((k) => {
      const d = field(k, "domain") || "未分类";
      groups.set(d, (groups.get(d) ?? 0) + 1);
    });
    const domainParts = [...groups.entries()].map(([label, value], i) => ({ label, value, color: colorAt(i) }));
    const tasksCount = snap.entries.filter((e) => e.type === "task").length;
    const topicsCount = snap.entries.filter((e) => e.type === "topic").length;
    const docCount = snap.entries.filter((e) => e.type === "doc").length;
    const dirItems = [
      { label: "02_任务", value: tasksCount, color: "--wb-cat-1" },
      { label: "03_知识条目", value: knowledge.length, color: "--wb-cat-2" },
      { label: "04_选题", value: topicsCount, color: "--wb-cat-3" },
      { label: "05_方案文档", value: docCount, color: "--wb-cat-4" },
    ].map((item) => ({ ...item, display: String(item.value) }));
    const kParts = [
      { label: "待整理", value: knowledge.filter((k) => k.status === "inbox").length, color: "--wb-cat-1" },
      { label: "研读中", value: knowledge.filter((k) => k.status === "reading").length, color: "--wb-cat-2" },
      { label: "已结构化", value: knowledge.filter((k) => k.status === "structured").length, color: "--wb-cat-3" },
      { label: "完成", value: knowledge.filter((k) => k.status === "done").length, color: "--wb-cat-4" },
    ];
    return '<div class="wb-chart-grid">' +
      `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">资料目录占比</span><span class="wb-panel-sub">按目录统计记录卡与叙述文档</span></div><div class="wb-panel-body">${hBarChart(dirItems, " 篇")}</div></section>` +
      `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">知识领域分布</span><span class="wb-panel-sub">03_知识条目/ 记录卡</span></div><div class="wb-panel-body">${donutChart(domainParts, "条知识")}</div></section>` +
      `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">知识处理阶段</span><span class="wb-panel-sub">各处理阶段数量</span></div><div class="wb-panel-body">${stackedBar(kParts)}<div class="wb-chart-note">叙述文档状态：${docs.map((d) => `${escapeHtml(d.title)}（${escapeHtml(d.status)}）`).join("、") || "暂无"}</div></div></section>` +
      "</div>" +
      '<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">知识条目</span><span class="wb-panel-sub">来自只读知识库快照</span></div>' +
      '<div class="wb-table-wrap"><table class="wb-table"><thead><tr><th>标题</th><th>领域</th><th>状态</th><th>标签</th><th>路径</th></tr></thead><tbody>' +
      (knowledge.map((k) => `<tr><td>${linkButton(k.ref, k.title)}</td><td>${escapeHtml(field(k, "domain"))}</td><td>${escapeHtml(STATUS_LABEL[k.status] ?? k.status)}</td>` +
        `<td>${escapeHtml(k.tags.join("、"))}</td><td class="wb-mono wb-path-cell" title="${escapeHtml(k.path)}">${escapeHtml(k.path)}</td></tr>`).join("") ||
        `<tr><td colspan="5" class="wb-empty-cell">${emptyState("book-open", "无匹配记录", "调整筛选或搜索条件后重试")}</td></tr>`) +
      "</tbody></table></div></section>" + rulesCard();
  }

  private renderReview(tasks: KbEntry[], projects: KbEntry[], snap: KbSnapshot): string {
    const done = tasks.filter((t) => t.status === "done").length;
    const blocked = tasks.filter((t) => t.status === "blocked").length;
    const late = tasks.filter((t) => isLate(t)).length;
    const check = [
      "本周目标是否完成，未完成项的阻塞原因是什么",
      "有哪些可沉淀为知识条目的结论与决策",
      "本周出现的问题与下周改进动作",
      "下周优先安排，以及需要收敛的 WIP 数量",
    ];
    const doneParts = [
      { label: "已完成", value: done, color: "--wb-status-done" },
      { label: "未完成", value: Math.max(0, tasks.length - done), color: "--wb-status-idle" },
    ];
    const contrib = projects.map((p, i) => {
      const key = field(p, "key") || field(p, "project") || p.title;
      const value = snap.entries.filter((e) => e.type === "task" && field(e, "project") === key && e.status === "done").length;
      return { label: p.title, value, display: String(value), color: colorAt(i), ref: p.ref };
    });
    const days = trailingDays(10);
    const allTasks = snap.entries.filter((e) => e.type === "task");
    return '<div class="wb-cards">' +
      `<article class="wb-card"><div class="wb-card-label">累计完成</div><div class="wb-card-value">${done}</div><div class="wb-card-hint">按 completed 字段</div></article>` +
      `<article class="wb-card${blocked ? " is-danger" : ""}"><div class="wb-card-label">阻塞未解</div><div class="wb-card-value${blocked ? " text-danger" : ""}">${blocked}</div><div class="wb-card-hint">需写入复盘问题</div></article>` +
      `<article class="wb-card${late ? " is-warn" : ""}"><div class="wb-card-label">逾期项</div><div class="wb-card-value${late ? " text-warn" : ""}">${late}</div><div class="wb-card-hint">需调整排期</div></article>` +
      `<article class="wb-card"><div class="wb-card-label">记录总量</div><div class="wb-card-value">${snap.entries.length}</div><div class="wb-card-hint">来自只读知识库快照</div></article></div>` +
      '<div class="wb-chart-grid">' +
      `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">任务完成率</span><span class="wb-panel-sub">已完成 / 任务总数</span></div><div class="wb-panel-body">${donutChart(doneParts, `完成占比 ${Math.round((done / Math.max(tasks.length, 1)) * 100)}%`)}</div></section>` +
      `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">项目完成贡献</span><span class="wb-panel-sub">各项目已完成任务数</span></div><div class="wb-panel-body">${hBarChart(contrib, " 条")}</div></section>` +
      `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">近 10 日记录节奏</span><span class="wb-panel-sub">新建与完成对照</span></div><div class="wb-panel-body">${columnChart(days, this.activitySeries(days, allTasks, snap))}</div></section>` +
      "</div>" +
      '<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">工作复盘检查清单</span><button type="button" class="wb-btn" data-act="review">开始复盘</button></div><div class="wb-panel-body">' +
      check.map((c, i) => `<div class="wb-checklist-row">${i + 1}. ${escapeHtml(c)}</div>`).join("") + "</div></section>" + rulesCard();
  }

  private renderBoard(tasks: KbEntry[]): string {
    const doing = tasks.filter((t) => t.status === "doing").length;
    const wip = this.wipLimit();
    return wipWarning(doing, wip) + '<div class="wb-board-grid">' +
      ["todo", "doing", "blocked", "done"].map((s) => {
        const list = tasks.filter((t) => t.status === s);
        return `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">${STATUS_LABEL[s]}</span>` +
          `<span class="wb-panel-sub">${list.length} 条</span></div><div class="wb-panel-body">` +
          (list.map((t) => `<div class="wb-board-card"><div class="wb-board-title">${linkButton(t.ref, t.title)}</div>` +
            `<div class="wb-board-progress">${progressBar(Number(field(t, "progress")) || 0)}</div>` +
            `<div class="wb-mono wb-board-meta">${escapeHtml(field(t, "project"))} · ${escapeHtml(field(t, "priority"))}${isLate(t) ? ` ${lateBadge(t)}` : ""}</div></div>`).join("") ||
            emptyState("inbox", "暂无任务", "", "", "neutral")) +
          "</div></section>";
      }).join("") + "</div>";
  }

  private renderTopics(topics: KbEntry[]): string {
    const channels = ["公众号", "专著", "汇报"].map((ch, i) => ({
      label: ch,
      value: topics.filter((t) => field(t, "channel") === ch).length,
      display: String(topics.filter((t) => field(t, "channel") === ch).length),
      color: colorAt(i),
    }));
    const topicParts = [
      { label: "构思", value: topics.filter((t) => t.status === "idea").length, color: "--wb-status-idle" },
      { label: "撰写中", value: topics.filter((t) => t.status === "writing").length, color: "--wb-status-doing" },
      { label: "待审", value: topics.filter((t) => t.status === "review").length, color: "--wb-status-warn" },
      { label: "已发布", value: topics.filter((t) => t.status === "published").length, color: "--wb-status-done" },
    ];
    return '<div class="wb-chart-grid wb-chart-grid-2">' +
      `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">发布渠道分布</span><span class="wb-panel-sub">按 channel 分类</span></div><div class="wb-panel-body">${hBarChart(channels, " 条")}</div></section>` +
      `<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">选题阶段分布</span><span class="wb-panel-sub">各发布阶段数量</span></div><div class="wb-panel-body">${stackedBar(topicParts)}<div class="wb-chart-note">选题经任务转化后沉淀为知识条目，形成「选题 → 任务 → 知识」链路</div></div></section>` +
      "</div>" +
      '<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">选题记录</span><span class="wb-panel-sub">04_选题/ · 数据库-选题.base</span></div>' +
      '<div class="wb-table-wrap"><table class="wb-table"><thead><tr><th>标题</th><th>渠道</th><th>状态</th><th>截止日</th><th>标签</th></tr></thead><tbody>' +
      (topics.map((t) => `<tr><td>${linkButton(t.ref, t.title)}</td><td>${escapeHtml(field(t, "channel"))}</td>` +
        `<td>${escapeHtml(STATUS_LABEL[t.status] ?? t.status)}</td><td>${escapeHtml(field(t, "due"))}</td><td>${escapeHtml(t.tags.join("、"))}</td></tr>`).join("") ||
        `<tr><td colspan="5" class="wb-empty-cell">${emptyState("lightbulb", "无匹配记录", "调整筛选或搜索条件后重试")}</td></tr>`) +
      "</tbody></table></div></section>" + rulesCard();
  }

  private renderDoc(name: string, docs: KbEntry[], snap: KbSnapshot): string {
    const doc = docs.find((d) => d.title === name) ||
      snap.entries.find((e) => e.title === name || e.path.includes(name));
    if (!doc) return emptyState("file", `未找到叙述文档：${escapeHtml(name)}`, "请在 05_方案文档/ 中创建对应笔记");
    const entries = Object.entries(doc.frontmatter).slice(0, 8);
    return '<section class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">' + escapeHtml(doc.title) + '</span>' +
      '<span class="wb-panel-sub">' + escapeHtml(doc.path) + "</span></div>" +
      '<div class="wb-panel-body"><div class="wb-doc-layout">' +
      '<div class="wb-body-text wb-doc-body">' + (doc.body ? escapeHtml(doc.body).replace(/\n/g, "<br>") : "（正文为空）") + "</div>" +
      '<div class="wb-doc-side"><table class="wb-fm-table">' + entries.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(Array.isArray(v) ? v.join(", ") : v)}</td></tr>`).join("") + "</table>" +
      '<div class="wb-doc-actions"><button type="button" class="wb-btn primary" data-ask-ref="' + escapeHtml(doc.ref) + '">就这篇文档向 AI 提问</button></div></div>' +
      "</div></div></section>";
  }
}
