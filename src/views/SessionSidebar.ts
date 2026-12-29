import type { ChatSession } from "../types";

export interface SessionSidebarCallbacks {
  getSessions(): ChatSession[];
  getActiveId(): string;
  select(id: string): void;
  create(): void;
  rename(id: string, title: string): void;
  remove(id: string): void;
  clearCurrent(): void;
  clearAll(): void;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function timeGroup(time: string): string {
  if (time.startsWith("今天")) return "今天";
  if (time.startsWith("昨天")) return "昨天";
  return "更早";
}

export class SessionSidebar {
  private filter = "";

  constructor(
    private readonly el: HTMLElement,
    private readonly cb: SessionSidebarCallbacks,
  ) {
    this.el.innerHTML = [
      '<div class="wb-sb-head"><div class="wb-sb-title">AI 会话</div><div class="wb-sb-sub">新建对话与历史记录</div></div>',
      '<button class="wb-btn-new" data-act="new"><span>+</span> 新建对话</button>',
      '<input class="wb-sess-search" data-act="search" placeholder="筛选历史会话" aria-label="筛选历史会话">',
      '<div class="wb-sess-label"><span>历史会话</span><button class="wb-link-btn" data-act="clear-all" title="清空全部会话">清空全部</button></div>',
      '<div class="wb-sess-list" data-role="list"></div>',
      '<div class="wb-side-foot"><span>知识库只读 · 来源可溯源</span><button class="wb-link-btn" data-act="clear-current">清空当前</button></div>',
    ].join("");

    const search = this.el.querySelector<HTMLInputElement>('[data-act="search"]');
    search?.addEventListener("input", () => {
      this.filter = search.value.trim();
      this.render();
    });

    this.el.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement;
      const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === "new") return this.cb.create();
      if (act === "clear-all") {
        if (window.confirm("确认清空全部会话？此操作只影响对话历史，不会修改知识库文件。")) {
          this.cb.clearAll();
        }
        return;
      }
      if (act === "clear-current") {
        if (window.confirm("确认清空当前会话消息？")) this.cb.clearCurrent();
        return;
      }
      const rename = target.closest<HTMLElement>("[data-rename]")?.dataset.rename;
      if (rename) {
        const next = window.prompt("重命名会话", this.cb.getSessions().find((s) => s.id === rename)?.title ?? "");
        if (next && next.trim()) this.cb.rename(rename, next.trim());
        return;
      }
      const del = target.closest<HTMLElement>("[data-del]")?.dataset.del;
      if (del) {
        if (window.confirm("确认删除该会话？")) this.cb.remove(del);
        return;
      }
      const item = target.closest<HTMLElement>("[data-sess]")?.dataset.sess;
      if (item) this.cb.select(item);
    });
  }

  render(): void {
    const list = this.el.querySelector<HTMLElement>('[data-role="list"]');
    if (!list) return;
    const sessions = this.cb.getSessions().filter((s) => !this.filter || s.title.includes(this.filter));
    let html = "";
    let lastGroup = "";
    for (const s of sessions) {
      const group = timeGroup(s.time);
      if (group !== lastGroup) {
        html += `<div class="wb-sess-group">${group}</div>`;
        lastGroup = group;
      }
      const running = s.messages.some((m) => m.role === "agent" && m.status === "streaming");
      const error = s.messages.some((m) => m.role === "agent" && m.status === "error");
      const dot = running ? " running" : error ? " error" : s.cliSessionId ? " cli" : "";
      html += `<div class="wb-sess-item${s.id === this.cb.getActiveId() ? " active" : ""}" data-sess="${escapeHtml(s.id)}">` +
        `<div class="wb-sess-title">${escapeHtml(s.title)}</div>` +
        `<div class="wb-sess-meta"><span class="wb-sess-dot${dot}"></span>${escapeHtml(s.time)} · ${s.cliSessionId ? "CLI 会话" : "Agent"}</div>` +
        `<div class="wb-sess-ops"><button class="wb-sess-op" data-rename="${escapeHtml(s.id)}" title="重命名">✎</button>` +
        `<button class="wb-sess-op" data-del="${escapeHtml(s.id)}" title="删除">×</button></div>` +
        "</div>";
    }
    list.innerHTML = html || '<div class="wb-empty">无匹配会话<br>点击「新建对话」开始</div>';
  }
}
