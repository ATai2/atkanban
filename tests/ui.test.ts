import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildSnapshot } from "../src/kb/scope";
import { SessionSidebar } from "../src/views/SessionSidebar";
import { ChatPane } from "../src/views/ChatPane";
import { WorkbenchPane } from "../src/views/WorkbenchPane";
import type { ChatSession } from "../src/types";

const VAULT = join(process.cwd(), "data", "test-vault");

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
    addEventListener() {},
    setAttribute(k: string, v: string) { this.attrs[k] = v; },
    getAttribute(k: string) { return this.attrs[k] ?? ""; },
    querySelector(sel: string) {
      if (!el._children[sel]) el._children[sel] = makeEl();
      return el._children[sel];
    },
    querySelectorAll() { return []; },
    closest() { return null; },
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
const cli = { available: true, path: "/fake/codebuddy", version: "2.185.0", reason: "" };

function makeSession(): ChatSession {
  return { id: "sess-1", title: "阻塞排查", time: "今天 21:30", cliSessionId: "", messages: [] };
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
});

test("ui: chat pane renders welcome cards and controls", () => {
  const el = makeEl();
  const session = makeSession();
  const pane = new ChatPane(el, {
    getSession: () => session,
    getSnapshot: () => snapshot,
    getCliDetection: () => cli,
    runCli: async () => ({ command: "", exitCode: 0, durationMs: 0, output: "", stderr: "", aborted: false, error: "" }),
    adoptDraft: async () => "00_Inbox/test.md",
    onChange() {},
    openRef() {},
  });
  pane.render();
  assert.ok(el.querySelector('[data-role="messages"]').innerHTML.includes("今天想做什么"));
  assert.ok(el.querySelector('[data-role="messages"]').innerHTML.includes("发起 CLI 任务"));
  assert.ok(el.querySelector('[data-role="cli"]').textContent.includes("2.185.0"));
});

test("ui: every workbench view renders from real vault snapshot", () => {
  const el = makeEl();
  const pane = new WorkbenchPane(el, {
    getSnapshot: () => snapshot,
    updateField() {},
    openRef() {},
    askAI() {},
  });
  const views = ["overview", "tasks", "projects", "knowledge", "review", "board", "topics", "doc-design", "doc-decision"];
  for (const v of views) {
    pane.setView(v);
    const html = el.querySelector('[data-role="content"]').innerHTML;
    assert.ok(html.length > 100, `${v} rendered too little`);
  }
  pane.setView("overview");
  const html = el.querySelector('[data-role="content"]').innerHTML;
  assert.ok(html.includes("阻塞与逾期置顶"));
  assert.ok(html.includes("未能解析"));
});
