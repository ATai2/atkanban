import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildSnapshot } from "../src/kb/scope";
import { SessionSidebar } from "../src/views/SessionSidebar";
import { ChatPane } from "../src/views/ChatPane";
import { DEFAULT_VIEW, WorkbenchPane } from "../src/views/WorkbenchPane";
import { colorAt, depGraph, donutChart, hBarChart, stackedBar } from "../src/views/charts";
import type { ChatSession, EntryType, KbEntry, KbSnapshot } from "../src/types";

const VAULT = join(process.cwd(), "data", "test-vault");
const ROOT = process.cwd();

function listMarkdown(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listMarkdown(full));
    else if (name.endsWith(".md")) out.push(full.slice(VAULT.length + 1));
  }
  return out;
}

function makeEl(tag = "div"): any {
  const el: any = {
    tagName: tag.toUpperCase(),
    innerHTML: "",
    textContent: "",
    value: "",
    disabled: false,
    placeholder: "",
    style: {},
    dataset: {},
    attrs: {},
    scrollTop: 0,
    scrollHeight: 0,
    _listeners: {} as Record<string, Array<(ev: any) => void>>,
    classList: {
      _s: new Set<string>(),
      add(c: string) { this._s.add(c); },
      remove(c: string) { this._s.delete(c); },
      toggle(c: string, f?: boolean) {
        if (f === undefined) { if (this._s.has(c)) { this._s.delete(c); return false; } this._s.add(c); return true; }
        if (f) this._s.add(c); else this._s.delete(c);
        return !!f;
      },
      contains(c: string) { return this._s.has(c); },
    },
    addEventListener(type: string, fn: (ev: any) => void) {
      (el._listeners[type] ||= []).push(fn);
    },
    dispatch(type: string, extra: Record<string, unknown> = {}) {
      const ev = { target: el, preventDefault() {}, ...extra };
      for (const fn of el._listeners[type] ?? []) fn(ev);
    },
    setAttribute(k: string, v: string) { el.attrs[k] = v; },
    getAttribute(k: string) { return el.attrs[k] ?? ""; },
    removeAttribute(k: string) { delete el.attrs[k]; },
    querySelector(sel: string) {
      if (!el._children[sel]) el._children[sel] = makeEl();
      return el._children[sel];
    },
    querySelectorAll() { return []; },
    closest() { return null; },
    contains() { return false; },
    matches() { return false; },
    insertAdjacentHTML(_pos: string, html: string) { el.innerHTML = html + el.innerHTML; },
    focus() {},
    empty() { el.innerHTML = ""; },
    _children: {},
  };
  return el;
}

const files = listMarkdown(VAULT);
const contents = new Map(files.map((p) => [p, readFileSync(join(VAULT, p), "utf-8")]));
const snapshot = buildSnapshot(files, { read: (path) => contents.get(path) ?? null });
const cli = { available: true, path: "/fake/pi", version: "0.60.0", reason: "" };

function makeSession(): ChatSession {
  return { id: "sess-1", title: "阻塞排查", time: "今天 21:30", cliSessionId: "", messages: [] };
}

function localIso(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function makeEntry(input: {
  id: string;
  title: string;
  type: EntryType;
  status?: string;
  path?: string;
  frontmatter?: Record<string, unknown>;
  created?: string;
  tags?: string[];
  body?: string;
}): KbEntry {
  return {
    ref: input.id,
    id: input.id,
    title: input.title,
    type: input.type,
    status: input.status ?? "",
    tags: input.tags ?? [],
    created: input.created ?? localIso(-1),
    updated: input.created ?? localIso(-1),
    schemaVersion: "1.0",
    path: input.path ?? `${input.type}s/${input.id}.md`,
    frontmatter: input.frontmatter ?? {},
    body: input.body ?? "",
    links: [],
  };
}

function syntheticSnapshot(): KbSnapshot {
  const entries: KbEntry[] = [
    makeEntry({
      id: "task-20261230-001", title: "进行中即将到期", type: "task", status: "doing",
      path: "02_任务/001.md", frontmatter: { priority: "P0", due: localIso(3), blocked_by: "", block_reason: "" },
    }),
    makeEntry({
      id: "task-20261230-002", title: "阻塞任务", type: "task", status: "blocked",
      path: "02_任务/002.md",
      frontmatter: { priority: "P1", due: localIso(-2), blocked_by: "task-20261230-001", block_reason: "等待上游" },
    }),
    makeEntry({
      id: "task-20261230-003", title: "进行中较晚", type: "task", status: "doing",
      path: "02_任务/003.md", frontmatter: { priority: "P2", due: localIso(10), blocked_by: "", block_reason: "" },
    }),
    makeEntry({
      id: "task-20261230-004", title: "已完成任务", type: "task", status: "done",
      path: "02_任务/004.md",
      frontmatter: { priority: "P1", due: localIso(-5), completed: localIso(0), blocked_by: "", block_reason: "" },
    }),
    makeEntry({
      id: "prj-20261230-001", title: "示例项目", type: "project", status: "进行中",
      path: "01_项目/project.md", frontmatter: { key: "demo", progress: 50, due: localIso(30) },
    }),
    makeEntry({
      id: "topic-20261230-001", title: "待发选题", type: "topic", status: "idea",
      path: "04_选题/topic.md", frontmatter: { channel: "公众号", due: localIso(20) },
    }),
  ];
  const byRef: Record<string, KbEntry> = {};
  const byPath: Record<string, KbEntry> = {};
  for (const entry of entries) {
    byRef[entry.ref] = entry;
    byPath[entry.path] = entry;
  }
  return {
    scope: [],
    entries,
    byRef,
    byPath,
    parseErrors: [{ path: "02_任务/broken.md", reason: "YAML frontmatter 解析失败" }],
    builtAt: Date.now(),
  };
}

test("ui: session sidebar renders groups and active marker", () => {
  const el = makeEl();
  const sessions: ChatSession[] = [
    makeSession(),
    { id: "sess-2", title: "历史会话", time: "昨天 18:10", cliSessionId: "cli-1", messages: [] },
  ];
  const sb = new SessionSidebar(el, {
    getSessions: () => sessions,
    getActiveId: () => "sess-1",
    select() {}, create() {}, rename() {}, remove() {}, clearCurrent() {}, clearAll() {},
  });
  sb.render();
  const list = el.querySelector('[data-role="list"]').innerHTML;
  assert.ok(list.includes("今天"));
  assert.ok(list.includes("昨天"));
  assert.ok(list.includes("阻塞排查"));
  assert.ok(list.includes("CLI 会话"));
  assert.ok(list.includes('aria-current="true"'));
  assert.ok(list.includes('aria-label="重命名会话：阻塞排查"'));
  assert.ok(list.includes('aria-label="删除会话：阻塞排查"'));
});

test("ui: session sidebar uses plugin modal instead of native dialogs", () => {
  const el = makeEl();
  const sb = new SessionSidebar(el, {
    getSessions: () => [makeSession()],
    getActiveId: () => "sess-1",
    select() {}, create() {}, rename() {}, remove() {}, clearCurrent() {}, clearAll() {},
  });
  sb.render();
  assert.ok(el.innerHTML.includes('role="dialog"'));
  assert.ok(el.innerHTML.includes('aria-modal="true"'));
  assert.ok(el.innerHTML.includes('data-act="sb-modal-confirm"'));
  assert.ok(el.innerHTML.includes('data-act="sb-modal-cancel"'));
  assert.ok(el.innerHTML.includes('aria-labelledby="wb-sb-modal-title"'));
  const src = readFileSync(join(ROOT, "src/views/SessionSidebar.ts"), "utf-8");
  assert.ok(!src.includes("window.prompt"));
  assert.ok(!src.includes("window.confirm"));
});

test("ui: chat pane renders welcome cards and controls", () => {
  const el = makeEl();
  const session = makeSession();
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => snapshot,
    getCliDetection: () => cli,
    settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
    runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
    answerWithModel: async () => ({ answer: { title: "", level: "no_hit", flag: "无命中", paragraphs: [], bullets: [], warnings: [], sources: [], intent: "qa" }, usedModel: false }),
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() {},
    openRef() {},
  });
  pane.render();
  assert.ok(el.querySelector('[data-role="messages"]').innerHTML.includes("今天想做什么"));
  assert.ok(el.querySelector('[data-role="messages"]').innerHTML.includes("发起 CLI 任务"));
  assert.ok(el.querySelector('[data-role="cli"]').textContent.includes("0.60.0"));
});

