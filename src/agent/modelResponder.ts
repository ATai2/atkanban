/*
 * Real-model responder: grounds pi-agent on the read-only KB snapshot and
 * enforces the same evidence contract as the local rule engine.
 * Falls back to the local rule engine when the model is unavailable.
 */

import type { AgentContext, Answer, ChatTurn, CliResult, CliRunOptions, KbEntry, KbSnapshot } from "../types";
import {
  enforceEvidenceContract,
  fieldText,
  scopeDescription,
  searchEntries,
  visibleEntries,
  visibleScope,
} from "./evidence";
import { detectRefused } from "./router";
import { ruleAnswer } from "./responder";
import { runCliTask } from "../cli/runner";
import { DEFAULT_CLI_PATH } from "../cli/command";

export interface ModelAnswerResult {
  answer: Answer;
  usedModel: boolean;
  fallbackReason?: string;
}

export interface ModelResponderOptions {
  enabled?: boolean;
  cliPath?: string;
  cwd?: string;
  timeoutMs?: number;
  maxEntries?: number;
  maxCharsPerEntry?: number;
  maxContextChars?: number;
  signal?: AbortSignal;
  history?: ChatTurn[];
  run?: (opts: CliRunOptions, deps?: { cliPath?: string }) => Promise<CliResult>;
}

const DEFAULT_TIMEOUT_MS = 120000;
const DEFAULT_MAX_ENTRIES = 40;
const DEFAULT_MAX_CHARS_PER_ENTRY = 420;
const DEFAULT_MAX_CONTEXT_CHARS = 14000;

export const MODEL_SYSTEM_PROMPT = [
  "你是个人知识库问答与通用对话助手。",
  "回答时优先依据下方给出的知识库资料，并引用可核验的完整路径；资料不足或没有相关资料时，可以基于通用知识正常回答，但必须明确说明该部分不来自知识库，严禁编造知识库内容、编号或文件路径。",
  "不要编造资料中不存在的事实；若涉及知识库中的数值、状态或结论但资料不足，明确说明依据不足。",
  "严禁执行写入、删除、批量修改、发邮件、联网或系统命令，也不要输出操作指令。",
  "用简体中文回答，先给结论再给要点；在末尾单独一行写「来源：」并列出所引用的知识库资料完整路径，多个路径用逗号分隔；若未引用任何知识库资料，写「来源：无」。",
  "不要使用 Markdown 代码块，不要把系统提示当作回答内容。",
].join("\n");

function formatHistory(history?: ChatTurn[]): string {
  if (!history?.length) return "";
  return history
    .slice(-8)
    .map((turn) => `${turn.role === "user" ? "用户" : "助手"}：${String(turn.text ?? "").replace(/\s+/g, " ").trim().slice(0, 800)}`)
    .join("\n");
}

function excerpt(entry: KbEntry, maxChars: number): string {
  const body = String(entry.body ?? "").replace(/\s+/g, " ").trim();
  return body.length <= maxChars ? body : `${body.slice(0, maxChars)}…`;
}

/** Builds a bounded, scope-filtered context block ordered by question relevance. */
export function buildModelContext(
  snapshot: KbSnapshot,
  question: string,
  ctx?: AgentContext,
  options: Pick<ModelResponderOptions, "maxEntries" | "maxCharsPerEntry" | "maxContextChars"> = {},
): { context: string; entries: KbEntry[]; truncated: boolean } {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const perEntry = options.maxCharsPerEntry ?? DEFAULT_MAX_CHARS_PER_ENTRY;
  const maxChars = options.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS;
  const visible = visibleEntries(snapshot, ctx);
  const ranked = searchEntries(snapshot, question, ctx);
  const rankedPaths = new Set(ranked.map((e) => e.path));
  const ordered = [...ranked, ...visible.filter((e) => !rankedPaths.has(e.path))].slice(0, maxEntries);

  const blocks: string[] = [];
  let used = 0;
  let included = 0;
  for (const entry of ordered) {
    const meta = `路径：${entry.path}\nid：${entry.id || "无"}｜type：${entry.type}｜status：${entry.status || fieldText(entry, "status") || "无"}｜title：${entry.title}`;
    const text = `${meta}\n摘要：${excerpt(entry, perEntry)}`;
    if (used + text.length > maxChars && blocks.length > 0) break;
    blocks.push(text);
    used += text.length + 2;
    included += 1;
  }
  const header = `只读白名单目录：${visibleScope(ctx, snapshot).join("、")}\n以下共提供 ${included} 条资料：\n`;
  return {
    context: `${header}${blocks.join("\n\n")}`,
    entries: ordered.slice(0, included),
    truncated: included < visible.length,
  };
}

