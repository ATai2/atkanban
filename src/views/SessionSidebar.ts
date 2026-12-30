import type { ChatSession } from "../types";
import { emptyState, iconSvg } from "./icons";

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

type ModalKind = "confirm" | "prompt";

interface PendingModal {
  kind: ModalKind;
  onConfirm(value?: string): void;
}

export class SessionSidebar {
  private filter = "";
  private pendingModal: PendingModal | null = null;
  private modalTrigger: HTMLElement | null = null;

  constructor(
    private readonly el: HTMLElement,
    private readonly cb: SessionSidebarCallbacks,
  ) {
    this.el.innerHTML = [
      '<div class="wb-sb-head"><div class="wb-sb-title">AI 会话</div><div class="wb-sb-sub">新建对话与历史记录</div></div>',
      '<button type="button" class="wb-btn-new" data-act="new"><span aria-hidden="true">+</span> 新建对话</button>',
      '<input class="wb-sess-search" data-act="search" placeholder="筛选历史会话" aria-label="筛选历史会话">',
      '<div class="wb-sess-label"><span>历史会话</span><button type="button" class="wb-link-btn" data-act="clear-all" title="清空全部会话">清空全部</button></div>',
      '<div class="wb-sess-list" data-role="list"></div>',
      '<div class="wb-side-foot"><span>知识库只读 · 来源可溯源</span><button type="button" class="wb-link-btn" data-act="clear-current">清空当前</button></div>',
      '<div class="wb-modal-mask hidden" data-role="sb-modal-mask">',
      '<div class="wb-capture-dialog wb-confirm-dialog" data-role="sb-modal" role="dialog" aria-modal="true" aria-labelledby="wb-sb-modal-title">',
      '<h2 class="wb-capture-title" id="wb-sb-modal-title" data-role="sb-modal-title"></h2>',
      '<div class="wb-capture-hint" data-role="sb-modal-hint"></div>',
      '<div class="wb-field hidden" data-role="sb-modal-field">',
      '<label class="wb-sr-only" for="wb-sb-modal-input" data-role="sb-modal-label">会话标题</label>',
      '<input id="wb-sb-modal-input" class="wb-input" data-role="sb-modal-input" maxlength="80" aria-label="会话标题">',
      '</div>',
      '<div class="wb-capture-error" data-role="sb-modal-error" role="alert" aria-live="assertive"></div>',
      '<div class="wb-capture-actions">',
      '<button type="button" class="wb-btn" data-act="sb-modal-cancel">取消</button>',
      '<button type="button" class="wb-btn primary" data-act="sb-modal-confirm">确认</button>',
      '</div></div></div>',
    ].join("");

    const search = this.el.querySelector<HTMLInputElement>('[data-act="search"]');
    search?.addEventListener("input", () => {
      this.filter = search.value.trim();
      this.render();
    });

    this.el.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement;
      const actEl = target.closest<HTMLElement>("[data-act]");
      const act = actEl?.dataset.act;
      if (act === "new") return this.cb.create();
      if (act === "sb-modal-cancel") return this.closeModal();
      if (act === "sb-modal-confirm") return this.confirmModal();
      if (act === "clear-all") {
        this.openConfirm(
          "确认清空全部会话？",
          "此操作只影响对话历史，不会修改知识库文件。",
          "清空全部",
          () => this.cb.clearAll(),
          actEl,
        );
        return;
      }
      if (act === "clear-current") {
        this.openConfirm(
          "确认清空当前会话消息？",
          "当前会话的消息记录将被清空，会话本身保留。",
          "清空当前",
          () => this.cb.clearCurrent(),
          actEl,
        );
        return;
      }
      if (target.classList?.contains("wb-modal-mask")) {
        this.closeModal();
        return;
      }
      const rename = target.closest<HTMLElement>("[data-rename]")?.dataset.rename;
      if (rename) {
        const current = this.cb.getSessions().find((s) => s.id === rename)?.title ?? "";
        this.openPrompt(
          "重命名会话",
          "",
          current,
          "保存",
          (value) => {
            if (value) this.cb.rename(rename, value);
          },
          target.closest<HTMLElement>("[data-rename]"),
        );
        return;
      }
      const del = target.closest<HTMLElement>("[data-del]")?.dataset.del;
      if (del) {
        this.openConfirm(
          "确认删除该会话？",
          "删除后该会话将从历史列表移除。",
          "删除",
          () => this.cb.remove(del),
          target.closest<HTMLElement>("[data-del]"),
        );
        return;
      }
      const item = target.closest<HTMLElement>("[data-sess]")?.dataset.sess;
      if (item) this.cb.select(item);
    });

    this.el.addEventListener("keydown", (ev) => {
      const event = ev as KeyboardEvent;
      const target = event.target as HTMLElement;
      if (this.isModalOpen()) {
        if (event.key === "Escape") {
          event.preventDefault?.();
          this.closeModal();
          return;
        }
        if (event.key === "Tab") {
          this.trapModalFocus(event);
          return;
        }
        if (event.key === "Enter" && target?.dataset?.role === "sb-modal-input") {
          event.preventDefault?.();
          this.confirmModal();
          return;
        }
      }
    });
  }

  private modalEls() {
    return {
      mask: this.el.querySelector<HTMLElement>('[data-role="sb-modal-mask"]'),
      dialog: this.el.querySelector<HTMLElement>('[data-role="sb-modal"]'),
      title: this.el.querySelector<HTMLElement>('[data-role="sb-modal-title"]'),
      hint: this.el.querySelector<HTMLElement>('[data-role="sb-modal-hint"]'),
      field: this.el.querySelector<HTMLElement>('[data-role="sb-modal-field"]'),
      input: this.el.querySelector<HTMLInputElement>('[data-role="sb-modal-input"]'),
      error: this.el.querySelector<HTMLElement>('[data-role="sb-modal-error"]'),
      confirm: this.el.querySelector<HTMLButtonElement>('[data-act="sb-modal-confirm"]'),
    };
  }

  private isModalOpen(): boolean {
    const mask = this.el.querySelector<HTMLElement>('[data-role="sb-modal-mask"]');
    return Boolean(mask && !mask.classList.contains("hidden"));
  }

  private setBackgroundInert(on: boolean): void {
    const nodes: HTMLElement[] = [];
    this.el.querySelectorAll<HTMLElement>(
      ".wb-sb-head, .wb-btn-new, .wb-sess-search, .wb-sess-label, .wb-sess-list, .wb-side-foot",
    ).forEach((node) => nodes.push(node));
    const root = this.el.closest?.<HTMLElement>(".wb-view") ?? null;
    if (root) {
      root.querySelectorAll<HTMLElement>(".wb-nav, .wb-main").forEach((node) => nodes.push(node));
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

  private trapModalFocus(event: KeyboardEvent): void {
    const { dialog } = this.modalEls();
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

  private openModal(
    kind: ModalKind,
    title: string,
    message: string,
    defaultValue: string,
    confirmLabel: string,
    onConfirm: (value?: string) => void,
    trigger?: HTMLElement | null,
  ): void {
    const els = this.modalEls();
    this.pendingModal = { kind, onConfirm };
    this.modalTrigger = trigger ?? (typeof document !== "undefined" ? document.activeElement as HTMLElement | null : null);
    if (els.title) els.title.textContent = title;
    if (els.hint) els.hint.textContent = message;
    if (els.hint) els.hint.classList.toggle("hidden", !message);
    if (els.field) els.field.classList.toggle("hidden", kind !== "prompt");
    if (els.input) els.input.value = kind === "prompt" ? defaultValue : "";
    if (els.error) els.error.textContent = "";
    if (els.confirm) els.confirm.textContent = confirmLabel;
    els.mask?.classList.remove("hidden");
    this.setBackgroundInert(true);
    if (kind === "prompt") els.input?.focus?.();
    else els.confirm?.focus?.();
  }

  private openConfirm(
    title: string,
    message: string,
    confirmLabel: string,
    onConfirm: () => void,
    trigger?: HTMLElement | null,
  ): void {
    this.openModal("confirm", title, message, "", confirmLabel, () => onConfirm(), trigger);
  }

  private openPrompt(
    title: string,
    message: string,
    defaultValue: string,
    confirmLabel: string,
    onConfirm: (value: string) => void,
    trigger?: HTMLElement | null,
  ): void {
    this.openModal("prompt", title, message, defaultValue, confirmLabel, (value) => onConfirm(value ?? ""), trigger);
  }

  private closeModal(): void {
    this.el.querySelector<HTMLElement>('[data-role="sb-modal-mask"]')?.classList.add("hidden");
    this.pendingModal = null;
    this.setBackgroundInert(false);
    const trigger = this.modalTrigger;
    this.modalTrigger = null;
    trigger?.focus?.();
  }

  private confirmModal(): void {
    const pending = this.pendingModal;
    if (!pending) return;
    const els = this.modalEls();
    let value = "";
    if (pending.kind === "prompt") {
      value = (els.input?.value ?? "").trim();
      if (!value) {
        if (els.error) els.error.textContent = "会话标题不能为空";
        els.input?.focus?.();
        return;
      }
    }
    this.closeModal();
    pending.onConfirm(value);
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
      const active = s.id === this.cb.getActiveId();
      html += `<div class="wb-sess-item${active ? " active" : ""}" data-sess="${escapeHtml(s.id)}">` +
        `<button type="button" class="wb-sess-select" data-sess-select="${escapeHtml(s.id)}"${active ? ' aria-current="true"' : ""} aria-label="打开会话：${escapeHtml(s.title)}">` +
        `<span class="wb-sess-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</span>` +
        `<span class="wb-sess-meta"><span class="wb-sess-dot${dot}" aria-hidden="true"></span>${escapeHtml(s.time)} · ${s.cliSessionId ? "CLI 会话" : "Agent"}</span>` +
        `</button>` +
        `<div class="wb-sess-ops"><button type="button" class="wb-sess-op" data-rename="${escapeHtml(s.id)}" title="重命名" aria-label="重命名会话：${escapeHtml(s.title)}">${iconSvg("pencil")}</button>` +
        `<button type="button" class="wb-sess-op" data-del="${escapeHtml(s.id)}" title="删除" aria-label="删除会话：${escapeHtml(s.title)}">${iconSvg("trash")}</button></div>` +
        `</div>`;
    }
    list.innerHTML = html || emptyState("search", "无匹配会话", "点击「新建对话」开始");
  }
}