test("ui: every workbench view renders from real vault snapshot", () => {
  const el = makeEl();
  let wipLimit = 3;
  const pane = new WorkbenchPane(el, {
    getSnapshot: () => snapshot,
    getWipLimit: () => wipLimit,
    updateField() {},
    openRef() {},
    askAI() {},
    quickCapture: async () => "00_Inbox/20261230-001-快速捕获.md",
  });
  const views = ["overview", "tasks", "projects", "knowledge", "review", "board", "topics", "doc-design", "doc-decision"];
  for (const v of views) {
    pane.setView(v);
    const html = el.querySelector('[data-role="content"]').innerHTML;
    assert.ok(html.length > 100, `${v} rendered too little`);
  }
  pane.setView("overview");
  const html = el.querySelector('[data-role="content"]').innerHTML;
  assert.ok(html.includes("需要处理"));
  assert.ok(!html.includes("阻塞与逾期置顶"));
  assert.ok(html.includes("未能解析"));
  // WBS 6.1: donut, column chart, horizontal bars, WIP summary, dependency graph.
  assert.ok(html.includes("wb-donut-wrap"));
  assert.ok(html.includes("wb-column-chart"));
  assert.ok(html.includes("wb-hbar-row"));
  assert.ok(html.includes("wb-dep-graph"));
  assert.ok(html.includes("wb-dep-node"));
  assert.ok(html.includes("根因"));
  assert.ok(html.includes("进行中 · 001 · 根因"));
  assert.ok(!html.includes("阻塞 · 003 · 根因"));
  assert.ok(html.includes("WIP 容量与优先级结构"));
  // WBS 2.5: quick capture entry and dialog.
  assert.ok(el.innerHTML.includes("快速捕获"));
  assert.ok(el.innerHTML.includes("capture-confirm"));
  // FR-09: WIP threshold follows plugin settings instead of a fixed constant.
  wipLimit = 1;
  pane.setView("overview");
  assert.ok(el.querySelector('[data-role="content"]').innerHTML.includes("WIP 告警"));
  wipLimit = 3;
  pane.setView("overview");
  assert.ok(!el.querySelector('[data-role="content"]').innerHTML.includes("WIP 告警"));
  pane.setView("board");
  const boardHtml = el.querySelector('[data-role="content"]').innerHTML;
  assert.ok(boardHtml.includes("wb-pbar"));
  assert.ok(boardHtml.includes("阻塞"));
  pane.setView("projects");
  const projectsHtml = el.querySelector('[data-role="content"]').innerHTML;
  assert.ok(projectsHtml.includes("项目任务状态构成"));
  assert.ok(projectsHtml.includes("wb-ring"));
  pane.setView("knowledge");
  assert.ok(el.querySelector('[data-role="content"]').innerHTML.includes("wb-donut-wrap"));
  pane.setView("review");
  assert.ok(el.querySelector('[data-role="content"]').innerHTML.includes("项目完成贡献"));
  pane.setView("topics");
  assert.ok(el.querySelector('[data-role="content"]').innerHTML.includes("发布渠道分布"));
});

