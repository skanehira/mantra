import type { Result } from "neverthrow";
import type {
  OpenTerminalInput,
  TerminalOpened,
  PromptShellOutput,
} from "../../../../shared/api/terminal";
import type { CommandShellOutput } from "../../../../shared/api/command-shell";
import type { WorktreeActivity } from "../../../../shared/workspace/worktree-activity";

export type TerminalError = {
  code: "invalid_input" | "not_found" | "conflict" | "internal";
  message: string;
};

export type TerminalTarget = Pick<OpenTerminalInput, "projectId" | "conversationId" | "worktreeId">;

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
export type CommandSession = {
  shell: string;
  cwd: string;
  spawned: Promise<boolean>;
  interrupt(): void;
  resize(cols: number, rows: number): void;
  end(): void;
};
export type SendCommandOutput = (
  frame: Extract<CommandShellOutput, { type: "output" | "exit" | "error" }>,
) => void;
export interface TerminalSessionsPort {
  openPrompt(
    location: TerminalLocation,
    size: OpenTerminalInput,
    send: SendPromptOutput,
  ): Result<PromptSession, TerminalError>;
  openCommand(
    location: TerminalLocation,
    size: { cols: number; rows: number },
    command: string,
    send: SendCommandOutput,
  ): Result<CommandSession, TerminalError>;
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
  location(input: TerminalTarget, prompt?: boolean): Result<TerminalLocation, TerminalError>;
  sessions: TerminalSessionsPort;
  activity: Pick<WorktreeActivity, "acquire">;
};
