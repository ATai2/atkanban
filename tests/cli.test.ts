import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  buildCliCommand,
  buildSpawnArgs,
  DEFAULT_CLI_PATH,
  detectCli,
  quoteShellArg,
  sanitizePrompt,
} from "../src/cli/command";
import { buildCliEnv, buildSafeEnv, detectAuthFailure, detectMissingSession, runCliTask, tailOutput, type SpawnFn, type SpawnOptions } from "../src/cli/runner";

class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly killSignals: Array<NodeJS.Signals | undefined> = [];

  kill(signal?: NodeJS.Signals): boolean {
    this.killSignals.push(signal);
    return true;
  }
}

interface SpawnCall {
  command: string;
  args: readonly string[];
  options: SpawnOptions;
  child: FakeChild;
}

function createSpawnHarness(failWith?: Error): {
  spawn: SpawnFn;
  calls: SpawnCall[];
} {
  const calls: SpawnCall[] = [];
  const spawn: SpawnFn = (command, args, options) => {
    const child = new FakeChild();
    calls.push({ command, args, options, child });
    if (failWith) {
      queueMicrotask(() => child.emit("error", failWith));
      return child;
    }
    return child;
  };
  return { spawn, calls };
}

test("buildCliCommand and buildSpawnArgs construct first-turn command", () => {
  const opts = {
    prompt: "整理本周阻塞项并给出下周优先安排",
    sessionId: "sess-001",
    cliPath: "codebuddy",
  };
  assert.equal(
    buildCliCommand(opts),
    "codebuddy -p --session-id sess-001 '整理本周阻塞项并给出下周优先安排'",
  );
  assert.deepEqual(buildSpawnArgs(opts), [
    "codebuddy",
    "-p",
    "--session-id",
    "sess-001",
    "整理本周阻塞项并给出下周优先安排",
  ]);
});

test("buildCliCommand and buildSpawnArgs construct resumed session command", () => {
  const opts = {
    prompt: "继续分析",
    sessionId: "sess-001",
    cliSessionId: "cli-session-42",
    cliPath: "codebuddy",
  };
  assert.equal(buildCliCommand(opts), "codebuddy -r cli-session-42 -p '继续分析'");
  assert.deepEqual(buildSpawnArgs(opts), [
    "codebuddy",
    "-r",
    "cli-session-42",
    "-p",
    "继续分析",
  ]);
});

test("default cli path points to the verified local binary", () => {
  assert.equal(
    DEFAULT_CLI_PATH,
    "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy",
  );
  const args = buildSpawnArgs({ prompt: "测试", sessionId: "s1" });
  assert.equal(args[0], DEFAULT_CLI_PATH);
  assert.ok(buildCliCommand({ prompt: "测试", sessionId: "s1" }).startsWith(DEFAULT_CLI_PATH));
});

