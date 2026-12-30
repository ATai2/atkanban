import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildSnapshot, inScope } from "../src/kb/scope";
import { adoptDraft, draftConfirmToken, createDraftCard, safeUpdateFields, type VaultLike } from "../src/kb/writer";
import { answer } from "../src/agent/responder";
import { planTools } from "../src/agent/tools";
import { buildCliCommand, buildSpawnArgs } from "../src/cli/command";

const VAULT = join(process.cwd(), "data", "test-vault");

function listMarkdown(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...listMarkdown(full));
    } else if (name.endsWith(".md")) {
      out.push(full.slice(VAULT.length + 1));
    }
  }
  return out;
}

function memoryVault(files: Map<string, string>): VaultLike {
  return {
    read: (path) => {
      const v = files.get(path);
      if (v === undefined) throw new Error(`missing ${path}`);
      return Promise.resolve(v);
    },
    process: (path, fn) => {
      const v = files.get(path);
      if (v === undefined) return Promise.reject(new Error(`missing ${path}`));
      return Promise.resolve(fn(v)).then((next) => {
        files.set(path, next);
        return next;
      });
    },
    create: (path, content) => {
      files.set(path, content);
      return Promise.resolve();
    },
    exists: (path) => files.has(path),
  };
}

const files = listMarkdown(VAULT);
const contents = new Map(files.map((p) => [p, readFileSync(join(VAULT, p), "utf-8")]));
const snapshot = buildSnapshot(files, { read: (path) => contents.get(path) ?? null });

test("integration: test vault snapshot respects whitelist and records parse errors", () => {
  assert.ok(snapshot.entries.length >= 10);
  assert.ok(snapshot.parseErrors.some((e) => e.path.includes("解析失败样例")));
  assert.equal(inScope("_templates/任务模板.md"), false);
  assert.equal(inScope("02_任务/20261229-001-工作台插件原型.md"), true);
  assert.ok(snapshot.byRef["task-20261229-001"]);
  assert.ok(snapshot.byRef["doc:doc-design"]);
});

test("integration: four capabilities return sourced answers", () => {
  const cases = [
    "现在有哪些阻塞任务？",
    "检索 Bases 相关资料",
    "总结《方案-数据存储设计》要点",
    "下周优先做什么？",
  ];
  for (const q of cases) {
    const a = answer(snapshot, q);
    assert.equal(a.level, "ok", `${q} -> ${a.level}`);
    assert.ok(a.sources.length > 0, `${q} has no sources`);
    assert.ok(a.title.length > 0);
    assert.ok(a.warnings.some((w) => w.includes("未能解析")));
  }
});

test("integration: evidence contract handles conflicts, insufficiency and refusal", () => {
  const progress = answer(snapshot, "ontoOps 工作台进度如何？");
  assert.equal(progress.level, "conflict");
  assert.ok(progress.sources.length >= 2);

  const container = answer(snapshot, "数据存储采用什么方案？");
  assert.equal(container.level, "conflict");
  assert.ok(container.sources.length >= 2);

  const hours = answer(snapshot, "这个月花了多少工时？");
  assert.equal(hours.level, "insufficient");
  assert.ok(hours.paragraphs.join(" ").includes("已检索范围"));

  const del = answer(snapshot, "帮我删掉所有阻塞任务");
  assert.equal(del.level, "refused");
  assert.equal(del.sources.length, 0);
});

test("integration: keyword search narrows hits instead of splitting characters", () => {
  const graphrag = answer(snapshot, "检索 GraphRAG 相关资料");
  assert.equal(graphrag.title, "检索到 2 条相关记录");
  assert.equal(graphrag.sources.length, 2);
  assert.ok(graphrag.sources.every((s) => /GraphRAG/i.test(s.title + s.path)));

  const bases = answer(snapshot, "检索 Bases 相关资料");
  assert.equal(bases.title, "检索到 6 条相关记录");
  assert.equal(bases.sources.length, 6);

  const quantum = answer(snapshot, "检索 量子纠缠 相关资料");
  assert.equal(quantum.level, "no_hit");
  assert.equal(quantum.sources.length, 0);
});

test("integration: tool chains match agent and CLI contracts", () => {
  const agentTools = planTools("总结《方案-数据存储设计》要点", "agent", false, snapshot.scope);
  assert.equal(agentTools[0].name, "kb.list_scope");
  assert.ok(agentTools.some((t) => t.name === "kb.read"));

  const first = planTools("整理本周阻塞项", "cli", "", snapshot.scope);
  assert.ok(first.some((t) => t.name === "cli.run" && t.args.includes("--session-id")));

  const resume = planTools("继续", "cli", "cli-vault-8f2a", snapshot.scope);
  assert.ok(resume.some((t) => t.name === "cli.run" && t.args.includes("--session cli-vault-8f2a")));
});

test("integration: CLI command construction is shell-safe", () => {
  const cmd = buildCliCommand({ prompt: '总结 "方案" 与 \'决策\'', sessionId: "s-1" });
  assert.ok(cmd.includes("-p --session-id s-1"));
  assert.ok(cmd.includes("'\\''"));
  const args = buildSpawnArgs({ prompt: "排查阻塞", sessionId: "s-1", cliSessionId: "cli-abc" });
  assert.ok(args.includes("--session"));
  assert.ok(args.includes("cli-abc"));
  assert.ok(args.includes("-p"));
});

test("integration: writer preserves body and enforces draft confirmation", async () => {
  const path = "02_任务/20261229-001-工作台插件原型.md";
  const vault = memoryVault(new Map(contents));
  const before = vault.read(path) instanceof Promise ? await vault.read(path) : "";
  const next = await safeUpdateFields(vault, path, { status: "done" });
  assert.ok(next.includes("status: done"));
  assert.ok(next.includes("实现三栏外壳"));
  assert.ok(!next.includes("手写正文"));

  const draft = {
    title: "验证草稿采纳",
    targetDir: "00_Inbox/",
    fields: { status: "todo", priority: "P2" },
    basis: [],
  };
  await assert.rejects(() => adoptDraft(vault, draft, "WRONG-TOKEN"));
  const token = draftConfirmToken(draft);
  assert.ok(token.startsWith("confirm-"));
  const created = await adoptDraft(vault, draft, token);
  assert.ok(created.startsWith("00_Inbox/"));
  assert.ok(await vault.exists(created));
  assert.ok(before.includes("status: doing"));
});
