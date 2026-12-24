import {
  commandShellOutputTooLong,
  commandShellUnreadable,
  maxCommandShellOutput,
} from "../../shared/api/command-shell";

export { commandShellOutputTooLong, commandShellUnreadable };
export const commandShellRemoved = "実行先が消えました";
export const commandShellDisconnected = "シェルとの接続が切れました";
export const commandShellTargetMissing = "実行先の場所が見つかりません";

export type CommandShellPhase = "closed" | "starting" | "running" | "result" | "failure";
export type CommandShellExit = { code: number; signal: number | null };
export type CommandShellState = {
  phase: CommandShellPhase;
  command: string;
  read: boolean;
  shell: string | null;
  cwd: string | null;
  output: string;
  exit: CommandShellExit | null;
  error: string | null;
  cols: number;
  rows: number;
  pendingInterrupt: boolean;
  pendingResize: boolean;
};

export type CommandShellEvent =
  | { type: "open"; command: string; read: boolean }
  | { type: "reopen" }
  | { type: "close" }
  | { type: "navigate" }
  | { type: "history" }
  | { type: "request" }
  | { type: "response"; kind: "started"; shell: string; cwd: string }
  | { type: "response"; kind: "output"; data: string }
  | { type: "response"; kind: "exit"; code: number; signal: number | null }
  | { type: "response"; kind: "overflow" }
  | { type: "response"; kind: "unreadable" }
  | { type: "failure"; reason: string }
  | { type: "changed" }
  | { type: "elapsed" }
  | { type: "resize"; cols: number; rows: number }
  | { type: "hidden"; leaving: boolean }
  | { type: "removed" };

export type CommandShellEffect =
  | "none"
  | "open"
  | "abort"
  | "return"
  | "discard"
  | "hold"
  | "send"
  | "showTarget"
  | "append"
  | "finish"
  | "read"
  | "fail"
  | "resize";

export function closedCommandShell(): CommandShellState {
  return {
    phase: "closed",
    command: "",
    read: false,
    shell: null,
    cwd: null,
    output: "",
    exit: null,
    error: null,
    cols: 80,
    rows: 24,
    pendingInterrupt: false,
    pendingResize: false,
  };
}

export function transition(
  state: CommandShellState,
  event: CommandShellEvent,
): { state: CommandShellState; effect: CommandShellEffect } {
  const same = (effect: CommandShellEffect = "none") => ({ state, effect });
  const phase = state.phase;
  const active = phase === "starting" || phase === "running";
  switch (event.type) {
    case "open":
      if (phase !== "closed") return same();
      return {
        state: {
          ...closedCommandShell(),
          phase: "starting",
          command: event.command,
          read: event.read,
        },
        effect: "open",
      };
    case "reopen":
    case "changed":
    case "elapsed":
      return same();
    case "close":
      if (phase === "closed") return same();
      return {
        state: closedCommandShell(),
        effect: active ? "abort" : "return",
      };
    case "navigate":
    case "history":
      return { state: closedCommandShell(), effect: "discard" };
    case "request":
      if (phase === "starting")
        return { state: { ...state, pendingInterrupt: true }, effect: "hold" };
      if (phase === "running") return same("send");
      return same();
    case "response": {
      if (event.kind === "started") {
        if (phase !== "starting") return same();
        return {
          state: { ...state, phase: "running", shell: event.shell, cwd: event.cwd },
          effect: "showTarget",
        };
      }
      if (phase !== "running") return same();
      if (event.kind === "output") {
        if (state.output.length + event.data.length > maxCommandShellOutput)
          return {
            state: { ...state, phase: "failure", error: commandShellOutputTooLong },
            effect: "fail",
          };
        return { state: { ...state, output: state.output + event.data }, effect: "append" };
      }
      if (event.kind === "exit") {
        if (state.read && event.code === 0 && event.signal === null)
          return { state: closedCommandShell(), effect: "read" };
        return {
          state: {
            ...state,
            phase: "result",
            exit: { code: event.code, signal: event.signal },
          },
          effect: "finish",
        };
      }
      return {
        state: {
          ...state,
          phase: "failure",
          error: event.kind === "overflow" ? commandShellOutputTooLong : commandShellUnreadable,
        },
        effect: "fail",
      };
    }
    case "failure":
      if (!active) return same();
      return {
        state: { ...state, phase: "failure", error: event.reason },
        effect: "fail",
      };
    case "resize":
      return {
        state: {
          ...state,
          cols: event.cols,
          rows: event.rows,
          pendingResize: phase === "starting" ? true : false,
        },
        effect: "resize",
      };
    case "hidden":
      if (!event.leaving || phase === "closed") return same();
      return {
        state: closedCommandShell(),
        effect: "discard",
      };
    case "removed":
      if (!active) return same();
      return {
        state: { ...state, phase: "failure", error: commandShellRemoved },
        effect: "fail",
      };
  }
}

export type ShellWord = {
  word: string;
  start: number;
  cursor: number;
  index: number;
  text: string;
};

export function shellCompletionWord(
  input: string,
  cursor: number,
  prefix?: string,
): ShellWord | null {
  if (prefix !== undefined && prefix !== ":") return null;
  const header = input.startsWith("r!") ? 2 : input.startsWith("!") ? 1 : 0;
  if (header === 0) return null;
  const at = Math.max(0, Math.min(input.length, cursor));
  let first = header;
  while (first < input.length && (input[first] === " " || input[first] === "\t")) first += 1;
  if (at <= first) return null;
  const text = input.slice(first, at);
  let wordStart = 0;
  let tokens = 0;
  let inToken = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\" && index + 1 < text.length) {
      inToken = true;
      index += 1;
      continue;
    }
    if (char === " " || char === "\t") {
      if (inToken) {
        tokens += 1;
        inToken = false;
      }
      wordStart = index + 1;
    } else inToken = true;
  }
  return {
    word: text.slice(wordStart),
    start: first + wordStart,
    cursor: at,
    index: tokens,
    text,
  };
}
