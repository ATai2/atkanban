/*
 * Guarded write contract: targeted frontmatter updates and draft-card creation.
 * All writes are atomic at the vault API boundary; validation happens before any
 * content is handed to Vault.process / Vault.create.
 */

import type { TaskDraft, WorkbenchSettings } from "../types";
import { FrontmatterParseError, parseDocument, serializeScalar } from "./parser";
import { inScope, isExcluded, normalizePath } from "./scope";
import { SCHEMA_VERSION, validateFieldConstraints } from "./schema";

export interface VaultLike {
  read(path: string): Promise<string>;
  process(path: string, fn: (content: string) => string): Promise<string>;
  create(path: string, content: string): Promise<void>;
  exists(path: string): boolean | Promise<boolean>;
  createFolder?(path: string): Promise<void>;
  list?(dir: string): Promise<readonly string[]>;
}

export type DraftSettings = Partial<Pick<WorkbenchSettings, "draftInboxDir">> & {
  now?: Date;
};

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

export async function safeUpdateFields(
  vault: VaultLike,
  path: string,
  fields: Record<string, unknown>,
): Promise<string> {
  const normalized = normalizePath(path);
  if (!inScope(normalized)) {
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

  const dir = normalizePath(settings.draftInboxDir ?? DEFAULT_INBOX).replace(/\/+$/, "");
  if (dir === "" || !inScope(`${dir}/probe.md`)) {
    throw new Error(`草稿目录不在白名单内，拒绝写入：${settings.draftInboxDir ?? DEFAULT_INBOX}`);
  }
  const now = settings.now ?? new Date();
  const { stamp, isoDate } = dateParts(now);
  const explicitId = String(draft.fields.id ?? "").trim();
  if (explicitId !== "" && !SAFE_ID_PATTERN.test(explicitId)) {
    throw new Error(`非法的任务 id：${explicitId}`);
  }

  let id = explicitId;
  let targetPath = "";
  for (let attempt = 1; attempt <= 999; attempt += 1) {
    const seq = String(attempt).padStart(3, "0");
    const candidateId = explicitId || `task-${stamp}-${seq}`;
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

  const frontmatter: Record<string, unknown> = {
    id,
    type: "task",
    title,
    status: "todo",
    tags: [],
    created: isoDate,
    updated: isoDate,
    schema_version: SCHEMA_VERSION,
    project: "",
    priority: "P2",
    due: "",
    blocked_by: "",
    block_reason: "",
    dod: "",
    ...draft.fields,
  };
  const errors = validateFieldConstraints(frontmatter);
  if (errors.length > 0) {
    throw new Error(`草稿字段校验失败：${errors.join("；")}`);
  }

  const yamlLines = Object.entries(frontmatter).flatMap(([key, value]) => serializeFieldLines(key, value));
  const targetDir = normalizePath(draft.targetDir);
  const bodyLines = [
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
