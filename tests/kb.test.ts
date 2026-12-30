import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DEFAULT_SCOPE, type TaskDraft } from "../src/types";
import { extractLinks, FrontmatterParseError, parseDocument, serializeScalar } from "../src/kb/parser";
import { buildSnapshot, inScope, isExcluded, normalizePath, type KbReaders } from "../src/kb/scope";
import { ENUMS, SCHEMA_VERSION, validateEntry, validateFieldConstraints, COMMON_FIELDS, TYPE_FIELDS } from "../src/kb/schema";
import {
  adoptDraft,
  createDraftCard,
  createQuickCapture,
  draftConfirmToken,
  safeUpdateFields,
  type VaultLike,
} from "../src/kb/writer";

class MockVault implements VaultLike {
  readonly files = new Map<string, string>();
  processCalls = 0;
  createCalls = 0;
  failNextProcess = false;
  failNextCreate = false;

  async read(path: string): Promise<string> {
    const key = normalizePath(path);
    const content = this.files.get(key);
    if (content === undefined) {
      throw new Error(`文件不存在：${key}`);
    }
    return content;
  }

  async process(path: string, fn: (content: string) => string): Promise<string> {
    this.processCalls += 1;
    const key = normalizePath(path);
    const before = this.files.get(key);
    if (before === undefined) {
      throw new Error(`文件不存在：${key}`);
    }
    const next = await fn(before);
    if (this.failNextProcess) {
      this.failNextProcess = false;
      throw new Error("模拟 Vault.process 写入失败");
    }
    this.files.set(key, next);
    return next;
  }

  async create(path: string, content: string): Promise<void> {
    this.createCalls += 1;
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("模拟 Vault.create 写入失败");
    }
    const key = normalizePath(path);
    if (this.files.has(key)) {
      throw new Error(`文件已存在：${key}`);
    }
    this.files.set(key, content);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(normalizePath(path));
  }

  async list(dir: string): Promise<readonly string[]> {
    const prefix = `${normalizePath(dir)}/`;
    return [...this.files.keys()].filter((key) => key.startsWith(prefix));
  }
}

function makeNote(frontmatter: Record<string, unknown>, body = ""): string {
  const lines = Object.entries(frontmatter).flatMap(([key, value]) => {
    if (Array.isArray(value)) {
      return value.length === 0 ? [`${key}: []`] : [`${key}:`, ...value.map((item) => `  - ${item}`)];
    }
    return [`${key}: ${serializeScalar(value)}`];
  });
  return ["---", ...lines, "---", "", body, ""].join("\n");
}

const VALID_ENTRY = {
  id: "task-20261229-001",
  type: "task",
  title: "完成插件原型",
  status: "doing",
  tags: ["插件"],
  created: "2026-12-29",
  updated: "2026-12-29",
  schema_version: SCHEMA_VERSION,
};

describe("scope: whitelist and path normalization", () => {
  it("normalizes relative, absolute, backslash and traversal paths", () => {
    assert.equal(normalizePath("./02_任务//测试.md"), "02_任务/测试.md");
    assert.equal(normalizePath("\\00_Inbox\\草稿.md"), "00_Inbox/草稿.md");
    assert.equal(normalizePath("/02_任务/../03_知识条目/笔记.md"), "03_知识条目/笔记.md");
    assert.equal(normalizePath("../vault-outside.md"), "");
    assert.equal(normalizePath("  02_任务/笔记.md  "), "02_任务/笔记.md");
  });

  it("checks whitelist and excluded directories", () => {
    assert.equal(inScope("02_任务/20261229-001-任务.md"), true);
    assert.equal(inScope("00_Inbox/草稿.md"), true);
    assert.equal(inScope("06_数据库/数据库-任务.base"), true);
    assert.equal(inScope("01_项目/prj-ontoops.md"), true);
    assert.equal(inScope("07_复盘/2026-W53.md"), true);
    assert.equal(inScope("03_知识条目/笔记.md"), true);
    assert.equal(inScope("04_选题/选题.md"), true);
    assert.equal(inScope("05_方案文档/方案-数据存储设计.md"), true);
    assert.equal(inScope("_templates/任务模板.md"), false);
    assert.equal(inScope("_assets/截图.png"), false);
    assert.equal(inScope(".obsidian/app.json"), false);
    assert.equal(inScope("README.md"), false);
    assert.equal(inScope("../02_任务/任务.md"), false);
    assert.equal(isExcluded("_templates/任务模板.md"), true);
    assert.equal(isExcluded("_assets/图片.png"), true);
    assert.equal(isExcluded("02_任务/任务.md"), false);
    assert.deepEqual(DEFAULT_SCOPE.length, 8);
  });
});

