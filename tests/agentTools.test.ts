import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AgentToolExecutor, buildLineDiff, canonicalToolName, providerToolName } from "../src/agent/kbTools";
import { buildSnapshot } from "../src/kb/scope";
import { parseDocument } from "../src/kb/parser";
import { PathWriteQueue } from "../src/kb/writeQueue";
import type { VaultLike } from "../src/kb/writer";
import type { KbSnapshot } from "../src/types";
import type { ToolApprovalRequest as ApprovalRequest } from "../src/agent/kbTools";

class MemoryVault implements VaultLike {
  readonly files = new Map<string, string>();
  readonly trashed = new Map<string, string>();
  processCalls = 0;
  createCalls = 0;
  renameCalls = 0;
  trashCalls = 0;
  processDelayMs = 0;
  failNextProcess = false;
  failNextProcessAfterCommit = false;
  failNextRename = false;
  failNextRenameAfterCommit = false;
  failNextTrashAfterMove = false;
  symlinks = new Map<string, string>();

  async read(path: string): Promise<string> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error(`文件不存在：${path}`);
    return value;
  }

  async process(path: string, fn: (content: string) => string): Promise<string> {
    this.processCalls += 1;
    const before = this.files.get(path);
    if (before === undefined) throw new Error(`文件不存在：${path}`);
    const next = fn(before);
    if (this.processDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.processDelayMs));
    if (this.failNextProcess) {
      this.failNextProcess = false;
      throw new Error("模拟 Vault.process 失败");
    }
    this.files.set(path, next);
    if (this.failNextProcessAfterCommit) {
      this.failNextProcessAfterCommit = false;
      throw new Error("模拟 Vault.process 提交后失败");
    }
    return next;
  }

  async create(path: string, content: string): Promise<void> {
    this.createCalls += 1;
    if (this.files.has(path)) throw new Error(`文件已存在：${path}`);
    this.files.set(path, content);
  }

  exists(path: string): boolean {
    return this.files.has(path);
  }

  async list(dir: string): Promise<readonly string[]> {
    const prefix = `${dir.replace(/\/+$/, "")}/`;
    return [...this.files.keys()].filter((path) => path.startsWith(prefix));
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    this.renameCalls += 1;
    const content = this.files.get(oldPath);
    if (content === undefined) throw new Error(`文件不存在：${oldPath}`);
    if (this.files.has(newPath)) throw new Error(`目标已存在：${newPath}`);
    if (this.failNextRename) {
      this.failNextRename = false;
      throw new Error("模拟重命名失败");
    }
    this.files.delete(oldPath);
    this.files.set(newPath, content);
    if (this.failNextRenameAfterCommit) {
      this.failNextRenameAfterCommit = false;
      throw new Error("模拟重命名提交后失败");
    }
  }

  async trash(path: string): Promise<string> {
    this.trashCalls += 1;
    const content = this.files.get(path);
    if (content === undefined) throw new Error(`文件不存在：${path}`);
    const target = `.trash/${path}`;
    this.files.delete(path);
    this.files.set(target, content);
    this.trashed.set(target, content);
    if (this.failNextTrashAfterMove) {
      this.failNextTrashAfterMove = false;
      throw new Error("模拟回收站失败");
    }
    return target;
  }

  async resolveRealPath(relativePath: string): Promise<string | null> {
    const link = this.symlinks.get(relativePath);
    if (link) return link;
    return `/vault/${relativePath}`;
  }
}

function makeNote(frontmatter: Record<string, unknown>, body = "正文 [[双链]]\n"): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (Array.isArray(value)) {
      if (!value.length) lines.push(`${key}: []`);
      else lines.push(`${key}:`, ...value.map((item) => `  - ${item}`));
    } else {
      lines.push(`${key}: ${typeof value === "string" && /[:#]/.test(value) ? JSON.stringify(value) : String(value)}`);
    }
  }
  return ["---", ...lines, "---", "", body].join("\n");
}

const ORIGINAL_NOTE = [
  "---",
  "id: task-20261229-001",
  "# 手工注释",
  "type: task",
  "title: 完成插件原型",
  "status: todo",
  "custom_field: 保留",
  "tags:",
  "  - 插件",
  "schema_version: 1.0",
  "---",
  "",
  "# 手写正文",
  "",
  "这段正文和 [[双链]] 必须原样保留。",
  "",
].join("\n");

