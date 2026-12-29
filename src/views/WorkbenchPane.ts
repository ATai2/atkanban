import type { KbEntry, KbSnapshot } from "../types";
import { escapeHtml } from "./SessionSidebar";

export interface WorkbenchPaneCallbacks {
  getSnapshot(): KbSnapshot;
  updateField(ref: string, field: string, value: string): void;
  openRef(ref: string): void;
  askAI(ref: string): void;
}

const VIEW_META: Record<string, [string, string]> = {
  overview: ["总览与预警", "本地 Markdown 为唯一物理存储，Bases 负责结构化组织与编辑入口"],
  tasks: ["任务收口", "01_任务/ 记录卡 · 数据库-任务.base"],
  projects: ["项目跟进", "00_项目/ 项目笔记 · 里程碑、风险与决策记录"],
  knowledge: ["资料归集", "02_知识条目/ 记录卡 · 叙述文档与规则卡"],
  review: ["成果复盘", "00_复盘/ 周复盘检查清单"],
  board: ["任务看板", "按 status 分组 · 数据库-任务.base"],
  topics: ["选题库", "03_选题/ 记录卡 · 数据库-选题.base"],
  "doc-design": ["方案-数据存储设计", "04_方案文档/ 叙述文档"],
  "doc-decision": ["决策-采用原生Bases", "04_方案文档/ 叙述文档"],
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

function isLate(entry: KbEntry): boolean {
  const due = field(entry, "due");
  return Boolean(due && entry.status !== "done" && due < new Date().toISOString().slice(0, 10));
}

function bar(value: number, max: number): string {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return `<span class="wb-bar-track"><span class="wb-bar-fill" style="width:${pct}%"></span></span>`;
}

function rulesCard(): string {
  return '<div class="wb-rules"><b>资料与命名规则</b><ul class="wb-rule-list">' +
    "<li>记录卡命名：YYYYMMDD-NNN-简短标题.md，创建后冻结路径</li>" +
    "<li>叙述文档命名：类型-主题.md，可自由改名并由双链维护</li>" +
    "<li>结构化字段只写 frontmatter，不写行内字段</li>" +
    "<li>状态、优先级、渠道与领域取固定枚举，不自由填写</li>" +
    "<li>blocked 状态必须填写 blocked_by 与 block_reason</li>" +
    "<li>AI 默认只读，草稿须二次确认后才写入 00_Inbox/</li>" +
    "</ul></div>";
}

export class WorkbenchPane {
  private view = "overview";
  private search = "";
  private statusFilter = "all";

  constructor(
    private readonly el: HTMLElement,
    private readonly cb: WorkbenchPaneCallbacks,
  ) {
    this.el.innerHTML = [
      '<div class="wb-wb-header"><div><div class="wb-header-title" data-role="title">总览与预警</div><div class="wb-header-sub" data-role="sub"></div></div>',
      '<div class="wb-header-actions"><input data-role="search" placeholder="搜索标题、id、标签">',
      '<button class="wb-btn" data-act="theme">墨绿主题</button>',
      '<button class="wb-btn" data-act="ask">问 AI</button></div></div>',
      '<div class="wb-content" data-role="content"></div>',
    ].join("");

    this.el.querySelector<HTMLInputElement>('[data-role="search"]')?.addEventListener("input", (ev) => {
      this.search = (ev.target as HTMLInputElement).value.trim().toLowerCase();
      this.render();
    });

    this.el.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement;
      const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "theme") {
        this.el.closest(".wb-view")?.classList.toggle("wb-forest");
        return;
      }
      if (act === "ask") {
        this.cb.askAI("");
        return;
      }
      if (act === "filter") {
        this.statusFilter = target.closest<HTMLElement>("[data-act]")?.dataset.value ?? "all";
        this.render();
        return;
      }
      if (act === "review") {
        this.renderReviewSummary();
        return;
      }
      const ref = target.closest<HTMLElement>("[data-ref]")?.dataset.ref;
      if (ref) return this.cb.openRef(ref);
      const askRef = target.closest<HTMLElement>("[data-ask-ref]")?.dataset.askRef;
      if (askRef) return this.cb.askAI(askRef);
    });

    this.el.addEventListener("change", (ev) => {
      const sel = ev.target as HTMLSelectElement;
      const id = sel.dataset.statusId;
      if (id) this.cb.updateField(id, "status", sel.value);
    });
  }

  setView(view: string): void {
    this.view = VIEW_META[view] ? view : "overview";
    this.statusFilter = "all";
    const [title, sub] = VIEW_META[this.view];
    this.el.querySelector<HTMLElement>('[data-role="title"]')!.textContent = title;
    this.el.querySelector<HTMLElement>('[data-role="sub"]')!.textContent = sub;
    this.render();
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
    const late = tasks.filter(isLate);
    box.insertAdjacentHTML("afterbegin",
      '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">周复盘摘要（预览，未写入文件）</span><span class="wb-panel-sub">00_复盘/YYYY-Www.md</span></div>' +
      '<div class="wb-panel-body"><p>本周完成 ' + done.length + ' 项，阻塞 ' + blocked.length + ' 项，逾期 ' + late.length + ' 项。</p>' +
      "<ul><li>重点成果：" + (done.map((d) => escapeHtml(d.title)).join("、") || "暂无") + "</li>" +
      "<li>待解阻塞：" + (blocked.map((d) => escapeHtml(d.title)).join("、") || "暂无") + "</li>" +
      "<li>下周优先：先解除阻塞与逾期项，再推进进行中任务收尾。</li></ul></div></div>");
  }

  render(): void {
    const box = this.el.querySelector<HTMLElement>('[data-role="content"]')!;
    const snap = this.cb.getSnapshot();
    const tasks = snap.entries.filter((e) => e.type === "task" && this.matches(e));
    const projects = snap.entries.filter((e) => e.type === "project" && this.matches(e));
    const knowledge = snap.entries.filter((e) => e.type === "knowledge" && this.matches(e));
    const topics = snap.entries.filter((e) => e.type === "topic" && this.matches(e));
    const docs = snap.entries.filter((e) => e.type === "doc" && this.matches(e));

    if (this.view === "overview") box.innerHTML = this.renderOverview(tasks, projects, topics, snap);
    else if (this.view === "tasks") box.innerHTML = this.renderTasks(tasks);
    else if (this.view === "projects") box.innerHTML = this.renderProjects(projects, snap);
    else if (this.view === "knowledge") box.innerHTML = this.renderKnowledge(knowledge, docs);
    else if (this.view === "review") box.innerHTML = this.renderReview(tasks);
    else if (this.view === "board") box.innerHTML = this.renderBoard(tasks);
    else if (this.view === "topics") box.innerHTML = this.renderTopics(topics);
    else if (this.view === "doc-design" || this.view === "doc-decision") {
      box.innerHTML = this.renderDoc(this.view === "doc-design" ? "方案-数据存储设计" : "决策-采用原生Bases", docs, snap);
    }
  }

  private renderOverview(tasks: KbEntry[], projects: KbEntry[], topics: KbEntry[], snap: KbSnapshot): string {
    const doing = tasks.filter((t) => t.status === "doing").length;
    const blocked = tasks.filter((t) => t.status === "blocked");
    const late = tasks.filter(isLate);
    const wip = Math.max(1, this.cb.getSnapshot().entries.length ? 3 : 3);
    const issues = blocked.concat(late.filter((t) => t.status !== "blocked"));
    const warn = doing > wip ? `<div class="wb-warn">WIP 告警：进行中 ${doing} 条，高于阈值 ${wip} 条，建议先收尾再开工。</div>` : "";
    const parseWarn = snap.parseErrors.length ? `<div class="wb-warn">有 ${snap.parseErrors.length} 个文件未能解析，未纳入依据：${snap.parseErrors.map((p) => escapeHtml(p.path)).join("、")}</div>` : "";
    return warn + parseWarn +
      '<div class="wb-cards">' +
      `<div class="wb-card"><div class="wb-card-label">进行中</div><div class="wb-card-value">${doing}</div><div class="wb-card-hint">WIP 阈值 ${wip} 条</div></div>` +
      `<div class="wb-card"><div class="wb-card-label">阻塞</div><div class="wb-card-value" style="color:var(--text-error)">${blocked.length}</div><div class="wb-card-hint">须填写上游与原因</div></div>` +
      `<div class="wb-card"><div class="wb-card-label">逾期</div><div class="wb-card-value" style="color:var(--text-warning)">${late.length}</div><div class="wb-card-hint">按 due 与状态派生</div></div>` +
      `<div class="wb-card"><div class="wb-card-label">待发选题</div><div class="wb-card-value">${topics.filter((t) => t.status !== "published").length}</div><div class="wb-card-hint">03_选题/ 记录卡</div></div>` +
      "</div>" +
      '<div class="wb-split-2">' +
      '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">任务状态分布</span><span class="wb-panel-sub">按 status 实时聚合</span></div><div class="wb-panel-body">' +
      ["todo", "doing", "blocked", "done"].map((s) => {
        const n = tasks.filter((t) => t.status === s).length;
        return `<div style="margin-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:11.5px"><span>${STATUS_LABEL[s]}</span><span>${n}</span></div>${bar(n, Math.max(1, tasks.length))}</div>`;
      }).join("") + "</div></div>" +
      '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">项目进度对比</span><span class="wb-panel-sub">项目笔记填报值</span></div><div class="wb-panel-body">' +
      (projects.map((p) => {
        const prog = Number(field(p, "progress")) || 0;
        return `<div style="margin-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:11.5px"><span class="wb-link" data-ref="${escapeHtml(p.ref)}">${escapeHtml(p.title)}</span><span>${prog}%</span></div>${bar(prog, 100)}</div>`;
      }).join("") || '<div class="wb-empty">暂无项目记录卡</div>') + "</div></div></div>" +
      '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">阻塞与逾期置顶</span><span class="wb-panel-sub">不做隐藏筛选</span></div><div class="wb-panel-body">' +
      (issues.map((t) => `<div style="padding:6px 0;border-bottom:1px solid var(--background-modifier-border)"><span class="wb-link" data-ref="${escapeHtml(t.ref)}">${escapeHtml(t.title)}</span> <span class="wb-badge ${escapeHtml(t.status)}">${STATUS_LABEL[t.status] ?? escapeHtml(t.status)}</span> <span class="wb-mono">${escapeHtml(t.path)}</span>` +
        (field(t, "block_reason") ? `<div class="wb-mono">原因：${escapeHtml(field(t, "block_reason"))}</div>` : "") + "</div>").join("") || '<div class="wb-empty">当前无阻塞或逾期项</div>') +
      "</div></div>" + rulesCard();
  }

  private renderTasks(tasks: KbEntry[]): string {
    const filters = ["all", "todo", "doing", "blocked", "done"];
    const list = this.statusFilter === "all" ? tasks : tasks.filter((t) => t.status === this.statusFilter);
    return '<div style="display:flex;gap:6px;margin-bottom:12px">' +
      filters.map((f) => `<button class="wb-btn${this.statusFilter === f ? " primary" : ""}" data-act="filter" data-value="${f}">${f === "all" ? "全部" : STATUS_LABEL[f]}</button>`).join("") +
      "</div>" +
      '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">任务记录卡</span><span class="wb-panel-sub">表格单元格改状态将写回 frontmatter</span></div>' +
      '<div style="overflow-x:auto"><table class="wb-table"><thead><tr><th>标题</th><th>id</th><th>状态</th><th>项目</th><th>优先级</th><th>截止日</th><th>阻塞链</th></tr></thead><tbody>' +
      (list.map((t) => `<tr><td class="wb-link" data-ref="${escapeHtml(t.ref)}">${escapeHtml(t.title)}</td>` +
        `<td class="wb-mono">${escapeHtml(t.id)}</td>` +
        `<td><select data-status-id="${escapeHtml(t.id)}">${["todo", "doing", "blocked", "done"].map((s) => `<option value="${s}"${t.status === s ? " selected" : ""}>${STATUS_LABEL[s]}</option>`).join("")}</select></td>` +
        `<td>${escapeHtml(field(t, "project"))}</td><td>${escapeHtml(field(t, "priority"))}</td>` +
        `<td>${escapeHtml(field(t, "due"))}${isLate(t) ? ' <span class="wb-badge blocked">逾期</span>' : ""}</td>` +
        `<td>${field(t, "blocked_by") ? `<span class="wb-link" data-ref="${escapeHtml(field(t, "blocked_by"))}">${escapeHtml(field(t, "blocked_by"))}</span>` : "—"}</td></tr>`).join("") ||
        '<tr><td colspan="7" class="wb-empty">无匹配记录</td></tr>') +
      "</tbody></table></div></div>" + rulesCard();
  }

  private renderProjects(projects: KbEntry[], snap: KbSnapshot): string {
    return '<div class="wb-split-3">' + (projects.map((p) => {
      const key = field(p, "key") || p.title;
      const related = snap.entries.filter((e) => e.type === "task" && field(e, "project") === key);
      return `<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">${escapeHtml(p.title)}</span><span class="wb-panel-sub">${escapeHtml(field(p, "status"))}</span></div>` +
        `<div class="wb-panel-body"><div style="font-size:11px;color:var(--text-muted)">进度 ${escapeHtml(field(p, "progress") || "0")}% · 目标 ${escapeHtml(field(p, "due"))}</div>` +
        `<div style="margin:8px 0">${bar(Number(field(p, "progress")) || 0, 100)}</div>` +
        `<div><b>里程碑</b><br>${escapeHtml(field(p, "milestone"))}</div>` +
        `<div style="margin-top:6px"><b>风险</b><br>${escapeHtml(field(p, "risk"))}</div>` +
        `<div style="margin-top:6px"><b>决策记录</b><br>${escapeHtml(field(p, "decision"))}</div>` +
        `<div style="margin-top:6px"><b>关联任务（${related.length}）</b><br>` +
        (related.map((t) => `<div style="margin:3px 0"><span class="wb-link" data-ref="${escapeHtml(t.ref)}">${escapeHtml(t.title)}</span> <span class="wb-badge ${escapeHtml(t.status)}">${STATUS_LABEL[t.status] ?? escapeHtml(t.status)}</span></div>`).join("") || "无") +
        "</div></div></div>";
    }).join("") || '<div class="wb-empty">暂无项目记录卡</div>') + "</div>";
  }

  private renderKnowledge(knowledge: KbEntry[], docs: KbEntry[]): string {
    const groups = new Map<string, number>();
    knowledge.forEach((k) => {
      const d = field(k, "domain") || "未分类";
      groups.set(d, (groups.get(d) ?? 0) + 1);
    });
    const max = Math.max(1, ...groups.values());
    return '<div class="wb-split-2"><div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">领域分布</span><span class="wb-panel-sub">02_知识条目/ 记录卡</span></div><div class="wb-panel-body">' +
      [...groups.entries()].map(([d, n]) => `<div style="margin-bottom:8px"><div style="display:flex;justify-content:space-between;font-size:11.5px"><span>${escapeHtml(d)}</span><span>${n}</span></div>${bar(n, max)}</div>`).join("") +
      "</div></div>" +
      '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">叙述文档状态</span><span class="wb-panel-sub">最新版 / 已归档 / 更新中 / 可复用</span></div><div class="wb-panel-body">' +
      (docs.map((d) => `<div style="padding:4px 0"><span class="wb-badge">${escapeHtml(d.status)}</span> <span class="wb-link" data-ref="${escapeHtml(d.ref)}">${escapeHtml(d.title)}</span> <span class="wb-mono">${escapeHtml(d.updated)}</span></div>`).join("") || "暂无叙述文档") +
      "</div></div></div>" +
      '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">知识条目</span><span class="wb-panel-sub">记录卡正文不参与数据库视图筛选</span></div>' +
      '<table class="wb-table"><thead><tr><th>标题</th><th>领域</th><th>状态</th><th>标签</th><th>路径</th></tr></thead><tbody>' +
      (knowledge.map((k) => `<tr><td class="wb-link" data-ref="${escapeHtml(k.ref)}">${escapeHtml(k.title)}</td><td>${escapeHtml(field(k, "domain"))}</td><td>${escapeHtml(k.status)}</td><td>${escapeHtml(k.tags.join("、"))}</td><td class="wb-mono">${escapeHtml(k.path)}</td></tr>`).join("") ||
        '<tr><td colspan="5" class="wb-empty">无匹配记录</td></tr>') + "</tbody></table></div>" + rulesCard();
  }

  private renderReview(tasks: KbEntry[]): string {
    const done = tasks.filter((t) => t.status === "done").length;
    const blocked = tasks.filter((t) => t.status === "blocked").length;
    const late = tasks.filter(isLate).length;
    const check = [
      "本周目标是否完成，未完成项的阻塞原因是什么",
      "有哪些可沉淀为知识条目的结论与决策",
      "本周出现的问题与下周改进动作",
      "下周优先安排，以及需要收敛的 WIP 数量",
    ];
    return '<div class="wb-cards">' +
      `<div class="wb-card"><div class="wb-card-label">累计完成</div><div class="wb-card-value">${done}</div></div>` +
      `<div class="wb-card"><div class="wb-card-label">阻塞未解</div><div class="wb-card-value" style="color:var(--text-error)">${blocked}</div></div>` +
      `<div class="wb-card"><div class="wb-card-label">逾期项</div><div class="wb-card-value" style="color:var(--text-warning)">${late}</div></div>` +
      `<div class="wb-card"><div class="wb-card-label">记录总量</div><div class="wb-card-value">${this.cb.getSnapshot().entries.length}</div></div></div>` +
      '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">工作复盘检查清单</span><button class="wb-btn" data-act="review">开始复盘</button></div><div class="wb-panel-body">' +
      check.map((c, i) => `<div style="padding:5px 0">${i + 1}. ${escapeHtml(c)}</div>`).join("") + "</div></div>" + rulesCard();
  }

  private renderBoard(tasks: KbEntry[]): string {
    return '<div class="wb-split-2" style="grid-template-columns:repeat(4,minmax(0,1fr))">' +
      ["todo", "doing", "blocked", "done"].map((s) => {
        const list = tasks.filter((t) => t.status === s);
        return `<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">${STATUS_LABEL[s]}</span><span class="wb-panel-sub">${list.length}</span></div><div class="wb-panel-body">` +
          (list.map((t) => `<div style="padding:6px 0;border-bottom:1px solid var(--background-modifier-border)"><div class="wb-link" data-ref="${escapeHtml(t.ref)}">${escapeHtml(t.title)}</div><div class="wb-mono">${escapeHtml(field(t, "project"))} · ${escapeHtml(field(t, "priority"))}</div></div>`).join("") || '<div class="wb-empty">无</div>') +
          "</div></div>";
      }).join("") + "</div>";
  }

  private renderTopics(topics: KbEntry[]): string {
    return '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">选题记录</span><span class="wb-panel-sub">03_选题/ · 数据库-选题.base</span></div>' +
      '<table class="wb-table"><thead><tr><th>标题</th><th>渠道</th><th>状态</th><th>截止日</th><th>标签</th></tr></thead><tbody>' +
      (topics.map((t) => `<tr><td class="wb-link" data-ref="${escapeHtml(t.ref)}">${escapeHtml(t.title)}</td><td>${escapeHtml(field(t, "channel"))}</td><td>${escapeHtml(t.status)}</td><td>${escapeHtml(field(t, "due"))}</td><td>${escapeHtml(t.tags.join("、"))}</td></tr>`).join("") ||
        '<tr><td colspan="5" class="wb-empty">无匹配记录</td></tr>') + "</tbody></table></div>" + rulesCard();
  }

  private renderDoc(name: string, docs: KbEntry[], snap: KbSnapshot): string {
    const doc = docs.find((d) => d.title === name) ||
      snap.entries.find((e) => e.title === name || e.path.includes(name));
    if (!doc) return '<div class="wb-empty">未找到叙述文档：' + escapeHtml(name) + "。请在 04_方案文档/ 中创建对应笔记。</div>";
    const entries = Object.entries(doc.frontmatter).slice(0, 8);
    return '<div class="wb-panel"><div class="wb-panel-head"><span class="wb-panel-title">' + escapeHtml(doc.title) + '</span><span class="wb-panel-sub">' + escapeHtml(doc.path) + "</span></div>" +
      '<div class="wb-panel-body"><div style="display:grid;grid-template-columns:minmax(0,1fr) 240px;gap:18px">' +
      '<div class="wb-body-text">' + (doc.body ? escapeHtml(doc.body).replace(/\n/g, "<br>") : "（正文为空）") + "</div>" +
      '<div><table class="wb-fm-table">' + entries.map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(Array.isArray(v) ? v.join(", ") : v)}</td></tr>`).join("") + "</table>" +
      '<div style="margin-top:12px"><button class="wb-btn primary" data-ask-ref="' + escapeHtml(doc.ref) + '">就这篇文档向 AI 提问</button></div></div>' +
      "</div></div></div>";
  }
}