describe("parser: YAML frontmatter subset", () => {
  it("parses scalars, quoted strings, escapes, inline and block lists", () => {
    const content = [
      "---",
      "id: task-20261229-001",
      "title: \"带 \\\"引号\\\" 与 \\n 换行\"",
      "note: 'it''s fine' # 行内注释",
      "progress: 60",
      "ratio: 0.75",
      "done: true",
      "empty: null",
      "tags: [插件, \"Bases, 规范\", P0]",
      "related:",
      "  - task-20261229-002",
      '  - "方案-数据存储设计"',
      "flat_list:",
      "- a",
      "- b",
      "meta: {domain: 架构, version: 1}",
      "---",
      "",
      "# 正文",
      "关联 [[20261229-002-字段规范|字段规范]] 与 [[方案-数据存储设计#第2节]]。",
      "",
    ].join("\n");
    const parsed = parseDocument(content);
    assert.equal(parsed.frontmatter.id, "task-20261229-001");
    assert.equal(parsed.frontmatter.title, '带 "引号" 与 \n 换行');
    assert.equal(parsed.frontmatter.note, "it's fine");
    assert.equal(parsed.frontmatter.progress, 60);
    assert.equal(parsed.frontmatter.ratio, 0.75);
    assert.equal(parsed.frontmatter.done, true);
    assert.equal(parsed.frontmatter.empty, null);
    assert.deepEqual(parsed.frontmatter.tags, ["插件", "Bases, 规范", "P0"]);
    assert.deepEqual(parsed.frontmatter.related, ["task-20261229-002", "方案-数据存储设计"]);
    assert.deepEqual(parsed.frontmatter.flat_list, ["a", "b"]);
    assert.deepEqual(parsed.frontmatter.meta, { domain: "架构", version: 1 });
    assert.equal(parsed.body.startsWith("\n# 正文"), true);
    assert.deepEqual(parsed.links, ["20261229-002-字段规范", "方案-数据存储设计"]);
  });

  it("ignores links inside fenced and inline code", () => {
    const body = "正文 [[真实链接]]\n```md\n[[代码块链接]]\n```\n行内 `[[行内代码]]` 后 [[第二个真实链接]]";
    assert.deepEqual(extractLinks(body), ["真实链接", "第二个真实链接"]);
  });

  it("rejects malformed YAML instead of returning partial content", () => {
    const cases = [
      "正文开头没有 frontmatter",
      "---\nid: x\n没有结束分隔符",
      "---\nid: \"未闭合\n---\n",
      "---\nid: a\nid: b\n---\n",
      "---\n\tid: a\n---\n",
      "---\n  id: a\n---\n",
      "---\n- a\n- b\n---\n",
      "---\ntags: [a, b\n---\n",
      "---\nid: a: b\n---\n",
    ];
    for (const content of cases) {
      assert.throws(() => parseDocument(content), FrontmatterParseError, content);
    }
  });
});

