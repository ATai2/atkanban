import type { App } from "obsidian";
import type { AgentContext, ChatTurn } from "../types";
import type { ModelAnswerResult } from "../agent/modelResponder";
import type { AgentRunRequest, AgentRunResult } from "../agent/agentRuntime";
import type {
  CliDetection,
  CliResult,
  CliRunOptions,
  KbSnapshot,
  TaskDraft,
  WorkbenchSettings,
} from "../types";

export interface WorkbenchHost {
  readonly app: App;
  readonly settings: WorkbenchSettings;
  getSnapshot(): KbSnapshot;
  detectCli(): CliDetection;
  runCli(options: CliRunOptions): Promise<CliResult>;
  answerWithModel(
    snapshot: KbSnapshot,
    question: string,
    ctx?: AgentContext,
    signal?: AbortSignal,
    history?: ChatTurn[],
  ): Promise<ModelAnswerResult>;
  adoptDraft(draft: TaskDraft, confirmToken: string): Promise<string>;
  runAgentTools?(request: AgentRunRequest): Promise<AgentRunResult>;
  releaseAgentSession?(chatSessionId: string): void;
  disposeAgentRuntime?(): Promise<void> | void;
  quickCapture(title: string): Promise<string>;
  updateEntryField(path: string, field: string, value: string): Promise<void>;
  loadSessions(): unknown;
  saveSessions(sessions: unknown): void;
  openSource(ref: string): void;
}
