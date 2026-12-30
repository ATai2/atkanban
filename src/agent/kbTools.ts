/*
 * Agent knowledge-base tool execution layer.
 * All reads use the whitelisted snapshot; all writes pass through the unified
 * writer with path guarding, permission checks, approval previews, snapshot
 * rollback and a per-path serial queue.
 */

import {
  PathBoundaryError,
  TOOL_ALLOWED_DIRS,
  assertNoSymlinkEscape,
  assertSafeToolPath,
  validateToolDirectory,
  validateToolPath,
} from "../kb/pathGuard";
import { PathWriteQueue } from "../kb/writeQueue";
import {
  appendNote,
  createDraftCard,
  deleteNote,
  editNote,
  moveNote,
  previewUpdateFields,
  safeUpdateFields,
  type VaultLike,
} from "../kb/writer";
import { parseDocument } from "../kb/parser";
import type {
  EntryType,
  KbEntry,
  KbSnapshot,
  TaskDraft,
  ToolName,
  ToolPermissionMode,
  ToolStatus,
} from "../types";

export const AGENT_READ_TOOLS: readonly ToolName[] = [
  "kb.list_scope",
  "kb.search",
  "kb.read",
  "kb.aggregate",
] as const;

export const AGENT_WRITE_TOOLS: readonly ToolName[] = [
  "kb.create",
  "kb.update_fields",
  "kb.append",
  "kb.edit",
  "kb.move",
  "kb.delete",
] as const;

export const AGENT_TOOL_NAMES: readonly ToolName[] = [...AGENT_READ_TOOLS, ...AGENT_WRITE_TOOLS] as const;

export const PROVIDER_TOOL_PREFIX = "kb_";

const DOTTED_TO_PROVIDER: Record<string, string> = Object.fromEntries(
  AGENT_TOOL_NAMES.map((name) => [name, name.replace(/\./g, "_")]),
);

const PROVIDER_TO_DOTTED: Record<string, ToolName> = Object.fromEntries(
  AGENT_TOOL_NAMES.map((name) => [name.replace(/\./g, "_"), name]),
);

/** Maps provider-safe names (kb_update_fields) and canonical dotted names to ToolName. */
export function canonicalToolName(raw: unknown): ToolName | null {
  const name = String(raw ?? "").trim();
  if (!name) return null;
  if ((AGENT_TOOL_NAMES as readonly string[]).includes(name)) return name as ToolName;
  if (PROVIDER_TO_DOTTED[name]) return PROVIDER_TO_DOTTED[name];
  return null;
}

export function providerToolName(name: ToolName): string {
  return DOTTED_TO_PROVIDER[name] ?? name;
}

export function isWriteTool(name: ToolName): boolean {
  return (AGENT_WRITE_TOOLS as readonly string[]).includes(name);
}

export function isAgentToolName(name: string): name is ToolName {
  return (AGENT_TOOL_NAMES as readonly string[]).includes(name);
}

export type ApprovalDecision = "allow" | "deny" | "timeout" | "cancelled";

export interface ToolApprovalRequest {
  toolCallId: string;
  name: string;
  operation: string;
  path?: string;
  targetPath?: string;
  fields?: Record<string, unknown>;
  preview?: string;
  summary: string;
}

export interface AgentToolRunContext {
  permissionMode: ToolPermissionMode;
  requestApproval?: (request: ToolApprovalRequest) => Promise<ApprovalDecision>;
  signal?: AbortSignal;
  toolCallId?: string;
  approvalTimeoutMs?: number;
}

export interface AgentToolResult {
  ok: boolean;
  status: ToolStatus;
  text: string;
  error?: string;
  path?: string;
  targetPath?: string;
  preview?: string;
  operation?: string;
  details?: Record<string, unknown>;
}

export interface AgentToolDeps {
  vault: VaultLike;
  getSnapshot(): KbSnapshot;
  refresh(paths: string[]): Promise<void> | void;
  draftInboxDir?: string | (() => string);
  scope?: readonly string[];
  basePath?: string;
  resolveRealPath?: (path: string) => Promise<string | null>;
  now?: () => Date;
  approvalTimeoutMs?: number;
}

const DEFAULT_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fail(text: string, status: ToolStatus = "error", extra: Partial<AgentToolResult> = {}): AgentToolResult {
  return { ok: false, status, text, error: text, ...extra };
}