test("ui: overview orders actions first and keeps KPI semantics accessible", () => {
  const el = makeEl();
  const snap = syntheticSnapshot();
  const pane = new WorkbenchPane(el, {
    getSnapshot: () => snap,
    getWipLimit: () => 3,
    updateField() {},
    openRef() {},
    askAI() {},
    quickCapture: async () => "00_Inbox/test.md",
  });
  assert.equal(DEFAULT_VIEW, "ai");
  pane.setView("overview");
  const html = el.querySelector('[data-role="content"]').innerHTML;

  const issuesAt = html.indexOf('class="wb-panel wb-issues"');
  const kpisAt = html.indexOf('class="wb-kpis"');
  const parseAt = html.indexOf('class="wb-parse-warn"');
  const rulesAt = html.indexOf('class="wb-rules"');
  assert.ok(issuesAt >= 0 && kpisAt > issuesAt, "issues panel must come before KPI row");
  assert.ok(parseAt > kpisAt, "parse warning must come after KPI row");
  assert.ok(rulesAt > parseAt, "rules must stay at the bottom");

  assert.ok(html.includes("需要处理"));
  assert.ok(html.includes("阻塞 1 · 逾期 1"));
  assert.ok(html.includes("阻塞任务"));
  assert.ok(html.includes("逾期 2 天"));
  assert.ok(html.includes("原因：等待上游"));
  assert.ok(html.includes("上游："));
  assert.ok(html.includes('data-ref="task-20261230-001"'));

  assert.ok(html.includes(`<div class="wb-kpi-label">7 天内到期</div>`));
  assert.ok(!html.includes("本周到期"));
  assert.ok(!html.includes("wb-ring"));
  assert.ok(html.includes("wb-progress"));
  assert.ok((html.match(/需处理/g) ?? []).length >= 2);
  assert.ok(html.includes('class="wb-kpi-label">进行中</div>'));
  assert.ok(html.includes('2<span class="wb-kpi-unit">/ 3</span>'));

  assert.ok(html.includes("<details class=\"wb-rules\"><summary>资料与命名规则（6 条）</summary>"));
  assert.ok(!/<details class="wb-rules"[^>]* open/.test(html));
  assert.ok(html.includes("有 1 个文件未能解析，未纳入依据"));

  assert.ok(html.includes('type="button" class="wb-link'));
  assert.ok(!html.includes('<span class="wb-link'));
  assert.ok(!el.innerHTML.includes("墨绿主题"));
  assert.ok(!el.innerHTML.includes("wb-forest"));
  assert.ok(el.innerHTML.includes('aria-label="搜索标题、id 与标签"'));
  assert.ok(el.innerHTML.includes('data-act="search-clear"'));

  const sub = el.querySelector('[data-role="sub"]').textContent;
  assert.ok(sub.includes("2 条进行中"));
  assert.ok(sub.includes("1 条阻塞需先处理"));
});

test("ui: tasks view exposes labelled selects and keyboard-accessible links", () => {
  const el = makeEl();
  const pane = new WorkbenchPane(el, {
    getSnapshot: () => syntheticSnapshot(),
    getWipLimit: () => 3,
    updateField() {},
    openRef() {},
    askAI() {},
    quickCapture: async () => "00_Inbox/test.md",
  });
  pane.setView("tasks");
  const html = el.querySelector('[data-role="content"]').innerHTML;
  assert.ok(html.includes('aria-label="状态：阻塞任务"'));
  assert.ok(html.includes('class="wb-table-wrap"'));
  assert.ok(html.includes("wb-table"));
  assert.ok(html.includes("<button type=\"button\" class=\"wb-link\""));
  assert.ok(html.includes("全部"));
  assert.ok(html.includes("aria-pressed=\"true\""));
});

test("ui: search filters with debounce, shows result bar and can clear", async () => {
  const el = makeEl();
  const pane = new WorkbenchPane(el, {
    getSnapshot: () => snapshot,
    getWipLimit: () => 3,
    updateField() {},
    openRef() {},
    askAI() {},
    quickCapture: async () => "00_Inbox/test.md",
  });
  pane.setView("overview");
  const input = el.querySelector('[data-role="search"]');
  input.value = "原型";
  input.dispatch("input");
  await new Promise((resolve) => setTimeout(resolve, 150));
  let html = el.querySelector('[data-role="content"]').innerHTML;
  assert.ok(html.includes("筛选："));
  assert.ok(html.includes("<strong>原型</strong>"));
  assert.match(html, /共 \d+ 条结果/);
  assert.ok(html.includes("清除"));

  (pane as unknown as { clearSearch(): void }).clearSearch();
  html = el.querySelector('[data-role="content"]').innerHTML;
  assert.ok(!html.includes("筛选："));
  assert.equal(input.value, "");
});

test("ui: capture dialog markup has dialog semantics, alert and busy hooks", () => {
  const el = makeEl();
  new WorkbenchPane(el, {
    getSnapshot: () => snapshot,
    getWipLimit: () => 3,
    updateField() {},
    openRef() {},
    askAI() {},
    quickCapture: async () => "00_Inbox/test.md",
  });
  assert.ok(el.innerHTML.includes('role="dialog"'));
  assert.ok(el.innerHTML.includes('aria-modal="true"'));
  assert.ok(el.innerHTML.includes('aria-labelledby="wb-capture-title"'));
  assert.ok(el.innerHTML.includes('data-role="capture-error" role="alert"'));
  assert.ok(el.innerHTML.includes('aria-label="任务标题"'));
  assert.ok(el.innerHTML.includes('data-act="capture-mask"') || el.innerHTML.includes('data-role="capture-mask"'));
  const src = readFileSync(join(ROOT, "src/views/WorkbenchPane.ts"), "utf-8");
  assert.ok(src.includes("捕获中…"));
  assert.ok(src.includes("aria-busy"));
  assert.ok(src.includes("inert"));
});

