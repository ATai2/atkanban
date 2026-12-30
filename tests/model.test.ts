import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildOneShotArgs, buildOneShotCommand } from "../src/cli/command";
import { buildModelContext, parseModelAnswer, answerWithModel } from "../src/agent/modelResponder";
import { buildSnapshot } from "../src/kb/scope";
import type { CliResult, CliRunOptions, KbSnapshot } from "../src/types";

const NOTES: Record<string, string> = {
  "00_Inbox/草稿.md": "---\nid: task-1\ntype: task\ntitle: 收件箱草稿\nstatus: inbox\n---\n待整理内容",
  "02_任务/任务一.md": "---\nid: task-2\ntype: task\ntitle: 阻塞排查\nstatus: blocked\nblocked_by: task-3\nblock_reason: 等待口径\n---\n需要确认数据库容器形态，当前处于阻塞。",
  "03_知识条目/GraphRAG资料.md": "---\nid: knowledge-1\ntype: knowledge\ntitle: GraphRAG 对比\nstatus: structured\n---\nGraphRAG 使用 schema 驱动检索，对比 LightRAG。",
  "_templates/模板.md": "---\nid: doc-tpl\ntype: doc\ntitle: 模板\nstatus: draft\n---\n模板正文不应进入模型上下文",
};

const snapshot: KbSnapshot = buildSnapshot(
  Object.entries(NOTES).map(([path, content]) => ({ path, content })),
  { read: (path) => NOTES[path] ?? null },
);

