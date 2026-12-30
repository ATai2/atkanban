/*
 * Agent runtime orchestration:
 * - owns the loopback tool bridge and per-session pi RPC child processes
 * - registers a per-process bridge token and routes tool calls to the plugin
 *   tool executor (which performs permission checks, approval prompts, path
 *   guards, rollback and snapshot refresh)
 * - handles session reuse, idle cleanup, abort/stop and startup fallback info
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import type { ChatTurn, KbRef, ToolPermissionMode } from "../types";
import { DEFAULT_SCOPE } from "../types";
import { ToolBridge, generateBridgeToken, type BridgeApprovalHandler, type BridgeToolHandler } from "./bridge";
import { PI_EXTENSION_SOURCE } from "./extension";
import type { AgentToolResult, AgentToolRunContext, ApprovalDecision, ToolApprovalRequest } from "./kbTools";
import { AGENT_WRITE_TOOLS } from "./kbTools";
import {
  PiRpcClient,
  type RpcPromptResult,
  type RpcRunHandlers,
  type RpcSpawnFn,
  type RpcToolEndEvent,
  type RpcToolStartEvent,
  type RpcToolUpdateEvent,
} from "./rpcRuntime";

const PERMISSION_LABELS: Record<ToolPermissionMode, string> = {
  "read-only": "只读（仅允许读取类工具，禁止写入与命令执行）",
  ask: "询问（读取自动放行；写入、编辑与命令执行前需用户确认）",
  "auto-edit": "自动编辑（白名单内知识库写入与原生 write/edit 自动执行，命令与移动/删除仍需确认）",
  "full-access": "完全允许（所有工具自动执行，无需确认）",
};

export const AGENT_SYSTEM_PROMPT = [
  "你是 Obsidian 个人知识库与文件工作助手，可以使用 pi 原生工具（read、write、edit、bash、grep、find、ls）以及知识库工具（kb_*）。",
  "工具名使用下划线形式，对应关系为：kb_list_scope=kb.list_scope、kb_search=kb.search、kb_read=kb.read、kb_aggregate=kb.aggregate、kb_create=kb.create、kb_update_fields=kb.update_fields、kb_append=kb.append、kb_edit=kb.edit、kb_move=kb.move、kb_delete=kb.delete。",
  "优先使用 kb_* 工具管理白名单知识库记录卡（保持模板、稳定 id 与 frontmatter 安全）；需要自由编辑任意文件、终端命令、全局搜索或读取其他路径时，直接使用原生工具。修改既有笔记前先读取目标。",
  "kb_* 工具仅允许在白名单目录内操作，禁止批量删除，删除仅移至回收站；原生工具可以按权限模式访问 vault 内外的文件与执行命令，但写入或执行前可能等待用户确认。",
  "工具调用会根据会话权限模式（只读/询问/自动编辑/完全允许）自动执行或等待用户确认；工具返回被拒绝、超时、失败或已停止时，必须如实说明未执行及原因，严禁声称已成功写入或编造路径。",
  "写入成功后用简洁中文汇总新增/修改/移动的文件路径与操作；引用知识库资料时给出真实路径，资料不足时明确说明依据不足，不要编造知识库内容。",
  "不要用 Markdown 代码块包裹整个回答，先给结论再给要点。",
].join("\n");

const NATIVE_READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
const NATIVE_EDIT_TOOLS = new Set(["write", "edit"]);

function nativeStringArg(args: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function truncatePreview(text: string, max = 1200): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function buildNativeApprovalRequest(toolName: string, args: Record<string, unknown>, toolCallId: string): ToolApprovalRequest {
  const path = nativeStringArg(args, ["path", "file_path", "file"]);
  const targetPath = nativeStringArg(args, ["to", "newPath", "targetPath"]);
  let operation = `调用工具 ${toolName}`;
  let preview = "";
  if (toolName === "bash" || toolName === "powershell") {
    operation = "执行终端命令";
    const command = nativeStringArg(args, ["command"]);
    preview = command ? `$ ${command}` : JSON.stringify(args);
  } else if (toolName === "write") {
    operation = "写入文件";
    const content = typeof args.content === "string" ? args.content : "";
    preview = content || JSON.stringify(args);
  } else if (toolName === "edit") {
    operation = "编辑文件";
    const edits = Array.isArray(args.edits) ? args.edits : [];
    const lines: string[] = [];
    for (const edit of edits) {
      if (edit && typeof edit === "object") {
        const item = edit as Record<string, unknown>;
        lines.push(`- ${String(item.oldText ?? "")}\n+ ${String(item.newText ?? "")}`);
      }
    }
    if (lines.length === 0 && (typeof args.oldText === "string" || typeof args.newText === "string")) {
      lines.push(`- ${String(args.oldText ?? "")}\n+ ${String(args.newText ?? "")}`);
    }
    preview = lines.join("\n") || JSON.stringify(args);
  } else if (NATIVE_READ_TOOLS.has(toolName)) {
    operation = "读取";
  }
  return {
    toolCallId,
    name: toolName,
    operation,
    path: path || undefined,
    targetPath: targetPath || undefined,
    preview: preview ? truncatePreview(preview) : undefined,
    summary: `${toolName}${path ? ` ${path}` : ""}`,
  };
}

export interface AgentPromptContext {
  question: string;
  history?: ChatTurn[];
  focus?: KbRef;
  scope?: readonly string[];
  entryCount?: number;
  permissionMode: ToolPermissionMode;
}

/** Builds the user-facing prompt with scope, permission mode, focus and recent history. */
export function buildAgentPrompt(context: AgentPromptContext): string {
  const scope = context.scope && context.scope.length > 0 ? context.scope : DEFAULT_SCOPE;
  const lines: string[] = [
    "【知识库会话上下文】",
    `当前权限模式：${PERMISSION_LABELS[context.permissionMode] ?? context.permissionMode}`,
    `白名单目录：${scope.join(" ")}`,
  ];
  if (typeof context.entryCount === "number") {
    lines.push(`当前知识库快照：${context.entryCount} 条记录卡`);
  }
  if (context.focus) {
    lines.push(`当前聚焦笔记：${context.focus.title}（${context.focus.path}，ref=${context.focus.ref}）`);
  }
  const history = (context.history ?? []).slice(-8);
  if (history.length > 0) {
    lines.push("最近对话历史：");
    for (const turn of history) {
      const text = String(turn.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
      if (text) lines.push(`${turn.role === "user" ? "用户" : "助手"}：${text}`);
    }
  }
  lines.push("", "【用户请求】", context.question);
  return lines.join("\n");
}

/** Writes the bundled extension source into a runtime directory (idempotent). */
export async function ensurePiExtensionFile(dir: string, source = PI_EXTENSION_SOURCE): Promise<string> {
  const targetDir = dir && dir.trim() ? dir.trim() : "";
  if (!targetDir) throw new Error("扩展目录不能为空");
  await fs.mkdir(targetDir, { recursive: true });
  const filePath = path.join(targetDir, "atkanban-pi-extension.js");
  try {
    const existing = await fs.readFile(filePath, "utf8");
    if (existing === source) return filePath;
  } catch {
    // Missing or unreadable: rewrite below.
  }
  await fs.writeFile(filePath, source, "utf8");
  return filePath;
}

export async function removePiExtensionFile(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch {
    // best-effort cleanup
  }
}

export interface AgentRunRequest {
  chatSessionId: string;
  question: string;
  history?: ChatTurn[];
  focus?: KbRef;
  scope?: readonly string[];
  entryCount?: number;
  permissionMode: ToolPermissionMode;
  agentSessionId?: string;
  signal?: AbortSignal;
  requestApproval(request: ToolApprovalRequest): Promise<ApprovalDecision>;
  approvalTimeoutMs?: number;
  timeoutMs?: number;
  maxToolSteps?: number;
  onAgentSessionId?(sessionId: string): void;
  onTextDelta?(delta: string, fullText: string): void;
  onToolStart?(event: RpcToolStartEvent): void;
  onToolUpdate?(event: RpcToolUpdateEvent): void;
  onToolEnd?(event: RpcToolEndEvent): void;
  onExtensionUiRequest?(event: Record<string, unknown>): unknown;
  onStderr?(chunk: string): void;
}

export interface AgentRunResult {
  ok: boolean;
  text: string;
  finalText: string;
  aborted: boolean;
  error: string;
  startupFailed: boolean;
  toolSteps: number;
  agentSessionId?: string;
  hadToolCalls: boolean;
  result?: RpcPromptResult;
}

export interface AgentRuntimeOptions {
  cliPath: string;
  cwd: string;
  extensionPath: string;
  scope?: readonly string[];
  systemPrompt?: string;
  spawn?: RpcSpawnFn;
  now?: () => number;
  maxToolSteps?: number;
  promptTimeoutMs?: number;
  startupTimeoutMs?: number;
  idleTimeoutMs?: number;
  bridge?: ToolBridge;
  executeTool(name: string, args: unknown, context: AgentToolRunContext): Promise<AgentToolResult>;
}

interface SessionState {
  chatSessionId: string;
  token: string;
  client: PiRpcClient;
  extensionPath: string;
  currentRun: AgentRunRequest | null;
  bridgeHandler: BridgeToolHandler;
  idleTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
}

function agentSessionIdFor(chatSessionId: string): string {
  const cleaned = chatSessionId.replace(/[^A-Za-z0-9._:@-]/g, "-").slice(0, 80);
  return `atkanban-agent-${cleaned || "session"}`;
}

export class AgentRuntime {
  private readonly bridge: ToolBridge;
  private readonly sessions = new Map<string, SessionState>();
  private started = false;

  constructor(private readonly options: AgentRuntimeOptions) {
    this.bridge = options.bridge ?? new ToolBridge();
  }

  get bridgeInfo(): { url: string; port: number } | null {
    try {
      return { url: this.bridge.url, port: this.bridge.port };
    } catch {
      return null;
    }
  }

  activeSessionCount(): number {
    return this.sessions.size;
  }

  async start(): Promise<void> {
    if (this.started) return;
    await this.bridge.start();
    this.started = true;
  }

  /** Runs one Agent prompt with the real RPC tool loop. */
  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    try {
      await this.start();
    } catch (err) {
      const message = `本地工具桥启动失败：${err instanceof Error ? err.message : String(err)}`;
      return {
        ok: false,
        text: "",
        finalText: "",
        aborted: false,
        error: message,
        startupFailed: true,
        toolSteps: 0,
        hadToolCalls: false,
      };
    }
    let session: SessionState;
    try {
      session = await this.getOrCreateSession(request);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.releaseSession(request.chatSessionId);
      return {
        ok: false,
        text: "",
        finalText: "",
        aborted: false,
        error: message,
        startupFailed: true,
        toolSteps: 0,
        agentSessionId: request.agentSessionId,
        hadToolCalls: false,
      };
    }

    if (request.onAgentSessionId && session.client.currentSessionId) {
      request.onAgentSessionId(session.client.currentSessionId);
    }
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }

    let hadToolCalls = false;
    let abortHandled = false;
    const onAbort = () => {
      if (abortHandled) return;
      abortHandled = true;
      session.client.abort();
      this.releaseSession(request.chatSessionId);
    };
    if (request.signal) {
      if (request.signal.aborted) {
        this.releaseSession(request.chatSessionId);
        return {
          ok: false,
          text: "",
          finalText: "",
          aborted: true,
          error: "",
          startupFailed: false,
          toolSteps: 0,
          agentSessionId: session.client.currentSessionId,
          hadToolCalls: false,
        };
      }
      request.signal.addEventListener("abort", onAbort, { once: true });
    }

    session.currentRun = request;
    const handlers: RpcRunHandlers = {
      onTextDelta: (delta, full) => request.onTextDelta?.(delta, full),
      onToolStart: (event) => {
        hadToolCalls = true;
        request.onToolStart?.(event);
      },
      onToolUpdate: (event) => request.onToolUpdate?.(event),
      onToolEnd: (event) => request.onToolEnd?.(event),
      onExtensionUiRequest: (event) => request.onExtensionUiRequest?.(event),
      onStderr: (chunk) => request.onStderr?.(chunk),
    };

    try {
      const prompt = buildAgentPrompt({
        question: request.question,
        history: request.history,
        focus: request.focus,
        scope: request.scope ?? this.options.scope,
        entryCount: request.entryCount,
        permissionMode: request.permissionMode,
      });
      const result = await session.client.prompt(prompt, handlers, {
        signal: request.signal,
        timeoutMs: request.timeoutMs ?? this.options.promptTimeoutMs,
        maxToolSteps: request.maxToolSteps ?? this.options.maxToolSteps,
      });
      session.currentRun = null;
      request.signal?.removeEventListener("abort", onAbort);
      if (result.sessionId && result.sessionId !== session.client.currentSessionId) {
        // Keep the latest id exposed by the runtime.
      }
      if (result.aborted) {
        this.releaseSession(request.chatSessionId);
      } else {
        this.scheduleIdleDispose(session);
      }
      const sessionId = result.sessionId || session.client.currentSessionId || request.agentSessionId;
      if (sessionId && sessionId !== request.agentSessionId) {
        request.onAgentSessionId?.(sessionId);
      }
      return {
        ok: result.ok,
        text: result.text,
        finalText: result.finalText,
        aborted: result.aborted,
        error: result.error,
        startupFailed: false,
        toolSteps: result.toolSteps,
        agentSessionId: sessionId,
        hadToolCalls,
        result,
      };
    } catch (err) {
      session.currentRun = null;
      request.signal?.removeEventListener("abort", onAbort);
      const message = err instanceof Error ? err.message : String(err);
      const sessionId = session.client.currentSessionId || request.agentSessionId;
      this.releaseSession(request.chatSessionId);
      return {
        ok: false,
        text: "",
        finalText: "",
        aborted: request.signal?.aborted === true,
        error: message,
        startupFailed: !hadToolCalls,
        toolSteps: 0,
        agentSessionId: sessionId,
        hadToolCalls,
      };
    }
  }

  private async getOrCreateSession(request: AgentRunRequest): Promise<SessionState> {
    const existing = this.sessions.get(request.chatSessionId);
    if (existing && !existing.disposed && existing.client.alive) {
      return existing;
    }
    if (existing) this.releaseSession(request.chatSessionId);

    const token = generateBridgeToken();
    const agentSessionId = request.agentSessionId || agentSessionIdFor(request.chatSessionId);
    let stateRef: SessionState | null = null;
    const approvalHandler: BridgeApprovalHandler = async (req) => {
      const state = stateRef;
      const run = state?.currentRun;
      if (!state || !run) {
        return { allow: false, reason: "当前没有活动的 Agent 会话，工具未执行" };
      }
      if (run.signal?.aborted) {
        return { allow: false, reason: "操作已停止，工具未执行" };
      }
      return this.approveNativeTool(req.toolName, req.args, req.toolCallId, run);
    };
    const bridgeHandler: BridgeToolHandler = async (req) => {
      const state = stateRef;
      const run = state?.currentRun;
      if (!state || !run) {
        return { ok: false, status: "stopped", text: "当前没有活动的 Agent 会话，工具未执行", error: "no active run" };
      }
      if (run.signal?.aborted) {
        return { ok: false, status: "stopped", text: "操作已停止，工具未执行", error: "stopped" };
      }
      return this.options.executeTool(req.name, req.args, {
        permissionMode: run.permissionMode,
        requestApproval: run.requestApproval,
        signal: run.signal,
        toolCallId: req.toolCallId,
        approvalTimeoutMs: run.approvalTimeoutMs,
      });
    };
    this.bridge.registerToken(token, bridgeHandler);
    this.bridge.registerApproval(token, approvalHandler);

    const client = new PiRpcClient({
      cliPath: this.options.cliPath,
      extensionPath: this.options.extensionPath,
      cwd: this.options.cwd,
      agentSessionId,
      systemPrompt: this.options.systemPrompt ?? AGENT_SYSTEM_PROMPT,
      spawn: this.options.spawn,
      now: this.options.now,
      startupTimeoutMs: this.options.startupTimeoutMs,
      defaultTimeoutMs: this.options.promptTimeoutMs,
      maxToolSteps: this.options.maxToolSteps,
      env: {
        ATKANBAN_BRIDGE_URL: this.bridge.url,
        ATKANBAN_BRIDGE_TOKEN: token,
      },
    });
    const session: SessionState = {
      chatSessionId: request.chatSessionId,
      token,
      client,
      extensionPath: this.options.extensionPath,
      currentRun: null,
      bridgeHandler,
      idleTimer: null,
      disposed: false,
    };
    stateRef = session;
    try {
      await client.start(this.options.startupTimeoutMs);
    } catch (err) {
      session.disposed = true;
      this.bridge.unregisterToken(token);
      client.dispose();
      throw err;
    }
    this.sessions.set(request.chatSessionId, session);
    return session;
  }

  private async approveNativeTool(
    toolName: string,
    args: Record<string, unknown>,
    toolCallId: string | undefined,
    run: AgentRunRequest,
  ): Promise<{ allow: boolean; reason?: string }> {
    const name = String(toolName ?? "").trim();
    if (!name) return { allow: false, reason: "未知工具，已拒绝" };
    if (NATIVE_READ_TOOLS.has(name)) return { allow: true };
    const mode = run.permissionMode;
    if (mode === "full-access") return { allow: true };
    if (mode === "read-only") {
      return {
        allow: false,
        reason: `当前为只读模式，工具 ${name} 被阻止；请切换为「询问」「自动编辑」或「完全允许」后再试。`,
      };
    }
    if (mode === "auto-edit" && NATIVE_EDIT_TOOLS.has(name)) return { allow: true };
    const request = buildNativeApprovalRequest(name, args ?? {}, toolCallId || `tool-${Date.now().toString(36)}`);
    const decision = await this.waitForNativeApproval(run, request);
    if (decision === "allow") return { allow: true };
    const reason =
      decision === "timeout"
        ? "等待用户确认超时，已视为拒绝，未执行该工具。"
        : decision === "cancelled"
          ? "确认已取消，未执行该工具。"
          : "用户拒绝执行，未执行该工具。";
    return { allow: false, reason };
  }

  private waitForNativeApproval(run: AgentRunRequest, request: ToolApprovalRequest): Promise<ApprovalDecision> {
    if (run.signal?.aborted) return Promise.resolve("cancelled");
    const timeoutMs = Math.max(1, run.approvalTimeoutMs ?? 5 * 60 * 1000);
    return new Promise<ApprovalDecision>((resolve) => {
      let settled = false;
      const finish = (decision: ApprovalDecision) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        run.signal?.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      const timer = setTimeout(() => finish("timeout"), timeoutMs);
      const onAbort = () => finish("cancelled");
      run.signal?.addEventListener("abort", onAbort, { once: true });
      Promise.resolve()
        .then(() => run.requestApproval(request))
        .then((decision) => finish(decision === "allow" ? "allow" : decision ?? "deny"))
        .catch(() => finish("deny"));
    });
  }

  private scheduleIdleDispose(session: SessionState): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    const idleMs = this.options.idleTimeoutMs ?? 5 * 60 * 1000;
    if (idleMs <= 0) {
      this.releaseSession(session.chatSessionId);
      return;
    }
    session.idleTimer = setTimeout(() => {
      this.releaseSession(session.chatSessionId);
    }, idleMs);
    if (typeof session.idleTimer.unref === "function") session.idleTimer.unref();
  }

  releaseSession(chatSessionId: string): void {
    const session = this.sessions.get(chatSessionId);
    if (!session) return;
    this.sessions.delete(chatSessionId);
    session.disposed = true;
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    this.bridge.unregisterToken(session.token);
    session.currentRun = null;
    session.client.dispose();
  }

  async disposeAll(): Promise<void> {
    for (const id of [...this.sessions.keys()]) {
      this.releaseSession(id);
    }
    await this.bridge.close();
    this.started = false;
  }
}

export { AGENT_WRITE_TOOLS };