describe("scope: snapshot and byRef evidence lookup", () => {
  const taskContent = makeNote(
    { ...VALID_ENTRY, tags: ["插件"], aliases: ["原型任务", "task:别名"] },
    "关联 [[方案-数据存储设计]]。",
  );
  const docContent = makeNote(
    {
      id: "doc-20261229-001",
      type: "doc",
      title: "方案-数据存储设计",
      status: "最新版",
      domain: "架构",
      doc_key: "doc-design",
      created: "2026-12-29",
      updated: "2026-12-29",
      schema_version: SCHEMA_VERSION,
    },
    "正文说明。",
  );
  const projectContent = makeNote({
    id: "prj-ontoops",
    type: "project",
    title: "ontoOps 工作台",
    status: "进行中",
    created: "2026-12-29",
    updated: "2026-12-29",
    schema_version: SCHEMA_VERSION,
  });
  const files = [
    "02_任务/20261229-001-工作台插件原型.md",
    "05_方案文档/方案-数据存储设计.md",
    "01_项目/prj-ontoops.md",
    "_templates/任务模板.md",
    "README.md",
    "02_任务/20261229-999-损坏.md",
  ];
  const contents: Record<string, string> = {
    "02_任务/20261229-001-工作台插件原型.md": taskContent,
    "05_方案文档/方案-数据存储设计.md": docContent,
    "01_项目/prj-ontoops.md": projectContent,
    "02_任务/20261229-999-损坏.md": "---\nid: broken\nstatus: [unclosed\n---\n残缺正文",
  };
  const readers: KbReaders = {
    read(path) {
      return contents[path];
    },
  };

  it("only reads whitelisted files and registers parse errors", () => {
    const snapshot = buildSnapshot(files, readers, DEFAULT_SCOPE, 1700000000000);
    assert.equal(snapshot.entries.length, 3);
    assert.equal(snapshot.builtAt, 1700000000000);
    assert.equal(snapshot.parseErrors.length, 1);
    assert.equal(snapshot.parseErrors[0].path, "02_任务/20261229-999-损坏.md");
    assert.match(snapshot.parseErrors[0].reason, /解析失败/);
    assert.equal(contents["_templates/任务模板.md"], undefined);
    assert.equal(snapshot.byPath["02_任务/20261229-999-损坏.md"], undefined);
  });

  it("supports id, prefixed and path references in byRef", () => {
    const snapshot = buildSnapshot(files, readers);
    const task = snapshot.byRef["task-20261229-001"];
    const doc = snapshot.byRef["doc:doc-design"];
    assert.ok(task);
    assert.ok(doc);
    assert.equal(task.title, "完成插件原型");
    assert.equal(task.schemaVersion, SCHEMA_VERSION);
    assert.deepEqual(task.tags, ["插件"]);
    assert.deepEqual(task.links, ["方案-数据存储设计"]);
    assert.equal(task.body.includes("关联 [[方案-数据存储设计]]"), true);
    assert.equal(snapshot.byRef["02_任务/20261229-001-工作台插件原型.md"], task);
    assert.equal(snapshot.byRef["02_任务/20261229-001-工作台插件原型"], task);
    assert.equal(snapshot.byRef["20261229-001-工作台插件原型.md"], task);
    assert.equal(snapshot.byRef["原型任务"], task);
    assert.equal(snapshot.byRef["doc:doc-20261229-001"], doc);
    assert.equal(snapshot.byRef["doc:方案-数据存储设计"], doc);
    assert.equal(snapshot.byRef["05_方案文档/方案-数据存储设计.md"], doc);
    assert.equal(snapshot.byRef["prj:prj-ontoops"]?.id, "prj-ontoops");
    assert.equal(snapshot.byRef["prj-ontoops"]?.type, "project");
    assert.equal(snapshot.byPath["05_方案文档/方案-数据存储设计.md"], doc);
  });
});

describe("schema: metadata dictionary and validation", () => {
  it("exposes enums and field definitions", () => {
    assert.equal(SCHEMA_VERSION, "1.0");
    assert.ok(ENUMS.type.includes("task") && ENUMS.type.includes("review"));
    assert.ok(ENUMS.status.includes("blocked") && ENUMS.channel.includes("公众号"));
    assert.ok(ENUMS.priority.includes("P0"));
    assert.equal(COMMON_FIELDS.filter((field) => field.required).length, 7);
    for (const type of ["task", "knowledge", "topic", "project", "doc", "review"] as const) {
      assert.ok(TYPE_FIELDS[type].length > 0);
    }
  });

  it("accepts a valid entry and rejects missing required fields", () => {
    assert.deepEqual(validateEntry(VALID_ENTRY), []);
    const errors = validateEntry({ id: "task-20261229-001" });
    assert.equal(errors.length, 6);
    assert.ok(errors.some((msg) => msg.includes("缺少必填字段 title")));
    assert.ok(errors.some((msg) => msg.includes("schema_version")));
  });

  it("enforces closed enums for status, priority, channel and type", () => {
    const errors = validateEntry({
      ...VALID_ENTRY,
      type: "unknown",
      status: "unknown_status",
      priority: "P9",
      channel: "未知渠道",
    });
    assert.ok(errors.some((msg) => msg.includes("字段 type")));
    assert.ok(errors.some((msg) => msg.includes("字段 status")));
    assert.ok(errors.some((msg) => msg.includes("字段 priority")));
    assert.ok(errors.some((msg) => msg.includes("字段 channel")));
    assert.deepEqual(
      validateFieldConstraints({ status: "todo", priority: "P1", channel: "公众号" }),
      [],
    );
  });

  it("requires blocked_by and block_reason when status is blocked", () => {
    const errors = validateEntry({ ...VALID_ENTRY, status: "blocked" });
    assert.ok(errors.some((msg) => msg.includes("blocked_by")));
    assert.ok(errors.some((msg) => msg.includes("block_reason")));
    assert.deepEqual(
      validateEntry({
        ...VALID_ENTRY,
        status: "blocked",
        blocked_by: "task-20261229-002",
        block_reason: "等待上游确认",
      }),
      [],
    );
  });

  it("validates schema_version and ISO dates", () => {
    const errors = validateEntry({ ...VALID_ENTRY, schema_version: "0.9", created: "昨天" });
    assert.ok(errors.some((msg) => msg.includes("schema_version")));
    assert.ok(errors.some((msg) => msg.includes("created")));
  });
});

