/*
 * Whitelist scope filtering and in-memory knowledge-base snapshot builder.
 * Deliberately independent of the Obsidian runtime: all reads are injected.
 */

import type { TFile } from "obsidian";
import {
  DEFAULT_SCOPE,
  EXCLUDED_PREFIXES,
  type EntryType,
  type KbEntry,
  type KbSnapshot,
  type ParseError,
} from "../types";
import { FrontmatterParseError, parseDocument } from "./parser";

export interface SnapshotSourceFile {
  path: string;
  content?: string;
  file?: TFile;
}

export interface KbReaders {
  read(path: string): string | null | undefined;
  getFile?(path: string): TFile | undefined;
}

const VALID_TYPES: readonly string[] = ["task", "knowledge", "topic", "project", "doc", "review", "base"];
const EXTRA_EXCLUDED = [".obsidian/", ".trash/"] as const;

export function normalizePath(path: string): string {
  if (typeof path !== "string") {
    return "";
  }
  const cleaned = path.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\uFEFF/, "");
  if (cleaned === "") {
    return "";
  }
  const parts: string[] = [];
  for (const segment of cleaned.split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (parts.length === 0) {
        return "";
      }
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join("/");
}

function prefixOf(path: string): string {
  const normalized = normalizePath(path);
  return normalized === "" ? "" : `${normalized}/`;
}

function matchesPrefix(path: string, prefix: string): boolean {
  const normalizedPrefix = prefixOf(prefix);
  return normalizedPrefix !== "" && path.startsWith(normalizedPrefix);
}

export function isExcluded(path: string): boolean {
  const normalized = normalizePath(path);
  if (normalized === "") {
    return true;
  }
  const allExcluded: readonly string[] = [...EXCLUDED_PREFIXES, ...EXTRA_EXCLUDED];
  return allExcluded.some((prefix) => matchesPrefix(normalized, prefix));
}

export function inScope(path: string, scope: readonly string[] = DEFAULT_SCOPE): boolean {
  const normalized = normalizePath(path);
  if (normalized === "" || isExcluded(normalized)) {
    return false;
  }
  return scope.some((prefix) => matchesPrefix(normalized, prefix));
}

function stringify(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => stringify(item)).filter(Boolean).join(", ");
  }
  return String(value).trim();
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => stringify(item)).filter(Boolean);
  }
  const text = stringify(value);
  if (text === "") {
    return [];
  }
  return text.split(/[,，\s]+/).filter(Boolean);
}

function stripRefPrefix(value: string): string {
  return value.replace(/^(?:doc|prj|task|knowledge|topic|project|review|note):/, "");
}

function buildEntry(
  path: string,
  frontmatter: Record<string, unknown>,
  body: string,
  links: string[],
  file?: TFile,
): KbEntry {
  const basename = path.split("/").pop() ?? path;
  const stem = basename.replace(/\.md$/i, "");
  const id = stringify(frontmatter.id);
  const rawType = stringify(frontmatter.type);
  const type: EntryType = VALID_TYPES.includes(rawType) ? (rawType as EntryType) : "base";
  const explicitRef = stringify(frontmatter.ref);
  const docKey = stringify(frontmatter.doc_key ?? frontmatter.docKey ?? frontmatter.slug ?? frontmatter.key);
  const prjKey = stringify(frontmatter.project_key ?? frontmatter.projectKey ?? frontmatter.key);
  const docPart = stripRefPrefix(docKey || explicitRef || stem || id);
  const prjPart = stripRefPrefix(prjKey || explicitRef || id || stem);

  let ref = explicitRef;
  if (ref === "") {
    if (type === "doc") {
      ref = `doc:${docPart}`;
    } else if (type === "project") {
      ref = `prj:${prjPart}`;
    } else {
      ref = id || stem;
    }
  }

  return {
    ref,
    id,
    type,
    title: stringify(frontmatter.title) || stem,
    status: stringify(frontmatter.status),
    tags: stringList(frontmatter.tags),
    created: stringify(frontmatter.created),
    updated: stringify(frontmatter.updated),
    schemaVersion: stringify(frontmatter.schema_version ?? frontmatter.schemaVersion),
    path,
    frontmatter,
    body,
    links,
    ...(file ? { file } : {}),
  };
}