test("prompt escaping protects shell command and spawn args stay inert", () => {
  const raw = "统计 '本周' 阻塞; rm -rf / && echo $(whoami) `id`\n\u0000\u0007";
  const expected = "统计 '本周' 阻塞; rm -rf / && echo $(whoami) `id`";
  assert.equal(sanitizePrompt(raw), expected);
  assert.equal(quoteShellArg("a'b"), "'a'\\''b'");

  const opts = { prompt: raw, sessionId: "sess-001", cliPath: "codebuddy" };
  const cmd = buildCliCommand(opts);
  assert.equal(
    cmd,
    "codebuddy -p --session-id sess-001 '统计 '\\''本周'\\'' 阻塞; rm -rf / && echo $(whoami) `id`'",
  );
  // Every metacharacter stays inside the single-quoted prompt argument.
  assert.equal(cmd.match(/'/g)?.length, 8);
  assert.ok(cmd.startsWith("codebuddy -p --session-id sess-001 '"));
  assert.ok(cmd.endsWith("`'"));

  const args = buildSpawnArgs(opts);
  assert.equal(args.length, 5);
  assert.deepEqual(args.slice(0, 4), ["codebuddy", "-p", "--session-id", "sess-001"]);
  assert.equal(args[4], expected);
  assert.ok(!args.join(" ").includes("\0"));
});

test("invalid identifiers and empty prompts are rejected", () => {
  assert.throws(() => buildCliCommand({ prompt: "", sessionId: "s1" }), /提示内容/);
  assert.throws(() => buildCliCommand({ prompt: "\u0000\n", sessionId: "s1" }), /提示内容/);
  assert.throws(() => buildSpawnArgs({ prompt: "hi", sessionId: "s1; rm -rf /" }), /会话标识/);
  assert.throws(
    () => buildSpawnArgs({ prompt: "hi", sessionId: "s1", cliSessionId: "$(id)" }),
    /CLI 会话标识/,
  );
});

test("detectCli reports available version with injected execFn and pathExists", () => {
  const seen: Array<{ path: string; args: readonly string[] }> = [];
  const result = detectCli(
    "/fake/codebuddy",
    (path, args) => {
      seen.push({ path, args });
      return "WorkBuddy CLI 2.185.0\n";
    },
    () => true,
  );
  assert.deepEqual(result, {
    available: true,
    path: "/fake/codebuddy",
    version: "2.185.0",
    reason: "",
  });
  assert.deepEqual(seen, [{ path: "/fake/codebuddy", args: ["--version"] }]);
});

test("detectCli reports unavailable branches", () => {
  let execCalled = false;
  const missing = detectCli(
    "/missing/codebuddy",
    () => {
      execCalled = true;
      return "2.185.0";
    },
    () => false,
  );
  assert.equal(missing.available, false);
  assert.equal(missing.path, "/missing/codebuddy");
  assert.equal(missing.version, "");
  assert.match(missing.reason, /未找到/);
  assert.equal(execCalled, false);

  const failing = detectCli(
    "/fake/codebuddy",
    () => {
      throw new Error("permission denied");
    },
    () => true,
  );
  assert.equal(failing.available, false);
  assert.match(failing.reason, /permission denied/);

  const invalidOutput = detectCli("/fake/codebuddy", () => "unknown", () => true);
  assert.equal(invalidOutput.available, false);
  assert.match(invalidOutput.reason, /无法解析/);
});

test(
  "detectCli reads real binary version when present",
  { skip: !existsSync(DEFAULT_CLI_PATH) },
  () => {
    const result = detectCli();
    assert.equal(result.available, true);
    assert.equal(result.version, "2.185.0");
    assert.equal(result.path, DEFAULT_CLI_PATH);
  },
);

test("runCliTask completes with sanitized env, readable command, and captured output", async () => {
  process.env.WORKBENCH_TEST_SECRET = "must-not-leak";
  const { spawn, calls } = createSpawnHarness();
  const spawnedCommands: string[] = [];
  const resultPromise = runCliTask(
    {
      prompt: "汇总进展",
      sessionId: "sess-001",
      cwd: "/tmp/vault",
      onSpawn: (command) => spawnedCommands.push(command),
    },
    { spawn, cliPath: "codebuddy", now: () => 1000 },
  );
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.options.cwd, "/tmp/vault");
  assert.equal(call.options.env.WORKBENCH_TEST_SECRET, undefined);
  assert.deepEqual(call.options.stdio, ["ignore", "pipe", "pipe"]);
  // Spawn receives the executable and its arguments separately.
  assert.equal(call.command, "codebuddy");
  assert.deepEqual(call.args, ["-p", "--session-id", "sess-001", "汇总进展"]);
  assert.equal(
    [call.command, ...call.args].join(" "),
    "codebuddy -p --session-id sess-001 汇总进展",
  );
  assert.deepEqual(spawnedCommands, ["codebuddy -p --session-id sess-001 '汇总进展'"]);

  call.child.stdout.write("执行中\n");
  call.child.stderr.write("提示信息\n");
  call.child.stdout.end();
  call.child.stderr.end();
  call.child.emit("close", 0, null);

  const result = await resultPromise;
  assert.equal(result.command, "codebuddy -p --session-id sess-001 '汇总进展'");
  assert.equal(result.exitCode, 0);
  assert.equal(result.output, "执行中\n");
  assert.equal(result.stderr, "提示信息\n");
  assert.equal(result.aborted, false);
  assert.equal(result.error, "");
  assert.equal(result.durationMs, 0);
  delete process.env.WORKBENCH_TEST_SECRET;
});

test("runCliTask records non-zero exit code and stderr", async () => {
  const { spawn, calls } = createSpawnHarness();
  const resultPromise = runCliTask(
    { prompt: "检查状态", sessionId: "sess-002", cwd: "/tmp/vault" },
    { spawn, cliPath: "codebuddy" },
  );
  calls[0].child.stderr.write("命令不可用");
  calls[0].child.emit("close", 2, null);
  const result = await resultPromise;
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, "命令不可用");
  assert.equal(result.output, "");
  assert.equal(result.aborted, false);
  assert.match(result.error, /2/);
});

