import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { CliResult, CliRunOptions } from "../types";
import { buildCliCommand, buildOneShotArgs, buildOneShotCommand, buildSpawnArgs, DEFAULT_CLI_PATH } from "./command";

/** Minimal child process contract shared by node:child_process and test doubles. */
export interface SpawnLike {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface SpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio: ["ignore", "pipe", "pipe"];
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => SpawnLike;

export interface CliRunnerDeps {
  spawn?: SpawnFn;
  cliPath?: string;
  now?: () => number;
}

/** Returns the trailing slice of text, useful for compact result summaries. */
export function tailOutput(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  return text.length <= maxChars ? text : text.slice(text.length - maxChars);
}

/** Uses a strict environment allowlist; pi-agent reads its own auth from HOME. */
export function buildSafeEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin",
    HOME: process.env.HOME ?? "",
    LANG: process.env.LANG ?? "en_US.UTF-8",
  };
}

const AUTH_FAILURE_PATTERN = /(?:^|\b)(?:401\s+)?Authentication\s+(?:required|failed)\b[^\n]*|Please use \/login command[^\n]*|No API key found[^\n]*|No credentials found[^\n]*|Invalid API key[^\n]*/i;

/**
 * Detects CLI authentication failures printed on stdout/stderr.
 * The CLI may exit with code 0 even when no valid session exists, so callers
 * must not rely on the exit code alone.
 */
export function detectAuthFailure(output: string, stderr: string): string {
  const combined = `${output}\n${stderr}`;
  const match = AUTH_FAILURE_PATTERN.exec(combined);
  return match ? match[0].trim().slice(0, 160) : "";
}

const SESSION_MISSING_PATTERN = /No conversation found with session ID[^\n]*|Session not found[^\n]*|No sessions in current folder[^\n]*/i;

/**
 * Detects CLI resume failures printed on stderr while the process still exits 0.
 */
export function detectMissingSession(output: string, stderr: string): string {
  const combined = `${output}\n${stderr}`;
  const match = SESSION_MISSING_PATTERN.exec(combined);
  return match ? match[0].trim().slice(0, 160) : "";
}

/**
 * Spawns the CLI directly without a shell.
 * `argv[0]` is the executable path and the remaining entries are its arguments;
 * the human-readable command string must never be passed as the executable.
 */
function defaultSpawn(command: string, args: readonly string[], options: SpawnOptions): SpawnLike {
  return spawn(command, [...args], options);
}

/** Runs a CLI task as a child process without involving a shell. */
export async function runCliTask(
  opts: CliRunOptions,
  deps: CliRunnerDeps = {},
): Promise<CliResult> {
  const doSpawn = deps.spawn ?? defaultSpawn;
  const cliPath = deps.cliPath ?? DEFAULT_CLI_PATH;
  const now = deps.now ?? (() => Date.now());
  const startedAt = now();

  const args = opts.oneShot
    ? buildOneShotArgs({
      cliPath,
      systemPrompt: opts.systemPrompt ?? "",
      prompt: opts.prompt,
    })
    : buildSpawnArgs({
      prompt: opts.prompt,
      sessionId: opts.sessionId,
      cliSessionId: opts.cliSessionId,
      cliPath,
    });
  const command = opts.oneShot
    ? buildOneShotCommand({
      cliPath,
      systemPrompt: opts.systemPrompt ?? "",
      prompt: opts.prompt,
    })
    : buildCliCommand({
      prompt: opts.prompt,
      sessionId: opts.sessionId,
      cliSessionId: opts.cliSessionId,
      cliPath,
    });

  const baseResult = (): CliResult => ({
    command,
    exitCode: null,
    durationMs: Math.max(0, now() - startedAt),
    output: "",
    stderr: "",
    aborted: false,
    error: "",
  });

  opts.onSpawn?.(command);

  if (opts.signal?.aborted) {
    return { ...baseResult(), aborted: true, error: "任务已中止" };
  }

  return new Promise<CliResult>((resolve) => {
    let output = "";
    let stderr = "";
    let spawnError = "";
    let aborted = false;
    let settled = false;
    let onAbort: (() => void) | undefined;

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");

    const makeChunkHandler = (
      decoder: StringDecoder,
      append: (text: string) => void,
    ) => (chunk: Buffer | string): void => {
      const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
      if (!text) {
        return;
      }
      append(text);
      opts.onChunk?.(text);
    };

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (onAbort) {
        opts.signal?.removeEventListener("abort", onAbort);
      }
      const tailOut = stdoutDecoder.end();
      const tailErr = stderrDecoder.end();
      if (tailOut) {
        output += tailOut;
        opts.onChunk?.(tailOut);
      }
      if (tailErr) {
        stderr += tailErr;
        opts.onChunk?.(tailErr);
      }
      let error = spawnError;
      if (!error && aborted) {
        error = "任务已中止";
      } else if (!error && /Provider finish_reason:\s*content_filter/i.test(`${output}\n${stderr}`)) {
        error = "模型服务触发了内容过滤（content_filter），请换一种问法或稍后重试";
      } else if (!error && exitCode !== null && exitCode !== 0) {
        error = `命令执行失败，退出码：${exitCode}`;
      } else if (!error && signal) {
        error = `命令被信号终止：${signal}`;
      } else if (!error) {
        const authFailure = detectAuthFailure(output, stderr);
        if (authFailure) {
          error = `CLI 认证失败：请先在终端执行 pi auth login，或配置对应服务的 API Key（${authFailure}）`;
        } else {
          const missingSession = detectMissingSession(output, stderr);
          if (missingSession) {
            error = `CLI 会话不存在或已失效：${missingSession}`;
          }
        }
      }
      resolve({
        command,
        exitCode,
        durationMs: Math.max(0, now() - startedAt),
        output,
        stderr,
        aborted,
        error,
      });
    };

    let child: SpawnLike;
    try {
      // argv[0] is the executable, the rest are its arguments.
      const [executable, ...spawnArgs] = args;
      child = doSpawn(executable, spawnArgs, {
        cwd: opts.cwd,
        env: buildSafeEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      spawnError = error instanceof Error ? error.message : String(error);
      finish(null, null);
      return;
    }

    onAbort = (): void => {
      aborted = true;
      try {
        child.kill("SIGTERM");
      } catch (error) {
        spawnError = error instanceof Error ? error.message : String(error);
      }
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", makeChunkHandler(stdoutDecoder, (text) => {
      output += text;
    }));
    child.stderr?.on("data", makeChunkHandler(stderrDecoder, (text) => {
      stderr += text;
    }));

    child.on("error", (error) => {
      spawnError = error instanceof Error ? error.message : String(error);
      finish(null, null);
    });
    child.on("close", (code, signal) => {
      finish(code, signal);
    });
  });
}
