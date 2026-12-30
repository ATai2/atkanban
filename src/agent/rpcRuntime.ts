/*
 * pi RPC adapter: one long-lived `pi --mode rpc` child process per active
 * conversation session, strict LF JSONL framing, streaming text/tool events,
 * command correlation and clean process lifecycle handling.
 */

import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { DEFAULT_CLI_PATH } from "../cli/command";
import { buildSafeEnv } from "../cli/runner";
import { canonicalToolName } from "./kbTools";
import type { ToolName } from "../types";

export interface RpcProcessLike {
  readonly stdin: { write(data: string | Buffer): unknown; end?(): void } | null;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface RpcSpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio: ["pipe", "pipe", "pipe"];
}

export type RpcSpawnFn = (
  command: string,
  args: readonly string[],
  options: RpcSpawnOptions,
) => RpcProcessLike;

export interface AgentRpcArgsOptions {
  cliPath?: string;
  extensionPath: string;
  agentSessionId?: string;
  systemPrompt?: string;
}

/** Builds the argv for the Agent RPC runtime with pi's native tools enabled. */
export function buildAgentRpcArgs(options: AgentRpcArgsOptions): string[] {
  const cliPath = options.cliPath?.trim() || DEFAULT_CLI_PATH;
  const args = [
    cliPath,
    "--mode",
    "rpc",
    "--extension",
    options.extensionPath,
    // Native pi built-in tools: defaults read/bash/edit/write plus grep/find/ls.
    "--tools",
    "+grep,+find,+ls",
    "--thinking",
    "off",
  ];
  if (options.agentSessionId) {
    args.push("--session-id", options.agentSessionId);
  } else {
    args.push("--no-session");
  }
  if (options.systemPrompt) {
    args.push("--system-prompt", options.systemPrompt);
  }
  return args;
}

export interface RpcToolStartEvent {
  id: string;
  name: ToolName | string;
  rawName: string;
  args: unknown;
  argsText: string;
}

export interface RpcToolUpdateEvent {
  id: string;
  name: ToolName | string;
  rawName: string;
  text: string;
}

export interface RpcToolEndEvent {
  id: string;
  name: ToolName | string;
  rawName: string;
  args?: unknown;
  argsText?: string;
  text: string;
  isError: boolean;
  durationMs: number;
  details: Record<string, unknown>;
}

export interface RpcRunHandlers {
  onTextDelta?(delta: string, fullText: string): void;
  onToolStart?(event: RpcToolStartEvent): void;
  onToolUpdate?(event: RpcToolUpdateEvent): void;
  onToolEnd?(event: RpcToolEndEvent): void;
  onExtensionUiRequest?(event: Record<string, unknown>): unknown;
  onEvent?(event: Record<string, unknown>): void;
  onStderr?(chunk: string): void;
  onParseError?(line: string, error: Error): void;
}

export interface RpcRunOptions {
  timeoutMs?: number;
  maxToolSteps?: number;
  signal?: AbortSignal;
}

export interface RpcPromptResult {
  ok: boolean;
  text: string;
  finalText: string;
  aborted: boolean;
  error: string;
  toolSteps: number;
  sessionId: string;
  parsedEvents: number;
  parseErrors: number;
}

export interface PiRpcClientOptions {
  cliPath?: string;
  extensionPath: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  agentSessionId?: string;
  systemPrompt?: string;
  spawn?: RpcSpawnFn;
  now?: () => number;
  startupTimeoutMs?: number;
  promptResponseTimeoutMs?: number;
  defaultTimeoutMs?: number;
  maxToolSteps?: number;
}