function refKeys(entry: KbEntry): { primary: string[]; secondary: string[] } {
  const fm = entry.frontmatter;
  const basename = entry.path.split("/").pop() ?? entry.path;
  const stem = basename.replace(/\.md$/i, "");
  const pathNoExt = entry.path.replace(/\.md$/i, "");
  const explicitRef = stringify(fm.ref);
  const docKey = stripRefPrefix(stringify(fm.doc_key ?? fm.docKey ?? fm.slug ?? fm.key));
  const prjKey = stripRefPrefix(stringify(fm.project_key ?? fm.projectKey ?? fm.key));

  const primary = [
    entry.ref,
    entry.id,
    entry.path,
    pathNoExt,
    basename,
    stem,
    ...(explicitRef ? [explicitRef] : []),
  ];

  const secondary: string[] = [];
  if (entry.type === "doc") {
    for (const key of [docKey, stem, entry.id]) {
      if (key) {
        secondary.push(`doc:${stripRefPrefix(key)}`);
      }
    }
  }
  if (entry.type === "project") {
    for (const key of [prjKey, entry.id, stem]) {
      if (key) {
        secondary.push(`prj:${stripRefPrefix(key)}`);
      }
    }
  }
  if (entry.id) {
    secondary.push(`${entry.type}:${entry.id}`);
  }
  for (const alias of stringList(fm.aliases ?? fm.alias)) {
    secondary.push(alias);
    secondary.push(stripRefPrefix(alias));
  }
  return { primary, secondary };
}

export function buildSnapshot(
  files: readonly (string | SnapshotSourceFile)[] = [],
  readers: KbReaders = { read: () => undefined },
  scope: readonly string[] = DEFAULT_SCOPE,
  now = Date.now(),
): KbSnapshot {
  const paths = new Map<string, SnapshotSourceFile | undefined>();
  for (const item of files) {
    const rawPath = typeof item === "string" ? item : item.path;
    const normalized = normalizePath(rawPath);
    if (!paths.has(normalized)) {
      paths.set(normalized, typeof item === "string" ? undefined : item);
    }
  }

  const entries: KbEntry[] = [];
  const byPath: Record<string, KbEntry> = {};
  const byRef: Record<string, KbEntry> = {};
  const parseErrors: ParseError[] = [];

  for (const path of [...paths.keys()].sort()) {
    if (!inScope(path, scope)) {
      continue;
    }
    if (!/\.md$/i.test(path)) {
      continue;
    }
    const source = paths.get(path);
    const content = source?.content ?? readers.read(path);
    if (typeof content !== "string" || content.trim() === "") {
      parseErrors.push({ path, reason: "文件不可读或内容为空，已跳过" });
      continue;
    }
    let parsed;
    try {
      parsed = parseDocument(content);
    } catch (error) {
      const reason =
        error instanceof FrontmatterParseError
          ? `YAML frontmatter 解析失败：${error.message}`
          : `文件解析失败：${error instanceof Error ? error.message : String(error)}`;
      parseErrors.push({ path, reason });
      continue;
    }
    const file = source?.file ?? readers.getFile?.(path);
    const entry = buildEntry(path, parsed.frontmatter, parsed.body, parsed.links, file);
    entries.push(entry);
    byPath[path] = entry;
  }

  for (const entry of entries) {
    for (const key of refKeys(entry).primary) {
      if (key && !Object.prototype.hasOwnProperty.call(byRef, key)) {
        byRef[key] = entry;
      }
    }
  }
  for (const entry of entries) {
    for (const key of refKeys(entry).secondary) {
      if (key && !Object.prototype.hasOwnProperty.call(byRef, key)) {
        byRef[key] = entry;
      }
    }
  }

  return { scope, entries, byRef, byPath, parseErrors, builtAt: now };
}