test("runCliTask kills child process on abort", async () => {
  const { spawn, calls } = createSpawnHarness();
  const controller = new AbortController();
  const resultPromise = runCliTask(
    {
      prompt: "长任务",
      sessionId: "sess-003",
      cwd: "/tmp/vault",
      signal: controller.signal,
    },
    { spawn, cliPath: "codebuddy" },
  );
  assert.equal(calls.length, 1);
  controller.abort();
  assert.deepEqual(calls[0].child.killSignals, ["SIGTERM"]);
  calls[0].child.emit("close", null, "SIGTERM");
  const result = await resultPromise;
  assert.equal(result.aborted, true);
  assert.equal(result.exitCode, null);
  assert.match(result.error, /中止/);
});

test("runCliTask streams stdout and stderr chunks via onChunk", async () => {
  const { spawn, calls } = createSpawnHarness();
  const chunks: string[] = [];
  const resultPromise = runCliTask(
    {
      prompt: "流式输出",
      sessionId: "sess-004",
      cwd: "/tmp/vault",
      onChunk: (chunk) => chunks.push(chunk),
    },
    { spawn, cliPath: "codebuddy" },
  );
  const child = calls[0].child;
  const utf8 = Buffer.from("中文", "utf8");
  child.stdout.emit("data", utf8.subarray(0, 3));
  child.stdout.emit("data", utf8.subarray(3));
  child.stderr.emit("data", Buffer.from("警告", "utf8"));
  child.emit("close", 0, null);

  const result = await resultPromise;
  assert.deepEqual(chunks, ["中", "文", "警告"]);
  assert.equal(result.output, "中文");
  assert.equal(result.stderr, "警告");
});

test("runCliTask captures spawn errors", async () => {
  const { spawn } = createSpawnHarness(new Error("spawn ENOENT"));
  const result = await runCliTask(
    { prompt: "测试", sessionId: "sess-005", cwd: "/tmp/vault" },
    { spawn, cliPath: "codebuddy" },
  );
  assert.equal(result.exitCode, null);
  assert.equal(result.error, "spawn ENOENT");
  assert.equal(result.aborted, false);
});

test("runCliTask starts a real child process with executable and args separated", async () => {
  // No spawn injection: exercises node:child_process against a real binary.
  const prompt = "统计 '本周' 阻塞; echo $(whoami)";
  const result = await runCliTask(
    { prompt, sessionId: "sess-real-1", cwd: process.cwd() },
    { cliPath: "/bin/echo" },
  );
  assert.equal(result.error, "");
  assert.equal(result.aborted, false);
  assert.equal(result.exitCode, 0);
  assert.equal(result.output.trim(), `-p --session-id sess-real-1 ${prompt}`);
  assert.ok(result.command.startsWith("/bin/echo -p --session-id sess-real-1 '"));
});