describe("writer: safeUpdateFields", () => {
  const original = [
    "---",
    "id: task-20261229-001",
    "# 手工保留的注释",
    "type: task",
    "title: 完成插件原型",
    "status: todo",
    "custom_field: 自定义值",
    "tags:",
    "  - 插件",
    "  - Bases",
    "schema_version: 1.0",
    "---",
    "",
    "# 手写正文",
    "",
    "这段正文和 [[双链]] 必须原样保留。",
    "",
  ].join("\n");

  it("updates only target fields while preserving body, comments and unknown fields", async () => {
    const vault = new MockVault();
    vault.files.set("02_任务/20261229-001-原型.md", original);
    const result = await safeUpdateFields(vault, "02_任务/20261229-001-原型.md", { status: "doing" });
    assert.equal(vault.processCalls, 1);
    assert.equal(result.includes("# 手工保留的注释"), true);
    assert.equal(result.includes("custom_field: 自定义值"), true);
    assert.equal(result.includes("status: doing"), true);
    assert.equal(result.includes("这段正文和 [[双链]] 必须原样保留。"), true);
    assert.deepEqual(parseDocument(result).frontmatter.tags, ["插件", "Bases"]);
    assert.equal(parseDocument(result).frontmatter.custom_field, "自定义值");
    assert.equal(parseDocument(result).links[0], "双链");
  });

  it("adds missing fields without disturbing existing ones", async () => {
    const vault = new MockVault();
    vault.files.set("02_任务/20261229-001-原型.md", original);
    const result = await safeUpdateFields(vault, "02_任务/20261229-001-原型.md", { priority: "P0" });
    assert.match(result, /^priority: "?P0"?$/m);
    assert.equal(parseDocument(result).frontmatter.priority, "P0");
    assert.equal(parseDocument(result).frontmatter.status, "todo");
  });

  it("rejects invalid enums and conditional requirements without writing", async () => {
    const vault = new MockVault();
    vault.files.set("02_任务/20261229-001-原型.md", original);
    await assert.rejects(
      () => safeUpdateFields(vault, "02_任务/20261229-001-原型.md", { priority: "P9" }),
      /字段校验失败/,
    );
    await assert.rejects(
      () => safeUpdateFields(vault, "02_任务/20261229-001-原型.md", { status: "blocked" }),
      /blocked_by/,
    );
    assert.equal(vault.files.get("02_任务/20261229-001-原型.md"), original);
  });

  it("rejects out-of-scope paths, unsafe keys and parse failures", async () => {
    const vault = new MockVault();
    vault.files.set("_templates/模板.md", original);
    vault.files.set("02_任务/损坏.md", "---\nid: [unclosed\n---\n残缺");
    await assert.rejects(
      () => safeUpdateFields(vault, "_templates/模板.md", { title: "新标题" }),
      /白名单/,
    );
    await assert.rejects(
      () => safeUpdateFields(vault, "02_任务/20261229-001-原型.md", { ["__proto__"]: "bad" }),
      /非法/,
    );
    await assert.rejects(
      () => safeUpdateFields(vault, "02_任务/损坏.md", { title: "新标题" }),
      /括号未闭合/,
    );
    assert.equal(vault.files.get("02_任务/损坏.md"), "---\nid: [unclosed\n---\n残缺");
  });

  it("rolls back when vault.process fails after validation", async () => {
    const vault = new MockVault();
    vault.files.set("02_任务/20261229-001-原型.md", original);
    vault.failNextProcess = true;
    await assert.rejects(
      () => safeUpdateFields(vault, "02_任务/20261229-001-原型.md", { status: "done" }),
      /模拟 Vault.process 写入失败/,
    );
    assert.equal(vault.files.get("02_任务/20261229-001-原型.md"), original);
  });
});

