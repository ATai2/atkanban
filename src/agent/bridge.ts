/*
 * Loopback-only HTTP/JSON bridge between the Obsidian plugin and the bundled
 * pi extension. Listens on 127.0.0.1 with an OS-assigned random port and
 * authenticates every request with a per-session Bearer token.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import type { AgentToolResult } from "./kbTools";

export interface BridgeToolRequest {
  name: string;
  args: Record<string, unknown>;
  toolCallId?: string;
}

export type BridgeToolHandler = (request: BridgeToolRequest) => Promise<AgentToolResult>;

export interface BridgeApprovalRequest {
  toolName: string;
  args: Record<string, unknown>;
  toolCallId?: string;
}

export interface BridgeApprovalResponse {
  allow: boolean;
  reason?: string;
}

export type BridgeApprovalHandler = (request: BridgeApprovalRequest) => Promise<BridgeApprovalResponse>;

export interface BridgeStartInfo {
  url: string;
  port: number;
}

export interface ToolBridgeOptions {
  host?: string;
  maxBodyBytes?: number;
}

const DEFAULT_MAX_BODY = 1024 * 1024;

function json(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function bearerToken(req: IncomingMessage): string {
  const header = req.headers.authorization;
  if (typeof header !== "string") return "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : "";
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => reject(err));
  });
}

export function generateBridgeToken(): string {
  return randomBytes(24).toString("hex");
}

export class ToolBridge {
  private server: Server | null = null;
  private handlers = new Map<string, BridgeToolHandler>();
  private approvals = new Map<string, BridgeApprovalHandler>();
  private info: BridgeStartInfo | null = null;
  private readonly maxBodyBytes: number;

  constructor(private readonly options: ToolBridgeOptions = {}) {
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY;
  }

  get url(): string {
    if (!this.info) throw new Error("本地工具桥尚未启动");
    return this.info.url;
  }

  get port(): number {
    if (!this.info) throw new Error("本地工具桥尚未启动");
    return this.info.port;
  }

  get running(): boolean {
    return this.server !== null;
  }

  registerToken(token: string, handler: BridgeToolHandler): void {
    if (!token) throw new Error("桥会话令牌不能为空");
    this.handlers.set(token, handler);
  }

  registerApproval(token: string, handler: BridgeApprovalHandler): void {
    if (!token) throw new Error("桥会话令牌不能为空");
    this.approvals.set(token, handler);
  }

  unregisterToken(token: string): void {
    this.handlers.delete(token);
    this.approvals.delete(token);
  }

  async start(): Promise<BridgeStartInfo> {
    if (this.server && this.info) return this.info;
    const host = this.options.host ?? "127.0.0.1";
    const server = createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          json(res, 500, { ok: false, status: "error", text: "本地桥内部错误", error: err instanceof Error ? err.message : String(err) });
        } else {
          res.end();
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("无法获取本地桥监听端口");
    }
    this.server = server;
    this.info = { url: `http://${host}:${address.port}`, port: address.port };
    return this.info;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.info = null;
    this.handlers.clear();
    this.approvals.clear();
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/tool" && url.pathname !== "/approve") {
      json(res, 404, { ok: false, status: "error", text: "未找到本地桥端点", error: "not found" });
      return;
    }
    if (req.method !== "POST") {
      json(res, 405, { ok: false, status: "error", text: "本地桥仅接受 POST", error: "method not allowed" }, { Allow: "POST" });
      return;
    }
    const token = bearerToken(req);
    if (!token) {
      json(res, 401, { ok: false, status: "denied", text: "未授权或会话令牌无效", error: "unauthorized" });
      return;
    }
    const isApprove = url.pathname === "/approve";
    const handler = isApprove ? undefined : this.handlers.get(token);
    const approvalHandler = isApprove ? this.approvals.get(token) : undefined;
    if ((isApprove && !approvalHandler) || (!isApprove && !handler)) {
      json(res, 401, { ok: false, status: "denied", text: "未授权或会话令牌无效", error: "unauthorized" });
      return;
    }
    let rawBody: string;
    try {
      rawBody = await readBody(req, this.maxBodyBytes);
    } catch (err) {
      json(res, 413, { ok: false, status: "error", text: err instanceof Error ? err.message : "读取请求失败", error: "payload" });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody || "{}");
    } catch {
      json(res, 400, { ok: false, status: "error", text: "请求体不是合法 JSON", error: "invalid json" });
      return;
    }
    const payload = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    const args =
      payload.args && typeof payload.args === "object" && !Array.isArray(payload.args)
        ? (payload.args as Record<string, unknown>)
        : {};
    const toolCallId = typeof payload.toolCallId === "string" ? payload.toolCallId : undefined;
    if (isApprove) {
      const toolName = typeof payload.toolName === "string" ? payload.toolName.trim() : "";
      if (!toolName) {
        json(res, 400, { ok: false, status: "error", text: "缺少工具名 toolName", error: "invalid request" });
        return;
      }
      try {
        const decision = await approvalHandler!({ toolName, args, toolCallId });
        json(res, 200, { ok: true, allow: decision.allow === true, reason: decision.reason ?? "" });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        json(res, 200, { ok: false, allow: false, reason: `工具权限校验异常：${reason}`, error: reason });
      }
      return;
    }
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    if (!name) {
      json(res, 400, { ok: false, status: "error", text: "缺少工具名 name", error: "invalid request" });
      return;
    }
    try {
      const result = await handler!({ name, args, toolCallId });
      json(res, 200, result);
    } catch (err) {
      json(res, 200, {
        ok: false,
        status: "error",
        text: `工具执行异常：${err instanceof Error ? err.message : String(err)}`,
        error: err instanceof Error ? err.message : String(err),
      } satisfies AgentToolResult);
    }
  }
}
