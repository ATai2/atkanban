import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { initKbDirectories, KB_DIRECTORIES, summarizeInitResult, type DirVault, type DirEntryKind } from "../src/kb/init";

class MockDirVault implements DirVault {
  readonly folders = new Set<string>();
  readonly files = new Set<string>();
  readonly createdOrder: string[] = [];
  failFor = new Set<string>();

  lookup(path: string): DirEntryKind {
    if (this.folders.has(path)) return "folder";
    if (this.files.has(path)) return "file";
    return null;
  }

  async createFolder(path: string): Promise<void> {
    if (this.failFor.has(path)) throw new Error(`无法创建 ${path}`);
    this.createdOrder.push(path);
    this.folders.add(path);
  }
}

describe("knowledge-base directory initialization", () => {
  it("creates every whitelisted directory once and stays idempotent", async () => {
    const vault = new MockDirVault();
    const first = await initKbDirectories(vault);
    assert.equal(first.created.length, KB_DIRECTORIES.length);
    assert.deepEqual(first.created, KB_DIRECTORIES.map((d) => d.path));
    assert.deepEqual(first.existing, []);
    assert.deepEqual(first.conflicts, []);
    assert.deepEqual(first.failed, []);
    assert.equal(vault.folders.size, KB_DIRECTORIES.length);
    const numbered = KB_DIRECTORIES.map((d) => d.path).filter((p) => /^\d{2}_/.test(p));
    assert.deepEqual(numbered.map((p) => p.slice(0, 2)), ["00", "01", "02", "03", "04", "05", "06", "07"]);
    assert.equal(new Set(numbered.map((p) => p.slice(0, 2))).size, numbered.length);
    for (const path of ["00_Inbox", "01_项目", "02_任务", "03_知识条目", "04_选题", "05_方案文档", "06_数据库", "07_复盘", "_templates", "_assets"]) {
      assert.equal(vault.folders.has(path), true, `missing ${path}`);
    }

    const second = await initKbDirectories(vault);
    assert.deepEqual(second.created, []);
    assert.equal(second.existing.length, KB_DIRECTORIES.length);
    assert.equal(vault.createdOrder.length, KB_DIRECTORIES.length);
  });

  it("keeps existing folders and reports same-name files as conflicts without overwriting", async () => {
    const vault = new MockDirVault();
    vault.folders.add("02_任务");
    vault.files.add("00_Inbox");
    const result = await initKbDirectories(vault);
    assert.equal(result.existing.includes("02_任务"), true);
    assert.equal(result.created.includes("02_任务"), false);
    assert.deepEqual(result.conflicts, ["00_Inbox"]);
    assert.equal(vault.folders.has("00_Inbox"), false);
    assert.equal(vault.files.has("00_Inbox"), true);
    assert.equal(result.created.length, KB_DIRECTORIES.length - 2);
  });

  it("records failures per directory and continues with the rest", async () => {
    const vault = new MockDirVault();
    vault.failFor.add("03_知识条目");
    const result = await initKbDirectories(vault);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0].path, "03_知识条目");
    assert.match(result.failed[0].reason, /无法创建/);
    assert.equal(result.created.length, KB_DIRECTORIES.length - 1);
    assert.equal(vault.folders.has("04_选题"), true);
  });

  it("normalizes trailing slashes and rejects empty directory specs", async () => {
    const vault = new MockDirVault();
    const result = await initKbDirectories(vault, [
      { path: "/00_Inbox/", note: "" },
      { path: "  ", note: "" },
    ]);
    assert.deepEqual(result.created, ["00_Inbox"]);
    assert.equal(result.failed.length, 1);
    assert.match(result.failed[0].reason, /为空/);
  });

  it("summarizes counts, conflicts and failures in Chinese", () => {
    const text = summarizeInitResult({
      created: ["00_Inbox", "02_任务"],
      existing: ["_assets"],
      conflicts: ["01_项目"],
      failed: [{ path: "04_选题", reason: "权限不足" }],
    });
    assert.equal(text, "新建 2 个，已存在 1 个，同名文件占用 1 个（01_项目），失败 1 个（04_选题）");
  });
});
