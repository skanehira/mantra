import type { Result } from "neverthrow";
import type {
  OpenTerminalInput,
  TerminalOpened,
  PromptShellOutput,
} from "../../../../shared/api/terminal";
import type { WorktreeActivity } from "../../../../shared/workspace/worktree-activity";

export type TerminalError = {
  code: "not_found" | "conflict" | "internal";
  message: string;
};

export type TerminalLocation = {
  projectId: string | null;
  worktreeId: string | null;
  path: string;
  label: string;
  name: string;
};

export type RunningTerminal = {
  id: string;
  projectId: string | null;
  worktreeId: string | null;
  name: string;
};

export type PromptSession = {
  spawned: Promise<boolean>;
  waitForInputMode(): true | Promise<boolean>;
  cwd: string;
  shell: string;
  input(data: string): void;
  resize(cols: number, rows: number): void;
  end(): void;
};
export type SendPromptOutput = (
  frame: Extract<PromptShellOutput, { type: "output" | "exit" }>,
) => void;
export interface TerminalSessionsPort {
  openPrompt(
    location: TerminalLocation,
    size: OpenTerminalInput,
    send: SendPromptOutput,
  ): Result<PromptSession, TerminalError>;
  open(
    location: TerminalLocation,
    input: Pick<OpenTerminalInput, "cols" | "rows" | "conversationId">,
  ): Result<TerminalOpened, TerminalError>;
  has(id: string): boolean;
  projectId(id: string): string | null | undefined;
  runningId(path: string): string | null;
  endAt(path: string): Promise<void>;
  end(id: string): Promise<Result<void, TerminalError>>;
  running(): RunningTerminal[];
}

export type TerminalDependencies = {
  location(input: OpenTerminalInput, prompt?: boolean): Result<TerminalLocation, TerminalError>;
  sessions: TerminalSessionsPort;
  activity: Pick<WorktreeActivity, "acquire">;
};
