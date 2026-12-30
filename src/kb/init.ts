/*
 * Knowledge-base directory bootstrap. Creates the whitelisted folders the
 * workbench expects; existing folders and files are never touched.
 */

export interface KbDirectorySpec {
  readonly path: string;
  readonly note: string;
}

export const KB_DIRECTORIES: readonly KbDirectorySpec[] = [
  { path: "00_Inbox", note: "未分类快速捕获" },
  { path: "01_项目", note: "项目记录卡，含里程碑、风险与决策" },
  { path: "02_任务", note: "任务记录卡" },
  { path: "03_知识条目", note: "知识条目记录卡" },
  { path: "04_选题", note: "选题记录卡" },
  { path: "05_方案文档", note: "方案、设计说明等叙述文档" },
  { path: "06_数据库", note: "集中存放 .base 文件" },
  { path: "07_复盘", note: "周复盘叙述文档" },
  { path: "_templates", note: "录入模板" },
  { path: "_assets", note: "附件与图片" },
];

export type DirEntryKind = "folder" | "file" | null;

export interface DirVault {
  lookup(path: string): DirEntryKind | Promise<DirEntryKind>;
  createFolder(path: string): Promise<void>;
}

export interface InitDirsResult {
  created: string[];
  existing: string[];
  conflicts: string[];
  failed: { path: string; reason: string }[];
}

function cleanDirPath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

/** Creates missing knowledge-base folders and reports what happened. */
export async function initKbDirectories(
  vault: DirVault,
  directories: readonly KbDirectorySpec[] = KB_DIRECTORIES,
): Promise<InitDirsResult> {
  const result: InitDirsResult = { created: [], existing: [], conflicts: [], failed: [] };
  for (const spec of directories) {
    const path = cleanDirPath(spec.path);
    if (path === "") {
      result.failed.push({ path: spec.path, reason: "目录路径为空" });
      continue;
    }
    try {
      const kind = await vault.lookup(path);
      if (kind === "folder") {
        result.existing.push(path);
        continue;
      }
      if (kind === "file") {
        result.conflicts.push(path);
        continue;
      }
      await vault.createFolder(path);
      result.created.push(path);
    } catch (err) {
      // A concurrent creation may have won the race; treat it as existing.
      try {
        if ((await vault.lookup(path)) === "folder") {
          result.existing.push(path);
          continue;
        }
      } catch {
        // fall through to failure reporting
      }
      result.failed.push({ path, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

/** One-line Chinese summary for Notice messages. */
export function summarizeInitResult(result: InitDirsResult): string {
  const parts = [`新建 ${result.created.length} 个`, `已存在 ${result.existing.length} 个`];
  if (result.conflicts.length > 0) parts.push(`同名文件占用 ${result.conflicts.length} 个（${result.conflicts.join("、")}）`);
  if (result.failed.length > 0) parts.push(`失败 ${result.failed.length} 个（${result.failed.map((item) => item.path).join("、")}）`);
  return parts.join("，");
}
