import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, it } from "node:test";

import {
  PiRpcClient,
  buildAgentRpcArgs,
  extractContentText,
  type RpcProcessLike,
  type RpcRunHandlers,
  type RpcSpawnFn,
} from "../src/agent/rpcRuntime";

class FakeRpcProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly written: Record<string, unknown>[] = [];
  readonly killSignals: Array<NodeJS.Signals | undefined> = [];
  stdinEnded = false;
  readonly stdin = new Writable({
    write: (chunk, _encoding, callback) => {
      const text = chunk.toString("utf8");
      for (const line of text.split("\n")) {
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
  private readonly innerStdin = this.stdin as unknown as { end: () => void };
  constructor() {
    super();
    const originalEnd = this.innerStdin.end.bind(this.stdin);
    this.innerStdin.end = (...args: unknown[]) => {
      this.stdinEnded = true;
      return (originalEnd as (...a: unknown[]) => unknown)(...args);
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

function makeHarness() {
  const children: FakeRpcProcess[] = [];
  const calls: Array<{ command: string; args: readonly string[]; options: { cwd: string; env: NodeJS.ProcessEnv } }> = [];
  const spawn: RpcSpawnFn = (command, args, options) => {
    const child = new FakeRpcProcess();
    children.push(child);
    calls.push({ command, args, options });
    return child as unknown as RpcProcessLike;
  };
  return { children, calls, spawn };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

async function respondGetState(child: FakeRpcProcess, sessionId = "sess-rpc-1"): Promise<void> {
  await flush();
  const command = child.written.find((item) => item.type === "get_state");
  assert.ok(command, "get_state command not sent");
  child.emitLine({
    id: command.id,
    type: "response",
    command: "get_state",
    success: true,
    data: { sessionId, isStreaming: false },
  });
}

async function startClient(overrides: Partial<ConstructorParameters<typeof PiRpcClient>[0]> = {}) {
  const harness = makeHarness();
  const client = new PiRpcClient({
    cliPath: "/fake/pi",
    extensionPath: "/tmp/atkanban-pi-extension.js",
    cwd: "/vault",
    spawn: harness.spawn,
    ...overrides,
  });
  const startPromise = client.start(2000);
  const child = harness.children[0];
  await respondGetState(child);
  const sessionId = await startPromise;
  return { client, child, harness, sessionId };
}

describe("pi RPC adapter", () => {
  it("builds RPC args with native pi tools enabled and no compensating no-tool flags", () => {
    const args = buildAgentRpcArgs({
      cliPath: "/opt/pi",
      extensionPath: "/plugin/ext.js",
      agentSessionId: "atkanban-agent-sess-1",
      systemPrompt: "系统提示",
    });
    assert.equal(args[0], "/opt/pi");
    for (const flag of ["--mode", "rpc", "--extension", "--tools", "--session-id", "--system-prompt"]) {
      assert.ok(args.includes(flag), `missing ${flag}`);
    }
    for (const flag of ["--no-extensions", "--no-mcp", "--no-builtin-tools", "--no-skills", "--no-context-files", "--no-prompt-templates"]) {
      assert.ok(!args.includes(flag), `unexpected ${flag}`);
    }
    assert.equal(args[args.indexOf("--mode") + 1], "rpc");
    assert.equal(args[args.indexOf("--extension") + 1], "/plugin/ext.js");
    assert.equal(args[args.indexOf("--tools") + 1], "+grep,+find,+ls");
    assert.equal(args[args.indexOf("--session-id") + 1], "atkanban-agent-sess-1");
    assert.equal(args[args.indexOf("--system-prompt") + 1], "系统提示");
    const noSession = buildAgentRpcArgs({ extensionPath: "/plugin/ext.js" });
    assert.ok(noSession.includes("--no-session"));
  });

  it("spawns with safe env plus bridge variables and completes get_state handshake", async () => {
    process.env.TEST_SECRET_FOR_RPC = "must-not-leak";
    const { client, child, harness, sessionId } = await startClient({
      agentSessionId: "atkanban-agent-abc",
      systemPrompt: "只有在必要时才调用工具",
      env: { ATKANBAN_BRIDGE_URL: "http://127.0.0.1:1234", ATKANBAN_BRIDGE_TOKEN: "token-1" },
    });
    assert.equal(sessionId, "sess-rpc-1");
    assert.equal(client.alive, true);
    assert.equal(client.currentSessionId, "sess-rpc-1");
    assert.equal(harness.calls.length, 1);
    const call = harness.calls[0];
    assert.equal(call.command, "/fake/pi");
    assert.equal(call.args[0], "--mode");
    assert.equal(call.options.cwd, "/vault");
    assert.equal(call.options.env.TEST_SECRET_FOR_RPC, undefined);
    assert.equal(call.options.env.ATKANBAN_BRIDGE_URL, "http://127.0.0.1:1234");
    assert.equal(call.options.env.ATKANBAN_BRIDGE_TOKEN, "token-1");
    assert.equal(call.options.env.HOME, process.env.HOME ?? "");
    delete process.env.TEST_SECRET_FOR_RPC;
    const statePromise = client.getState(1000);
    await flush();
    const getState = [...child.written].reverse().find((item) => item.type === "get_state");
    assert.ok(getState);
    child.emitLine({ id: getState.id, type: "response", command: "get_state", success: true, data: { sessionId: "sess-rpc-1", messageCount: 3 } });
    const state = await statePromise;
    assert.equal(state.messageCount, 3);
    client.dispose();
  });

  it("frames JSONL strictly on LF, handles CRLF/split chunks and maps stream/tool events", async () => {
    const { client, child } = await startClient();
    const deltas: string[] = [];
    const toolStarts: any[] = [];
    const toolUpdates: any[] = [];
    const toolEnds: any[] = [];
    const handlers: RpcRunHandlers = {
      onTextDelta: (delta, full) => deltas.push(`${delta}|${full}`),
      onToolStart: (event) => toolStarts.push(event),
      onToolUpdate: (event) => toolUpdates.push(event),
      onToolEnd: (event) => toolEnds.push(event),
    };
    const promise = client.prompt("帮我检查阻塞任务", handlers, { timeoutMs: 5000 });
    await flush();
    const promptCommand = child.written.find((item) => item.type === "prompt");
    assert.ok(promptCommand);
    assert.equal(promptCommand.message, "帮我检查阻塞任务");
    child.emitLine({ id: promptCommand.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });

    // Split one record across chunks and include CRLF plus U+2028 inside a string.
    const line = `${JSON.stringify({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "你好\u2028世界" },
    })}\r\n`;
    const middle = Math.floor(line.length / 2);
    child.stdout.write(line.slice(0, middle));
    await flush();
    child.stdout.write(line.slice(middle));
    await flush();
    child.emitLine({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "！" } });
    child.emitLine({
      type: "tool_execution_start",
      toolCallId: "call-1",
      toolName: "kb_read",
      args: { path: "02_任务/任务.md" },
    });
    child.emitLine({
      type: "tool_execution_update",
      toolCallId: "call-1",
      toolName: "kb_read",
      partialResult: { content: [{ type: "text", text: "读取中" }] },
    });
    child.emitLine({
      type: "tool_execution_end",
      toolCallId: "call-1",
      toolName: "kb_read",
      result: { content: [{ type: "text", text: "结果正文" }], details: { status: "success", path: "02_任务/任务.md" } },
      isError: false,
      durationMs: 42,
    });
    child.emitLine({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "最终回答" }], stopReason: "stop" },
    });
    child.emitLine({ type: "agent_settled", aborted: false });

    const result = await promise;
    assert.equal(result.ok, true);
    assert.equal(result.aborted, false);
    assert.equal(result.error, "");
    assert.equal(result.toolSteps, 1);
    assert.equal(result.text, "最终回答");
    assert.equal(result.finalText, "最终回答");
    assert.equal(result.parsedEvents, 8);
    assert.deepEqual(deltas[0], "你好\u2028世界|你好\u2028世界");
    assert.equal(deltas[1], "！|你好\u2028世界！");
    assert.equal(toolStarts.length, 1);
    assert.equal(toolStarts[0].name, "kb.read");
    assert.equal(toolStarts[0].rawName, "kb_read");
    assert.equal(toolStarts[0].id, "call-1");
    assert.equal(toolStarts[0].args.path, "02_任务/任务.md");
    assert.equal(toolUpdates[0].text, "读取中");
    assert.equal(toolEnds.length, 1);
    assert.equal(toolEnds[0].name, "kb.read");
    assert.equal(toolEnds[0].text, "结果正文");
    assert.equal(toolEnds[0].isError, false);
    assert.equal(toolEnds[0].durationMs, 42);
    assert.equal(toolEnds[0].details.path, "02_任务/任务.md");
    client.dispose();
  });

  it("maps model errors and aborted settled events", async () => {
    const { client, child } = await startClient();
    const failed = client.prompt("报错测试", {}, { timeoutMs: 5000 });
    await flush();
    const prompt1 = child.written.find((item) => item.type === "prompt")!;
    child.emitLine({ id: prompt1.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    child.emitLine({
      type: "message_end",
      message: { role: "assistant", content: [], stopReason: "error", errorMessage: "401 Authentication required" },
    });
    child.emitLine({ type: "agent_settled", aborted: false });
    const failedResult = await failed;
    assert.equal(failedResult.ok, false);
    assert.match(failedResult.error, /Authentication required/);

    const aborted = client.prompt("中止测试", {}, { timeoutMs: 5000 });
    await flush();
    const prompt2 = [...child.written].filter((item) => item.type === "prompt")[1]!;
    child.emitLine({ id: prompt2.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    client.abort();
    await flush();
    assert.ok(child.written.some((item) => item.type === "abort"));
    child.emitLine({ type: "agent_settled", aborted: true });
    const abortedResult = await aborted;
    assert.equal(abortedResult.aborted, true);
    assert.equal(abortedResult.ok, false);
    client.dispose();
  });

  it("aborts when the external signal is aborted and disposes the process", async () => {
    const { client, child } = await startClient();
    const controller = new AbortController();
    const promise = client.prompt("停止我", {}, { timeoutMs: 5000, signal: controller.signal });
    await flush();
    const prompt = child.written.find((item) => item.type === "prompt")!;
    child.emitLine({ id: prompt.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    controller.abort();
    await flush();
    assert.ok(child.written.some((item) => item.type === "abort"));
    child.emitLine({ type: "agent_settled", aborted: true });
    const result = await promise;
    assert.equal(result.aborted, true);
    client.dispose();
    assert.equal(child.stdinEnded, true);
    assert.ok(child.killSignals.includes("SIGTERM"));
  });

  it("enforces the max tool-step limit and aborts the run", async () => {
    const { client, child } = await startClient({ maxToolSteps: 1 });
    const promise = client.prompt("循环工具", {}, { timeoutMs: 5000 });
    await flush();
    const prompt = child.written.find((item) => item.type === "prompt")!;
    child.emitLine({ id: prompt.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    child.emitLine({ type: "tool_execution_start", toolCallId: "c1", toolName: "kb_list_scope", args: {} });
    child.emitLine({ type: "tool_execution_start", toolCallId: "c2", toolName: "kb_list_scope", args: {} });
    const result = await promise;
    assert.equal(result.aborted, true);
    assert.equal(result.ok, false);
    assert.match(result.error, /最大步数/);
    assert.ok(child.written.some((item) => item.type === "abort"));
    client.dispose();
  });

  it("times out a prompt and aborts", async () => {
    const { client, child } = await startClient();
    const promise = client.prompt("超时", {}, { timeoutMs: 1000 });
    await flush();
    const prompt = child.written.find((item) => item.type === "prompt")!;
    child.emitLine({ id: prompt.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    const result = await promise;
    assert.equal(result.aborted, true);
    assert.match(result.error, /超时/);
    client.dispose();
  });

  it("rejects startup on spawn errors and handshake timeouts, cleaning up the child", async () => {
    const failingSpawn: RpcSpawnFn = () => {
      const child = new FakeRpcProcess();
      queueMicrotask(() => child.emit("error", new Error("spawn ENOENT")));
      return child as unknown as RpcProcessLike;
    };
    const client = new PiRpcClient({
      cliPath: "/missing/pi",
      extensionPath: "/tmp/ext.js",
      cwd: "/vault",
      spawn: failingSpawn,
    });
    await assert.rejects(() => client.start(500), /Agent RPC 启动失败|spawn ENOENT/);

    const harness = makeHarness();
    const timeoutClient = new PiRpcClient({
      cliPath: "/fake/pi",
      extensionPath: "/tmp/ext.js",
      cwd: "/vault",
      spawn: harness.spawn,
    });
    await assert.rejects(() => timeoutClient.start(30), /超时/);
    assert.ok(harness.children[0].killSignals.includes("SIGTERM"));
  });

  it("rejects the active prompt when the process exits unexpectedly", async () => {
    const { client, child } = await startClient();
    const promise = client.prompt("进程崩溃", {}, { timeoutMs: 5000 });
    await flush();
    const prompt = child.written.find((item) => item.type === "prompt")!;
    child.emitLine({ id: prompt.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    child.stderr.write("fatal diagnostics\n");
    child.emit("close", 1, null);
    await assert.rejects(() => promise, /Agent RPC 进程已退出.*退出码 1.*fatal diagnostics/);
    client.dispose();
  });

  it("auto-responds to extension UI requests and maps extension errors", async () => {
    const { client, child } = await startClient();
    const seenUi: Record<string, unknown>[] = [];
    const promise = client.prompt("ext ui", {
      onExtensionUiRequest: (event) => {
        seenUi.push(event);
        return { confirmed: true };
      },
    }, { timeoutMs: 5000 });
    await flush();
    const prompt = child.written.find((item) => item.type === "prompt")!;
    child.emitLine({ id: prompt.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    child.emitLine({ type: "extension_ui_request", id: "ui-1", method: "confirm", title: "继续？", message: "确认" });
    child.emitLine({ type: "extension_error", event: "tool_call", error: "boom" });
    child.emitLine({ type: "agent_settled", aborted: false });
    const result = await promise;
    assert.equal(seenUi.length, 1);
    assert.equal(seenUi[0].method, "confirm");
    const uiResponse = child.written.find((item) => item.type === "extension_ui_response");
    assert.ok(uiResponse);
    assert.equal(uiResponse.id, "ui-1");
    assert.equal(uiResponse.confirmed, true);
    assert.match(result.error, /扩展错误/);
    client.dispose();
  });

  it("counts malformed JSONL lines as parse errors without breaking framing", async () => {
    const { client, child } = await startClient();
    const parseErrors: string[] = [];
    const promise = client.prompt("坏行", {
      onParseError: (line) => parseErrors.push(line),
    }, { timeoutMs: 5000 });
    await flush();
    const prompt = child.written.find((item) => item.type === "prompt")!;
    child.emitLine({ id: prompt.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    child.stdout.write("not-json\n");
    child.emitLine({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ok" } });
    child.emitLine({ type: "agent_settled", aborted: false });
    const result = await promise;
    assert.equal(parseErrors.length, 1);
    assert.equal(parseErrors[0], "not-json");
    assert.equal(result.parseErrors, 1);
    assert.equal(result.text, "ok");
    client.dispose();
  });

  it("extracts text from content blocks", () => {
    assert.equal(extractContentText("abc"), "abc");
    assert.equal(extractContentText([{ type: "text", text: "a" }, { type: "toolCall" }, { type: "text", text: "b" }]), "a\nb");
  });
});