function ok(text: string, extra: Partial<AgentToolResult> = {}): AgentToolResult {
  return { ok: true, status: "success", text, ...extra };
}

function stringArg(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

function summarizeValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Compact line diff preview used in approval cards. */
export function buildLineDiff(before: string, after: string, maxLines = 80): string {
  const a = before.replace(/\r\n?/g, "\n").split("\n");
  const b = after.replace(/\r\n?/g, "\n").split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }
  const lines: string[] = [];
  lines.push(`@@ -${start + 1},${Math.max(0, endA - start + 1)} +${start + 1},${Math.max(0, endB - start + 1)} @@`);
  for (let i = start; i <= endA && lines.length < maxLines; i += 1) {
    lines.push(`- ${a[i]}`);
  }
  for (let i = start; i <= endB && lines.length < maxLines; i += 1) {
    lines.push(`+ ${b[i]}`);
  }
  if (lines.length >= maxLines) lines.push("…（预览已截断）");
  return lines.join("\n");
}

function formatFields(fields: Record<string, unknown>): string {
  return Object.entries(fields)
    .map(([key, value]) => `- ${key}: ${summarizeValue(value)}`)
    .join("\n");
}

function truncate(text: string, max: number): string {
  if (max <= 0) return "";
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function entryLine(entry: KbEntry): string {
  return `${entry.path} | ${entry.title} | ${entry.type} | ${entry.status || "无状态"} | ${entry.id || "无 id"}`;
}

function searchHaystack(entry: KbEntry): string {
  return [
    entry.title,
    entry.path,
    entry.id,
    entry.body,
    entry.status,
    entry.type,
    (entry.tags ?? []).join(" "),
    (entry.links ?? []).join(" "),
    Object.values(entry.frontmatter ?? {}).map((value) => summarizeValue(value)).join(" "),
  ]
    .join(" ")
    .toLowerCase();
}

export class AgentToolExecutor {
  private readonly queue = new PathWriteQueue();
  private readonly scope: readonly string[];

  constructor(private readonly deps: AgentToolDeps) {
    this.scope = deps.scope && deps.scope.length > 0 ? deps.scope : TOOL_ALLOWED_DIRS;
  }

  private symlinkOptions() {
    return {
      basePath: this.deps.basePath,
      resolveRealPath: this.deps.resolveRealPath ?? this.deps.vault.resolveRealPath?.bind(this.deps.vault),
    };
  }

  private async guardPath(raw: unknown, requireMarkdown = true): Promise<string> {
    return assertSafeToolPath(
      raw,
      { scope: this.scope, requireMarkdown },
      this.symlinkOptions(),
    );
  }

  private async guardDirectory(raw: unknown): Promise<string> {
    const dir = validateToolDirectory(raw, this.scope);
    // Check for symlinked destination directories as well as the directory whitelist.
    await this.guardPath(`${dir}__probe__.md`, true);
    return dir;
  }

  private resolveEntryPath(args: Record<string, unknown>): { path?: string; entry?: KbEntry; error?: string } {
    const explicitPath = stringArg(args, "path", "file");
    if (explicitPath) return { path: explicitPath };
    const ref = stringArg(args, "ref", "id");
    if (!ref) return { error: "缺少 path 或 ref 参数" };
    const snap = this.deps.getSnapshot();
    const entry = snap.byRef[ref] ?? snap.byPath[ref];
    if (!entry) return { error: `未找到对应记录：${ref}` };
    return { path: entry.path, entry };
  }

  private async waitForApproval(
    request: ToolApprovalRequest,
    ctx: AgentToolRunContext,
  ): Promise<ApprovalDecision> {
    if (ctx.signal?.aborted) return "cancelled";
    if (!ctx.requestApproval) return "deny";
    const timeoutMs = Math.max(1, ctx.approvalTimeoutMs ?? this.deps.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS);
    return new Promise<ApprovalDecision>((resolve) => {
      let settled = false;
      const finish = (decision: ApprovalDecision) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      const timer = setTimeout(() => finish("timeout"), timeoutMs);
      const onAbort = () => finish("cancelled");
      ctx.signal?.addEventListener("abort", onAbort, { once: true });
      Promise.resolve()
        .then(() => ctx.requestApproval!(request))
        .then((decision) => finish(decision === "allow" ? "allow" : decision ?? "deny"))
        .catch(() => finish("deny"));
    });
  }

  private async askApproval(
    name: ToolName,
    operation: string,
    details: {
      path?: string;
      targetPath?: string;
      fields?: Record<string, unknown>;
      preview?: string;
      summary: string;
    },
    ctx: AgentToolRunContext,
  ): Promise<AgentToolResult | null> {
    if (ctx.permissionMode === "read-only") {
      return fail(
        `当前为只读模式，写操作 ${name} 被阻止；请切换为「询问」「自动编辑」或「完全允许」后再试。`,
        "denied",
        { operation, path: details.path, targetPath: details.targetPath, preview: details.preview },
      );
    }
    if (ctx.permissionMode === "full-access") return null;
    const needsConfirm =
      ctx.permissionMode === "ask" ||
      (ctx.permissionMode === "auto-edit" && (name === "kb.move" || name === "kb.delete"));
    if (!needsConfirm) return null;
    const request: ToolApprovalRequest = {
      toolCallId: ctx.toolCallId ?? `tool-${Date.now().toString(36)}`,
      name,
      operation,
      ...details,
    };
    const decision = await this.waitForApproval(request, ctx);
    if (decision === "allow") return null;
    const reason =
      decision === "timeout"
        ? "等待用户确认超时，已视为拒绝，未修改任何文件。"
        : decision === "cancelled"
          ? "确认已取消，未修改任何文件。"
          : "用户拒绝执行，未修改任何文件。";
    return fail(reason, "denied", {
      operation,
      path: details.path,
      targetPath: details.targetPath,
      preview: details.preview,
    });
  }

  private async restoreSnapshot(vault: VaultLike, path: string, before: string): Promise<string | null> {
    try {
      const current = await vault.read(path);
      if (current === before) return null;
      await vault.process(path, () => before);
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  }

  private async runWithRollback(
    paths: string | readonly string[],
    primaryPath: string,
    before: string,
    fn: () => Promise<string>,
  ): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
    return this.queue.run(paths, async () => {
      try {
        const value = await fn();
        return { ok: true, value };
      } catch (err) {
        const rollbackError = await this.restoreSnapshot(this.deps.vault, primaryPath, before);
        const base = errorMessage(err);
        return {
          ok: false,
          error: rollbackError ? `${base}（回滚失败：${rollbackError}）` : base,
        };
      }
    });
  }

  async execute(
    rawName: string | ToolName,
    rawArgs: unknown,
    ctx: AgentToolRunContext,
  ): Promise<AgentToolResult> {
    const name = canonicalToolName(rawName);
    const args = asRecord(rawArgs);
    if (!name) {
      const lowered = String(rawName ?? "").toLowerCase();
      if (/(bash|shell|exec|terminal|command|mcp|http|fetch|network|web|curl)/.test(lowered)) {
        return fail(
          `Agent 不提供终端、MCP 或网络工具（请求的工具：${String(rawName)}）；只能使用白名单知识库读写工具。`,
          "denied",
        );
      }
      return fail(`未知或不允许的工具：${String(rawName)}`, "denied");
    }
    if (ctx.signal?.aborted) {
      return { ok: false, status: "stopped", text: "操作已停止", error: "操作已停止" };
    }
    try {
      switch (name) {
        case "kb.list_scope":
          return this.listScope(args);
        case "kb.search":
          return this.search(args);
        case "kb.read":
          return await this.read(args);
        case "kb.aggregate":
          return this.aggregate(args);
        case "kb.create":
          return await this.create(args, ctx);
        case "kb.update_fields":
          return await this.updateFields(args, ctx);
        case "kb.append":
          return await this.append(args, ctx);
        case "kb.edit":
          return await this.edit(args, ctx);
        case "kb.move":
          return await this.move(args, ctx);
        case "kb.delete":
          return await this.delete(args, ctx);
        default:
          return fail(`未知或不允许的工具：${String(rawName)}`, "denied");
      }
    } catch (err) {
      if (err instanceof PathBoundaryError) {
        return fail(err.message, "denied");
      }
      return fail(errorMessage(err));
    }
  }

  private listScope(_args: Record<string, unknown>): AgentToolResult {
    const snap = this.deps.getSnapshot();
    const dirs = this.scope;
    const entries = snap.entries.slice(0, 80);
    const lines = [
      `白名单目录：${dirs.join(" ")}`,
      `记录卡数量：${snap.entries.length}`,
      ...entries.map((entry) => entryLine(entry)),
    ];
    return ok(lines.join("\n"), {
      operation: "列出范围",
      details: { directories: dirs, entries: snap.entries.length },
    });
  }

  private search(args: Record<string, unknown>): AgentToolResult {
    const query = stringArg(args, "query", "q", "keywords");
    const type = stringArg(args, "type");
    const status = stringArg(args, "status");
    const limitRaw = Number(args.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(50, Math.floor(limitRaw)) : 12;
    const tokens = query
      .toLowerCase()
      .split(/[\s,，、;；]+/)
      .map((term) => term.trim())
      .filter(Boolean);
    const entries = this.deps.getSnapshot().entries.filter((entry) => {
      if (type && entry.type !== type) return false;
      if (status && (entry.status || String(entry.frontmatter.status ?? "")) !== status) return false;
      if (tokens.length === 0) return true;
      const hay = searchHaystack(entry);
      return tokens.every((token) => hay.includes(token));
    });
    const shown = entries.slice(0, limit);
    const lines = [
      tokens.length > 0 ? `查询：${query}` : "查询：全部记录",
      `命中 ${entries.length} 条${entries.length > shown.length ? `（展示前 ${shown.length} 条）` : ""}`,
      ...shown.map(entryLine),
    ];
    return ok(lines.join("\n"), {
      operation: "检索",
      details: { count: entries.length, paths: shown.map((entry) => entry.path) },
    });
  }

  private async read(args: Record<string, unknown>): Promise<AgentToolResult> {
    const maxRaw = Number(args.maxChars);
    const maxChars = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.min(20000, Math.floor(maxRaw)) : 6000;
    const snap = this.deps.getSnapshot();
    const explicitPath = stringArg(args, "path", "file");
    let path = "";
    let entry: KbEntry | undefined;
    if (explicitPath) {
      path = await this.guardPath(explicitPath, true);
      entry = snap.byPath[path] ?? Object.values(snap.byPath).find((item) => item.path === path);
    } else {
      const ref = stringArg(args, "ref", "id");
      if (!ref) return fail("缺少 path 或 ref 参数");
      entry = snap.byRef[ref] ?? snap.byPath[ref];
      if (!entry) return fail(`未找到对应记录：${ref}`);
      path = entry.path;
      await this.guardPath(path, true);
    }
    let content = "";
    let frontmatter: Record<string, unknown> | null = null;
    let body = "";
    if (entry) {
      frontmatter = entry.frontmatter;
      body = entry.body;
      content = "";
    } else {
      try {
        content = await this.deps.vault.read(path);
        const parsed = parseDocument(content);
        frontmatter = parsed.frontmatter;
        body = parsed.body;
      } catch (err) {
        return fail(`读取失败：${errorMessage(err)}`);
      }
    }
    const meta = entry
      ? `路径：${entry.path}\nid：${entry.id || "无"}｜标题：${entry.title}｜类型：${entry.type}｜状态：${entry.status || "无"}`
      : `路径：${path}`;
    const text = [
      meta,
      `frontmatter：\n${JSON.stringify(frontmatter ?? {}, null, 2)}`,
      `正文${body.length > maxChars ? `（截断，共 ${body.length} 字）` : ""}：\n${truncate(body, maxChars)}`,
    ].join("\n");
    return ok(text, {
      path,
      operation: "读取",
      details: { path, ref: entry?.ref ?? path },
    });
  }

  private aggregate(args: Record<string, unknown>): AgentToolResult {
    const snap = this.deps.getSnapshot();
    const typeFilter = stringArg(args, "type");
    const entries = snap.entries.filter((entry) => !typeFilter || entry.type === typeFilter);
    const byType: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const entry of entries) {
      byType[entry.type] = (byType[entry.type] ?? 0) + 1;
      const status = entry.status || String(entry.frontmatter.status ?? "") || "未填写";
      byStatus[status] = (byStatus[status] ?? 0) + 1;
    }
    const blocked = entries.filter((entry) => (entry.status || entry.frontmatter.status) === "blocked");
    const lines = [
      `记录卡总数：${entries.length}`,
      `按类型：${Object.entries(byType).map(([k, v]) => `${k}=${v}`).join("，") || "无"}`,
      `按状态：${Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join("，") || "无"}`,
      `阻塞任务：${blocked.length}`,
      ...blocked.slice(0, 20).map((entry) => `- ${entryLine(entry)}｜原因：${String(entry.frontmatter.block_reason ?? "") || "未填写"}`),
    ];
    const fieldsArg = args.fields;
    if (typeof fieldsArg === "string" && fieldsArg.trim()) {
      const fieldKeys = fieldsArg.split(/[,，\s]+/).map((key) => key.trim()).filter(Boolean);
      for (const key of fieldKeys) {
        const counts: Record<string, number> = {};
        for (const entry of entries) {
          const value = entry.frontmatter[key];
          const label = value === undefined || value === null || value === "" ? "未填写" : summarizeValue(value);
          counts[label] = (counts[label] ?? 0) + 1;
        }
        lines.push(`字段 ${key}：${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join("，")}`);
      }
    }
    return ok(lines.join("\n"), {
      operation: "聚合读取",
      details: { total: entries.length, blocked: blocked.length },
    });
  }

  private async create(args: Record<string, unknown>, ctx: AgentToolRunContext): Promise<AgentToolResult> {
    const title = stringArg(args, "title", "name");
    if (!title) return fail("创建记录卡需要标题 title");
    const defaultDir = typeof this.deps.draftInboxDir === "function"
      ? this.deps.draftInboxDir()
      : this.deps.draftInboxDir;
    const dir = await this.guardDirectory(args.dir ?? args.directory ?? defaultDir ?? "00_Inbox/");
    const fieldsInput = args.fields === undefined ? {} : asRecord(args.fields);
    if (args.fields !== undefined && (typeof args.fields !== "object" || args.fields === null || Array.isArray(args.fields))) {
      return fail("fields 必须为对象");
    }
    const fields: Record<string, unknown> = { ...fieldsInput };
    const type = stringArg(args, "type");
    if (type && !fields.type) fields.type = type;
    const body = typeof args.body === "string" ? args.body : undefined;
    const targetDir = typeof args.targetDir === "string" && !Array.isArray(args.targetDir) ? args.targetDir : dir;
    const preview = [
      `目录：${dir}`,
      `标题：${title}`,
      type ? `类型：${type}` : "",
      Object.keys(fields).length > 0 ? `字段：\n${formatFields(fields)}` : "",
      body ? `正文预览：\n${truncate(body, 800)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const denied = await this.askApproval(
      "kb.create",
      "创建",
      { path: dir, targetPath: dir, fields, preview, summary: `在 ${dir} 创建「${title}」` },
      ctx,
    );
    if (denied) return denied;
    const draft: TaskDraft = {
      title,
      targetDir,
      fields,
      basis: [],
    };
    try {
      const created = await this.queue.run(`create:${dir}`, () =>
        createDraftCard(this.deps.vault, draft, {
          draftInboxDir: dir,
          scope: this.scope,
          now: this.deps.now?.() ?? new Date(),
          body,
          type: (type || undefined) as EntryType | undefined,
        }),
      );
      await this.deps.refresh([created]);
      return ok(`已创建记录卡：${created}`, {
        path: created,
        operation: "创建",
        preview,
        details: { path: created, title, dir },
      });
    } catch (err) {
      return fail(`创建失败：${errorMessage(err)}`, "error", { path: dir, operation: "创建" });
    }
  }

  private async updateFields(args: Record<string, unknown>, ctx: AgentToolRunContext): Promise<AgentToolResult> {
    const resolved = this.resolveEntryPath(args);
    if (resolved.error || !resolved.path) return fail(resolved.error ?? "缺少目标路径");
    const path = await this.guardPath(resolved.path, true);
    const fields = asRecord(args.fields);
    if (args.fields === undefined || typeof args.fields !== "object" || args.fields === null || Array.isArray(args.fields)) {
      return fail("update_fields 需要 fields 对象");
    }
    if (Object.keys(fields).length === 0) return fail("没有需要更新的 frontmatter 字段");
    let before: string;
    try {
      before = await this.deps.vault.read(path);
    } catch (err) {
      return fail(`读取目标失败：${errorMessage(err)}`);
    }
    let preview = "";
    try {
      const after = previewUpdateFields(before, fields);
      preview = buildLineDiff(before, after);
    } catch (err) {
      return fail(`字段校验失败：${errorMessage(err)}`);
    }
    const summary = `更新 ${path} 的字段：${Object.keys(fields).join("、")}`;
    const denied = await this.askApproval(
      "kb.update_fields",
      "更新字段",
      { path, fields, preview, summary },
      ctx,
    );
    if (denied) return denied;
    const outcome = await this.runWithRollback(path, path, before, () =>
      safeUpdateFields(this.deps.vault, path, fields, { scope: this.scope }),
    );
    if (!outcome.ok) {
      return fail(`更新字段失败：${outcome.error}`, "error", { path, operation: "更新字段", preview });
    }
    await this.deps.refresh([path]);
    return ok(`已更新 ${path}：${Object.keys(fields).join("、")}`, {
      path,
      operation: "更新字段",
      preview,
      details: { path, fields },
    });
  }

  private async append(args: Record<string, unknown>, ctx: AgentToolRunContext): Promise<AgentToolResult> {
    const resolved = this.resolveEntryPath(args);
    if (resolved.error || !resolved.path) return fail(resolved.error ?? "缺少目标路径");
    const path = await this.guardPath(resolved.path, true);
    const content = typeof args.content === "string" ? args.content : "";
    if (!content.trim()) return fail("追加内容 content 不能为空");
    let before: string;
    try {
      before = await this.deps.vault.read(path);
    } catch (err) {
      return fail(`读取目标失败：${errorMessage(err)}`);
    }
    const endsWithNewline = before.endsWith("\n");
    const normalizedAddition = content.replace(/\r\n?/g, "\n");
    const afterPreview = `${before}${endsWithNewline ? "" : "\n"}${normalizedAddition}${normalizedAddition.endsWith("\n") ? "" : "\n"}`;
    const preview = buildLineDiff(before, afterPreview);
    const denied = await this.askApproval(
      "kb.append",
      "追加正文",
      { path, preview, summary: `在 ${path} 末尾追加正文（${content.length} 字）` },
      ctx,
    );
    if (denied) return denied;
    const outcome = await this.runWithRollback(path, path, before, () =>
      appendNote(this.deps.vault, path, content, { scope: this.scope }),
    );
    if (!outcome.ok) {
      return fail(`追加失败：${outcome.error}`, "error", { path, operation: "追加正文", preview });
    }
    await this.deps.refresh([path]);
    return ok(`已追加正文到 ${path}`, {
      path,
      operation: "追加正文",
      preview,
      details: { path, appendedChars: content.length },
    });
  }

  private async edit(args: Record<string, unknown>, ctx: AgentToolRunContext): Promise<AgentToolResult> {
    const resolved = this.resolveEntryPath(args);
    if (resolved.error || !resolved.path) return fail(resolved.error ?? "缺少目标路径");
    const path = await this.guardPath(resolved.path, true);
    const oldText = typeof args.oldText === "string" ? args.oldText : "";
    const newText = typeof args.newText === "string" ? args.newText : "";
    if (!oldText) return fail("编辑需要非空的 oldText");
    const replaceAll = args.replaceAll === true;
    let before: string;
    try {
      before = await this.deps.vault.read(path);
    } catch (err) {
      return fail(`读取目标失败：${errorMessage(err)}`);
    }
    const first = before.indexOf(oldText);
    if (first === -1) return fail("未在目标笔记中找到要替换的文本");
    const second = before.indexOf(oldText, first + oldText.length);
    if (second !== -1 && !replaceAll) {
      return fail("oldText 在笔记中匹配到多处，请提供更精确的片段或设置 replaceAll");
    }
    const after = replaceAll ? before.split(oldText).join(newText) : `${before.slice(0, first)}${newText}${before.slice(first + oldText.length)}`;
    const preview = buildLineDiff(before, after);
    const denied = await this.askApproval(
      "kb.edit",
      "编辑正文",
      { path, preview, summary: `编辑 ${path} 的指定文本片段` },
      ctx,
    );
    if (denied) return denied;
    const outcome = await this.runWithRollback(path, path, before, () =>
      editNote(this.deps.vault, path, oldText, newText, { scope: this.scope, replaceAll }),
    );
    if (!outcome.ok) {
      return fail(`编辑失败：${outcome.error}`, "error", { path, operation: "编辑正文", preview });
    }
    await this.deps.refresh([path]);
    return ok(`已编辑 ${path}`, { path, operation: "编辑正文", preview, details: { path } });
  }

  private async move(args: Record<string, unknown>, ctx: AgentToolRunContext): Promise<AgentToolResult> {
    const resolved = this.resolveEntryPath(args);
    if (resolved.error || !resolved.path) return fail(resolved.error ?? "缺少源路径");
    const from = await this.guardPath(resolved.path, true);
    const toRaw = stringArg(args, "to", "newPath", "targetPath");
    if (!toRaw) return fail("移动/重命名需要目标路径 to");
    const to = validateToolPath(toRaw, { scope: this.scope, requireMarkdown: true });
    await assertNoSymlinkEscape(to, this.symlinkOptions(), { scope: this.scope, requireMarkdown: false });
    if (from === to) return fail("源路径与目标路径相同，无需移动");
    try {
      if (!(await this.deps.vault.exists(from))) return fail(`文件不存在：${from}`);
      if (await this.deps.vault.exists(to)) return fail(`目标路径已存在，拒绝覆盖：${to}`);
    } catch (err) {
      return fail(`校验移动目标失败：${errorMessage(err)}`);
    }
    const preview = `移动/重命名：\n源：${from}\n目标：${to}`;
    const denied = await this.askApproval(
      "kb.move",
      "移动/重命名",
      { path: from, targetPath: to, preview, summary: `将 ${from} 移动到 ${to}` },
      ctx,
    );
    if (denied) return denied;
    let before = "";
    try {
      before = await this.deps.vault.read(from);
    } catch (err) {
      return fail(`读取源文件失败：${errorMessage(err)}`);
    }
    const outcome = await this.queue.run([from, to], async () => {
      try {
        const value = await moveNote(this.deps.vault, from, to, { scope: this.scope });
        return { ok: true as const, value };
      } catch (err) {
        // Best-effort rollback if a rename partially succeeded.
        try {
          if (!(await this.deps.vault.exists(from)) && (await this.deps.vault.exists(to)) && this.deps.vault.rename) {
            await this.deps.vault.rename(to, from);
          }
        } catch {
          // Ignore secondary rollback errors; include original error below.
        }
        return { ok: false as const, error: `${errorMessage(err)}（原内容 ${before.length} 字保持/已恢复）` };
      }
    });
    if (!outcome.ok) {
      return fail(`移动失败：${outcome.error}`, "error", { path: from, targetPath: to, operation: "移动/重命名", preview });
    }
    await this.deps.refresh([from, to]);
    return ok(`已移动/重命名：${from} → ${to}`, {
      path: from,
      targetPath: to,
      operation: "移动/重命名",
      preview,
      details: { from, to },
    });
  }

  private async delete(args: Record<string, unknown>, ctx: AgentToolRunContext): Promise<AgentToolResult> {
    if (Array.isArray(args.paths) || Array.isArray(args.path) || args.all === true || args.batch === true) {
      return fail("禁止批量删除；删除工具一次只能处理一条笔记。", "denied");
    }
    const resolved = this.resolveEntryPath(args);
    if (resolved.error || !resolved.path) return fail(resolved.error ?? "缺少目标路径");
    const path = await this.guardPath(resolved.path, true);
    try {
      if (!(await this.deps.vault.exists(path))) return fail(`文件不存在：${path}`);
    } catch (err) {
      return fail(`校验目标失败：${errorMessage(err)}`);
    }
    let before = "";
    try {
      before = await this.deps.vault.read(path);
    } catch (err) {
      return fail(`读取目标失败：${errorMessage(err)}`);
    }
    const preview = `移至回收站（不会物理删除）：\n${path}`;
    const denied = await this.askApproval(
      "kb.delete",
      "移至回收站",
      { path, preview, summary: `将 ${path} 移至 Obsidian 回收站` },
      ctx,
    );
    if (denied) return denied;
    const outcome = await this.queue.run(path, async () => {
      try {
        const trashPath = await deleteNote(this.deps.vault, path, { scope: this.scope });
        return { ok: true as const, value: trashPath };
      } catch (err) {
        // Roll back if a failing trash implementation removed the file before throwing.
        try {
          if (!(await this.deps.vault.exists(path)) && before) {
            await this.deps.vault.create(path, before);
          }
        } catch {
          // best-effort restore
        }
        return { ok: false as const, error: errorMessage(err) };
      }
    });
    if (!outcome.ok) {
      return fail(`删除失败：${outcome.error}`, "error", { path, operation: "移至回收站", preview });
    }
    await this.deps.refresh([path]);
    return ok(`已移至回收站：${path}${outcome.value ? `（${outcome.value}）` : ""}`, {
      path,
      operation: "移至回收站",
      preview,
      details: { path, trashPath: outcome.value },
    });
  }
}