test("ui: charts separate status and category colors with accessible markup", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4].map(colorAt),
    ["--wb-cat-1", "--wb-cat-2", "--wb-cat-3", "--wb-cat-4", "--wb-cat-5"],
  );
  const donut = donutChart([
    { label: "进行中", value: 1, color: "--wb-status-doing" },
    { label: "阻塞", value: 1, color: "--wb-status-blocked" },
  ], "条任务");
  assert.ok(donut.includes("wb-swatch-doing"));
  assert.ok(donut.includes("wb-swatch-blocked"));
  assert.ok(!donut.includes("style="));
  assert.ok(donut.includes("stroke-dasharray"));

  const bars = hBarChart([
    { label: "示例项目", value: 50, display: "50%", color: "--wb-accent", ref: "prj-20261230-001" },
  ]);
  assert.ok(bars.includes("<progress"));
  assert.ok(bars.includes("wb-swatch-accent"));
  assert.ok(bars.includes('data-ref="prj-20261230-001"'));
  assert.ok(!bars.includes("style="));

  const stack = stackedBar([
    { label: "分类", value: 1, color: "--wb-cat-1" },
    { label: "完成", value: 1, color: "--wb-status-done" },
  ]);
  assert.ok(stack.includes("<svg"));
  assert.ok(stack.includes("wb-stack-rect"));
  assert.ok(!stack.includes("style="));

  const graph = depGraph(snapshot.entries.filter((e) => e.type === "task"));
  assert.ok(graph.includes('role="group"'));
  assert.ok(!graph.includes('role="img"'));
  assert.ok(graph.includes('role="button" tabindex="0"'));
  assert.ok(graph.includes("wb-dep-list"));
  assert.ok(graph.includes("<title>"));
  assert.ok(graph.includes('class="wb-link"'));
  assert.ok(!graph.includes("style="));
});

test("ui: workbench shell defaults to ai chat and wires drawer/nav accessibility", () => {
  const src = readFileSync(join(ROOT, "src/views/WorkbenchView.ts"), "utf-8");
  assert.ok(src.includes("private currentView = DEFAULT_VIEW"));
  assert.ok(/async onOpen[\s\S]*?this\.switchView\(DEFAULT_VIEW\)/.test(src));
  assert.ok(src.includes('"aria-current"'));
  assert.ok(src.includes("setIcon"));
  assert.ok(src.includes('<details class="wb-dir-details">'));
  assert.ok(src.includes('setAttribute("role", "dialog")'));
  assert.ok(src.includes('setAttribute("aria-modal", "true")'));
  assert.ok(src.includes("inert"));
});

test("ui: stylesheet tokens, container queries, focus and reduced motion are present", () => {
  const css = readFileSync(join(ROOT, "styles.css"), "utf-8");
  for (const token of [
    "--wb-canvas",
    "--wb-surface",
    "--wb-surface-2",
    "--wb-status-blocked",
    "--wb-status-done",
    "--wb-cat-1",
    "--wb-dur-fast",
    "--wb-dur-base",
    "--wb-ease",
    ":focus-visible",
    "color-mix(",
    "@container (max-width: 900px)",
    "@container (max-width: 640px)",
    "@container (max-width: 380px)",
    "prefers-reduced-motion: reduce",
    "--nav-item-background-active",
    "--background-modifier-cover",
  ]) {
    assert.ok(css.includes(token), `styles.css missing ${token}`);
  }
  for (const forbidden of [".wb-forest", "--wb-c1", "--wb-c7", "#d97706", "#1b4332", "transition: all"]) {
    assert.ok(!css.includes(forbidden), `styles.css should not contain ${forbidden}`);
  }
  for (const match of css.matchAll(/font-size:\s*([0-9.]+)px/g)) {
    assert.ok(Number(match[1]) >= 11.5, `font-size ${match[0]} is below 11.5px`);
  }
});

test("ui: view sources contain no inline styles or native dialogs", () => {
  const dir = join(ROOT, "src/views");
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".ts")) continue;
    const src = readFileSync(join(dir, name), "utf-8");
    assert.ok(!/style=/.test(src), `${name} should not use inline style attributes`);
    assert.ok(!/window\.(prompt|confirm)/.test(src), `${name} should use plugin modals instead of native dialogs`);
  }
});

test("ui: AI chat styles neutralize host button defaults and fix clipped cards", () => {
  const css = readFileSync(join(ROOT, "styles.css"), "utf-8");
  assert.match(
    css,
    /\.wb-view button:not\(\.clickable-icon\)\s*\{[^}]*box-shadow:\s*none;[^}]*height:\s*auto;[^}]*line-height:\s*inherit;[^}]*white-space:\s*normal;/,
  );
  assert.match(css, /\.wb-view button\.wb-sess-select\s*\{[^}]*height:\s*auto;[^}]*min-height:\s*58px;/);
  assert.match(css, /\.wb-sess-title\s*\{[^}]*flex:\s*none;[^}]*overflow:\s*hidden;/);
  assert.match(css, /\.wb-view button\.wb-start-card\s*\{[^}]*min-height:\s*76px;/);
  assert.match(css, /\.wb-view button\.wb-sess-op\s*\{[^}]*width:\s*26px;[^}]*height:\s*26px;/);
  assert.match(css, /\.wb-sess-op \.wb-icon\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/);
  assert.match(css, /\.wb-view button\.wb-send-btn:disabled\s*\{[^}]*opacity:\s*1;/);
  assert.match(css, /\.wb-top-title\s*\{[^}]*font-size:\s*14px;[^}]*text-overflow:\s*ellipsis;/);
  assert.match(css, /\.wb-welcome h1\s*\{[^}]*font-size:\s*22px;/);
  assert.match(css, /\.wb-sources\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(200px,\s*1fr\)\);/);
  for (const token of [
    "--wb-chat-max: 860px;",
    "--wb-radius-chat: 14px;",
    "--wb-focus-ring:",
    "--wb-tint-accent:",
    "--wb-tint-ok:",
    "--wb-tint-warn:",
    "--wb-tint-danger:",
    ".wb-topbar-inner",
    ".wb-composer:focus-within",
  ]) {
    assert.ok(css.includes(token), `styles.css missing ${token}`);
  }
});

test("ui: session sidebar uses SVG action icons and keeps accessible labels", () => {
  const el = makeEl();
  const sb = new SessionSidebar(el, {
    getSessions: () => [makeSession()],
    getActiveId: () => "sess-1",
    select() {}, create() {}, rename() {}, remove() {}, clearCurrent() {}, clearAll() {},
  });
  sb.render();
  const list = el.querySelector('[data-role="list"]').innerHTML;
  assert.ok(list.includes('<svg class="wb-icon"'));
  assert.ok(!list.includes(">✎<"));
  assert.ok(!list.includes(">×<"));
  assert.ok(list.includes('data-rename="sess-1"'));
  assert.ok(list.includes('data-del="sess-1"'));
  assert.ok(list.includes('title="重命名"'));
  assert.ok(list.includes('title="删除"'));
  assert.ok(list.includes('aria-label="重命名会话：阻塞排查"'));
  assert.ok(list.includes('aria-label="删除会话：阻塞排查"'));
});