interface PendingResponse {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveRun {
  text: string;
  finalText: string;
  aborted: boolean;
  error: string;
  toolSteps: number;
  parsedEvents: number;
  parseErrors: number;
  startedAt: number;
  promptAccepted: boolean;
  toolStarts: Map<string, { name: ToolName | string; rawName: string; args?: unknown; argsText?: string; startedAt: number }>;
  handlers: RpcRunHandlers;
  timer: ReturnType<typeof setTimeout>;
  cleanupSignal?: () => void;
  resolve: (result: RpcPromptResult) => void;
  reject: (error: Error) => void;
}

function defaultRpcSpawn(command: string, args: readonly string[], options: RpcSpawnOptions): RpcProcessLike {
  return spawn(command, [...args], options) as unknown as RpcProcessLike;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Extracts text from pi message content blocks or plain strings. */
export function extractContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        const block = asRecord(item);
        if (block.type === "text" && typeof block.text === "string") return block.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function normalizeToolName(rawName: string, fallback: ToolName | string): ToolName | string {
  return canonicalToolName(rawName) ?? fallback;
}

export class PiRpcClient {
  private child: RpcProcessLike | null = null;
  private started = false;
  private starting: Promise<string> | null = null;
  private disposed = false;
  private sequence = 0;
  private sessionId = "";
  private buffer = "";
  private decoder = new StringDecoder("utf8");
  private stderrText = "";
  private startupError: Error | null = null;
  private pending = new Map<string, PendingResponse>();
  private activeRun: ActiveRun | null = null;
  private readonly now: () => number;
  private readonly spawnFn: RpcSpawnFn;
  private readonly maxToolSteps: number;
  private readonly defaultTimeoutMs: number;
  private killTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: PiRpcClientOptions) {
    this.now = options.now ?? (() => Date.now());
    this.spawnFn = options.spawn ?? defaultRpcSpawn;
    this.maxToolSteps = options.maxToolSteps ?? 20;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 180000;
  }

  get alive(): boolean {
    return this.child !== null && this.started && !this.disposed;
  }

  get currentSessionId(): string {
    return this.sessionId;
  }

  get stderr(): string {
    return this.stderrText;
  }

  /** Spawns pi RPC and performs a get_state handshake. */
  async start(timeoutMs?: number): Promise<string> {
    if (this.started && this.child) return this.sessionId;
    if (this.starting) return this.starting;
    if (this.disposed) throw new Error("RPC 客户端已关闭");
    const startup = this.doStart(timeoutMs ?? this.options.startupTimeoutMs ?? 20000);
    this.starting = startup;
    try {
      return await startup;
    } finally {
      this.starting = null;
    }
  }

  private async doStart(timeoutMs: number): Promise<string> {
    const argv = buildAgentRpcArgs({
      cliPath: this.options.cliPath,
      extensionPath: this.options.extensionPath,
      agentSessionId: this.options.agentSessionId,
      systemPrompt: this.options.systemPrompt,
    });
    const [executable, ...args] = argv;
    const env: NodeJS.ProcessEnv = {
      ...buildSafeEnv(),
      ...(this.options.env ?? {}),
    };
    let child: RpcProcessLike;
    try {
      child = this.spawnFn(executable, args, {
        cwd: this.options.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      throw new Error(`Agent RPC 启动失败：${err instanceof Error ? err.message : String(err)}`);
    }
    this.child = child;
    this.buffer = "";
    this.stderrText = "";
    this.startupError = null;
    this.decoder = new StringDecoder("utf8");

    child.on("error", (error) => {
      const failure = new Error(`Agent RPC 启动失败：${error.message}`);
      if (!this.started) this.startupError = failure;
      this.handleProcessFailure(failure);
    });
    child.on("close", (code, signal) => {
      const detail = this.stderrText.trim().slice(-300);
      const message = `Agent RPC 进程已退出（${code !== null ? `退出码 ${code}` : `信号 ${signal ?? "unknown"}`}）${detail ? `：${detail}` : ""}`;
      this.handleProcessClosed(message);
    });

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
      if (text) this.consumeStdout(text);
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (!text) return;
      this.stderrText = `${this.stderrText}${text}`.slice(-8000);
      if (this.activeRun?.handlers.onStderr) this.activeRun.handlers.onStderr(text);
    });

    try {
      if (this.startupError) throw this.startupError;
      const response = await this.sendCommand({ type: "get_state" }, timeoutMs);
      if (!response.success) throw new Error(response.error || "get_state 握手失败");
      const state = asRecord(response.data);
      if (typeof state.sessionId === "string") this.sessionId = state.sessionId;
      if (!this.sessionId) this.sessionId = this.options.agentSessionId ?? "";
      this.started = true;
      return this.sessionId;
    } catch (err) {
      this.cleanupChild();
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  /** Sends a command and waits for its correlated response. */
  sendCommand(
    command: Record<string, unknown>,
    timeoutMs = this.options.promptResponseTimeoutMs ?? 30000,
  ): Promise<{ success: boolean; data?: unknown; error?: string; command?: string }> {
    return new Promise((resolve, reject) => {
      const child = this.child;
      if (!child?.stdin) {
        reject(new Error("Agent RPC 进程未运行"));
        return;
      }
      const id = typeof command.id === "string" && command.id
        ? command.id
        : `rpc-${++this.sequence}`;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC 命令超时（${command.type ?? "unknown"}，${Math.round(timeoutMs / 1000)} 秒）`));
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, {
        timer,
        resolve: (data) => resolve(asRecord(data) as { success: boolean; data?: unknown; error?: string; command?: string }),
        reject,
      });
      try {
        child.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`写入 RPC 命令失败：${err instanceof Error ? err.message : String(err)}`));
      }
    });
  }

  /** Requests session state via get_state. */
  async getState(timeoutMs?: number): Promise<Record<string, unknown>> {
    if (!this.started) await this.start();
    const response = await this.sendCommand({ type: "get_state" }, timeoutMs);
    if (!response.success) throw new Error(response.error || "get_state 失败");
    return asRecord(response.data);
  }

  /** Sends an abort command for the active run. */
  abort(): void {
    if (!this.child?.stdin) return;
    if (this.activeRun) this.activeRun.aborted = true;
    try {
      this.child.stdin.write(`${JSON.stringify({ type: "abort" })}\n`);
    } catch {
      // Process may already be closing.
    }
  }

  /** Runs one prompt and resolves when agent_settled arrives. */
  async prompt(
    message: string,
    handlers: RpcRunHandlers = {},
    options: RpcRunOptions = {},
  ): Promise<RpcPromptResult> {
    if (!this.started) await this.start();
    if (!this.child) throw new Error("Agent RPC 进程未运行");
    if (this.activeRun) throw new Error("已有正在运行的 Agent 请求");
    const clean = typeof message === "string" ? message.trim() : "";
    if (!clean) throw new Error("提示内容不能为空");
    if (options.signal?.aborted) {
      return {
        ok: false,
        text: "",
        finalText: "",
        aborted: true,
        error: "",
        toolSteps: 0,
        sessionId: this.sessionId,
        parsedEvents: 0,
        parseErrors: 0,
      };
    }

    return new Promise<RpcPromptResult>((resolve, reject) => {
      const timeoutMs = Math.max(1000, options.timeoutMs ?? this.options.defaultTimeoutMs ?? this.defaultTimeoutMs);
      const maxSteps = options.maxToolSteps ?? this.maxToolSteps;
      const timer = setTimeout(() => {
        const run = this.activeRun;
        if (!run) return;
        run.error = `Agent 运行超时（${Math.round(timeoutMs / 1000)} 秒）`;
        this.abort();
        this.finishRun(run, { aborted: true });
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();

      const run: ActiveRun = {
        text: "",
        finalText: "",
        aborted: false,
        error: "",
        toolSteps: 0,
        parsedEvents: 0,
        parseErrors: 0,
        startedAt: this.now(),
        promptAccepted: false,
        toolStarts: new Map(),
        handlers,
        timer,
        resolve,
        reject,
      };
      const onAbort = () => {
        this.abort();
      };
      if (options.signal) {
        if (options.signal.aborted) {
          run.aborted = true;
        } else {
          options.signal.addEventListener("abort", onAbort, { once: true });
          run.cleanupSignal = () => options.signal?.removeEventListener("abort", onAbort);
        }
      }
      this.activeRun = run;

      const commandId = `prompt-${++this.sequence}`;
      const pendingKey = commandId;
      const responseTimer = setTimeout(() => {
        this.pending.delete(pendingKey);
        if (this.activeRun === run) {
          this.failActiveRun(new Error("等待 RPC prompt 响应超时"));
        }
      }, this.options.promptResponseTimeoutMs ?? 30000);
      if (typeof responseTimer.unref === "function") responseTimer.unref();
      this.pending.set(pendingKey, {
        timer: responseTimer,
        resolve: (data) => {
          const response = asRecord(data) as { success?: boolean; error?: string; data?: Record<string, unknown> };
          if (response.success === false) {
            this.failActiveRun(new Error(response.error || "RPC prompt 被拒绝"));
            return;
          }
          run.promptAccepted = true;
          const disposition = String(asRecord(response.data).disposition ?? "");
          if (disposition === "handled" && this.activeRun === run) {
            this.finishRun(run, { aborted: false });
          }
        },
        reject: (error) => {
          this.failActiveRun(error);
        },
      });
      try {
        this.child!.stdin?.write(`${JSON.stringify({ id: commandId, type: "prompt", message: clean })}\n`);
      } catch (err) {
        clearTimeout(responseTimer);
        this.pending.delete(pendingKey);
        this.failActiveRun(new Error(`发送 prompt 失败：${err instanceof Error ? err.message : String(err)}`));
      }
    });
  }

  private failActiveRun(error: Error): void {
    const run = this.activeRun;
    if (!run) return;
    this.finishRun(run, { error: error.message }, true);
  }

  private finishRun(
    run: ActiveRun,
    override: { aborted?: boolean; error?: string } = {},
    rejectWithError = false,
  ): void {
    if (this.activeRun !== run) return;
    this.activeRun = null;
    clearTimeout(run.timer);
    run.cleanupSignal?.();
    if (override.aborted !== undefined) run.aborted = override.aborted;
    if (override.error !== undefined) run.error = override.error;
    const result: RpcPromptResult = {
      ok: !run.error && !run.aborted,
      text: run.finalText || run.text,
      finalText: run.finalText,
      aborted: run.aborted,
      error: run.error,
      toolSteps: run.toolSteps,
      sessionId: this.sessionId,
      parsedEvents: run.parsedEvents,
      parseErrors: run.parseErrors,
    };
    if (rejectWithError) {
      const error = new Error(run.error || "Agent RPC 请求失败");
      run.reject(error);
    } else {
      run.resolve(result);
    }
  }

  private consumeStdout(text: string): void {
    this.buffer += text;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const rawLine = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.trim() !== "") this.handleLine(line);
      index = this.buffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    let record: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line) as unknown;
      record = asRecord(parsed);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (this.activeRun) {
        this.activeRun.parseErrors += 1;
        this.activeRun.handlers.onParseError?.(line, error);
      }
      return;
    }
    if (this.activeRun) this.activeRun.parsedEvents += 1;
    this.handleRecord(record);
  }

  private handleRecord(record: Record<string, unknown>): void {
    const type = String(record.type ?? "");
    if (type === "response") {
      const id = typeof record.id === "string" ? record.id : "";
      if (id) {
        const pending = this.pending.get(id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(id);
          if (record.success === false) {
            pending.reject(new Error(String(record.error ?? "RPC 命令失败")));
          } else {
            pending.resolve(record);
          }
          return;
        }
      }
      if (record.success === false) {
        const error = new Error(String(record.error ?? "RPC 协议解析失败"));
        if (this.activeRun) this.activeRun.error = error.message;
      }
      return;
    }
    if (type === "extension_ui_request") {
      this.handleExtensionUiRequest(record);
      return;
    }
    const run = this.activeRun;
    if (!run) return;
    const handlers = run.handlers;
    handlers.onEvent?.(record);
    switch (type) {
      case "message_update": {
        const update = asRecord(record.assistantMessageEvent);
        const updateType = String(update.type ?? "");
        if (updateType === "text_delta" && typeof update.delta === "string") {
          run.text += update.delta;
          handlers.onTextDelta?.(update.delta, run.text);
        } else if (updateType === "text_end" && typeof update.content === "string") {
          // Authoritative end of a text block; keep accumulated text if it ended with this content.
          if (!run.text.endsWith(update.content)) {
            run.text = update.content;
          }
        } else if (updateType === "error") {
          const reason = String(update.reason ?? update.error ?? "");
          if (reason) run.error = reason;
        }
        break;
      }
      case "message_end": {
        const message = asRecord(record.message);
        if (message.role === "assistant") {
          const text = extractContentText(message.content);
          if (text) {
            run.finalText = text;
            if (!run.text) run.text = text;
          }
          const stopReason = String(message.stopReason ?? "");
          if (stopReason === "error") {
            run.error = String(message.errorMessage ?? run.error ?? "模型调用失败");
          } else if (stopReason === "aborted") {
            run.aborted = true;
          }
        }
        break;
      }
      case "tool_execution_start": {
        const id = String(record.toolCallId ?? `tool-${++this.sequence}`);
        const rawName = String(record.toolName ?? "");
        const name = normalizeToolName(rawName, rawName || "unknown");
        const args = record.args;
        let argsText = "";
        try {
          argsText = typeof args === "string" ? args : JSON.stringify(args ?? {});
        } catch {
          argsText = String(args ?? "");
        }
        run.toolSteps += 1;
        run.toolStarts.set(id, { name, rawName, args, argsText, startedAt: this.now() });
        const startEvent: RpcToolStartEvent = { id, name, rawName, args, argsText };
        handlers.onToolStart?.(startEvent);
        if (run.toolSteps > (this.options.maxToolSteps ?? this.maxToolSteps)) {
          const limit = this.options.maxToolSteps ?? this.maxToolSteps;
          const errorText = `工具调用超过单轮最大步数限制（${limit} 步），已中止`;
          run.error = errorText;
          handlers.onToolEnd?.({
            id,
            name,
            rawName,
            args,
            argsText,
            text: errorText,
            isError: true,
            durationMs: 0,
            details: { status: "stopped" },
          });
          this.abort();
          this.finishRun(run, { error: errorText, aborted: true });
        }
        break;
      }
      case "tool_execution_update": {
        const id = String(record.toolCallId ?? "");
        const start = run.toolStarts.get(id);
        const rawName = String(record.toolName ?? start?.rawName ?? "");
        const name = normalizeToolName(rawName, start?.name ?? rawName);
        const partial = asRecord(record.partialResult);
        const text = extractContentText(partial.content);
        handlers.onToolUpdate?.({ id, name, rawName, text });
        break;
      }
      case "tool_execution_end": {
        const id = String(record.toolCallId ?? "");
        const start = run.toolStarts.get(id);
        const rawName = String(record.toolName ?? start?.rawName ?? "");
        const name = normalizeToolName(rawName, start?.name ?? rawName);
        const result = asRecord(record.result);
        const text = extractContentText(result.content) || String(result.error ?? "");
        const details = asRecord(result.details);
        const durationRaw = Number(record.durationMs);
        const durationMs = Number.isFinite(durationRaw)
          ? Math.max(0, durationRaw)
          : Math.max(0, this.now() - (start?.startedAt ?? this.now()));
        handlers.onToolEnd?.({
          id,
          name,
          rawName,
          args: start?.args,
          argsText: start?.argsText,
          text,
          isError: record.isError === true,
          durationMs,
          details,
        });
        break;
      }
      case "extension_error": {
        const message = String(record.error ?? "扩展执行出错");
        if (!run.error) run.error = `扩展错误：${message}`;
        break;
      }
      case "agent_end": {
        if (!run.finalText && Array.isArray(record.messages)) {
          for (let i = record.messages.length - 1; i >= 0; i -= 1) {
            const msg = asRecord(record.messages[i]);
            if (msg.role === "assistant") {
              const text = extractContentText(msg.content);
              if (text) {
                run.finalText = text;
                if (!run.text) run.text = text;
                break;
              }
            }
          }
        }
        break;
      }
      case "agent_settled": {
        const aborted = record.aborted === true || run.aborted;
        this.finishRun(run, { aborted });
        break;
      }
      default:
        break;
    }
  }

  private handleExtensionUiRequest(record: Record<string, unknown>): void {
    const id = String(record.id ?? "");
    const method = String(record.method ?? "");
    const run = this.activeRun;
    let response: unknown = undefined;
    if (run?.handlers.onExtensionUiRequest) {
      try {
        response = run.handlers.onExtensionUiRequest(record);
      } catch {
        response = undefined;
      }
    }
    const isDialog = method === "select" || method === "confirm" || method === "input" || method === "editor";
    if (!isDialog || !id || !this.child?.stdin) return;
    let payload: Record<string, unknown>;
    if (response && typeof response === "object" && !Array.isArray(response)) {
      payload = { type: "extension_ui_response", id, ...(response as Record<string, unknown>) };
    } else if (method === "confirm") {
      payload = { type: "extension_ui_response", id, cancelled: true };
    } else {
      payload = { type: "extension_ui_response", id, cancelled: true };
    }
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // Ignore; process may be closing.
    }
  }

  private handleProcessFailure(error: Error): void {
    if (!this.started) this.startupError = error;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
    if (this.activeRun) {
      this.failActiveRun(error);
    }
  }

  private handleProcessClosed(message: string): void {
    const hadStarted = this.started;
    this.started = false;
    this.child = null;
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    const error = new Error(message);
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
    if (this.activeRun) {
      const run = this.activeRun;
      if (run.aborted) {
        this.finishRun(run, { aborted: true });
      } else {
        this.failActiveRun(error);
      }
    }
  }

  private cleanupChild(): void {
    const child = this.child;
    this.child = null;
    this.started = false;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Agent RPC 客户端已清理"));
      this.pending.delete(id);
    }
    if (!child) return;
    try {
      child.stdin?.end?.();
    } catch {
      // ignore
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    if (this.killTimer) clearTimeout(this.killTimer);
    this.killTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 800);
    if (typeof this.killTimer.unref === "function") this.killTimer.unref();
  }

  /** Terminates the child process and settles any active run as aborted. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.activeRun) {
      const run = this.activeRun;
      run.aborted = true;
      this.finishRun(run, { aborted: true });
    }
    this.cleanupChild();
  }
}
