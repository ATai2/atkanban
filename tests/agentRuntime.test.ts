import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { describe, it } from "node:test";

import {
  AgentRuntime,
  AGENT_SYSTEM_PROMPT,
  buildAgentPrompt,
  ensurePiExtensionFile,
  removePiExtensionFile,
  type AgentRunRequest,
} from "../src/agent/agentRuntime";
import { AgentToolExecutor, type ToolApprovalRequest } from "../src/agent/kbTools";
import type { RpcProcessLike, RpcSpawnFn, RpcToolEndEvent, RpcToolStartEvent } from "../src/agent/rpcRuntime";
import { buildSnapshot } from "../src/kb/scope";
import type { VaultLike } from "../src/kb/writer";
import type { KbSnapshot } from "../src/types";

class FakeProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly written: Record<string, unknown>[] = [];
  readonly killSignals: Array<NodeJS.Signals | undefined> = [];
  stdinEnded = false;
  readonly stdin = new Writable({
    write: (chunk, _encoding, callback) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          this.written.push(JSON.parse(line) as Record<string, unknown>);
        } catch {
          this.written.push({ raw: line });
        }
      }
      callback();
    },
  });
  constructor() {
    super();
    const stdinAny = this.stdin as unknown as { end: (...args: unknown[]) => unknown };
    const original = stdinAny.end.bind(this.stdin);
    stdinAny.end = (...args: unknown[]) => {
      this.stdinEnded = true;
      return original(...args);
    };
  }
  kill(signal?: NodeJS.Signals): boolean {
    this.killSignals.push(signal);
    return true;
  }
  emitLine(record: unknown): void {
    this.stdout.write(`${JSON.stringify(record)}\n`);
  }
}

const flush = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

class TinyVault implements VaultLike {
  readonly files = new Map<string, string>();
  async read(p: string): Promise<string> {
    const value = this.files.get(p);
    if (value === undefined) throw new Error(`文件不存在：${p}`);
    return value;
  }
  async process(p: string, fn: (content: string) => string): Promise<string> {
    const before = this.files.get(p);
    if (before === undefined) throw new Error(`文件不存在：${p}`);
    const next = fn(before);
    this.files.set(p, next);
    return next;
  }
  async create(p: string, content: string): Promise<void> {
    if (this.files.has(p)) throw new Error(`文件已存在：${p}`);
    this.files.set(p, content);
  }
  exists(p: string): boolean {
    return this.files.has(p);
  }
  async trash(p: string): Promise<string> {
    const value = this.files.get(p);
    if (value === undefined) throw new Error(`文件不存在：${p}`);
    this.files.delete(p);
    const target = `.trash/${p}`;
    this.files.set(target, value);
    return target;
  }
}

const NOTE = [
  "---",
  "id: task-agent-001",
  "type: task",
  "title: Agent 循环测试",
  "status: todo",
  "schema_version: 1.0",
  "---",
  "",
  "手写正文保留。",
  "",
].join("\n");

