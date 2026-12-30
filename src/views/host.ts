import type { App } from "obsidian";
import type { AgentContext, ChatTurn } from "../types";
import type { ModelAnswerResult } from "../agent/modelResponder";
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
  quickCapture(title: string): Promise<string>;
  updateEntryField(path: string, field: string, value: string): Promise<void>;
  loadSessions(): unknown;
  saveSessions(sessions: unknown): void;
  openSource(ref: string): void;
}
