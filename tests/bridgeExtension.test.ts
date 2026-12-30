import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";

import { ToolBridge } from "../src/agent/bridge";
import { PI_EXTENSION_SOURCE } from "../src/agent/extension";
import { AGENT_TOOL_NAMES, providerToolName } from "../src/agent/kbTools";

describe("loopback tool bridge", () => {
  it("binds 127.0.0.1 random port, authenticates Bearer tokens and validates method/body", async () => {
    const bridge = new ToolBridge();
    const info = await bridge.start();
    assert.ok(info.url.startsWith("http://127.0.0.1:"));
    assert.ok(info.port > 0);
    const token = "token-abc";
    bridge.registerToken(token, async (request) => ({
      ok: true,
      status: "success",
      text: `tool=${request.name} args=${JSON.stringify(request.args)}`,
      path: "02_任务/任务.md",
      details: { received: request.toolCallId },
    }));

    const okResponse = await fetch(`${info.url}/tool`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "kb.read", args: { path: "02_任务/任务.md" }, toolCallId: "call-1" }),
    });
    assert.equal(okResponse.status, 200);
    const okPayload = await okResponse.json() as Record<string, any>;
    assert.equal(okPayload.ok, true);
    assert.match(okPayload.text, /tool=kb.read/);
    assert.equal(okPayload.path, "02_任务/任务.md");

    const missingToken = await fetch(`${info.url}/tool`, { method: "POST", body: "{}" });
    assert.equal(missingToken.status, 401);
    const wrongToken = await fetch(`${info.url}/tool`, {
      method: "POST",
      headers: { Authorization: "Bearer wrong" },
      body: "{}",
    });
    assert.equal(wrongToken.status, 401);
    const wrongMethod = await fetch(`${info.url}/tool`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    const badPath = await fetch(`${info.url}/other`, { method: "POST" });
    assert.equal(badPath.status, 404);
    const badJson = await fetch(`${info.url}/tool`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: "{not json",
    });
    assert.equal(badJson.status, 400);
    const missingName = await fetch(`${info.url}/tool`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: "{}",
    });
    assert.equal(missingName.status, 400);

    bridge.registerApproval(token, async (req) => ({
      allow: req.toolName === "read",
      reason: req.toolName === "read" ? "" : `blocked ${req.toolName}`,
    }));
    const approved = await fetch(`${info.url}/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ toolName: "read", args: { path: "README.md" }, toolCallId: "call-n1" }),
    });
    assert.equal(approved.status, 200);
    const approvedPayload = await approved.json() as Record<string, any>;
    assert.equal(approvedPayload.allow, true);
    const deniedNative = await fetch(`${info.url}/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ toolName: "bash", args: { command: "ls" } }),
    });
    const deniedPayload = await deniedNative.json() as Record<string, any>;
    assert.equal(deniedPayload.allow, false);
    assert.match(deniedPayload.reason, /blocked bash/);
    const missingNative = await fetch(`${info.url}/approve`, {
      method: "POST",
      headers: { Authorization: "Bearer wrong" },
      body: JSON.stringify({ toolName: "read", args: {} }),
    });
    assert.equal(missingNative.status, 401);

    bridge.registerToken("throws", async () => {
      throw new Error("handler exploded");
    });
    const throwResponse = await fetch(`${info.url}/tool`, {
      method: "POST",
      headers: { Authorization: "Bearer throws" },
      body: JSON.stringify({ name: "kb.read", args: {} }),
    });
    assert.equal(throwResponse.status, 200);
    const throwPayload = await throwResponse.json() as Record<string, any>;
    assert.equal(throwPayload.ok, false);
    assert.match(throwPayload.error, /handler exploded/);

    bridge.unregisterToken(token);
    const unregistered = await fetch(`${info.url}/tool`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: "kb.read", args: {} }),
    });
    assert.equal(unregistered.status, 401);
    await bridge.close();
    await assert.rejects(() => fetch(`${info.url}/tool`, { method: "POST" }));
  });
});