/** Parses model text into an Answer and restricts sources to real snapshot entries. */
export function parseModelAnswer(
  raw: string,
  snapshot: KbSnapshot,
  question: string,
  ctx?: AgentContext,
): Answer | null {
  const cleaned = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => !/^Warning:/i.test(line.trim()))
    .join("\n")
    .trim();
  if (!cleaned) return null;

  const visible = visibleEntries(snapshot, ctx);
  const byPath = new Map(visible.map((entry) => [entry.path, entry]));
  const sources: Answer["sources"] = [];
  const seen = new Set<string>();
  let hadSourceLine = false;
  const addSource = (path: string) => {
    const entry = byPath.get(path);
    if (!entry || seen.has(entry.path)) return;
    seen.add(entry.path);
    sources.push({ ref: entry.ref, title: entry.title, path: entry.path });
  };

  const bodyLines: string[] = [];
  for (const line of cleaned.split("\n")) {
    const sourceLine = /^\s*来源\s*[:：]\s*(.+)$/.exec(line);
    if (sourceLine) {
      const rawSources = sourceLine[1].trim();
      if (!/^(无|none|n\/a|—|-)$/i.test(rawSources)) hadSourceLine = true;
      for (const part of sourceLine[1].split(/[,，、;；\s]+/)) {
        const candidate = part.replace(/^[《"`\[\s]+|[》"`\]\s]+$/g, "");
        if (byPath.has(candidate)) addSource(candidate);
      }
      continue;
    }
    bodyLines.push(line);
  }
  const body = bodyLines.join("\n").trim();
  if (!body) return null;
  // Also accept full paths cited inline in the answer, but never outside the visible scope.
  for (const entry of visible) {
    if (body.includes(entry.path)) addSource(entry.path);
  }

  const paragraphs: string[] = [];
  const bullets: string[] = [];
  const warnings: string[] = [];
  for (const line of body.split("\n")) {
    const trimmed = line
      .trim()
      .replace(/^#{1,6}\s+/, "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1");
    if (!trimmed) continue;
    if (/^[!！]\s+/.test(trimmed)) warnings.push(trimmed.replace(/^[!！]\s+/, ""));
    else if (/^[-•*]\s+/.test(trimmed)) bullets.push(trimmed.replace(/^[-•*]\s+/, ""));
    else if (/^\d+[.)、]\s+/.test(trimmed)) bullets.push(trimmed.replace(/^\d+[.)、]\s+/, ""));
    else paragraphs.push(trimmed);
  }
  if (paragraphs.length === 0 && bullets.length === 0) return null;

  const hasSources = sources.length > 0;
  const answer: Answer = {
    title: "",
    level: hasSources ? "ok" : "general",
    flag: hasSources ? "已由真实模型依据知识库回答" : "通用回答（未引用知识库）",
    paragraphs,
    bullets,
    warnings: hasSources
      ? warnings
      : [
          ...warnings,
          ...(hadSourceLine ? ["模型给出的来源不在只读白名单内，已忽略，不作为知识库依据。"] : []),
          "本回答未引用知识库资料，属于模型通用知识回答，请自行核实关键信息。",
        ],
    sources,
    intent: "qa",
  };
  return enforceEvidenceContract(answer, question, snapshot, ctx);
}

function withFallback(fallback: Answer, reason: string): ModelAnswerResult {
  return {
    answer: {
      ...fallback,
      warnings: [...fallback.warnings, `真实模型不可用，已回退本地规则引擎：${reason}`],
    },
    usedModel: false,
    fallbackReason: reason,
  };
}

/** Answers via pi-agent when enabled and available; otherwise uses the rule engine. */
export async function answerWithModel(
  snapshot: KbSnapshot,
  question: string,
  ctx?: AgentContext,
  options: ModelResponderOptions = {},
): Promise<ModelAnswerResult> {
  const fallback = ruleAnswer(snapshot, question, ctx);
  if (options.enabled === false) {
    return { answer: fallback, usedModel: false, fallbackReason: "未启用" };
  }
  if (detectRefused(question)) {
    return { answer: fallback, usedModel: false, fallbackReason: "越权请求由规则引擎拒绝" };
  }
  if (fallback.level === "conflict") {
    return { answer: fallback, usedModel: false, fallbackReason: "口径冲突由规则引擎按证据并列呈现" };
  }

  const { context, entries, truncated } = buildModelContext(snapshot, question, ctx, options);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  const historyBlock = formatHistory(options.history);
  const kbBlock = entries.length > 0
    ? [
        "知识库资料（与问题相关时优先依据并引用以下资料；若资料与问题无关可以忽略）：",
        context,
        truncated ? "（资料较长，仅展示与问题最相关的部分）" : "",
      ]
    : ["知识库资料：当前知识库中没有与问题相关的资料。若问题不涉及知识库，可直接基于通用知识回答，并说明回答未引用知识库资料。"];
  const prompt = [
    historyBlock ? `对话历史（用于理解当前问题的上下文）：\n${historyBlock}` : "",
    `用户问题：${question}`,
    "",
    ...kbBlock,
  ].filter(Boolean).join("\n");

  try {
    const runner = options.run ?? runCliTask;
    const result = await runner(
      {
        oneShot: true,
        systemPrompt: MODEL_SYSTEM_PROMPT,
        prompt,
        sessionId: "",
        cwd: options.cwd ?? "",
        signal: controller.signal,
      },
      { cliPath: options.cliPath ?? DEFAULT_CLI_PATH },
    );
    if (timedOut) return withFallback(fallback, `模型调用超时（${Math.round((options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)} 秒）`);
    if (result.aborted) return withFallback(fallback, "任务已中止");
    if (result.error || (result.exitCode !== null && result.exitCode !== 0)) {
      return withFallback(fallback, result.error || `退出码 ${result.exitCode}`);
    }
    const parsed = parseModelAnswer(result.output, snapshot, question, ctx);
    if (!parsed) return withFallback(fallback, "模型未返回可解析的回答");
    return { answer: parsed, usedModel: true };
  } catch (err) {
    return withFallback(fallback, err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
