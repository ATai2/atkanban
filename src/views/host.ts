import type { App } from "obsidian";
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
  adoptDraft(draft: TaskDraft, confirmToken: string): Promise<string>;
  updateEntryField(path: string, field: string, value: string): Promise<void>;
  loadSessions(): unknown;
  saveSessions(sessions: unknown): void;
  openSource(ref: string): void;
}