async function setupRuntime(options: {
  promptScript?: (ctx: {
    child: FakeProcess;
    promptCommand: Record<string, unknown>;
    env: NodeJS.ProcessEnv;
  }) => Promise<void>;
  executeScript?: (name: string, args: unknown) => Promise<{ ok: boolean; status: any; text: string; error?: string }>;
} = {}) {
  const vault = new TinyVault();
  vault.files.set("02_任务/agent-001.md", NOTE);
  let snapshot: KbSnapshot = buildSnapshot([...vault.files.keys()], { read: (p) => vault.files.get(p) ?? null });
  const approvals: ToolApprovalRequest[] = [];
  let decision: "allow" | "deny" = "allow";
  const executor = new AgentToolExecutor({
    vault,
    getSnapshot: () => snapshot,
    refresh: () => {
      snapshot = buildSnapshot([...vault.files.keys()], { read: (p) => vault.files.get(p) ?? null });
    },
  });
  const children: FakeProcess[] = [];
  let spawnCount = 0;
  const spawn: RpcSpawnFn = (command, args, spawnOptions) => {
    spawnCount += 1;
    const child = new FakeProcess();
    children.push(child);
    void (async () => {
      await flush();
      const getState = child.written.find((item) => item.type === "get_state") as Record<string, unknown> | undefined;
      if (getState) {
        child.emitLine({
          id: getState.id,
          type: "response",
          command: "get_state",
          success: true,
          data: { sessionId: `pi-session-${spawnCount}` },
        });
      }
      let handled = 0;
      for (let guard = 0; guard < 1000; guard += 1) {
        if (child.killSignals.length > 0) break;
        const prompts = child.written.filter((item) => item.type === "prompt") as Record<string, unknown>[];
        if (prompts.length > handled) {
          const promptCommand = prompts[handled++];
          child.emitLine({
            id: promptCommand.id,
            type: "response",
            command: "prompt",
            success: true,
            data: { disposition: "started" },
          });
          const script = options.promptScript;
          if (script) {
            void script({ child, promptCommand, env: spawnOptions.env });
          } else {
            child.emitLine({
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: "默认回答" },
            });
            child.emitLine({
              type: "message_end",
              message: { role: "assistant", content: [{ type: "text", text: "默认回答" }], stopReason: "stop" },
            });
            child.emitLine({ type: "agent_settled", aborted: false });
          }
        }
        await flush(4);
      }
    })();
    return child as unknown as RpcProcessLike;
  };
  const runtime = new AgentRuntime({
    cliPath: "/fake/pi",
    cwd: "/vault",
    extensionPath: "/tmp/ext.js",
    spawn,
    executeTool: (name, args, ctx) => {
      if (options.executeScript) {
        const result = options.executeScript(name, args);
        return result as any;
      }
      return executor.execute(name, args, ctx);
    },
    idleTimeoutMs: 60_000,
  });
  await runtime.start();
  const baseRequest = (overrides: Partial<AgentRunRequest> = {}): AgentRunRequest => ({
    chatSessionId: "sess-1",
    question: "把 Agent 循环测试的状态改为 doing",
    permissionMode: "ask",
    requestApproval: async (req) => {
      approvals.push(req);
      return decision;
    },
    ...overrides,
  });
  return {
    runtime,
    vault,
    executor,
    children,
    approvals,
    baseRequest,
    get spawnCount() { return spawnCount; },
    setDecision(next: "allow" | "deny") { decision = next; },
    getSnapshot: () => snapshot,
  };
}