describe("writer: createDraftCard and adoptDraft", () => {
  const now = new Date(2026, 11, 29, 10, 0, 0);
  const basis = [{ ref: "doc:doc-design", title: "方案-数据存储设计", path: "05_方案文档/方案-数据存储设计.md" }];
  const draft: TaskDraft = {
    title: "补充字段规范",
    targetDir: "02_任务/",
    fields: { priority: "P1" },
    basis,
  };

  it("creates a stable-id task card in 00_Inbox and rejects duplicate ids", async () => {
    const vault = new MockVault();
    const path = await createDraftCard(vault, draft, { now });
    assert.equal(path.startsWith("00_Inbox/"), true);
    assert.equal(path.endsWith("-补充字段规范.md"), true);
    const content = vault.files.get(path) ?? "";
    const parsed = parseDocument(content);
    assert.match(String(parsed.frontmatter.id), /^task-20261229-001$/);
    assert.equal(parsed.frontmatter.schema_version, SCHEMA_VERSION);
    assert.equal(parsed.frontmatter.type, "task");
    assert.equal(parsed.frontmatter.priority, "P1");
    assert.equal(parsed.frontmatter.created, "2026-12-29");
    assert.equal(parsed.links.includes("方案-数据存储设计"), true);
    assert.equal(content.includes("建议归档目录：02_任务"), true);
    assert.deepEqual(validateEntry(parsed.frontmatter), []);

    const secondPath = await createDraftCard(vault, draft, { now });
    assert.notEqual(secondPath, path);
    assert.equal(String(parseDocument(vault.files.get(secondPath) ?? "").frontmatter.id), "task-20261229-002");

    const explicitId: TaskDraft = {
      ...draft,
      title: "重复标识任务",
      fields: { id: "task-20261229-001" },
    };
    await assert.rejects(
      () => createDraftCard(vault, explicitId, { now }),
      /重复创建|已存在/,
    );
  });

  it("requires the correct confirmation token before adopting a draft", async () => {
    const vault = new MockVault();
    await assert.rejects(() => adoptDraft(vault, draft, ""), /二次确认令牌/);
    await assert.rejects(() => adoptDraft(vault, draft, "confirm-00000000"), /二次确认令牌/);
    assert.equal(vault.createCalls, 0);
    assert.equal(vault.files.size, 0);

    const now = new Date();
    const todayStamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
    const path = await adoptDraft(vault, draft, draftConfirmToken(draft));
    assert.equal(vault.createCalls, 1);
    assert.equal(vault.files.has(path), true);
    assert.equal(String(parseDocument(vault.files.get(path) ?? "").frontmatter.id), `task-${todayStamp}-001`);
  });

  it("accepts the explicit CONFIRMED token and custom inbox directory", async () => {
    const vault = new MockVault();
    const path = await adoptDraft(vault, draft, "CONFIRMED", "00_Inbox/草稿/");
    assert.equal(path.startsWith("00_Inbox/草稿/"), true);
    assert.equal(vault.files.has(path), true);
  });

  it("does not leave a half-written file when create fails", async () => {
    const vault = new MockVault();
    vault.failNextCreate = true;
    await assert.rejects(() => adoptDraft(vault, draft, draftConfirmToken(draft)), /模拟 Vault.create 写入失败/);
    assert.equal(vault.files.size, 0);
  });

  it("rejects invalid draft fields before writing", async () => {
    const vault = new MockVault();
    const blockedDraft: TaskDraft = { ...draft, fields: { status: "blocked" } };
    await assert.rejects(
      () => createDraftCard(vault, blockedDraft, { now }),
      /blocked_by/,
    );
    assert.equal(vault.createCalls, 0);
  });
});


describe("writer: quick capture", () => {
  it("creates an inbox task card with stable id and inbox tag", async () => {
    const vault = new MockVault();
    const path = await createQuickCapture(vault, "核对本周阻塞项清单", {
      draftInboxDir: "00_Inbox/",
      now: new Date(2026, 11, 30, 10, 0, 0),
    });
    assert.equal(path, "00_Inbox/20261230-001-核对本周阻塞项清单.md");
    const content = vault.files.get(path)!;
    assert.ok(content.includes("id: task-20261230-001"));
    assert.ok(content.includes("title: 核对本周阻塞项清单"));
    assert.ok(content.includes("status: todo"));
    assert.ok(content.includes("priority: P2"));
    assert.ok(content.includes("- inbox"));
    assert.ok(content.includes("created: 2026-12-30"));
  });

  it("rejects empty titles and directories outside the whitelist", async () => {
    const vault = new MockVault();
    await assert.rejects(() => createQuickCapture(vault, "   "), /标题不能为空/);
    await assert.rejects(
      () => createQuickCapture(vault, "非法目录", { draftInboxDir: "_templates/" }),
      /白名单/,
    );
    assert.equal(vault.createCalls, 0);
  });
});
