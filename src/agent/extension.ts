/*
 * Bundled pi extension source. Written to a runtime file so pi can load it via
 * `-e <path>`; the extension registers only the knowledge-base tools and
 * forwards every call to the plugin's loopback bridge. It never touches the
 * vault filesystem directly and does not register bash/MCP/network tools.
 *
 * Tool names use provider-safe underscores (e.g. kb_update_fields) because
 * OpenAI-compatible providers reject dots in function names; the bridge and UI
 * map them back to canonical dotted ToolName values (kb.update_fields).
 */

export const PI_EXTENSION_SOURCE = String.raw`export default function (pi) {
  var defs = [
    {
      name: "kb_list_scope",
      canonical: "kb.list_scope",
      label: "kb.list_scope",
      description: "List the whitelisted knowledge-base directories and records available to the Agent.",
      snippet: "List whitelisted knowledge-base scope and records",
      parameters: { type: "object", properties: {}, additionalProperties: true }
    },
    {
      name: "kb_search",
      canonical: "kb.search",
      label: "kb.search",
      description: "Search whitelisted knowledge-base notes by keyword, type or status. Returns matching paths.",
      snippet: "Search whitelisted knowledge-base notes",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Keyword or phrase to search" },
          type: { type: "string", description: "Filter by entry type (task, knowledge, topic, project, doc, review)" },
          status: { type: "string", description: "Filter by frontmatter status" },
          limit: { type: "number", description: "Maximum number of results (default 12, max 50)" }
        },
        additionalProperties: true
      }
    },
    {
      name: "kb_read",
      canonical: "kb.read",
      label: "kb.read",
      description: "Read a note's frontmatter and body by vault-relative path or ref/id.",
      snippet: "Read a whitelisted knowledge-base note",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault-relative path under a whitelisted directory" },
          ref: { type: "string", description: "Stable id or ref of a record" },
          maxChars: { type: "number", description: "Maximum body characters to return" }
        },
        additionalProperties: true
      }
    },
    {
      name: "kb_aggregate",
      canonical: "kb.aggregate",
      label: "kb.aggregate",
      description: "Aggregate record counts by type/status, blocked tasks and selected fields from the current snapshot.",
      snippet: "Aggregate knowledge-base status and fields",
      parameters: {
        type: "object",
        properties: {
          type: { type: "string", description: "Optional entry type filter" },
          fields: { type: "string", description: "Comma-separated frontmatter fields to aggregate" }
        },
        additionalProperties: true
      }
    },
    {
      name: "kb_create",
      canonical: "kb.create",
      label: "kb.create",
      description: "Create a new markdown record card with a stable id in a whitelisted directory (default 00_Inbox/).",
      snippet: "Create a record card in a whitelisted KB directory",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Card title" },
          dir: { type: "string", description: "Whitelisted target directory, e.g. 00_Inbox/ or 02_任务/" },
          type: { type: "string", description: "Record type: task, knowledge, topic, project, doc, review" },
          fields: { type: "object", description: "Frontmatter fields to set", additionalProperties: true },
          body: { type: "string", description: "Optional markdown body" },
          targetDir: { type: "string", description: "Optional suggested archive directory" }
        },
        required: ["title"],
        additionalProperties: true
      }
    },
    {
      name: "kb_update_fields",
      canonical: "kb.update_fields",
      label: "kb.update_fields",
      description: "Safely update selected YAML frontmatter fields of a note, preserving its body and unknown fields.",
      snippet: "Update selected frontmatter fields of a note",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault-relative path under a whitelisted directory" },
          ref: { type: "string", description: "Stable id or ref of a record" },
          fields: { type: "object", description: "Frontmatter fields to update", additionalProperties: true }
        },
        required: ["fields"],
        additionalProperties: true
      }
    },
    {
      name: "kb_append",
      canonical: "kb.append",
      label: "kb.append",
      description: "Append markdown content to the end of a note without changing existing content.",
      snippet: "Append markdown content to a note",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault-relative path under a whitelisted directory" },
          ref: { type: "string", description: "Stable id or ref of a record" },
          content: { type: "string", description: "Markdown content to append" }
        },
        required: ["content"],
        additionalProperties: true
      }
    },
    {
      name: "kb_edit",
      canonical: "kb.edit",
      label: "kb.edit",
      description: "Replace an exact text fragment in a note (oldText -> newText), preserving the rest of the note.",
      snippet: "Edit an exact text fragment in a note",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault-relative path under a whitelisted directory" },
          ref: { type: "string", description: "Stable id or ref of a record" },
          oldText: { type: "string", description: "Exact text to replace" },
          newText: { type: "string", description: "Replacement text" },
          replaceAll: { type: "boolean", description: "Allow replacing multiple occurrences" }
        },
        required: ["oldText", "newText"],
        additionalProperties: true
      }
    },
    {
      name: "kb_move",
      canonical: "kb.move",
      label: "kb.move",
      description: "Move or rename a note inside the whitelisted knowledge-base directories; requires user confirmation.",
      snippet: "Move or rename a note within the whitelist",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Current vault-relative path" },
          ref: { type: "string", description: "Stable id or ref of a record" },
          to: { type: "string", description: "New vault-relative path within the whitelist" }
        },
        required: ["to"],
        additionalProperties: true
      }
    },
    {
      name: "kb_delete",
      canonical: "kb.delete",
      label: "kb.delete",
      description: "Move one note to the Obsidian trash (never physical delete); requires user confirmation and rejects batch deletion.",
      snippet: "Move one note to the Obsidian trash",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Vault-relative path" },
          ref: { type: "string", description: "Stable id or ref of a record" }
        },
        additionalProperties: true
      }
    }
  ];

  var allowed = {};
  for (var i = 0; i < defs.length; i += 1) {
    allowed[defs[i].name] = defs[i];
  }

  function isBadPath(value) {
    if (typeof value !== "string") return false;
    var trimmed = value.trim();
    if (!trimmed) return false;
    if (/^[\/\\]/.test(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.charAt(0) === "~") return true;
    if (/(^|[\/\\])\.\.([\/\\]|$)/.test(trimmed)) return true;
    if (/(^|[\/\\])(\.obsidian|\.trash|\.git|_assets)([\/\\]|$)/i.test(trimmed)) return true;
    return false;
  }

  async function callBridge(def, params, toolCallId, signal) {
    var base = process.env.ATKANBAN_BRIDGE_URL;
    var token = process.env.ATKANBAN_BRIDGE_TOKEN;
    if (!base || !token) {
      return { content: [{ type: "text", text: "本地知识库桥未配置，工具未执行" }], details: { status: "error" }, isError: true };
    }
    var controller = new AbortController();
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      controller.abort();
    }, 600000);
    var onAbort = function () { controller.abort(); };
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      var response = await fetch(base + "/tool", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + token
        },
        body: JSON.stringify({ name: def.canonical, args: params || {}, toolCallId: toolCallId }),
        signal: controller.signal
      });
      var data = {};
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        var message = data && (data.error || data.text) ? (data.error || data.text) : "本地知识库桥返回错误 HTTP " + response.status;
        return { content: [{ type: "text", text: message }], details: { status: "error" }, isError: true };
      }
      var textValue = data.ok ? String(data.text || "") : String(data.error || data.text || "工具执行失败");
      var details = {};
      details.status = data.status;
      details.path = data.path;
      details.targetPath = data.targetPath;
      details.preview = data.preview;
      details.operation = data.operation;
      if (data.details && typeof data.details === "object") {
        var keys = Object.keys(data.details);
        for (var k = 0; k < keys.length; k += 1) details[keys[k]] = data.details[keys[k]];
      }
      return {
        content: [{ type: "text", text: textValue }],
        details: details,
        isError: data.ok === false
      };
    } catch (err) {
      var aborted = (signal && signal.aborted) || controller.signal.aborted;
      var reason = aborted ? (timedOut ? "工具执行超时" : "操作已停止") : "本地知识库桥调用失败：" + (err && err.message ? err.message : String(err));
      return {
        content: [{ type: "text", text: reason }],
        details: { status: aborted ? (timedOut ? "error" : "stopped") : "error" },
        isError: true
      };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  }

  async function requestNativeApproval(toolName, input, toolCallId) {
    var base = process.env.ATKANBAN_BRIDGE_URL;
    var token = process.env.ATKANBAN_BRIDGE_TOKEN;
    if (!base || !token) {
      return { allow: false, reason: "本地权限桥未配置，无法确认工具调用：" + toolName };
    }
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 330000);
    try {
      var response = await fetch(base + "/approve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + token
        },
        body: JSON.stringify({ toolName: toolName, args: input || {}, toolCallId: toolCallId }),
        signal: controller.signal
      });
      var data = {};
      try { data = await response.json(); } catch (e) { data = {}; }
      if (!response.ok) {
        return { allow: false, reason: data && (data.reason || data.error) ? (data.reason || data.error) : "权限校验失败 HTTP " + response.status };
      }
      return { allow: data.allow === true, reason: data.reason || "" };
    } catch (err) {
      return { allow: false, reason: "权限确认失败：" + (err && err.message ? err.message : String(err)) };
    } finally {
      clearTimeout(timer);
    }
  }

  for (var d = 0; d < defs.length; d += 1) {
    (function (def) {
      pi.registerTool({
        name: def.name,
        label: def.label,
        description: def.description,
        promptSnippet: def.snippet,
        parameters: def.parameters,
        executionMode: "sequential",
        async execute(toolCallId, params, signal) {
          return callBridge(def, params, toolCallId, signal);
        }
      });
    })(defs[d]);
  }

  pi.on("tool_call", async function (event) {
    var name = String(event && event.toolName ? event.toolName : "");
    var input = event && event.input && typeof event.input === "object" ? event.input : {};
    var toolCallId = event && typeof event.toolCallId === "string" ? event.toolCallId : "";
    var def = allowed[name];
    if (def) {
      if (name === "kb_delete") {
        if (Array.isArray(input.paths) || Array.isArray(input.path) || input.all === true || input.batch === true) {
          return { block: true, reason: "禁止批量删除；删除工具一次只能处理一条笔记" };
        }
      }
      var pathKeys = ["path", "file", "to", "newPath", "targetPath", "dir", "directory"];
      for (var p = 0; p < pathKeys.length; p += 1) {
        var key = pathKeys[p];
        if (isBadPath(input[key])) {
          return { block: true, reason: "路径越界，拒绝访问：" + String(input[key]) };
        }
      }
      // Path whitelist and KB write confirmation run in the plugin bridge.
      return undefined;
    }
    // Native pi tools (read/write/edit/bash/grep/find/ls), MCP and extension
    // tools are allowed to run subject to the session permission mode. The
    // plugin bridge owns approval, previews and read-only/full-access policy.
    var decision = await requestNativeApproval(name, input, toolCallId);
    if (!decision.allow) {
      return { block: true, reason: decision.reason || "工具调用被权限设置拒绝" };
    }
    return undefined;
  });
}
`;