test("ui: chat pane exposes accessible popovers, live status and button cites", () => {
  const el = makeEl();
  const session = makeSession();
  session.messages = [
    { id: "u1", role: "user", text: "问题", time: "今天 10:00", status: "done" } as unknown as ChatSession["messages"][number],
    {
      id: "a1", role: "agent", mode: "agent", text: "回答", time: "今天 10:00", status: "done",
      tools: [], error: "",
      answer: {
        title: "", level: "ok", flag: "已依据知识库回答", paragraphs: [], bullets: [], warnings: [],
        sources: [{ ref: "task-1", title: "来源标题", path: "02_任务/task-1.md" }], intent: "qa",
      },
    } as unknown as ChatSession["messages"][number],
  ];
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => snapshot,
    getCliDetection: () => cli,
    settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
    runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
    answerWithModel: async () => ({ answer: { title: "", level: "no_hit", flag: "无命中", paragraphs: [], bullets: [], warnings: [], sources: [], intent: "qa" }, usedModel: false }),
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() {},
    openRef() {},
  });
  pane.render();
  const shell = el.innerHTML;
  assert.ok(shell.includes('class="wb-topbar-inner"'));
  assert.ok(shell.includes('aria-haspopup="dialog"'));
  assert.ok(shell.includes('aria-expanded="false"'));
  assert.ok(shell.includes('aria-pressed="false"'));
  assert.ok(shell.includes('role="status" aria-live="polite"'));
  assert.ok(shell.includes('class="wb-char-hint hidden"'));
  assert.equal(el.querySelector('[data-role="cli"]').getAttribute("data-ok"), "true");
  const messages = el.querySelector('[data-role="messages"]').innerHTML;
  assert.ok(messages.includes('<button type="button" class="wb-cite" data-cite="task-1">'));
  assert.ok(messages.includes("依据来源"));
  assert.ok(messages.includes("来源标题"));
  const src = readFileSync(join(ROOT, "src/views/ChatPane.ts"), "utf-8");
  assert.ok(src.includes('role="dialog" aria-label="引用知识库对象"'));
  assert.ok(src.includes("closePopover(true)"));
  assert.ok(src.includes("syncPopoverState"));
  const icons = readFileSync(join(ROOT, "src/views/icons.ts"), "utf-8");
  assert.ok(icons.includes("pencil:") && icons.includes("trash:"));
});

test("ui: cli mode renders real CLI output instead of local rule answer", async () => {
  const el = makeEl();
  const session = makeSession();
  let spawnCalled = false;
  let chunkSeen = "";
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => snapshot,
    getCliDetection: () => cli,
    settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
    runCli: async (opts) => {
      spawnCalled = true;
      opts.onChunk?.("CLI 真实输出");
      chunkSeen = "CLI 真实输出";
      return {
        command: "pi -p --session-id cli-1 现在有哪些阻塞任务？",
        exitCode: 0,
        durationMs: 12,
        output: "CLI 真实输出：来自 pi 子进程的完整回答",
        stderr: "",
        aborted: false,
        error: "",
      };
    },
    answerWithModel: async () => ({
      answer: { title: "", level: "no_hit", flag: "无命中", paragraphs: [], bullets: [], warnings: [], sources: [], intent: "qa" },
      usedModel: false,
    }),
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() {},
    openRef() {},
  });
  pane.render();
  pane.submit("现在有哪些阻塞任务？", { mode: "cli" });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const html = el.querySelector('[data-role="messages"]').innerHTML;
  assert.ok(spawnCalled);
  assert.ok(chunkSeen.includes("CLI 真实输出"));
  assert.ok(html.includes("CLI 真实输出：来自 pi 子进程的完整回答"));
  assert.ok(!html.includes("当前有 1 条阻塞任务"));
  assert.ok(html.includes("CLI 任务已完成"));
  assert.ok(html.includes("退出码 0"));
  assert.ok(session.cliSessionId.startsWith("cli-"));
});

test("ui: agent mode passes conversation history to the real model", async () => {
  const el = makeEl();
  const session = makeSession();
  session.messages = [
    { id: "u1", role: "user", text: "GraphRAG 是什么？", time: "今天 10:00" } as unknown as ChatSession["messages"][number],
    {
      id: "a1", role: "agent", mode: "agent", text: "GraphRAG 使用 schema 驱动检索。", time: "今天 10:00", status: "done",
      tools: [], error: "",
      answer: {
        title: "", level: "ok", flag: "已由真实模型依据知识库回答", paragraphs: ["GraphRAG 使用 schema 驱动检索。"], bullets: [], warnings: [],
        sources: [{ ref: "knowledge-1", title: "GraphRAG 对比", path: "03_知识条目/GraphRAG资料.md" }], intent: "qa",
      },
    } as unknown as ChatSession["messages"][number],
  ];
  let capturedHistory: unknown = null;
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => snapshot,
    getCliDetection: () => cli,
    settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
    runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
    answerWithModel: async (_snap, _q, _ctx, _signal, history) => {
      capturedHistory = history;
      return {
        answer: { title: "", level: "general", flag: "通用回答（未引用知识库）", paragraphs: ["它使用 schema 驱动检索。"], bullets: [], warnings: [], sources: [], intent: "qa" },
        usedModel: true,
      };
    },
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() {},
    openRef() {},
  });
  pane.render();
  pane.submit("它和 LightRAG 有什么区别？");
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.ok(Array.isArray(capturedHistory));
  assert.ok(JSON.stringify(capturedHistory).includes("GraphRAG 是什么？"));
  assert.ok(JSON.stringify(capturedHistory).includes("GraphRAG 使用 schema 驱动检索。"));
  const html = el.querySelector('[data-role="messages"]').innerHTML;
  assert.ok(html.includes("通用回答（未引用知识库）"));
  assert.ok(html.includes("它使用 schema 驱动检索。"));
});

