import type { TFile } from "obsidian";

/* ===== 知识库快照与溯源契约 ===== */

export const DEFAULT_SCOPE: readonly string[] = [
  "00_Inbox/",
  "00_项目/",
  "00_复盘/",
  "01_任务/",
  "02_知识条目/",
  "03_选题/",
  "04_方案文档/",
  "00_数据库/",
] as const;

export const EXCLUDED_PREFIXES: readonly string[] = ["_templates/", "_assets/"] as const;

export type EntryType = "task" | "knowledge" | "topic" | "project" | "doc" | "review" | "base";

export interface KbRef {
  ref: string;
  title: string;
  path: string;
}

export interface KbEntry extends KbRef {
  id: string;
  type: EntryType;
  status: string;
  tags: string[];
  created: string;
  updated: string;
  schemaVersion: string;
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  links: string[];
  file?: TFile;
}

export interface ParseError {
  path: string;
  reason: string;
}

export interface KbSnapshot {
  scope: readonly string[];
  entries: KbEntry[];
  byRef: Record<string, KbEntry>;
  byPath: Record<string, KbEntry>;
  parseErrors: ParseError[];
  builtAt: number;
}

/* ===== 回答与证据契约 ===== */

export type AnswerLevel = "ok" | "insufficient" | "conflict" | "no_hit" | "refused";

export interface Answer {
  title: string;
  level: AnswerLevel;
  flag: string;
  paragraphs: string[];
  bullets: string[];
  warnings: string[];
  sources: KbRef[];
  intent: Intent;
}

export type Intent = "qa" | "search" | "summary" | "task" | "cli" | "refused";

export interface AgentContext {
  focus?: KbRef;
  scope?: readonly string[];
}

/* ===== 工具链与对话状态契约 ===== */

export type ToolName =
  | "kb.list_scope"
  | "kb.search"
  | "kb.read"
  | "kb.aggregate"
  | "cli.run"
  | "draft.create";

export type ToolStatus = "queued" | "running" | "success" | "error" | "stopped";

export interface ToolCall {
  id: string;
  name: ToolName;
  args: string;
  status: ToolStatus;
  duration: string;
  detail: string;
  error: string;
}

export type MessageStatus = "queued" | "streaming" | "done" | "stopped" | "error";

export interface ChatMessage {
  id: string;
  role: "user" | "agent";
  text: string;
  time: string;
  mode?: "agent" | "cli";
  status?: MessageStatus;
  tools?: ToolCall[];
  answer?: Answer;
  error?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  time: string;
  cliSessionId: string;
  messages: ChatMessage[];
}

export interface TaskDraft {
  title: string;
  targetDir: string;
  fields: Record<string, string>;
  basis: KbRef[];
}

/* ===== CLI 执行契约 ===== */

export interface CliDetection {
  available: boolean;
  path: string;
  version: string;
  reason: string;
}

export interface CliAuthCredential {
  /** Injected into the child process as CODEBUDDY_AUTH_TOKEN. */
  authToken?: string;
  /** Injected into the child process as CODEBUDDY_API_KEY. */
  apiKey?: string;
  /** Absolute path injected as CODEBUDDY_AUTH_FILE_PATH; the CLI reads the file itself. */
  authFilePath?: string;
}

export interface CliRunOptions {
  prompt: string;
  sessionId: string;
  cliSessionId?: string;
  cwd: string;
  /** Optional credentials supplied by plugin settings; never logged or written to command text. */
  auth?: CliAuthCredential;
  /** Optional explicit base URL injected as CODEBUDDY_BASE_URL for private gateways or local proxies. */
  baseUrl?: string;
  onChunk?: (chunk: string) => void;
  signal?: AbortSignal;
  onSpawn?: (command: string) => void;
}

export interface CliResult {
  command: string;
  exitCode: number | null;
  durationMs: number;
  output: string;
  stderr: string;
  aborted: boolean;
  error: string;
}

/* ===== 插件设置 ===== */

export interface WorkbenchSettings {
  cliPath: string;
  draftInboxDir: string;
  wipLimit: number;
  enableCli: boolean;
  /** Optional CLI gateway base URL; empty means the CLI default endpoint. Not a secret. */
  cliBaseUrl: string;
}
