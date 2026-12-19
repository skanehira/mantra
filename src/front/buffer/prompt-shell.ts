import type { PromptShellTarget } from "../../shared/api/terminal";
export type ShellLimits = { max?: number; singleLine?: boolean; reserved?: number };
export type ShellSpec = ShellLimits & { target: PromptShellTarget };
export type Phase = "draft" | "starting" | "terminal" | "select" | "review";
export type ShellEvent =
  | "open"
  | "reopen"
  | "cancel"
  | "pick"
  | "selected"
  | "confirm"
  | "navigate"
  | "history"
  | "input"
  | "opened"
  | "output"
  | "finished"
  | "failure"
  | "changed"
  | "unrelated"
  | "elapsed"
  | "resize"
  | "hide"
  | "removed";
type Effect =
  | "connect"
  | "focus"
  | "return"
  | "freeze"
  | "show"
  | "insert"
  | "discard"
  | "hold"
  | "send"
  | "flush"
  | "draw"
  | "fit"
  | "none";
export function transition(phase: Phase, event: ShellEvent): { phase: Phase; effect: Effect } {
  const same = { phase, effect: "none" } as const;
  if (phase === "draft") return event === "open" ? { phase: "starting", effect: "connect" } : same;
  const connected = phase === "starting" || phase === "terminal";
  switch (event) {
    case "reopen":
      return { phase, effect: "focus" };
    case "navigate":
    case "history":
    case "changed":
    case "removed":
      return { phase: "draft", effect: "discard" };
    case "cancel":
      return { phase: "draft", effect: "return" };
    case "failure":
      return connected ? { phase: "draft", effect: "return" } : same;
    case "opened":
      return phase === "starting" ? { phase: "terminal", effect: "flush" } : same;
    case "input":
      return connected ? { phase, effect: phase === "starting" ? "hold" : "send" } : same;
    case "output":
      return phase === "terminal" ? { phase, effect: "draw" } : same;
    case "pick":
      return phase === "terminal" ? { phase: "select", effect: "freeze" } : same;
    case "selected":
    case "finished":
      return (event === "selected" ? phase === "select" : phase === "terminal")
        ? { phase: "review", effect: "show" }
        : same;
    case "confirm":
      return phase === "review" ? { phase: "draft", effect: "insert" } : same;
    case "resize":
      return phase === "review" ? same : { phase, effect: "fit" };
    default:
      return same;
  }
}

export const tooLong = "本文と合わせて 10 万文字を超えます。出力を絞って実行してください";
export const maxResultLength = 100_000;
export function insertionError(
  body: string,
  result: string,
  { max, singleLine, reserved = 0 }: ShellLimits,
): string | null {
  if (!result.trim()) return "出力がありません";
  if (body.length + result.length + reserved > maxResultLength) return tooLong;
  if (max !== undefined) {
    const length = singleLine
      ? body.length + result.length
      : Array.from(body).length + Array.from(result).length;
    if (length > max || (singleLine && /[\r\n]/.test(body + result)))
      return (
        (singleLine ? "1 行 " : "本文は ") +
        max.toLocaleString("ja-JP") +
        " 文字までです。出力を絞って実行してください"
      );
  }
  return null;
}