test("ui: legacy sessions default to ask permission and normalize stale tool states", async () => {
  const { normalizeSessions } = await import("../src/views/sessionState");
  const { sessionPermissionMode } = await import("../src/views/ChatPane");
  const legacy = normalizeSessions([
    {
      id: "sess-old",
      title: "旧会话",
      time: "今天 10:00",
      cliSessionId: "",
      messages: [
        {
          id: "a1",
          role: "agent",
          mode: "agent",
          text: "部分输出",
          time: "今天 10:00",
          status: "streaming",
          tools: [
            { id: "t1", name: "kb.update_fields", args: "{}", status: "awaiting_approval", duration: "", detail: "", error: "" },
            { id: "t2", name: "kb.read", args: "{}", status: "running", duration: "", detail: "", error: "" },
          ],
        },
      ],
    },
  ]);
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].toolPermissionMode, "ask");
  assert.equal(legacy[0].messages[0].status, "stopped");
  assert.deepEqual(legacy[0].messages[0].tools?.map((t) => t.status), ["stopped", "stopped"]);
  assert.equal(sessionPermissionMode(undefined), "ask");
  assert.equal(sessionPermissionMode(legacy[0]), "ask");

  const preserved = normalizeSessions([
    {
      id: "sess-auto",
      title: "自动",
      time: "今天 10:00",
      cliSessionId: "",
      toolPermissionMode: "auto-edit",
      agentSessionId: "atkanban-agent-x",
      messages: [
        {
          id: "a2",
          role: "agent",
          mode: "agent",
          text: "完成",
          time: "今天 10:00",
          status: "done",
          tools: [
            { id: "t3", name: "kb.update_fields", args: "{}", status: "success", duration: "0.2s", detail: "已更新", error: "", path: "02_任务/x.md" },
          ],
        },
      ],
    },
  ]);
  assert.equal(preserved[0].toolPermissionMode, "auto-edit");
  assert.equal(preserved[0].agentSessionId, "atkanban-agent-x");
  assert.equal(preserved[0].messages[0].tools?.[0].path, "02_任务/x.md");
});

test("ui: composer permission control cycles and persists session mode", () => {
  const el = makeEl();
  const session = makeSession();
  let saves = 0;
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => snapshot,
    getCliDetection: () => cli,
    settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
    runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
    answerWithModel: async () => ({ answer: { title: "", level: "no_hit", flag: "无命中", paragraphs: [], bullets: [], warnings: [], sources: [], intent: "qa" }, usedModel: false }),
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() { saves += 1; },
    openRef() {},
  });
  pane.render();
  const permissionBtn = el.querySelector('[data-act="permission"]');
  assert.equal(permissionBtn.textContent, "权限：询问");
  assert.ok(permissionBtn.attrs["aria-label"].includes("询问"));
  (pane as unknown as { cyclePermission(): void }).cyclePermission();
  assert.equal(session.toolPermissionMode, "auto-edit");
  assert.equal(permissionBtn.textContent, "权限：自动编辑");
  (pane as unknown as { cyclePermission(): void }).cyclePermission();
  assert.equal(session.toolPermissionMode, "full-access");
  assert.equal(permissionBtn.textContent, "权限：完全允许");
  assert.ok(permissionBtn.classList.contains("full-access"));
  (pane as unknown as { cyclePermission(): void }).cyclePermission();
  assert.equal(session.toolPermissionMode, "read-only");
  assert.equal(permissionBtn.textContent, "权限：只读");
  assert.ok(permissionBtn.classList.contains("read-only"));
  (pane as unknown as { cyclePermission(): void }).cyclePermission();
  assert.equal(session.toolPermissionMode, "ask");
  assert.ok(saves >= 4);
});

