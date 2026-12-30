/*
 * Guarded write contract: targeted frontmatter updates and draft-card creation.
 * All writes are atomic at the vault API boundary; validation happens before any
 * content is handed to Vault.process / Vault.create.
 */

import type { EntryType, TaskDraft, WorkbenchSettings } from "../types";
import { DEFAULT_SCOPE } from "../types";
import { FrontmatterParseError, parseDocument, serializeScalar } from "./parser";
import { isExcluded, normalizePath } from "./scope";
import { SCHEMA_VERSION, validateFieldConstraints } from "./schema";

export interface VaultLike {
  read(path: string): Promise<string>;
  process(path: string, fn: (content: string) => string): Promise<string>;
  create(path: string, content: string): Promise<void>;
  exists(path: string): boolean | Promise<boolean>;
  createFolder?(path: string): Promise<void>;
  list?(dir: string): Promise<readonly string[]>;
  /** Moves a note inside the vault; Obsidian adapter uses fileManager.renameFile to keep links. */
  rename?(oldPath: string, newPath: string): Promise<void>;
  /** Moves a note to the Obsidian trash / .trash; MUST NOT physically delete. */
  trash?(path: string): Promise<string | void>;
  /** Resolves the real filesystem location for symlink escape checks. */
  resolveRealPath?(path: string): Promise<string | null>;
}

export interface WriteScopeOptions {
  scope?: readonly string[];
}

export type DraftSettings = Partial<Pick<WorkbenchSettings, "draftInboxDir">> & {
  now?: Date;
  scope?: readonly string[];
  /** Optional body override used by Agent create tool (legacy draft path omits it). */
  body?: string;
  /** Optional card type override; draft.fields.type still wins. */
  type?: EntryType;
};

const GLOBAL_EXCLUDED_PREFIXES = [".obsidian/", ".trash/", ".git/", "_assets/"] as const;

function pathWithinScope(path: string, scope: readonly string[] = DEFAULT_SCOPE): boolean {
  const normalized = normalizePath(path);
  if (normalized === "") return false;
  if (GLOBAL_EXCLUDED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return false;
  return scope.some((prefix) => {
    const dir = prefix.endsWith("/") ? prefix : `${prefix}/`;
    return normalized.startsWith(dir);
  });
}

const SAFE_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const SAFE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const FORBIDDEN_KEYS = new Set(["body", "__proto__", "constructor", "prototype"]);
const DEFAULT_INBOX = "00_Inbox/";

function assertSafeFields(fields: Record<string, unknown>): void {
  for (const key of Object.keys(fields)) {
    if (!SAFE_KEY_PATTERN.test(key) || FORBIDDEN_KEYS.has(key)) {
      throw new Error(`非法的 frontmatter 字段名：${key}`);
    }
    const value = fields[key];
    if (typeof value === "function" || typeof value === "symbol") {
      throw new Error(`字段 ${key} 的值类型不可序列化`);
    }
  }
}

function serializeFieldLines(key: string, value: unknown): string[] {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return [`${key}: []`];
    }
    return [`${key}:`, ...value.map((item) => `  - ${serializeScalar(item)}`)];
  }
  if (value === null || value === undefined) {
    return [`${key}: ""`];
  }
  return [`${key}: ${serializeScalar(value)}`];
}

interface RawBlock {
  key: string | null;
  lines: string[];
}

const TOP_KEY_PATTERN = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(?:\s|$)/;

function splitRawBlocks(rawLines: readonly string[]): RawBlock[] {
  const blocks: RawBlock[] = [];
  for (const line of rawLines) {
    const keyMatch = TOP_KEY_PATTERN.exec(line);
    if (keyMatch && !line.startsWith(" ") && !line.startsWith("\t")) {
      blocks.push({ key: keyMatch[1], lines: [line] });
    } else if (blocks.length > 0 && (/^\s/.test(line) || /^-\s/.test(line))) {
      blocks[blocks.length - 1].lines.push(line);
    } else {
      blocks.push({ key: null, lines: [line] });
    }
  }
  return blocks;
}