function setup(extra: Partial<ConstructorParameters<typeof AgentToolExecutor>[0]> = {}) {
  const vault = new MemoryVault();
  vault.files.set("02_任务/20261229-001-原型.md", ORIGINAL_NOTE);
  vault.files.set(
    "02_任务/20261229-002-阻塞.md",
    makeNote({
      id: "task-20261229-002",
      type: "task",
      title: "阻塞任务",
      status: "blocked",
      blocked_by: "task-20261229-001",
      block_reason: "等待确认",
      schema_version: "1.0",
    }),
  );
  vault.files.set(
    "03_知识条目/GraphRAG资料.md",
    makeNote({
      id: "note-1",
      type: "knowledge",
      title: "GraphRAG 对比",
      status: "structured",
      schema_version: "1.0",
    }, "GraphRAG 使用 schema 驱动检索。"),
  );
  let snapshot: KbSnapshot = buildFrom(vault);
  const approvals: ApprovalRequest[] = [];
  let approvalDecision: (req: ApprovalRequest) => Promise<"allow" | "deny" | "timeout" | "cancelled"> = async () => "allow";
  const executor = new AgentToolExecutor({
    vault,
    getSnapshot: () => snapshot,
    refresh: () => {
      snapshot = buildFrom(vault);
    },
    draftInboxDir: "00_Inbox/",
    basePath: "/vault",
    resolveRealPath: (rel) => vault.resolveRealPath(rel),
    now: () => new Date(2026, 11, 31, 10, 0, 0),
    ...extra,
  });
  const execute = (name: string, args: Record<string, unknown>, ctx: Partial<Parameters<AgentToolExecutor["execute"]>[2]> = {}) =>
    executor.execute(name, args, {
      permissionMode: ctx.permissionMode ?? "ask",
      requestApproval:
        ctx.requestApproval ??
        (async (req) => {
          approvals.push(req);
          return approvalDecision(req);
        }),
      signal: ctx.signal,
      toolCallId: ctx.toolCallId ?? "call-1",
      approvalTimeoutMs: ctx.approvalTimeoutMs,
    });
  return {
    vault,
    executor,
    execute,
    approvals,
    setDecision: (fn: typeof approvalDecision) => { approvalDecision = fn; },
  };
}

function buildFrom(vault: MemoryVault): KbSnapshot {
  const files = [...vault.files.keys()].filter((path) => !path.startsWith(".trash/"));
  return buildSnapshot(files, { read: (path) => vault.files.get(path) ?? null });
}

describe("agent KB tools: read operations", () => {
  it("lists scope, searches, reads and aggregates from the whitelisted snapshot", async () => {
    const { execute } = setup();
    const list = await execute("kb.list_scope", {});
    assert.equal(list.ok, true);
    assert.match(list.text, /白名单目录/);
    assert.match(list.text, /记录卡数量：3/);
    assert.match(list.text, /02_任务\/20261229-001-原型\.md/);

    const search = await execute("kb.search", { query: "GraphRAG" });
    assert.equal(search.ok, true);
    assert.match(search.text, /03_知识条目\/GraphRAG资料\.md/);
    assert.doesNotMatch(search.text, /20261229-001-原型/);

    const readByRef = await execute("kb.read", { ref: "task-20261229-002" });
    assert.equal(readByRef.ok, true);
    assert.match(readByRef.text, /阻塞任务/);
    assert.match(readByRef.path ?? "", /20261229-002/);

    const readByPath = await execute("kb.read", { path: "02_任务/20261229-001-原型.md" });
    assert.equal(readByPath.ok, true);
    assert.match(readByPath.text, /custom_field/);
    assert.match(readByPath.text, /保留/);
    assert.match(readByPath.text, /这段正文/);

    const aggregate = await execute("kb.aggregate", { fields: "status,priority" });
    assert.equal(aggregate.ok, true);
    assert.match(aggregate.text, /阻塞任务：1/);
    assert.match(aggregate.text, /字段 status/);
  });

  it("maps provider-safe names and canonical dotted names", () => {
    assert.equal(canonicalToolName("kb_update_fields"), "kb.update_fields");
    assert.equal(canonicalToolName("kb.update_fields"), "kb.update_fields");
    assert.equal(canonicalToolName("bash"), null);
    assert.equal(providerToolName("kb.update_fields"), "kb_update_fields");
  });
});