test("ui: agent tool loop renders approval card, allows via click and persists audit", async () => {
  const el = makeEl();
  const session = makeSession();
  const opened: string[] = [];
  let approvalRequested = 0;
  let approvalDecision = "";
  let observedToolStart = false;
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => syntheticSnapshot(),
    getCliDetection: () => cli,
    settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
    runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
    answerWithModel: async () => ({ answer: { title: "", level: "no_hit", flag: "无命中", paragraphs: [], bullets: [], warnings: [], sources: [], intent: "qa" }, usedModel: false }),
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() {},
    openRef(ref) { opened.push(ref); },
    approvalTimeoutMs: 5000,
    async runAgentTools(request) {
      request.onToolStart?.({
        id: "call-1",
        name: "kb.update_fields",
        rawName: "kb_update_fields",
        args: { path: "02_任务/001.md", fields: { status: "doing" } },
        argsText: JSON.stringify({ path: "02_任务/001.md", fields: { status: "doing" } }),
      });
      observedToolStart = true;
      approvalRequested += 1;
      approvalDecision = await request.requestApproval({
        toolCallId: "call-1",
        name: "kb.update_fields",
        operation: "更新字段",
        path: "02_任务/001.md",
        fields: { status: "doing" },
        preview: "@@ -4,1 +4,1 @@\n- status: todo\n+ status: doing",
        summary: "更新状态",
      });
      request.onToolEnd?.({
        id: "call-1",
        name: "kb.update_fields",
        rawName: "kb_update_fields",
        text: "已更新 02_任务/001.md：status",
        isError: false,
        durationMs: 120,
        details: { status: "success", path: "02_任务/001.md", operation: "更新字段" },
      });
      return {
        ok: true,
        text: "已完成状态更新。",
        finalText: "已完成状态更新。",
        aborted: false,
        error: "",
        startupFailed: false,
        toolSteps: 1,
        hadToolCalls: true,
        agentSessionId: "atkanban-agent-1",
      };
    },
  });
  pane.render();
  pane.submit("把任务状态改为 doing");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(observedToolStart, true);
  assert.equal(approvalRequested, 1);
  assert.equal(session.messages.at(-1)?.tools?.[0].status, "awaiting_approval");
  assert.ok(session.messages.at(-1)?.tools?.[0].preview?.includes("- status: todo"));
  const html = el.querySelector('[data-role="messages"]').innerHTML;
  assert.ok(html.includes('class="wb-approval-card"'));
  assert.ok(html.includes('role="alertdialog"'));
  assert.ok(html.includes('aria-label="工具调用确认：kb.update_fields"'));
  assert.ok(html.includes('data-approval-allow="call-1"'));
  assert.ok(html.includes('data-approval-deny="call-1"'));
  assert.ok(html.includes("更新字段"));
  assert.ok(html.includes("02_任务/001.md"));
  assert.ok(html.includes("- status: todo"));
  assert.ok(html.includes("+ status: doing"));

  // Simulate delegated click on the Allow button.
  const target = {
    dataset: { approvalAllow: "call-1" },
    hasAttribute: (name: string) => name === "data-approval-allow",
    getAttribute: (name: string) => name === "data-approval-allow" ? "call-1" : null,
    closest(selector: string) {
      if (selector.includes("data-approval-allow")) return target;
      return null;
    },
  };
  for (const fn of (el._listeners.click ?? []) as Array<(ev: any) => void>) fn({ target, preventDefault() {} });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(approvalDecision, "allow");
  const agentMsg = session.messages.at(-1)!;
  assert.equal(agentMsg.status, "done");
  assert.equal(agentMsg.tools?.[0].status, "success");
  assert.equal(agentMsg.tools?.[0].path, "02_任务/001.md");
  assert.equal(agentMsg.tools?.[0].duration, "0.1s");
  assert.equal(agentMsg.tools?.[0].operation, "更新字段");
  assert.ok(agentMsg.text.includes("已完成状态更新。"));
  assert.ok(agentMsg.text.includes("变更文件"));
  assert.ok(agentMsg.text.includes("02_任务/001.md"));
  assert.equal(agentMsg.answer?.sources[0].path, "02_任务/001.md");
  assert.equal(session.agentSessionId, "atkanban-agent-1");
  const doneHtml = el.querySelector('[data-role="messages"]').innerHTML;
  assert.ok(doneHtml.includes('data-open-path="02_任务/001.md"'));
  assert.ok(doneHtml.includes('class="wb-tool-args"'));
  assert.ok(doneHtml.includes('class="wb-tool-path"'));

  // Path click opens the note through the host callback.
  const openTarget = {
    dataset: { openPath: "02_任务/001.md" },
    closest(selector: string) {
      if (selector === "[data-open-path]") return openTarget;
      return null;
    },
  };
  for (const fn of el._listeners.click ?? []) fn({ target: openTarget, preventDefault() {} });
  assert.deepEqual(opened, ["02_任务/001.md"]);
});

test("ui: approval deny, Escape cancel and timeout return denials and mark tool cards", async () => {
  for (const mode of ["deny", "escape", "timeout"] as const) {
    const el = makeEl();
    const session = makeSession();
    let decision = "";
    const pane = new ChatPane(el, {
      getSession: () => session,
      getSnapshot: () => snapshot,
      getCliDetection: () => cli,
      settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
      runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
      answerWithModel: async () => ({ answer: { title: "", level: "no_hit", flag: "无命中", paragraphs: [], bullets: [], warnings: [], sources: [], intent: "qa" }, usedModel: false }),
      adoptDraft: async () => "00_Inbox/test.md",
      onChange() {},
      openRef() {},
      approvalTimeoutMs: mode === "timeout" ? 25 : 5000,
      async runAgentTools(request) {
        request.onToolStart?.({
          id: "call-x",
          name: "kb.delete",
          rawName: "kb_delete",
          args: { path: "02_任务/001.md" },
          argsText: '{"path":"02_任务/001.md"}',
        });
        decision = await request.requestApproval({
          toolCallId: "call-x",
          name: "kb.delete",
          operation: "移至回收站",
          path: "02_任务/001.md",
          preview: "移至回收站：02_任务/001.md",
          summary: "删除确认",
        });
        const denied = decision !== "allow";
        request.onToolEnd?.({
          id: "call-x",
          name: "kb.delete",
          rawName: "kb_delete",
          text: denied ? "操作已取消，未修改任何文件。" : "已删除",
          isError: denied,
          durationMs: 5,
          details: { status: denied ? "denied" : "success", path: "02_任务/001.md" },
        });
        return {
          ok: true,
          text: "未执行删除。",
          finalText: "未执行删除。",
          aborted: false,
          error: "",
          startupFailed: false,
          toolSteps: 1,
          hadToolCalls: true,
        };
      },
    });
    pane.render();
    pane.submit("删除这条");
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(session.messages.at(-1)?.tools?.[0].status, "awaiting_approval");
    if (mode === "deny") {
      const target = {
        dataset: { approvalDeny: "call-x" },
        hasAttribute: () => false,
        getAttribute: (name: string) => name === "data-approval-deny" ? "call-x" : null,
        closest(selector: string) {
          if (selector.includes("data-approval-deny")) return target;
          return null;
        },
      };
      for (const fn of (el._listeners.click ?? []) as Array<(ev: any) => void>) fn({ target, preventDefault() {} });
    } else if (mode === "escape") {
      for (const fn of (el._listeners.keydown ?? []) as Array<(ev: any) => void>) fn({ key: "Escape", preventDefault() {} });
    } else {
      await new Promise((resolve) => setTimeout(resolve, 45));
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(decision, mode === "deny" ? "deny" : mode === "escape" ? "cancelled" : "timeout");
    const agentMsg = session.messages.at(-1)!;
    assert.equal(agentMsg.status, "done");
    assert.equal(agentMsg.tools?.[0].status, "denied");
    assert.ok(agentMsg.tools?.[0].error?.includes("未修改"));
    assert.ok(agentMsg.text.includes("未执行删除。"));
    assert.ok(agentMsg.text.includes("被拒绝或取消"));
  }
});

test("ui: stop during agent run cancels pending approval, marks tools stopped and releases session", async () => {
  const el = makeEl();
  const session = makeSession();
  let releaseSessionId = "";
  let signalAborted = false;
  let approvalPromise: Promise<string> | null = null;
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => snapshot,
    getCliDetection: () => cli,
    settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
    runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
    answerWithModel: async () => ({ answer: { title: "", level: "no_hit", flag: "无命中", paragraphs: [], bullets: [], warnings: [], sources: [], intent: "qa" }, usedModel: false }),
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() {},
    openRef() {},
    releaseAgentSession(id) { releaseSessionId = id; },
    approvalTimeoutMs: 5000,
    async runAgentTools(request) {
      request.signal?.addEventListener("abort", () => { signalAborted = true; });
      request.onToolStart?.({
        id: "call-stop",
        name: "kb.append",
        rawName: "kb_append",
        args: { path: "02_任务/001.md", content: "x" },
        argsText: '{"path":"02_任务/001.md","content":"x"}',
      });
      approvalPromise = request.requestApproval({
        toolCallId: "call-stop",
        name: "kb.append",
        operation: "追加正文",
        path: "02_任务/001.md",
        preview: "+ x",
        summary: "追加",
      });
      const decision = await approvalPromise;
      return {
        ok: false,
        text: "",
        finalText: "",
        aborted: true,
        error: "",
        startupFailed: false,
        toolSteps: 1,
        hadToolCalls: true,
        _decision: decision,
      } as any;
    },
  });
  pane.render();
  pane.submit("追加内容");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(session.messages.at(-1)?.tools?.[0].status, "awaiting_approval");
  pane.stop();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(releaseSessionId, "sess-1");
  assert.equal(signalAborted, true);
  assert.equal(await approvalPromise, "cancelled");
  const agentMsg = session.messages.at(-1)!;
  assert.equal(agentMsg.status, "stopped");
  assert.equal(agentMsg.tools?.[0].status, "stopped");
  assert.equal(agentMsg.tools?.[0].duration, "—");
});

