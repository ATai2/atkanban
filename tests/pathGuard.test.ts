import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PathBoundaryError,
  assertNoSymlinkEscape,
  assertSafeToolPath,
  validateToolDirectory,
  validateToolPath,
} from "../src/kb/pathGuard";

describe("agent path guard", () => {
  it("accepts whitelisted relative markdown paths including templates", () => {
    assert.equal(validateToolPath("02_任务/笔记.md"), "02_任务/笔记.md");
    assert.equal(validateToolPath("./00_Inbox//草稿.md"), "00_Inbox/草稿.md");
    assert.equal(validateToolPath("07_复盘/2026-W53.md"), "07_复盘/2026-W53.md");
    assert.equal(validateToolPath("_templates/任务模板.md"), "_templates/任务模板.md");
    assert.equal(validateToolDirectory("02_任务"), "02_任务/");
    assert.equal(validateToolDirectory("00_Inbox/"), "00_Inbox/");
  });

  it("rejects absolute, traversal, hidden/config, assets and out-of-scope paths", () => {
    const rejected = [
      "/tmp/x.md",
      "\\tmp\\x.md",
      "C:\\temp\\x.md",
      "~/x.md",
      "../outside.md",
      "02_任务/../../outside.md",
      ".obsidian/plugins/atkanban/data.json",
      "02_任务/.obsidian/app.json",
      ".trash/old.md",
      ".git/config",
      "_assets/图片.md",
      "README.md",
      "06_数据库/任务.base",
      "02_任务/笔记.txt",
      "",
      "   ",
    ];
    for (const path of rejected) {
      assert.throws(() => validateToolPath(path), PathBoundaryError, `should reject ${path}`);
    }
    assert.throws(() => validateToolPath("_templates/任务模板.md", { scope: ["02_任务/"] }), PathBoundaryError);
    assert.throws(() => validateToolDirectory("_assets/"), PathBoundaryError);
  });

  it("rejects symlink escapes while allowing symlinks that stay inside whitelist", async () => {
    const options = {
      basePath: "/vault",
      resolveRealPath: async (rel: string) => {
        if (rel === "02_任务/escape.md") return "/outside/secret.md";
        if (rel === "02_任务/config-link.md") return "/vault/.obsidian/app.md";
        if (rel === "02_任务/internal-link.md") return "/vault/03_知识条目/real.md";
        return `/vault/${rel}`;
      },
    };
    await assert.rejects(
      () => assertSafeToolPath("02_任务/escape.md", {}, options),
      /符号链接指向 vault 外部/,
    );
    await assert.rejects(
      () => assertSafeToolPath("02_任务/config-link.md", {}, options),
      /非白名单目录/,
    );
    assert.equal(await assertSafeToolPath("02_任务/internal-link.md", {}, options), "02_任务/internal-link.md");
    await assert.doesNotReject(() => assertNoSymlinkEscape("02_任务/normal.md", options));
  });
});