function patchFrontmatter(content: string, fields: Record<string, unknown>): string {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === "") {
      continue;
    }
    if (lines[i].trim() === "---") {
      start = i;
    }
    break;
  }
  if (start === -1) {
    throw new FrontmatterParseError("文件缺少 YAML frontmatter 起始分隔符 ---");
  }
  let end = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^(?:---|\.\.\.)\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  if (end === -1) {
    throw new FrontmatterParseError("YAML frontmatter 未闭合，缺少结束分隔符 ---");
  }
  const rawYamlLines = lines.slice(start + 1, end);
  const body = lines.slice(end + 1).join("\n");
  const parsed = parseDocument(normalized);
  const merged: Record<string, unknown> = { ...parsed.frontmatter, ...fields };
  const errors = validateFieldConstraints(merged);
  if (errors.length > 0) {
    throw new Error(`字段校验失败：${errors.join("；")}`);
  }

  const blocks = splitRawBlocks(rawYamlLines);
  for (const key of Object.keys(fields)) {
    const serialized = serializeFieldLines(key, fields[key]);
    const existing = blocks.find((block) => block.key === key);
    if (existing) {
      existing.lines = serialized;
    } else {
      blocks.push({ key, lines: serialized });
    }
  }
  const newYamlLines = blocks.flatMap((block) => block.lines);
  const prefix = lines.slice(0, start);
  return [...prefix, "---", ...newYamlLines, "---", body].join("\n");
}

export function previewUpdateFields(content: string, fields: Record<string, unknown>): string {
  assertSafeFields(fields);
  if (Object.keys(fields).length === 0) {
    throw new Error("没有需要更新的 frontmatter 字段");
  }
  return patchFrontmatter(content, fields);
}

export async function safeUpdateFields(
  vault: VaultLike,
  path: string,
  fields: Record<string, unknown>,
  options: WriteScopeOptions = {},
): Promise<string> {
  const raw = typeof path === "string" ? path.trim() : "";
  if (raw.startsWith("/") || raw.startsWith("\\") || raw.split(/[\\/]/).includes("..")) {
    throw new Error(`路径不在只读白名单内，拒绝写入：${path}`);
  }
  const normalized = normalizePath(path);
  if (!pathWithinScope(normalized, options.scope ?? DEFAULT_SCOPE)) {
    throw new Error(`路径不在只读白名单内，拒绝写入：${path}`);
  }
  assertSafeFields(fields);
  if (Object.keys(fields).length === 0) {
    throw new Error("没有需要更新的 frontmatter 字段");
  }
  // Pre-check existence and readability so failures never reach the write stage.
  await vault.read(normalized);
  return vault.process(normalized, (content) => patchFrontmatter(content, fields));
}

function assertWritablePath(path: string, options: WriteScopeOptions, requireMarkdown = true): string {
  const raw = typeof path === "string" ? path.trim() : "";
  if (!raw) throw new Error("路径不能为空");
  if (raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(raw) || raw.split(/[\\/]/).includes("..")) {
    throw new Error(`路径不在只读白名单内，拒绝写入：${path}`);
  }
  const normalized = normalizePath(raw);
  if (!pathWithinScope(normalized, options.scope ?? DEFAULT_SCOPE)) {
    throw new Error(`路径不在只读白名单内，拒绝写入：${path}`);
  }
  if (requireMarkdown && !/\.md$/i.test(normalized)) {
    throw new Error(`仅允许写入 Markdown 文件：${path}`);
  }
  return normalized;
}

/** Appends markdown to an existing note while preserving all existing bytes. */
export async function appendNote(
  vault: VaultLike,
  path: string,
  content: string,
  options: WriteScopeOptions = {},
): Promise<string> {
  const normalized = assertWritablePath(path, options);
  if (typeof content !== "string" || content.trim() === "") {
    throw new Error("追加内容不能为空");
  }
  await vault.read(normalized);
  return vault.process(normalized, (existing) => {
    const endsWithNewline = existing.endsWith("\n");
    const prefix = endsWithNewline ? "" : "\n";
    const addition = content.replace(/\r\n?/g, "\n");
    const suffix = addition.endsWith("\n") ? "" : "\n";
    return `${existing}${prefix}${addition}${suffix}`;
  });
}