test("ui: runtime startup failure falls back to one-shot model without tool writes", async () => {
  const el = makeEl();
  const session = makeSession();
  let runtimeCalls = 0;
  let modelCalls = 0;
  let capturedHistory: unknown = null;
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => snapshot,
    getCliDetection: () => cli,
    settings: { cliPath: "/bin/pi", draftInboxDir: "00_Inbox/", wipLimit: 3, enableCli: true, enableModelAnswer: true, enableAgentTools: true },
    runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
    answerWithModel: async (_snap, _q, _ctx, _signal, history) => {
      modelCalls += 1;
      capturedHistory = history;
      return {
        answer: { title: "", level: "general", flag: "通用回答（未引用知识库）", paragraphs: ["回退后的回答。"], bullets: [], warnings: [], sources: [], intent: "qa" },
        usedModel: true,
      };
    },
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() {},
    openRef() {},
    async runAgentTools() {
      runtimeCalls += 1;
      return {
        ok: false,
        text: "",
        finalText: "",
        aborted: false,
        error: "spawn ENOENT",
        startupFailed: true,
        toolSteps: 0,
        hadToolCalls: false,
      };
    },
  });
  pane.render();
  pane.submit("介绍一下墨脱");
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(runtimeCalls, 1);
  assert.equal(modelCalls, 1);
  assert.equal(Array.isArray(capturedHistory), true);
  const agentMsg = session.messages.at(-1)!;
  assert.equal(agentMsg.status, "done");
  assert.ok(agentMsg.text.includes("回退后的回答。"));
  assert.ok(agentMsg.text.includes("已回退原有回答路径"));
  assert.ok(agentMsg.text.includes("spawn ENOENT"));
  assert.ok(agentMsg.tools?.some((tool) => tool.name === "model.answer"));
  assert.ok(el.querySelector('[data-role="messages"]').innerHTML.includes("已回退原有回答路径"));
});

test("ui: disabling agent tools or CLI skips runtime and explains fallback", async () => {
  for (const variant of ["tools-off", "cli-off"] as const) {
    const el = makeEl();
    const session = makeSession();
    let runtimeCalls = 0;
    let modelCalls = 0;
    const settings = {
      cliPath: "/bin/pi",
      draftInboxDir: "00_Inbox/",
      wipLimit: 3,
      enableCli: variant !== "cli-off",
      enableModelAnswer: true,
      enableAgentTools: variant !== "tools-off",
    };
    const pane = new ChatPane(el, {
      getSession: () => session,
      getSnapshot: () => snapshot,
      getCliDetection: () => cli,
      settings,
      runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
      answerWithModel: async () => {
        modelCalls += 1;
        return {
          answer: { title: "", level: "general", flag: "通用回答（未引用知识库）", paragraphs: ["回退回答。"], bullets: [], warnings: [], sources: [], intent: "qa" },
          usedModel: true,
        };
      },
      adoptDraft: async () => "00_Inbox/test.md",
      onChange() {},
      openRef() {},
      async runAgentTools() {
        runtimeCalls += 1;
        throw new Error("should not be called");
      },
    });
    pane.render();
    pane.submit("介绍一下墨脱");
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(runtimeCalls, 0);
    assert.equal(modelCalls, variant === "tools-off" ? 1 : 0);
    const agentMsg = session.messages.at(-1)!;
    assert.equal(agentMsg.status, "done");
    assert.ok(agentMsg.text.includes(variant === "tools-off" ? "Agent 工具循环已在设置中关闭" : "本机 CLI 已禁用"));
    assert.ok(agentMsg.answer?.warnings.some((w) => w.includes("已回退")));
  }
});

test("ui: chat content restores text selection for copy", () => {
  const css = readFileSync(join(ROOT, "styles.css"), "utf-8");
  assert.ok(/\.wb-chat-scroll\s*\{[^}]*user-select:\s*text/.test(css));
  assert.ok(/\.wb-chat-scroll\s*\{[^}]*-webkit-user-select:\s*text/.test(css));
  assert.ok(/\.wb-agent-body[^{]*\{[^}]*user-select:\s*text/.test(css));
  assert.ok(/\.wb-user-bubble[^{]*\{[^}]*user-select:\s*text/.test(css));
});
