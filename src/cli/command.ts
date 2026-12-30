import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { CliDetection } from "../types";

/** Verified local pi-agent binary. */
export const DEFAULT_CLI_PATH = "/Users/atai/.bun/bin/pi";

/** Executes a CLI argument list without a shell and returns its combined output. */
export type CliExecFn = (cliPath: string, args: readonly string[]) => string;

/** Checks whether a filesystem path exists. */
export type PathExistsFn = (target: string) => boolean;

export interface CliCommandOptions {
  prompt: string;
  sessionId: string;
  cliSessionId?: string;
  cliPath?: string;
}

/** Identifiers are validated strictly so they never need shell quoting. */
const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:@-]+$/;

/**
 * Removes null bytes and control characters while preserving readable text.
 * Newlines and tabs are normalized to spaces to keep single-line prompts safe.
 */
export function sanitizePrompt(prompt: string): string {
  if (typeof prompt !== "string") {
    throw new Error("提示内容必须为字符串");
  }
  const cleaned = prompt
    .replace(/\0/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
    .trim();
  if (!cleaned) {
    throw new Error("提示内容不能为空");
  }
  return cleaned;
}

/** Quotes a single argument for POSIX shells using single-quote escaping. */
export function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function resolveCliPath(cliPath?: string): string {
  const resolved = cliPath ?? DEFAULT_CLI_PATH;
  if (!resolved || !/^[^\0\r\n]+$/.test(resolved)) {
    throw new Error("CLI 路径无效");
  }
  return resolved;
}

function validateIdentifier(value: string, label: string): string {
  if (!IDENTIFIER_PATTERN.test(value)) {
    throw new Error(`${label}包含不允许的字符`);
  }
  return value;
}

/** Builds the ordered argv for both first-turn and resumed sessions. */
export function buildSpawnArgs(opts: CliCommandOptions): string[] {
  const cliPath = resolveCliPath(opts.cliPath);
  const prompt = sanitizePrompt(opts.prompt);
  if (opts.cliSessionId) {
    const cliSessionId = validateIdentifier(opts.cliSessionId, "CLI 会话标识");
    return [cliPath, "--session", cliSessionId, "-p", prompt];
  }
  const sessionId = validateIdentifier(opts.sessionId, "会话标识");
  return [cliPath, "-p", "--session-id", sessionId, prompt];
}

/** Builds a human-readable POSIX shell command equivalent to buildSpawnArgs. */
export function buildCliCommand(opts: CliCommandOptions): string {
  const args = buildSpawnArgs(opts);
  const cliPath = args[0];
  const rest = args.slice(1).map((arg, index) => {
    // Only the final prompt argument needs shell escaping; flags and identifiers are validated.
    if (index === args.length - 2) {
      return quoteShellArg(arg);
    }
    return arg;
  });
  return [cliPath, ...rest].join(" ");
}

/** Builds a stateless, tool-free argument list for a single model Q&A prompt. */
export function buildOneShotArgs(opts: {
  cliPath?: string;
  systemPrompt: string;
  prompt: string;
}): string[] {
  const cliPath = resolveCliPath(opts.cliPath);
  const prompt = sanitizePrompt(opts.prompt);
  return [
    cliPath, "--no-session", "--no-tools", "--no-mcp", "--no-extensions",
    "--no-skills", "--no-context-files", "--thinking", "off",
    "--system-prompt", opts.systemPrompt, "-p", prompt,
  ];
}

/** Human-readable equivalent of buildOneShotArgs. */
export function buildOneShotCommand(opts: {
  cliPath?: string;
  systemPrompt: string;
  prompt: string;
}): string {
  const args = buildOneShotArgs(opts);
  const rest = args.slice(1).map((arg, index) =>
    index === args.length - 2 || index === args.length - 4 ? quoteShellArg(arg) : arg,
  );
  return [args[0], ...rest].join(" ");
}

function defaultCliExec(cliPath: string, args: readonly string[]): string {
  return execFileSync(cliPath, [...args], {
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin",
      HOME: process.env.HOME ?? "",
      LANG: process.env.LANG ?? "en_US.UTF-8",
    },
  });
}

function extractVersion(raw: string): string {
  const match = raw.match(/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/);
  return match ? match[0] : "";
}

/**
 * Detects CLI availability and reads its version.
 * execFn and pathExists are injectable for isolated unit tests.
 */
export function detectCli(
  pathToCheck: string = DEFAULT_CLI_PATH,
  execFn: CliExecFn = defaultCliExec,
  pathExists: PathExistsFn = existsSync,
): CliDetection {
  const unavailable = (version: string, reason: string): CliDetection => ({
    available: false,
    path: pathToCheck,
    version,
    reason,
  });

  if (!pathToCheck || !pathExists(pathToCheck)) {
    return unavailable("", `未找到 CLI 可执行文件：${pathToCheck}`);
  }

  let raw: string;
  try {
    raw = execFn(pathToCheck, ["--version"]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return unavailable("", `无法读取 CLI 版本：${detail}`);
  }

  const version = extractVersion(typeof raw === "string" ? raw : String(raw ?? ""));
  if (!version) {
    return unavailable("", "无法解析 CLI 版本输出");
  }
  return { available: true, path: pathToCheck, version, reason: "" };
}
