import type { TFile } from "obsidian";

/* ===== 知识库快照与溯源契约 ===== */

export const DEFAULT_SCOPE: readonly string[] = [
  "00_Inbox/",
  "01_项目/",
  "02_任务/",
  "03_知识条目/",
  "04_选题/",
  "05_方案文档/",
  "06_数据库/",
  "07_复盘/",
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

export type AnswerLevel = "ok" | "general" | "insufficient" | "conflict" | "no_hit" | "refused";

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

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

/* ===== 工具链与对话状态契约 ===== */

export type ToolName =
  | "kb.list_scope"
  | "kb.search"
  | "kb.read"
  | "kb.aggregate"
  | "kb.create"
  | "kb.update_fields"
  | "kb.append"
  | "kb.edit"
  | "kb.move"
  | "kb.delete"
  | "draft.create"
  | "model.answer"
  | "cli.run";

export type ToolStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "success"
  | "error"
  | "denied"
  | "stopped";

export type ToolPermissionMode = "read-only" | "ask" | "auto-edit" | "full-access";

export interface ToolCall {
  id: string;
  /** Canonical KB tool name (kb.*) or native/extension tool name (read/write/edit/bash/...). */
  name: string;
  args: string;
  status: ToolStatus;
  duration: string;
  detail: string;
  error: string;
  /** Canonical target path for audit, preview and click-to-open behavior. */
  path?: string;
  /** Destination path for move operations. */
  targetPath?: string;
  /** Human-readable operation label (创建/更新字段/追加/编辑/移动/删除). */
  operation?: string;
  /** Diff or content preview shown in approval cards. */
  preview?: string;
  /** Field changes for update_fields approval previews. */
  fields?: Record<string, unknown>;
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
  focus?: KbRef;
  error?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  time: string;
  cliSessionId: string;
  messages: ChatMessage[];
  /** Optional pi RPC session id used to resume an Agent tool conversation. */
  agentSessionId?: string;
  /** Session-level tool permission mode; missing legacy sessions default to "ask". */
  toolPermissionMode?: ToolPermissionMode;
}

export interface TaskDraft {
  title: string;
  targetDir: string;
  fields: Record<string, unknown>;
  basis: KbRef[];
}

/* ===== CLI 执行契约 ===== */

export interface CliDetection {
  available: boolean;
  path: string;
  version: string;
  reason: string;
}

export interface CliRunOptions {
  prompt: string;
  sessionId: string;
  cliSessionId?: string;
  /** One-shot model prompt: no session, no tools, no extensions, with a system prompt. */
  oneShot?: boolean;
  systemPrompt?: string;
  cwd: string;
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
  /** Generate chat answers with the real pi-agent model instead of the local rule engine. */
  enableModelAnswer: boolean;
  /** Enable the pi RPC Agent tool loop with controlled KB read/write tools (default true). */
  enableAgentTools: boolean;
}