describe("real-model responder", () => {
  it("builds a stateless, tool-free one-shot CLI invocation", () => {
    const args = buildOneShotArgs({ systemPrompt: "只依据资料回答", prompt: "GraphRAG 是什么" });
    assert.equal(args[0], "/Users/atai/.bun/bin/pi");
    for (const flag of ["--no-session", "--no-tools", "--no-mcp", "--no-extensions", "--no-skills", "--no-context-files", "--thinking", "off", "--system-prompt", "-p"]) {
      assert.ok(args.includes(flag), `missing ${flag}`);
    }
    assert.equal(args[args.length - 1], "GraphRAG 是什么");
    assert.equal(args[args.indexOf("--system-prompt") + 1], "只依据资料回答");
    const command = buildOneShotCommand({ systemPrompt: "系统提示", prompt: "问题 '一'" });
    assert.ok(command.includes("'系统提示'"));
    assert.ok(command.includes("'问题 '\\''一'\\'''"));
  });

  it("builds a scope-filtered context ranked by relevance and bounded in size", () => {
    const full = buildModelContext(snapshot, "GraphRAG schema", undefined, { maxEntries: 10 });
    assert.equal(full.entries.some((e) => e.path === "_templates/模板.md"), false);
    assert.equal(full.entries[0].path, "03_知识条目/GraphRAG资料.md");
    assert.equal(full.context.includes("只读白名单目录"), true);
    const tiny = buildModelContext(snapshot, "GraphRAG schema", undefined, { maxCharsPerEntry: 20, maxContextChars: 120 });
    assert.ok(tiny.context.length <= 200);
    assert.equal(tiny.truncated, true);
  });

  it("keeps only verifiable sources from the visible snapshot", () => {
    const answer = parseModelAnswer(
      "结论：GraphRAG 使用 schema 驱动。\n- 与 LightRAG 思路不同\n来源：03_知识条目/GraphRAG资料.md, 99_虚构/不存在.md",
      snapshot,
      "GraphRAG 是什么",
    );
    assert.ok(answer);
    assert.equal(answer.level, "ok");
    assert.equal(answer.sources.length, 1);
    assert.equal(answer.sources[0].path, "03_知识条目/GraphRAG资料.md");
    assert.equal(answer.paragraphs.join(""), "结论：GraphRAG 使用 schema 驱动。");
    assert.equal(answer.bullets[0], "与 LightRAG 思路不同");
  });

  it("marks answers without verifiable sources as general conversation", () => {
    const answer = parseModelAnswer("这是模型的通用回答。\n来源：99_虚构/不存在.md", snapshot, "随便问问");
    assert.ok(answer);
    assert.equal(answer.level, "general");
    assert.equal(answer.sources.length, 0);
    assert.ok(answer.flag.includes("通用回答"));
    assert.ok(answer.warnings.some((w) => w.includes("不在只读白名单内")));
    assert.ok(answer.warnings.some((w) => w.includes("未引用知识库资料")));
  });

  it("returns a real model answer when the CLI succeeds", async () => {
    let captured: CliRunOptions | undefined;
    const result = await answerWithModel(snapshot, "GraphRAG 是什么", undefined, {
      enabled: true,
      run: async (opts) => {
        captured = opts;
        return {
          command: "", exitCode: 0, durationMs: 120, output: "GraphRAG 使用 schema 驱动。\n来源：03_知识条目/GraphRAG资料.md", stderr: "", aborted: false, error: "",
        } satisfies CliResult;
      },
    });
    assert.equal(result.usedModel, true);
    assert.equal(result.answer.level, "ok");
    assert.equal(result.answer.flag, "已由真实模型依据知识库回答");
    assert.equal(result.answer.sources[0].path, "03_知识条目/GraphRAG资料.md");
    assert.equal(captured?.oneShot, true);
    assert.ok(captured?.systemPrompt?.includes("知识库"));
    assert.ok(captured?.systemPrompt?.includes("通用知识"));
    assert.ok(captured?.prompt.includes("03_知识条目/GraphRAG资料.md"));
  });

  it("includes recent conversation history in the model prompt", async () => {
    let captured: CliRunOptions | undefined;
    const result = await answerWithModel(snapshot, "它和 LightRAG 有什么区别？", undefined, {
      enabled: true,
      history: [
        { role: "user", text: "GraphRAG 是什么" },
        { role: "assistant", text: "GraphRAG 使用 schema 驱动检索。" },
      ],
      run: async (opts) => {
        captured = opts;
        return {
          command: "", exitCode: 0, durationMs: 10,
          output: "它使用 schema 驱动检索。\n来源：03_知识条目/GraphRAG资料.md",
          stderr: "", aborted: false, error: "",
        } satisfies CliResult;
      },
    });
    assert.equal(result.usedModel, true);
    assert.ok(captured?.prompt.includes("对话历史"));
    assert.ok(captured?.prompt.includes("用户：GraphRAG 是什么"));
    assert.ok(captured?.prompt.includes("助手：GraphRAG 使用 schema 驱动检索。"));
  });

  it("answers general conversation even when the knowledge base is empty", async () => {
    const empty = buildSnapshot([], { read: () => null });
    const result = await answerWithModel(empty, "你好，介绍一下自己", undefined, {
      enabled: true,
      run: async () => ({
        command: "", exitCode: 0, durationMs: 10,
        output: "你好！我是你的对话助手。\n来源：无",
        stderr: "", aborted: false, error: "",
      } satisfies CliResult),
    });
    assert.equal(result.usedModel, true);
    assert.equal(result.answer.level, "general");
    assert.ok(result.answer.flag.includes("通用回答"));
    assert.equal(result.answer.sources.length, 0);
  });

  it("falls back to the local rule engine on CLI errors", async () => {
    const result = await answerWithModel(snapshot, "GraphRAG 是什么", undefined, {
      enabled: true,
      run: async () => ({
        command: "", exitCode: 0, durationMs: 10, output: "", stderr: "Authentication required", aborted: false, error: "CLI 认证失败",
      }),
    });
    assert.equal(result.usedModel, false);
    assert.match(result.fallbackReason ?? "", /认证失败/);
    assert.ok(result.answer.warnings.some((w) => w.includes("已回退本地规则引擎")));
  });

  it("calls the model for general chat but never for refused requests", async () => {
    let calls = 0;
    const run = async (): Promise<CliResult> => {
      calls += 1;
      return {
        command: "", exitCode: 0, durationMs: 1,
        output: "量子纠缠是一种量子力学现象。\n来源：无",
        stderr: "", aborted: false, error: "",
      };
    };
    const refused = await answerWithModel(snapshot, "删除所有笔记", undefined, { enabled: true, run });
    assert.equal(refused.answer.level, "refused");
    assert.equal(calls, 0);
    const general = await answerWithModel(snapshot, "量子纠缠", undefined, { enabled: true, run });
    assert.equal(general.usedModel, true);
    assert.equal(general.answer.level, "general");
    assert.equal(calls, 1);
  });
});
