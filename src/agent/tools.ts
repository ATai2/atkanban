import { DEFAULT_SCOPE } from "../types";
import type { ToolCall, ToolName } from "../types";
import { isAggregateQuestion, isDraftQuestion, isSummaryQuestion } from "./router";

/* Tool-call planner following design doc section 5.1 and the verified demo planTools. */

let toolSequence = 0;

function makeTool(name: ToolName, args: string): ToolCall {
  toolSequence += 1;
  return {
    id: `tool-${toolSequence}`,
    name,
    args,
    status: "queued",
    duration: "",
    detail: "",
    error: "",
  };
}

function escapeQuotes(text: string): string {
  return text.replace(/"/g, '\\"');
}

/**
 * Builds the ordered, queued tool chain for agent or CLI mode.
 * kb.list_scope is always first so the read-only boundary is fixed before any lookup.
 */
export function planTools(
  question: string,
  mode: "agent" | "cli",
  cliSession: boolean | string | undefined = false,
  scope?: readonly string[],
  useModel = false,
): ToolCall[] {
  const q = String(question ?? "").trim();
  const activeScope = scope && scope.length > 0 ? scope : DEFAULT_SCOPE;
  const tools: ToolCall[] = [makeTool("kb.list_scope", activeScope.join(" "))];

  if (mode === "cli") {
    const sessionId = typeof cliSession === "string" ? cliSession.trim() : "";
    const hasSession = typeof cliSession === "string" ? sessionId.length > 0 : Boolean(cliSession);
    const command = hasSession
      ? `pi --session ${sessionId || "<cliSessionId>"} -p "${escapeQuotes(q)}"`
      : `pi -p --session-id <id> "${escapeQuotes(q)}"`;
    tools.push(makeTool("cli.run", command));
    return tools;
  }

  tools.push(makeTool("kb.search", `query=${q.slice(0, 28)}`));

  if (isSummaryQuestion(q)) {
    tools.push(makeTool("kb.read", "target=命中叙述文档或记录卡"));
  } else if (isAggregateQuestion(q)) {
    tools.push(makeTool("kb.aggregate", "fields=status,blocked_by,due,progress"));
  } else if (isDraftQuestion(q)) {
    tools.push(makeTool("draft.create", "target=00_Inbox/（仅建议，不写入）"));
  }
  if (useModel) {
    tools.push(makeTool("model.answer", "pi-agent · 白名单快照与来源校验"));
  }
  return tools;
}