/** Replaces an exact text fragment, keeping the rest of the note unchanged. */
export async function editNote(
  vault: VaultLike,
  path: string,
  oldText: string,
  newText: string,
  options: WriteScopeOptions & { replaceAll?: boolean } = {},
): Promise<string> {
  const normalized = assertWritablePath(path, options);
  if (typeof oldText !== "string" || oldText === "") {
    throw new Error("oldText 不能为空");
  }
  if (typeof newText !== "string") {
    throw new Error("newText 必须为字符串");
  }
  await vault.read(normalized);
  return vault.process(normalized, (existing) => {
    const first = existing.indexOf(oldText);
    if (first === -1) {
      throw new Error("未在目标笔记中找到要替换的文本");
    }
    const second = existing.indexOf(oldText, first + oldText.length);
    if (second !== -1 && !options.replaceAll) {
      throw new Error("oldText 在笔记中匹配到多处，请提供更精确的片段或设置 replaceAll");
    }
    if (options.replaceAll) {
      return existing.split(oldText).join(newText);
    }
    return `${existing.slice(0, first)}${newText}${existing.slice(first + oldText.length)}`;
  });
}

/** Moves/renames a note within the whitelist; adapter rename keeps wikilinks resolvable. */
export async function moveNote(
  vault: VaultLike,
  fromPath: string,
  toPath: string,
  options: WriteScopeOptions = {},
): Promise<string> {
  const from = assertWritablePath(fromPath, options);
  const to = assertWritablePath(toPath, options);
  if (from === to) {
    throw new Error("源路径与目标路径相同，无需移动");
  }
  if (!(await vault.exists(from))) {
    throw new Error(`文件不存在：${from}`);
  }
  if (await vault.exists(to)) {
    throw new Error(`目标路径已存在，拒绝覆盖：${to}`);
  }
  if (!vault.rename) {
    throw new Error("当前写入适配器不支持移动/重命名，操作未执行");
  }
  await vault.rename(from, to);
  return to;
}

/** Moves a note to the Obsidian trash (or .trash fallback); never deletes physically. */
export async function deleteNote(
  vault: VaultLike,
  path: string,
  options: WriteScopeOptions & { trashDir?: string } = {},
): Promise<string> {
  const normalized = assertWritablePath(path, options);
  if (!(await vault.exists(normalized))) {
    throw new Error(`文件不存在：${normalized}`);
  }
  if (vault.trash) {
    const result = await vault.trash(normalized);
    return typeof result === "string" && result ? result : `.trash/${normalized}`;
  }
  if (vault.rename) {
    const trashDir = normalizePath(options.trashDir ?? ".trash").replace(/\/+$/, "") || ".trash";
    const base = normalized.split("/").pop() ?? "note.md";
    let target = `${trashDir}/${Date.now().toString(36)}-${base}`;
    for (let i = 1; await vault.exists(target) && i < 100; i += 1) {
      target = `${trashDir}/${Date.now().toString(36)}-${i}-${base}`;
    }
    await vault.rename(normalized, target);
    return target;
  }
  throw new Error("当前写入适配器不支持移至回收站，拒绝物理删除");
}

function dateParts(date: Date): { stamp: string; isoDate: string } {
  const pad = (value: number) => String(value).padStart(2, "0");
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  return { stamp: `${year}${month}${day}`, isoDate: `${year}-${month}-${day}` };
}