describe("agent KB tools: write operations with permissions and previews", () => {
  it("creates a stable-id card with preview after approval and refreshes snapshot", async () => {
    const { vault, execute, approvals } = setup();
    const result = await execute("kb.create", {
      title: "整理发布清单",
      dir: "02_任务/",
      fields: { priority: "P1", dod: "清单完成" },
      body: "# 整理发布清单\n\n- 事项一",
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].name, "kb.create");
    assert.equal(approvals[0].operation, "创建");
    assert.match(approvals[0].preview ?? "", /整理发布清单/);
    assert.ok(result.path?.startsWith("02_任务/20261231-001-整理发布清单.md"));
    const content = vault.files.get(result.path!) ?? "";
    const parsed = parseDocument(content);
    assert.equal(parsed.frontmatter.id, "task-20261231-001");
    assert.equal(parsed.frontmatter.priority, "P1");
    assert.equal(parsed.frontmatter.type, "task");
    assert.match(parsed.body, /事项一/);

    const readBack = await execute("kb.read", { path: result.path! }, { permissionMode: "read-only" });
    assert.equal(readBack.ok, true);
    assert.match(readBack.text, /整理发布清单/);
  });

  it("updates only target frontmatter fields, preserves body/comments/unknown fields and records diff preview", async () => {
    const { vault, execute, approvals } = setup();
    const result = await execute("kb.update_fields", {
      path: "02_任务/20261229-001-原型.md",
      fields: { status: "doing" },
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(approvals.length, 1);
    assert.match(approvals[0].preview ?? "", /- status: todo/);
    assert.match(approvals[0].preview ?? "", /\+ status: doing/);
    const next = vault.files.get("02_任务/20261229-001-原型.md")!;
    assert.match(next, /status: doing/);
    assert.match(next, /custom_field: 保留/);
    assert.match(next, /# 手工注释/);
    assert.match(next, /这段正文和 \[\[双链\]\] 必须原样保留。/);
  });

  it("appends and edits body while preserving the rest of the note", async () => {
    const { vault, execute, approvals } = setup();
    const append = await execute("kb.append", {
      path: "02_任务/20261229-001-原型.md",
      content: "## 追加段落\n新增内容。",
    });
    assert.equal(append.ok, true, append.error);
    assert.match(approvals[0].preview ?? "", /\+ ## 追加段落/);
    let content = vault.files.get("02_任务/20261229-001-原型.md")!;
    assert.match(content, /这段正文和 \[\[双链\]\] 必须原样保留。/);
    assert.match(content, /新增内容。/);

    const edit = await execute("kb.edit", {
      path: "02_任务/20261229-001-原型.md",
      oldText: "新增内容。",
      newText: "替换后的内容。",
    });
    assert.equal(edit.ok, true, edit.error);
    assert.match(approvals[1].preview ?? "", /- 新增内容。/);
    assert.match(approvals[1].preview ?? "", /\+ 替换后的内容。/);
    content = vault.files.get("02_任务/20261229-001-原型.md")!;
    assert.match(content, /替换后的内容。/);
    assert.match(content, /这段正文和 \[\[双链\]\] 必须原样保留。/);

    const missing = await execute("kb.edit", {
      path: "02_任务/20261229-001-原型.md",
      oldText: "不存在的文本",
      newText: "x",
    });
    assert.equal(missing.ok, false);
    assert.match(missing.error ?? "", /未在目标笔记中找到/);
  });

  it("requires exact single match for edit unless replaceAll is set", async () => {
    const { vault, execute } = setup();
    vault.files.set("02_任务/dup.md", "---\nid: task-dup\ntype: task\ntitle: dup\nstatus: todo\nschema_version: 1.0\n---\nA A A\n");
    const ambiguous = await execute("kb.edit", {
      path: "02_任务/dup.md", oldText: "A", newText: "B",
    }, { permissionMode: "auto-edit" });
    assert.equal(ambiguous.ok, false);
    assert.match(ambiguous.error ?? "", /多处/);
    const replaced = await execute("kb.edit", {
      path: "02_任务/dup.md", oldText: "A", newText: "B", replaceAll: true,
    }, { permissionMode: "auto-edit" });
    assert.equal(replaced.ok, true, replaced.error);
    assert.match(vault.files.get("02_任务/dup.md") ?? "", /B B B/);
  });

  it("moves/renames after confirmation, including in auto-edit mode", async () => {
    const { vault, execute, approvals } = setup();
    const result = await execute("kb.move", {
      path: "02_任务/20261229-001-原型.md",
      to: "07_复盘/2026-W53-归档.md",
    }, { permissionMode: "auto-edit" });
    assert.equal(result.ok, true, result.error);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].path, "02_任务/20261229-001-原型.md");
    assert.equal(approvals[0].targetPath, "07_复盘/2026-W53-归档.md");
    assert.equal(vault.files.has("02_任务/20261229-001-原型.md"), false);
    assert.equal(vault.files.has("07_复盘/2026-W53-归档.md"), true);
  });

  it("moves notes to trash (not physical delete), requires confirmation and rejects batch delete", async () => {
    const { vault, execute, approvals } = setup();
    const denied = await execute("kb.delete", { path: "02_任务/20261229-002-阻塞.md" }, {
      permissionMode: "auto-edit",
      requestApproval: async (req) => {
        approvals.push(req);
        return "deny";
      },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.status, "denied");
    assert.equal(vault.files.has("02_任务/20261229-002-阻塞.md"), true);

    const batch = await execute("kb.delete", { paths: ["02_任务/20261229-002-阻塞.md"] });
    assert.equal(batch.ok, false);
    assert.equal(batch.status, "denied");
    assert.match(batch.error ?? "", /禁止批量删除/);
    assert.equal(vault.files.has("02_任务/20261229-002-阻塞.md"), true);

    const allowed = await execute("kb.delete", { path: "02_任务/20261229-002-阻塞.md" }, { permissionMode: "auto-edit" });
    assert.equal(allowed.ok, true, allowed.error);
    assert.equal(approvals.length, 2);
    assert.equal(approvals[1].name, "kb.delete");
    assert.match(approvals[1].preview ?? "", /回收站/);
    assert.equal(vault.files.has("02_任务/20261229-002-阻塞.md"), false);
    assert.ok([...vault.trashed.keys()].some((path) => path.startsWith(".trash/02_任务/")));
  });

  it("auto-edit skips confirmation for create/update/append/edit but ask requires it", async () => {
    const { execute, approvals } = setup();
    const created = await execute("kb.create", { title: "自动创建" }, { permissionMode: "auto-edit" });
    assert.equal(created.ok, true, created.error);
    assert.equal(approvals.length, 0);
    const updated = await execute("kb.update_fields", {
      path: "02_任务/20261229-001-原型.md", fields: { priority: "P0" },
    }, { permissionMode: "auto-edit" });
    assert.equal(updated.ok, true, updated.error);
    assert.equal(approvals.length, 0);
    const asked = await execute("kb.update_fields", {
      path: "02_任务/20261229-001-原型.md", fields: { prior_probe: "x" },
    }, { permissionMode: "ask" });
    assert.equal(asked.ok, true, asked.error);
    assert.equal(approvals.length, 1);
  });

  it("full-access skips confirmations for moves and deletes while still blocking batch delete", async () => {
    const { vault, execute, approvals } = setup();
    const moved = await execute("kb.move", {
      path: "02_任务/20261229-001-原型.md",
      to: "01_项目/20261229-001-原型.md",
    }, { permissionMode: "full-access" });
    assert.equal(moved.ok, true, moved.error);
    assert.equal(approvals.length, 0);
    const deleted = await execute("kb.delete", {
      path: "01_项目/20261229-001-原型.md",
    }, { permissionMode: "full-access" });
    assert.equal(deleted.ok, true, deleted.error);
    assert.equal(approvals.length, 0);
    assert.equal(vault.files.has("01_项目/20261229-001-原型.md"), false);
    const batch = await execute("kb.delete", {
      paths: ["01_项目/20261229-001-原型.md"],
    }, { permissionMode: "full-access" });
    assert.equal(batch.ok, false);
    assert.match(batch.error ?? "", /禁止批量删除/);
  });

  it("read-only blocks every write tool without calling approval or changing files", async () => {
    const { vault, execute, approvals } = setup();
    const before = new Map(vault.files);
    const cases: Array<[string, Record<string, unknown>]> = [
      ["kb.create", { title: "readonly" }],
      ["kb.update_fields", { path: "02_任务/20261229-001-原型.md", fields: { status: "done" } }],
      ["kb.append", { path: "02_任务/20261229-001-原型.md", content: "x" }],
      ["kb.edit", { path: "02_任务/20261229-001-原型.md", oldText: "手写", newText: "改" }],
      ["kb.move", { path: "02_任务/20261229-001-原型.md", to: "07_复盘/x.md" }],
      ["kb.delete", { path: "02_任务/20261229-001-原型.md" }],
    ];
    for (const [name, args] of cases) {
      const result = await execute(name, args, { permissionMode: "read-only" });
      assert.equal(result.ok, false, name);
      assert.equal(result.status, "denied", name);
      assert.match(result.error ?? "", /只读模式/);
    }
    assert.equal(approvals.length, 0);
    assert.deepEqual([...vault.files.keys()].sort(), [...before.keys()].sort());
    for (const [path, content] of before) assert.equal(vault.files.get(path), content);
  });

  it("returns denial/timeout/cancel errors without changing files", async () => {
    const { vault, execute } = setup();
    const before = vault.files.get("02_任务/20261229-001-原型.md");
    for (const decision of ["deny", "timeout", "cancelled"] as const) {
      const result = await execute("kb.update_fields", {
        path: "02_任务/20261229-001-原型.md", fields: { status: "done" },
      }, { requestApproval: async () => decision });
      assert.equal(result.ok, false);
      assert.equal(result.status, "denied");
      assert.equal(vault.files.get("02_任务/20261229-001-原型.md"), before);
      assert.match(result.error ?? "", decision === "deny" ? /拒绝/ : decision === "timeout" ? /超时/ : /取消/);
    }
    const timedOut = await execute("kb.append", {
      path: "02_任务/20261229-001-原型.md", content: "x",
    }, {
      requestApproval: () => new Promise(() => undefined),
      approvalTimeoutMs: 20,
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.status, "denied");
    assert.match(timedOut.error ?? "", /超时/);
  });

  it("rejects invalid frontmatter fields before approval and keeps original", async () => {
    const { vault, execute, approvals } = setup();
    const before = vault.files.get("02_任务/20261229-001-原型.md");
    const result = await execute("kb.update_fields", {
      path: "02_任务/20261229-001-原型.md", fields: { status: "blocked" },
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /字段校验失败|blocked_by/);
    assert.equal(approvals.length, 0);
    assert.equal(vault.files.get("02_任务/20261229-001-原型.md"), before);
  });
});

describe("agent KB tools: path boundaries, symlinks, rollback and concurrency", () => {
  it("rejects out-of-scope, traversal, config, symlink and non-KB tools with no side effects", async () => {
    const { vault, execute, approvals } = setup();
    const before = new Map(vault.files);
    const badPaths = [
      "/tmp/x.md",
      "../outside.md",
      ".obsidian/plugins/atkanban/data.json",
      "_assets/link.md",
      "README.md",
    ];
    for (const bad of badPaths) {
      const readResult = await execute("kb.read", { path: bad });
      assert.equal(readResult.ok, false, bad);
      assert.equal(readResult.status, "denied", bad);
      const writeResult = await execute("kb.update_fields", { path: bad, fields: { status: "done" } });
      assert.equal(writeResult.ok, false, bad);
      assert.equal(writeResult.status, "denied", bad);
    }
    const createBad = await execute("kb.create", { title: "坏目录", dir: "_assets/" });
    assert.equal(createBad.ok, false);
    assert.equal(createBad.status, "denied");

    vault.symlinks.set("02_任务/link.md", "/outside/secret.md");
    vault.files.set("02_任务/link.md", ORIGINAL_NOTE);
    const symlinkResult = await execute("kb.update_fields", {
      path: "02_任务/link.md", fields: { status: "done" },
    });
    assert.equal(symlinkResult.ok, false);
    assert.equal(symlinkResult.status, "denied");
    assert.match(symlinkResult.error ?? "", /符号链接/);
    assert.equal(vault.files.get("02_任务/link.md"), ORIGINAL_NOTE);

    const bash = await execute("bash", { command: "rm -rf /" });
    assert.equal(bash.ok, false);
    assert.equal(bash.status, "denied");
    const mcp = await execute("mcp__server__tool", {});
    assert.equal(mcp.ok, false);
    assert.equal(mcp.status, "denied");

    assert.equal(approvals.length, 0);
    for (const [path, content] of before) {
      if (path === "02_任务/link.md") continue;
      assert.equal(vault.files.get(path), content);
    }
  });

  it("rolls back when Vault.process fails after committing", async () => {
    const { vault, execute } = setup();
    vault.failNextProcessAfterCommit = true;
    const result = await execute("kb.update_fields", {
      path: "02_任务/20261229-001-原型.md", fields: { status: "done" },
    }, { permissionMode: "auto-edit" });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /提交后失败/);
    assert.equal(vault.files.get("02_任务/20261229-001-原型.md"), ORIGINAL_NOTE);
  });

  it("rolls back a partially committed move", async () => {
    const { vault, execute } = setup();
    vault.failNextRenameAfterCommit = true;
    const result = await execute("kb.move", {
      path: "02_任务/20261229-001-原型.md",
      to: "07_复盘/moved.md",
    }, { permissionMode: "auto-edit" });
    assert.equal(result.ok, false);
    assert.equal(vault.files.get("02_任务/20261229-001-原型.md"), ORIGINAL_NOTE);
    assert.equal(vault.files.has("07_复盘/moved.md"), false);
  });

  it("rolls back a delete that removed the file before failing", async () => {
    const { vault, execute } = setup();
    vault.failNextTrashAfterMove = true;
    const result = await execute("kb.delete", {
      path: "02_任务/20261229-001-原型.md",
    }, { permissionMode: "auto-edit" });
    assert.equal(result.ok, false);
    assert.equal(vault.files.get("02_任务/20261229-001-原型.md"), ORIGINAL_NOTE);
  });

  it("serializes concurrent writes to the same path without losing updates", async () => {
    const { vault, execute } = setup();
    vault.processDelayMs = 20;
    const [first, second] = await Promise.all([
      execute("kb.update_fields", {
        path: "02_任务/20261229-001-原型.md", fields: { status: "doing" },
      }, { permissionMode: "auto-edit" }),
      execute("kb.update_fields", {
        path: "02_任务/20261229-001-原型.md", fields: { priority: "P0" },
      }, { permissionMode: "auto-edit" }),
    ]);
    assert.equal(first.ok, true, first.error);
    assert.equal(second.ok, true, second.error);
    const parsed = parseDocument(vault.files.get("02_任务/20261229-001-原型.md")!);
    assert.equal(parsed.frontmatter.status, "doing");
    assert.equal(parsed.frontmatter.priority, "P0");
    assert.match(vault.files.get("02_任务/20261229-001-原型.md")!, /这段正文和 \[\[双链\]\]/);
  });

  it("PathWriteQueue serializes same keys and runs different keys concurrently", async () => {
    const queue = new PathWriteQueue();
    const events: string[] = [];
    let activeSame = 0;
    let maxSame = 0;
    const same = await Promise.all(["a", "a", "a"].map((key, index) =>
      queue.run(key, async () => {
        activeSame += 1;
        maxSame = Math.max(maxSame, activeSame);
        events.push(`start-${index}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push(`end-${index}`);
        activeSame -= 1;
        return index;
      }),
    ));
    assert.deepEqual(same, [0, 1, 2]);
    assert.equal(maxSame, 1);
    assert.deepEqual(events, ["start-0", "end-0", "start-1", "end-1", "start-2", "end-2"]);
    let parallel = 0;
    let maxParallel = 0;
    await Promise.all(["x", "y"].map((key) => queue.run(key, async () => {
      parallel += 1;
      maxParallel = Math.max(maxParallel, parallel);
      await new Promise((resolve) => setTimeout(resolve, 10));
      parallel -= 1;
    })));
    assert.equal(maxParallel, 2);
  });

  it("buildLineDiff reports compact context for approvals", () => {
    const diff = buildLineDiff("a\nb\nc", "a\nB\nc");
    assert.match(diff, /- b/);
    assert.match(diff, /\+ B/);
  });
});
