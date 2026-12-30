import type { ChatSession } from "../types";

/** Normalizes persisted sessions: legacy permission defaults to ask, stale running states stop. */
export function normalizeSessions(raw: unknown): ChatSession[] {
  if (!Array.isArray(raw) || !raw.length) return [];
  return raw.map((s) => {
    const item = s as ChatSession;
    const permission =
      item.toolPermissionMode === "read-only" ||
      item.toolPermissionMode === "auto-edit" ||
      item.toolPermissionMode === "full-access" ||
      item.toolPermissionMode === "ask"
        ? item.toolPermissionMode
        : "ask";
    return {
      ...item,
      cliSessionId: typeof item.cliSessionId === "string" ? item.cliSessionId : "",
      toolPermissionMode: permission,
      messages: (item.messages ?? []).map((m) => {
        if (m.role === "agent" && (m.status === "streaming" || m.status === "queued")) {
          m.status = "stopped";
        }
        (m.tools ?? []).forEach((t) => {
          if (t.status === "running" || t.status === "queued" || t.status === "awaiting_approval") {
            t.status = "stopped";
          }
        });
        return m;
      }),
    };
  });
}