describe("bundled pi extension", () => {
  it("registers all 10 KB tools and routes native pi tools through bridge approval", async () => {
    const source = PI_EXTENSION_SOURCE;
    for (const name of AGENT_TOOL_NAMES) {
      const providerName = providerToolName(name);
      assert.ok(source.includes(`name: "${providerName}"`), `missing ${providerName}`);
      assert.ok(source.includes(`canonical: "${name}"`), `missing canonical ${name}`);
    }
    assert.ok(!/registerTool\([\s\S]*name:\s*"(bash|read|write|edit|mcp)/.test(source));
    const dir = await mkdtemp(path.join(tmpdir(), "atkanban-ext-"));
    try {
      const file = path.join(dir, "extension.mjs");
      await writeFile(file, source, "utf8");
      const imported = await import(`${pathToFileURL(file).href}?t=${Date.now()}`) as {
        default: (pi: unknown) => void;
      };
      const tools: Array<Record<string, any>> = [];
      const events = new Map<string, Array<(...args: any[]) => any>>();
      imported.default({
        registerTool(def: Record<string, any>) { tools.push(def); },
        on(name: string, handler: (...args: any[]) => any) {
          events.set(name, [...(events.get(name) ?? []), handler]);
        },
      });
      assert.equal(tools.length, 10);
      assert.deepEqual(
        tools.map((tool) => tool.name).sort(),
        AGENT_TOOL_NAMES.map(providerToolName).sort(),
      );
      for (const tool of tools) {
        assert.equal(tool.executionMode, "sequential");
        assert.equal(typeof tool.execute, "function");
        assert.equal(tool.parameters.type, "object");
      }
      assert.ok(tools.some((tool) => tool.label === "kb.update_fields"));
      assert.ok(!tools.some((tool) => /bash|mcp|fetch|http/i.test(String(tool.name))));

      const toolCall = events.get("tool_call")![0];
      const blockedUnknown = await toolCall({ toolName: "bash", input: { command: "ls" } });
      assert.equal(blockedUnknown.block, true);
      assert.match(blockedUnknown.reason, /权限桥未配置/);
      const blockedPath = await toolCall({ toolName: "kb_update_fields", input: { path: "../outside.md" } });
      assert.equal(blockedPath.block, true);
      assert.match(blockedPath.reason, /路径越界/);
      const blockedConfig = await toolCall({ toolName: "kb_read", input: { path: ".obsidian/plugins/atkanban/data.json" } });
      assert.equal(blockedConfig.block, true);
      const blockedBatch = await toolCall({ toolName: "kb_delete", input: { paths: ["02_任务/a.md", "02_任务/b.md"] } });
      assert.equal(blockedBatch.block, true);
      assert.match(blockedBatch.reason, /批量删除/);
      const allowed = await toolCall({ toolName: "kb_read", input: { path: "02_任务/a.md" } });
      assert.equal(allowed, undefined);

      // Execute through a real local bridge and verify structured success/failure mapping.
      const bridge = new ToolBridge();
      const info = await bridge.start();
      const token = "ext-token";
      bridge.registerToken(token, async (request) => {
        if (request.name === "kb.read") {
          return { ok: true, status: "success", text: "读取成功", path: "02_任务/a.md", details: { ref: "task-1" } };
        }
        return { ok: false, status: "denied", text: "用户拒绝执行，未修改任何文件。", error: "用户拒绝执行，未修改任何文件。", path: "02_任务/a.md" };
      });
      bridge.registerApproval(token, async (request) => {
        if (request.toolName === "read") return { allow: true, reason: "" };
        return { allow: false, reason: `用户拒绝执行 ${request.toolName}` };
      });
      const previousUrl = process.env.ATKANBAN_BRIDGE_URL;
      const previousToken = process.env.ATKANBAN_BRIDGE_TOKEN;
      process.env.ATKANBAN_BRIDGE_URL = info.url;
      process.env.ATKANBAN_BRIDGE_TOKEN = token;
      try {
        const readTool = tools.find((tool) => tool.name === "kb_read")!;
        const readResult = await readTool.execute("call-1", { path: "02_任务/a.md" }, undefined, undefined, {});
        assert.equal(readResult.isError, false);
        assert.equal(readResult.content[0].text, "读取成功");
        assert.equal(readResult.details.status, "success");
        assert.equal(readResult.details.path, "02_任务/a.md");
        assert.equal(readResult.details.ref, "task-1");
        const updateTool = tools.find((tool) => tool.name === "kb_update_fields")!;
        const deniedResult = await updateTool.execute("call-2", { path: "02_任务/a.md", fields: { status: "done" } }, undefined, undefined, {});
        assert.equal(deniedResult.isError, true);
        assert.match(deniedResult.content[0].text, /拒绝执行/);
        assert.equal(deniedResult.details.status, "denied");
        const nativeRead = await toolCall({ toolName: "read", input: { path: "README.md" }, toolCallId: "call-n1" });
        assert.equal(nativeRead, undefined);
        const nativeBash = await toolCall({ toolName: "bash", input: { command: "ls" }, toolCallId: "call-n2" });
        assert.equal(nativeBash.block, true);
        assert.match(nativeBash.reason, /用户拒绝执行 bash/);
        const nativeWrite = await toolCall({ toolName: "write", input: { path: "note.md", content: "x" }, toolCallId: "call-n3" });
        assert.equal(nativeWrite.block, true);
      } finally {
        if (previousUrl === undefined) delete process.env.ATKANBAN_BRIDGE_URL;
        else process.env.ATKANBAN_BRIDGE_URL = previousUrl;
        if (previousToken === undefined) delete process.env.ATKANBAN_BRIDGE_TOKEN;
        else process.env.ATKANBAN_BRIDGE_TOKEN = previousToken;
        await bridge.close();
      }
      assert.ok((await readFile(file, "utf8")).includes("kb_delete"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
