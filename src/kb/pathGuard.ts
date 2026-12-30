/*
 * Strict path boundary checks for Agent knowledge-base tools.
 * Legacy snapshot/writer behavior stays in scope.ts; tool execution uses the
 * stricter checks here: reject absolute paths, traversal, hidden/vault config
 * directories, excluded assets, out-of-scope paths and symlink escapes.
 */

import path from "node:path";
import { DEFAULT_SCOPE } from "../types";

export const TOOL_ALLOWED_DIRS: readonly string[] = [...DEFAULT_SCOPE, "_templates/"] as const;

export interface ToolPathOptions {
  /** Allowed directory prefixes (defaults to the KB whitelist plus _templates/). */
  scope?: readonly string[];
  requireMarkdown?: boolean;
}

export interface SymlinkGuardOptions {
  /** Real (resolved) vault root path. */
  basePath?: string;
  /** Resolves an existing target or its nearest existing ancestor to a real path. */
  resolveRealPath?: (relativePath: string) => Promise<string | null>;
}

export class PathBoundaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathBoundaryError";
  }
}

function scopeOf(scope?: readonly string[]): readonly string[] {
  return scope && scope.length > 0 ? scope : TOOL_ALLOWED_DIRS;
}

function matchesAllowedDir(normalized: string, dir: string): boolean {
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  return normalized.startsWith(prefix);
}

/**
 * Validates and normalizes a vault-relative tool path without silently
 * resolving traversal (normalizePath in scope.ts would collapse "..").
 */
export function validateToolPath(raw: unknown, options: ToolPathOptions = {}): string {
  if (typeof raw !== "string") {
    throw new PathBoundaryError("路径必须为字符串");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new PathBoundaryError("路径不能为空");
  }
  if (trimmed.includes("\0")) {
    throw new PathBoundaryError("路径包含非法空字节");
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith("~")) {
    throw new PathBoundaryError(`拒绝绝对路径或 vault 外路径：${raw}`);
  }
  const slashNormalized = trimmed.replace(/\\/g, "/");
  const segments: string[] = [];
  for (const segment of slashNormalized.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      throw new PathBoundaryError(`拒绝包含 .. 的路径穿越：${raw}`);
    }
    if (segment.startsWith(".")) {
      throw new PathBoundaryError(`拒绝访问隐藏目录或配置目录：${raw}`);
    }
    if (segment === "_assets") {
      throw new PathBoundaryError(`拒绝访问附件目录：${raw}`);
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw new PathBoundaryError("路径不能为空");
  }
  const normalized = segments.join("/");
  const allowed = scopeOf(options.scope);
  if (!allowed.some((dir) => matchesAllowedDir(normalized, dir))) {
    throw new PathBoundaryError(`路径不在白名单目录内，拒绝访问：${raw}`);
  }
  if (options.requireMarkdown !== false && !/\.md$/i.test(normalized)) {
    throw new PathBoundaryError(`仅允许访问 Markdown 文件：${raw}`);
  }
  return normalized;
}

/** Normalizes a whitelisted destination directory such as "00_Inbox/". */
export function validateToolDirectory(raw: unknown, scope?: readonly string[]): string {
  const value = typeof raw === "string" && raw.trim() ? raw.trim() : "00_Inbox/";
  const probe = validateToolPath(`${value.replace(/\/+$/, "")}/__probe__.md`, {
    scope,
    requireMarkdown: true,
  });
  return `${probe.slice(0, -"__probe__.md".length)}`.replace(/\/+$/, "") + "/";
}

function insideBase(basePath: string, target: string): string | null {
  const base = path.resolve(basePath);
  const resolved = path.resolve(target);
  const rel = path.relative(base, resolved);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  return rel.split(path.sep).join("/");
}

/**
 * Rejects symlink escapes. The resolver must return the real target path
 * (absolute) for existing paths or the nearest existing ancestor joined with
 * the remaining relative segments for new files.
 */
export async function assertNoSymlinkEscape(
  normalizedPath: string,
  options: SymlinkGuardOptions,
  pathOptions: ToolPathOptions = {},
): Promise<void> {
  if (!options.resolveRealPath || !options.basePath) return;
  let real: string | null;
  try {
    real = await options.resolveRealPath(normalizedPath);
  } catch (err) {
    throw new PathBoundaryError(
      `无法校验路径真实位置：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!real) return;
  if (!path.isAbsolute(real)) {
    throw new PathBoundaryError(`路径解析结果不是绝对路径，拒绝访问：${normalizedPath}`);
  }
  const rel = insideBase(options.basePath, real);
  if (rel === null) {
    throw new PathBoundaryError(`符号链接指向 vault 外部，拒绝访问：${normalizedPath}`);
  }
  try {
    validateToolPath(rel, { ...pathOptions, requireMarkdown: false });
  } catch {
    throw new PathBoundaryError(`符号链接指向非白名单目录，拒绝访问：${normalizedPath}`);
  }
}

export async function assertSafeToolPath(
  raw: unknown,
  pathOptions: ToolPathOptions = {},
  symlinkOptions: SymlinkGuardOptions = {},
): Promise<string> {
  const normalized = validateToolPath(raw, pathOptions);
  await assertNoSymlinkEscape(normalized, symlinkOptions, pathOptions);
  return normalized;
}