describe("AgentRuntime orchestration", () => {
  it("builds prompts with permission mode, scope, focus and recent history", () => {
    const prompt = buildAgentPrompt({
      question: "帮我整理阻塞项",
      permissionMode: "ask",
      scope: ["00_Inbox/", "02_任务/"],
      entryCount: 5,
      focus: { ref: "task-1", title: "任务一", path: "02_任务/task-1.md" },
      history: [
        { role: "user", text: "之前的问题" },
        { role: "assistant", text: "之前的回答" },
      ],
    });
    assert.match(prompt, /当前权限模式：询问/);
    assert.match(prompt, /白名单目录：00_Inbox\/ 02_任务\//);
    assert.match(prompt, /当前知识库快照：5 条记录卡/);
    assert.match(prompt, /当前聚焦笔记：任务一/);
    assert.match(prompt, /之前的问题/);
    assert.match(prompt, /帮我整理阻塞项/);
    assert.match(AGENT_SYSTEM_PROMPT, /kb_update_fields/);
    assert.match(AGENT_SYSTEM_PROMPT, /严禁声称已成功写入/);
  });

  it("requires approval, executes through the bridge, streams events and persists agent session id", async () => {
    const harness = await setupRuntime({
      promptScript: async ({ child, env }) => {
        const bridgeUrl = String(env.ATKANBAN_BRIDGE_URL);
        const token = String(env.ATKANBAN_BRIDGE_TOKEN);
        assert.ok(bridgeUrl.startsWith("http://127.0.0.1:"));
        assert.ok(token.length > 10);
        child.emitLine({
          type: "tool_execution_start",
          toolCallId: "call-1",
          toolName: "kb_update_fields",
          args: { path: "02_任务/agent-001.md", fields: { status: "doing" } },
        });
        const response = await fetch(`${bridgeUrl}/tool`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "kb.update_fields",
            args: { path: "02_任务/agent-001.md", fields: { status: "doing" } },
            toolCallId: "call-1",
          }),
        });
        const payload = await response.json() as Record<string, any>;
        assert.equal(payload.ok, true, payload.error);
        child.emitLine({
          type: "tool_execution_end",
          toolCallId: "call-1",
          toolName: "kb_update_fields",
          result: {
            content: [{ type: "text", text: payload.text }],
            details: {
              status: payload.status,
              path: payload.path,
              operation: payload.operation,
              preview: payload.preview,
              ...(payload.details ?? {}),
            },
          },
          isError: false,
          durationMs: 12,
        });
        child.emitLine({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "已更新状态为 doing。" },
        });
        child.emitLine({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "已更新状态为 doing。" }], stopReason: "stop" },
        });
        child.emitLine({ type: "agent_settled", aborted: false });
      },
    });
    const toolStarts: RpcToolStartEvent[] = [];
    const toolEnds: RpcToolEndEvent[] = [];
    const textDeltas: string[] = [];
    const sessionIds: string[] = [];
    const result = await harness.runtime.run(harness.baseRequest({
      onToolStart: (event) => toolStarts.push(event),
      onToolEnd: (event) => toolEnds.push(event),
      onTextDelta: (delta) => textDeltas.push(delta),
      onAgentSessionId: (id) => sessionIds.push(id),
    }));
    assert.equal(result.ok, true, result.error);
    assert.equal(result.startupFailed, false);
    assert.equal(result.text, "已更新状态为 doing。");
    assert.equal(result.toolSteps, 1);
    assert.equal(result.hadToolCalls, true);
    assert.equal(harness.approvals.length, 1);
    assert.equal(harness.approvals[0].name, "kb.update_fields");
    assert.equal(harness.approvals[0].path, "02_任务/agent-001.md");
    assert.match(harness.approvals[0].preview ?? "", /status: todo/);
    assert.match(harness.vault.files.get("02_任务/agent-001.md")!, /status: doing/);
    assert.match(harness.vault.files.get("02_任务/agent-001.md")!, /手写正文保留/);
    assert.equal(toolStarts[0].name, "kb.update_fields");
    assert.equal(toolEnds[0].name, "kb.update_fields");
    assert.equal(toolEnds[0].details.path, "02_任务/agent-001.md");
    assert.equal(textDeltas.join(""), "已更新状态为 doing。");
    assert.ok(sessionIds.includes("pi-session-1"));
    assert.equal(result.agentSessionId, "pi-session-1");
    const promptCommand = harness.children[0].written.find((item) => item.type === "prompt") as Record<string, unknown>;
    assert.match(String(promptCommand.message), /当前权限模式：询问/);
    assert.match(String(promptCommand.message), /把 Agent 循环测试的状态改为 doing/);
    const args = await harness.children[0].written.find((item) => item.type === "get_state");
    assert.ok(args);
    assert.ok(harness.children[0].written.length > 0);
    await harness.runtime.disposeAll();
  });

  it("returns denial to the model without modifying files when user rejects", async () => {
    const harness = await setupRuntime({
      promptScript: async ({ child, env }) => {
        child.emitLine({
          type: "tool_execution_start",
          toolCallId: "call-deny",
          toolName: "kb_update_fields",
          args: { path: "02_任务/agent-001.md", fields: { status: "done" } },
        });
        const response = await fetch(`${String(env.ATKANBAN_BRIDGE_URL)}/tool`, {
          method: "POST",
          headers: { Authorization: `Bearer ${String(env.ATKANBAN_BRIDGE_TOKEN)}` },
          body: JSON.stringify({
            name: "kb.update_fields",
            args: { path: "02_任务/agent-001.md", fields: { status: "done" } },
            toolCallId: "call-deny",
          }),
        });
        const payload = await response.json() as Record<string, any>;
        assert.equal(payload.ok, false);
        assert.equal(payload.status, "denied");
        assert.match(payload.error, /拒绝/);
        child.emitLine({
          type: "tool_execution_end",
          toolCallId: "call-deny",
          toolName: "kb_update_fields",
          result: { content: [{ type: "text", text: payload.error }], details: { status: payload.status } },
          isError: true,
        });
        child.emitLine({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "已取消，未修改文件。" }], stopReason: "stop" },
        });
        child.emitLine({ type: "agent_settled", aborted: false });
      },
    });
    harness.setDecision("deny");
    const result = await harness.runtime.run(harness.baseRequest());
    assert.equal(result.ok, true, result.error);
    assert.equal(result.text, "已取消，未修改文件。");
    assert.equal(harness.vault.files.get("02_任务/agent-001.md"), NOTE);
    await harness.runtime.disposeAll();
  });

  it("forwards read-only and auto-edit permission modes into bridge tool execution", async () => {
    const makeScript = (expectedMode: string) => async ({ child, env }: { child: FakeProcess; env: NodeJS.ProcessEnv }) => {
      child.emitLine({
        type: "tool_execution_start",
        toolCallId: "call-mode",
        toolName: "kb_update_fields",
        args: { path: "02_任务/agent-001.md", fields: { status: "doing" } },
      });
      const response = await fetch(`${String(env.ATKANBAN_BRIDGE_URL)}/tool`, {
        method: "POST",
        headers: { Authorization: `Bearer ${String(env.ATKANBAN_BRIDGE_TOKEN)}` },
        body: JSON.stringify({
          name: "kb.update_fields",
          args: { path: "02_任务/agent-001.md", fields: { status: "doing" } },
          toolCallId: "call-mode",
        }),
      });
      const payload = await response.json() as Record<string, any>;
      if (expectedMode === "read-only") {
        assert.equal(payload.ok, false);
        assert.equal(payload.status, "denied");
        assert.match(payload.error, /只读模式/);
      } else {
        assert.equal(payload.ok, true, payload.error);
      }
      child.emitLine({
        type: "tool_execution_end",
        toolCallId: "call-mode",
        toolName: "kb_update_fields",
        result: { content: [{ type: "text", text: payload.ok ? payload.text : payload.error }], details: { status: payload.status } },
        isError: !payload.ok,
      });
      child.emitLine({
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" },
      });
      child.emitLine({ type: "agent_settled", aborted: false });
    };

    const readOnlyHarness = await setupRuntime({ promptScript: makeScript("read-only") });
    const readOnlyResult = await readOnlyHarness.runtime.run(readOnlyHarness.baseRequest({
      chatSessionId: "sess-readonly",
      permissionMode: "read-only",
    }));
    assert.equal(readOnlyResult.ok, true, readOnlyResult.error);
    assert.equal(readOnlyHarness.approvals.length, 0);
    assert.equal(readOnlyHarness.vault.files.get("02_任务/agent-001.md"), NOTE);
    await readOnlyHarness.runtime.disposeAll();

    const autoHarness = await setupRuntime({ promptScript: makeScript("auto-edit") });
    const autoResult = await autoHarness.runtime.run(autoHarness.baseRequest({
      chatSessionId: "sess-auto",
      permissionMode: "auto-edit",
    }));
    assert.equal(autoResult.ok, true, autoResult.error);
    assert.equal(autoHarness.approvals.length, 0);
    assert.match(autoHarness.vault.files.get("02_任务/agent-001.md")!, /status: doing/);
    await autoHarness.runtime.disposeAll();
  });

  it("reuses one process per chat session and reports startup failures for fallback", async () => {
    const harness = await setupRuntime();
    const req = harness.baseRequest();
    const first = await harness.runtime.run(req);
    const second = await harness.runtime.run(req);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(harness.spawnCount, 1);
    assert.equal(harness.runtime.activeSessionCount(), 1);
    harness.runtime.releaseSession("sess-1");
    assert.equal(harness.runtime.activeSessionCount(), 0);
    assert.ok(harness.children[0].killSignals.includes("SIGTERM"));
    await harness.runtime.disposeAll();

    const failing = new AgentRuntime({
      cliPath: "/missing/pi",
      cwd: "/vault",
      extensionPath: "/tmp/ext.js",
      spawn: () => {
        const child = new FakeProcess();
        queueMicrotask(() => child.emit("error", new Error("spawn ENOENT")));
        return child as unknown as RpcProcessLike;
      },
      executeTool: async () => ({ ok: true, status: "success", text: "ok" }),
    });
    await failing.start();
    const failed = await failing.run({ chatSessionId: "s-fail", question: "hi", permissionMode: "ask", requestApproval: async () => "allow" });
    assert.equal(failed.ok, false);
    assert.equal(failed.startupFailed, true);
    assert.match(failed.error, /spawn ENOENT/);
    await failing.disposeAll();
  });

  it("aborts the RPC process when the run signal aborts", async () => {
    let scriptStartedResolve!: () => void;
    const scriptStarted = new Promise<void>((resolve) => { scriptStartedResolve = resolve; });
    const harness = await setupRuntime({
      promptScript: async ({ child }) => {
        scriptStartedResolve();
        await new Promise((resolve) => setTimeout(resolve, 5000));
        child.emitLine({ type: "agent_settled", aborted: true });
      },
    });
    const controller = new AbortController();
    const runPromise = harness.runtime.run(harness.baseRequest({
      chatSessionId: "sess-abort",
      signal: controller.signal,
    }));
    await scriptStarted;
    controller.abort();
    const result = await runPromise;
    assert.equal(result.aborted, true);
    assert.equal(harness.runtime.activeSessionCount(), 0);
    assert.ok(harness.children[0].killSignals.includes("SIGTERM"));
    await harness.runtime.disposeAll();
  });

  it("writes, updates and cleans up the bundled extension file", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "atkanban-runtime-"));
    try {
      const file = await ensurePiExtensionFile(dir);
      assert.equal(path.basename(file), "atkanban-pi-extension.js");
      const content = await readFile(file, "utf8");
      assert.match(content, /kb_list_scope/);
      assert.equal(await ensurePiExtensionFile(dir), file);
      await removePiExtensionFile(file);
      await assert.rejects(() => readFile(file, "utf8"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("AgentRuntime native tool approvals", () => {
  async function runApprovalCalls(
    mode: "ask" | "read-only" | "auto-edit" | "full-access",
    calls: Array<{ toolName: string; args?: Record<string, unknown> }>,
    decision: "allow" | "deny" = "allow",
  ) {
    const results: Array<Record<string, any>> = [];
    const harness = await setupRuntime({
      promptScript: async ({ child, env }) => {
        for (const item of calls) {
          const response = await fetch(`${String(env.ATKANBAN_BRIDGE_URL)}/approve`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${String(env.ATKANBAN_BRIDGE_TOKEN)}`,
            },
            body: JSON.stringify({ toolName: item.toolName, args: item.args ?? {}, toolCallId: `call-${item.toolName}` }),
          });
          results.push(await response.json() as Record<string, any>);
        }
        child.emitLine({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" },
        });
        child.emitLine({ type: "agent_settled", aborted: false });
      },
    });
    harness.setDecision(decision);
    const result = await harness.runtime.run(
      harness.baseRequest({ chatSessionId: `sess-native-${mode}`, permissionMode: mode }),
    );
    assert.equal(result.ok, true, result.error);
    const approvals = [...harness.approvals];
    await harness.runtime.disposeAll();
    return { results, approvals };
  }

  it("ask mode auto-allows reads and asks before native write/edit/bash", async () => {
    const { results, approvals } = await runApprovalCalls("ask", [
      { toolName: "read", args: { path: "02_任务/agent-001.md" } },
      { toolName: "bash", args: { command: "echo hi" } },
      { toolName: "write", args: { path: "note.md", content: "hello world" } },
      { toolName: "edit", args: { path: "note.md", edits: [{ oldText: "a", newText: "b" }] } },
    ], "allow");
    assert.deepEqual(results.map((r) => r.allow), [true, true, true, true]);
    assert.equal(approvals.length, 3);
    assert.equal(approvals[0].name, "bash");
    assert.match(approvals[0].preview ?? "", /\$ echo hi/);
    assert.equal(approvals[1].name, "write");
    assert.match(approvals[1].preview ?? "", /hello world/);
    assert.equal(approvals[2].name, "edit");
    assert.match(approvals[2].preview ?? "", /- a\n\+ b/);
  });

  it("ask mode returns deny reason and blocks native tools when user denies", async () => {
    const { results, approvals } = await runApprovalCalls("ask", [
      { toolName: "bash", args: { command: "rm -rf /tmp/x" } },
    ], "deny");
    assert.equal(results[0].allow, false);
    assert.match(results[0].reason, /拒绝执行/);
    assert.equal(approvals.length, 1);
  });

  it("read-only allows native read tools and blocks write/edit/bash without approvals", async () => {
    const { results, approvals } = await runApprovalCalls("read-only", [
      { toolName: "read", args: { path: "README.md" } },
      { toolName: "grep", args: { pattern: "x" } },
      { toolName: "write", args: { path: "note.md", content: "x" } },
      { toolName: "edit", args: { path: "note.md", edits: [] } },
      { toolName: "bash", args: { command: "ls" } },
    ]);
    assert.deepEqual(results.map((r) => r.allow), [true, true, false, false, false]);
    assert.match(results[2].reason, /只读模式/);
    assert.equal(approvals.length, 0);
  });

  it("auto-edit allows native write/edit without approvals but still asks for bash", async () => {
    const allowed = await runApprovalCalls("auto-edit", [
      { toolName: "write", args: { path: "note.md", content: "x" } },
      { toolName: "edit", args: { path: "note.md", edits: [{ oldText: "x", newText: "y" }] } },
    ]);
    assert.deepEqual(allowed.results.map((r) => r.allow), [true, true]);
    assert.equal(allowed.approvals.length, 0);

    const bash = await runApprovalCalls("auto-edit", [
      { toolName: "bash", args: { command: "ls" } },
    ], "deny");
    assert.equal(bash.results[0].allow, false);
    assert.equal(bash.approvals.length, 1);
  });

  it("full-access allows all native and unknown/MCP tools without approvals", async () => {
    const { results, approvals } = await runApprovalCalls("full-access", [
      { toolName: "bash", args: { command: "ls" } },
      { toolName: "write", args: { path: "note.md", content: "x" } },
      { toolName: "mcp__demo__search", args: { query: "x" } },
    ]);
    assert.deepEqual(results.map((r) => r.allow), [true, true, true]);
    assert.equal(approvals.length, 0);
  });
});