test("runCliTask surfaces ENOENT for a missing real executable", async () => {
  const result = await runCliTask(
    { prompt: "测试", sessionId: "sess-missing", cwd: process.cwd() },
    { cliPath: "/nonexistent/atkanban-missing-cli" },
  );
  assert.equal(result.exitCode, null);
  assert.match(result.error, /ENOENT/);
});

test("tailOutput returns trailing summary", () => {
  assert.equal(tailOutput("abcdef", 3), "def");
  assert.equal(tailOutput("abc", 10), "abc");
  assert.equal(tailOutput("abc", 0), "");
  assert.equal(tailOutput("abc", -1), "");
});

test("buildSafeEnv injects configured CLI credentials and ignores blanks or host secrets", () => {
  process.env.CODEBUDDY_AUTH_TOKEN = "host-token-must-not-leak";
  process.env.CODEBUDDY_API_KEY = "host-key-must-not-leak";
  const empty = buildSafeEnv();
  assert.equal(empty.CODEBUDDY_AUTH_TOKEN, undefined);
  assert.equal(empty.CODEBUDDY_API_KEY, undefined);

  const blank = buildSafeEnv({ authToken: "   ", apiKey: "" });
  assert.equal(blank.CODEBUDDY_AUTH_TOKEN, undefined);
  assert.equal(blank.CODEBUDDY_API_KEY, undefined);

  const injected = buildSafeEnv({ authToken: "  tok-123  ", apiKey: " key-456 ", authFilePath: " /Users/me/auth.json " });
  assert.equal(injected.CODEBUDDY_AUTH_TOKEN, "tok-123");
  assert.equal(injected.CODEBUDDY_API_KEY, "key-456");
  assert.equal(injected.CODEBUDDY_AUTH_FILE_PATH, "/Users/me/auth.json");
  assert.equal(empty.CODEBUDDY_AUTH_FILE_PATH, undefined);
  assert.equal(injected.PATH, process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin");
  delete process.env.CODEBUDDY_AUTH_TOKEN;
  delete process.env.CODEBUDDY_API_KEY;
});

test("runCliTask passes configured credentials only through the child env, not the command text", async () => {
  const { spawn, calls } = createSpawnHarness();
  const resultPromise = runCliTask(
    {
      prompt: "汇总进展",
      sessionId: "sess-auth",
      cwd: "/tmp/vault",
      auth: { authToken: "tok-secret-xyz" },
    },
    { spawn, cliPath: "codebuddy", now: () => 1000 },
  );
  const call = calls[0];
  assert.equal(call.options.env.CODEBUDDY_AUTH_TOKEN, "tok-secret-xyz");
  assert.equal(call.options.env.CODEBUDDY_API_KEY, undefined);
  assert.ok(!call.args.join(" ").includes("tok-secret-xyz"));
  call.child.stdout.end();
  call.child.stderr.end();
  call.child.emit("close", 0, null);
  const result = await resultPromise;
  assert.equal(result.exitCode, 0);
  assert.ok(!result.command.includes("tok-secret-xyz"));
});

test("detectAuthFailure recognizes login prompts and ignores unrelated output", () => {
  assert.match(
    detectAuthFailure("Authentication required. Please use /login command to sign in to your account", ""),
    /Authentication required/,
  );
  assert.match(
    detectAuthFailure("", "401 Authentication required (auth-type:custom-token)"),
    /401 Authentication required/,
  );
  assert.match(detectAuthFailure("Authentication failed. Please use /login command", ""), /Authentication failed/);
  assert.equal(detectAuthFailure("Authentication is a security topic in this document", ""), "");
  assert.equal(detectAuthFailure("执行中\n汇总完成", ""), "");
});

test("runCliTask treats a zero-exit authentication prompt as a failure", async () => {
  const { spawn, calls } = createSpawnHarness();
  const resultPromise = runCliTask(
    {
      prompt: "汇总进展",
      sessionId: "sess-auth-fail",
      cwd: "/tmp/vault",
      auth: { authToken: "dummy-invalid-token" },
    },
    { spawn, cliPath: "codebuddy", now: () => 1000 },
  );
  const call = calls[0];
  call.child.stdout.write("Authentication required. Please use /login command to sign in to your account\n");
  call.child.stdout.end();
  call.child.stderr.end();
  call.child.emit("close", 0, null);
  const result = await resultPromise;
  assert.equal(result.exitCode, 0);
  assert.match(result.error, /^CLI 认证失败：/);
  assert.match(result.error, /Authentication required/);
});

test("buildCliEnv injects an explicit http(s) base URL and ignores invalid or inherited values", () => {
  process.env.CODEBUDDY_BASE_URL = "http://host-must-not-leak.example";
  assert.equal(buildCliEnv().CODEBUDDY_BASE_URL, undefined);
  assert.equal(buildCliEnv({}, "  http://127.0.0.1:18765  ").CODEBUDDY_BASE_URL, "http://127.0.0.1:18765");
  assert.equal(buildCliEnv({}, "https://gateway.example/api").CODEBUDDY_BASE_URL, "https://gateway.example/api");
  assert.equal(buildCliEnv({}, "file:///etc/passwd").CODEBUDDY_BASE_URL, undefined);
  assert.equal(buildCliEnv({}, "not a url").CODEBUDDY_BASE_URL, undefined);
  delete process.env.CODEBUDDY_BASE_URL;
});

test("runCliTask passes baseUrl only through the child env", async () => {
  const { spawn, calls } = createSpawnHarness();
  const resultPromise = runCliTask(
    {
      prompt: "只回复 OK",
      sessionId: "sess-base-url",
      cwd: "/tmp/vault",
      auth: { apiKey: "mock-key" },
      baseUrl: "http://127.0.0.1:18765",
    },
    { spawn, cliPath: "codebuddy", now: () => 1000 },
  );
  const call = calls[0];
  assert.equal(call.options.env.CODEBUDDY_BASE_URL, "http://127.0.0.1:18765");
  assert.equal(call.options.env.CODEBUDDY_API_KEY, "mock-key");
  assert.ok(!call.args.join(" ").includes("18765"));
  call.child.stdout.write("OK\n");
  call.child.stdout.end();
  call.child.stderr.end();
  call.child.emit("close", 0, null);
  const result = await resultPromise;
  assert.equal(result.exitCode, 0);
  assert.equal(result.error, "");
});

test("resume failures with zero exit are reported instead of treated as success", async () => {
  assert.equal(
    detectMissingSession("", "No conversation found with session ID: cli-abc"),
    "No conversation found with session ID: cli-abc",
  );
  assert.equal(detectMissingSession("普通回答", ""), "");

  const { spawn, calls } = createSpawnHarness();
  const resultPromise = runCliTask(
    {
      prompt: "继续",
      sessionId: "cli-abc",
      cliSessionId: "cli-abc",
      cwd: "/tmp/vault",
      auth: { apiKey: "mock-key" },
    },
    { spawn, cliPath: "codebuddy", now: () => 1000 },
  );
  const call = calls[0];
  assert.deepEqual(call.args, ["-r", "cli-abc", "-p", "继续"]);
  call.child.stderr.write("No conversation found with session ID: cli-abc\n");
  call.child.stdout.end();
  call.child.stderr.end();
  call.child.emit("close", 0, null);
  const result = await resultPromise;
  assert.equal(result.exitCode, 0);
  assert.match(result.error, /^CLI 会话不存在或已失效：/);
});

test("first turn and resume use the same session identifier", () => {
  const first = buildSpawnArgs({ prompt: "问题", sessionId: "cli-fixed-1", cliPath: "codebuddy" });
  const resume = buildSpawnArgs({ prompt: "继续", sessionId: "cli-fixed-1", cliSessionId: "cli-fixed-1", cliPath: "codebuddy" });
  assert.deepEqual(first.slice(1), ["-p", "--session-id", "cli-fixed-1", "问题"]);
  assert.deepEqual(resume.slice(1), ["-r", "cli-fixed-1", "-p", "继续"]);
});
