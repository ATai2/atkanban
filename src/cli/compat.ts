import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Local compatibility shim for WorkBuddy installs that only ship the lite-wb
 * ESM bundle (`dist/codebuddy-lite-wb.mjs`). `bin/codebuddy` requires
 * `dist/codebuddy-headless` or `dist/codebuddy` in full/headless mode, so the
 * shim forwards those entry points to the bundle that actually exists.
 *
 * This is a machine-level environment adaptation, not a plugin capability:
 * WorkBuddy updates may overwrite or delete these files, so the plugin checks
 * for them on load and can rewrite them from the settings page.
 */
export const SHIM_SOURCE = `'use strict';
// Compatibility entry added locally: this WorkBuddy build ships only the lite-wb bundle
// (codebuddy-lite-wb.mjs). Full/headless entry requests are forwarded to that bundle so
// \`bin/codebuddy -p ...\` and \`CODEBUDDY_FORCE_HEADLESS_BUNDLE=1\` can start a real process.
const { pathToFileURL } = require('url');
const { join } = require('path');

import(pathToFileURL(join(__dirname, 'codebuddy-lite-wb.mjs')).href).catch((error) => {
    console.error(error);
    process.exit(1);
});
`;

export interface CliCompatStatus {
  /** Directory that contains `bin/` and `dist/` for the configured CLI path. */
  cliRoot: string;
  distDir: string;
  /** True when the install ships the lite-wb bundle and therefore needs the shims. */
  applicable: boolean;
  hasFullEntry: boolean;
  hasHeadlessEntry: boolean;
  /** True when shims are applicable and at least one entry is missing. */
  needsRepair: boolean;
  /** Missing entry file names, e.g. `["codebuddy.js"]`. */
  missing: string[];
  /** Human-readable status text shown in settings and notices. */
  summary: string;
}

export interface CliCompatDeps {
  exists?: (path: string) => boolean;
  write?: (path: string, content: string) => void;
}

export interface CliCompatRepairResult {
  ok: boolean;
  written: string[];
  message: string;
}

const ENTRY_FILES = {
  full: "codebuddy.js",
  headless: "codebuddy-headless.js",
} as const;

const LITE_BUNDLE = "codebuddy-lite-wb.mjs";

interface CompatPaths {
  cliRoot: string;
  distDir: string;
}

/** Maps a CLI executable path to its `cli/` root; returns null for invalid input. */
function resolvePaths(cliPath: string): CompatPaths | null {
  if (!cliPath || /[\0\r\n]/.test(cliPath)) {
    return null;
  }
  const trimmed = cliPath.trim().replace(/[/\\]+$/, "");
  if (!trimmed) {
    return null;
  }
  const cliRoot = dirname(dirname(trimmed));
  if (!cliRoot || cliRoot === "." || cliRoot === dirname(cliRoot)) {
    return null;
  }
  return { cliRoot, distDir: join(cliRoot, "dist") };
}

export function checkCliCompat(
  cliPath: string,
  exists: (path: string) => boolean = existsSync,
): CliCompatStatus {
  const paths = resolvePaths(cliPath);
  if (!paths) {
    return {
      cliRoot: "",
      distDir: "",
      applicable: false,
      hasFullEntry: false,
      hasHeadlessEntry: false,
      needsRepair: false,
      missing: [],
      summary: "未配置有效的 CLI 路径，跳过兼容入口检查",
    };
  }
  const { cliRoot, distDir } = paths;
  const liteBundle = exists(join(distDir, LITE_BUNDLE));
  const hasFullEntry = exists(join(distDir, ENTRY_FILES.full));
  const hasHeadlessEntry = exists(join(distDir, ENTRY_FILES.headless));
  const base: CliCompatStatus = {
    cliRoot,
    distDir,
    applicable: false,
    hasFullEntry,
    hasHeadlessEntry,
    needsRepair: false,
    missing: [],
    summary: "",
  };

  if (!liteBundle) {
    return {
      ...base,
      summary: "当前安装不是仅含 lite-wb 包的 WorkBuddy CLI，无需兼容入口",
    };
  }

  const missing: string[] = [];
  if (!hasFullEntry) missing.push(ENTRY_FILES.full);
  if (!hasHeadlessEntry) missing.push(ENTRY_FILES.headless);
  const needsRepair = missing.length > 0;
  return {
    ...base,
    applicable: true,
    needsRepair,
    missing,
    summary: needsRepair
      ? `缺少兼容入口：${missing.join("、")}（WorkBuddy 更新后可能被移除，可一键修复）`
      : "兼容入口完整",
  };
}

/**
 * Writes missing shim entries into the CLI dist directory.
 * Existing files are never overwritten, and nothing is written when the
 * install does not use the lite-wb bundle.
 */
export function repairCliCompat(
  cliPath: string,
  deps: CliCompatDeps = {},
): CliCompatRepairResult {
  const exists = deps.exists ?? existsSync;
  const write = deps.write ?? ((path: string, content: string) => writeFileSync(path, content, "utf8"));
  const status = checkCliCompat(cliPath, exists);
  if (!status.applicable) {
    return { ok: false, written: [], message: status.summary };
  }
  if (!status.needsRepair) {
    return { ok: true, written: [], message: "兼容入口已完整，无需修复" };
  }
  const written: string[] = [];
  try {
    for (const name of status.missing) {
      const target = join(status.distDir, name);
      write(target, SHIM_SOURCE);
      written.push(target);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, written, message: `写入兼容入口失败：${detail}` };
  }
  return {
    ok: true,
    written,
    message: `已写入兼容入口：${written.map((p) => p.slice(p.lastIndexOf("/") + 1)).join("、")}`,
  };
}