function safeTitleStem(title: string): string {
  return title
    .trim()
    .replace(/[\\/:*?"<>|\[\]#\r\n\t]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "未命名任务";
}

function canonicalDraftJson(draft: TaskDraft): string {
  const sortedFields = Object.fromEntries(Object.entries(draft.fields).sort(([a], [b]) => a.localeCompare(b)));
  const normalizedBasis = draft.basis
    .map((ref) => ({ ref: ref.ref, title: ref.title, path: ref.path }))
    .sort((a, b) => a.ref.localeCompare(b.ref) || a.path.localeCompare(b.path));
  return JSON.stringify([draft.title, draft.targetDir, sortedFields, normalizedBasis]);
}

export function draftConfirmToken(draft: TaskDraft): string {
  const input = canonicalDraftJson(draft);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `confirm-${hash.toString(16).padStart(8, "0")}`;
}

async function findExistingId(vault: VaultLike, dir: string, path: string): Promise<string> {
  const content = await vault.read(path);
  try {
    return String(parseDocument(content).frontmatter.id ?? "").trim();
  } catch {
    return "";
  }
}

function basisLines(draft: TaskDraft): string[] {
  if (draft.basis.length === 0) {
    return ["- 无（待补充）"];
  }
  return draft.basis.map((ref) => {
    const stem = normalizePath(ref.path).split("/").pop()?.replace(/\.md$/i, "") || ref.title;
    return `- [[${stem}]]（${ref.ref} · ${ref.path}）`;
  });
}

export async function createDraftCard(
  vault: VaultLike,
  draft: TaskDraft,
  settings: DraftSettings = {},
): Promise<string> {
  const title = typeof draft.title === "string" ? draft.title.trim() : "";
  if (title === "") {
    throw new Error("草稿标题不能为空");
  }
  if (!draft.fields || typeof draft.fields !== "object") {
    throw new Error("草稿字段必须为对象");
  }
  assertSafeFields(draft.fields);

  const rawDir = settings.draftInboxDir ?? DEFAULT_INBOX;
  if (typeof rawDir === "string" && (rawDir.trim().startsWith("/") || rawDir.trim().startsWith("\\") || rawDir.split(/[\\/]/).includes(".."))) {
    throw new Error(`草稿目录不在白名单内，拒绝写入：${rawDir}`);
  }
  const dir = normalizePath(rawDir).replace(/\/+$/, "");
  if (dir === "" || !pathWithinScope(`${dir}/__probe__.md`, settings.scope ?? DEFAULT_SCOPE)) {
    throw new Error(`草稿目录不在白名单内，拒绝写入：${rawDir}`);
  }
  const now = settings.now ?? new Date();
  const { stamp, isoDate } = dateParts(now);
  const explicitId = String(draft.fields.id ?? "").trim();
  if (explicitId !== "" && !SAFE_ID_PATTERN.test(explicitId)) {
    throw new Error(`非法的任务 id：${explicitId}`);
  }
  const requestedType = String(draft.fields.type ?? settings.type ?? "task");
  const idPrefixMap: Record<string, string> = {
    task: "task",
    knowledge: "note",
    topic: "topic",
    project: "prj",
    doc: "doc",
    review: "review",
    base: "base",
  };
  const idPrefix = idPrefixMap[requestedType] ?? "task";

  let id = explicitId;
  let targetPath = "";
  for (let attempt = 1; attempt <= 999; attempt += 1) {
    const seq = String(attempt).padStart(3, "0");
    const candidateId = explicitId || `${idPrefix}-${stamp}-${seq}`;
    const candidate = `${dir}/${stamp}-${seq}-${safeTitleStem(title)}.md`;
    if (await vault.exists(candidate)) {
      if (explicitId && (await findExistingId(vault, dir, candidate)) === explicitId) {
        throw new Error(`任务 id 已存在，拒绝重复创建：${explicitId}`);
      }
      continue;
    }
    let duplicate = false;
    if (vault.list) {
      const files = await vault.list(dir);
      for (const filePath of files) {
        if (!/\.md$/i.test(filePath)) {
          continue;
        }
        const normalized = normalizePath(filePath);
        if (await vault.exists(normalized) && (await findExistingId(vault, dir, normalized)) === candidateId) {
          duplicate = true;
          break;
        }
      }
    }
    if (duplicate) {
      if (explicitId) {
        throw new Error(`任务 id 已存在，拒绝重复创建：${explicitId}`);
      }
      continue;
    }
    id = candidateId;
    targetPath = candidate;
    break;
  }
  if (targetPath === "") {
    throw new Error("无法分配可用的任务草稿路径");
  }

  const defaultStatusByType: Record<string, string> = {
    task: "todo",
    knowledge: "inbox",
    topic: "idea",
    project: "进行中",
    doc: "draft",
    review: "draft",
    base: "active",
  };
  const baseFields: Record<string, unknown> = requestedType === "task"
    ? {
        project: "",
        priority: "P2",
        due: "",
        blocked_by: "",
        block_reason: "",
        dod: "",
      }
    : {};
  const frontmatter: Record<string, unknown> = {
    id,
    type: requestedType,
    title,
    status: defaultStatusByType[requestedType] ?? "todo",
    tags: [],
    created: isoDate,
    updated: isoDate,
    schema_version: SCHEMA_VERSION,
    ...baseFields,
    ...draft.fields,
  };
  const errors = validateFieldConstraints(frontmatter);
  if (errors.length > 0) {
    throw new Error(`草稿字段校验失败：${errors.join("；")}`);
  }

  const yamlLines = Object.entries(frontmatter).flatMap(([key, value]) => serializeFieldLines(key, value));
  const targetDir = normalizePath(draft.targetDir);
  let bodyLines: string[];
  if (typeof settings.body === "string") {
    bodyLines = [settings.body.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "")];
  } else if (requestedType === "task") {
    bodyLines = [
      `# ${title}`,
      "",
      "## 目标",
      "",
      "（待补充）",
      "",
      "## 验收标准",
      "",
      "（待补充）",
      "",
      "## 依据来源",
      ...basisLines(draft),
    ];
  } else {
    bodyLines = [
      `# ${title}`,
      "",
      "## 正文",
      "",
      "（待补充）",
      "",
      "## 依据来源",
      ...basisLines(draft),
    ];
  }
  if (targetDir !== "" && targetDir !== dir && !isExcluded(targetDir)) {
    bodyLines.push("", `建议归档目录：${targetDir}`);
  }
  const content = ["---", ...yamlLines, "---", "", ...bodyLines, ""].join("\n");

  if (vault.createFolder && !vault.exists(dir)) {
    try {
      await vault.createFolder(dir);
    } catch {
      // Folder may have been created concurrently; create() will still validate the target.
    }
  }
  await vault.create(targetPath, content);
  return targetPath;
}

/** Creates a quick-capture task card in the inbox directory without AI involvement. */
export async function createQuickCapture(
  vault: VaultLike,
  title: string,
  settings: DraftSettings = {},
): Promise<string> {
  const trimmed = typeof title === "string" ? title.trim() : "";
  if (!trimmed) {
    throw new Error("任务标题不能为空");
  }
  const dir = normalizePath(settings.draftInboxDir ?? DEFAULT_INBOX).replace(/\/+$/, "");
  const draft: TaskDraft = {
    title: trimmed,
    targetDir: `${dir}/`,
    fields: { status: "todo", priority: "P2", tags: ["inbox"] },
    basis: [],
  };
  return createDraftCard(vault, draft, settings);
}

export async function adoptDraft(
  vault: VaultLike,
  draft: TaskDraft,
  confirmToken: string,
  draftInboxDir?: string,
): Promise<string> {
  const accepted = confirmToken === "CONFIRMED" || confirmToken === draftConfirmToken(draft);
  if (typeof confirmToken !== "string" || !accepted) {
    throw new Error("缺少或错误的二次确认令牌，草稿未写入知识库");
  }
  const settings: DraftSettings = draftInboxDir ? { draftInboxDir } : {};
  return createDraftCard(vault, draft, settings);
}
