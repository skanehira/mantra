export type ShellLimits = { max?: number; singleLine?: boolean; reserved?: number };
export const tooLong = "本文と合わせて 10 万文字を超えます。出力を絞って実行してください";
export const maxResultLength = 100_000;
export const shellReadNoOutput = "出力がありません";
export const shellReadChanged = "入力欄が変わったため追記しませんでした";
export const shellReadNotInput = "追記できる入力欄ではありません";

export function insertionError(
  afterAppend: string,
  result: string,
  { max, singleLine, reserved = 0 }: ShellLimits,
): string | null {
  if (!result.trim()) return shellReadNoOutput;
  if (afterAppend.length + reserved > maxResultLength) return tooLong;
  if (max !== undefined) {
    const length = singleLine ? afterAppend.length : Array.from(afterAppend).length;
    if (length > max || (singleLine && /[\r\n]/.test(afterAppend)))
      return (
        (singleLine ? "1 行 " : "本文は ") +
        max.toLocaleString("ja-JP") +
        " 文字までです。出力を絞って実行してください"
      );
  }
  return null;
}

export type ShellReadTarget = {
  splitId: string;
  promptId: number;
  itemId: string | null;
  doc: unknown;
  body: string;
  cursorLine: number;
  limits: ShellLimits;
  draftText?: string;
};

export type ShellReadCurrent = ShellReadTarget & {
  allowChange(text: string, change: { from: number; insert: string }): boolean;
};

export type ShellReadExit = { code: number; signal: number | null };

export type ShellAppendPlan = { from: number; insert: string; cursor: number };

export type ShellReadDecision =
  | { kind: "keep" }
  | { kind: "message"; message: string }
  | { kind: "blocked" }
  | { kind: "append"; plan: ShellAppendPlan };

export function shellAppendPlan(body: string, cursorLine: number, text: string): ShellAppendPlan {
  const lines = body.split("\n");
  const line = Math.max(0, Math.min(cursorLine, lines.length - 1));
  const last = line === lines.length - 1;
  if (last) {
    const insert = `\n${text}`;
    return {
      from: body.length,
      insert,
      cursor: body.length + 1 + text.lastIndexOf("\n") + 1,
    };
  }
  let end = 0;
  for (let index = 0; index < line; index += 1) end += lines[index]!.length + 1;
  end += lines[line]!.length;
  const from = end + 1;
  const insert = `${text}\n`;
  return { from, insert, cursor: from + text.lastIndexOf("\n") + 1 };
}

export function sameShellReadTarget(
  started: ShellReadTarget,
  current: ShellReadCurrent | null,
): boolean {
  return (
    current !== null &&
    current.splitId === started.splitId &&
    current.promptId === started.promptId &&
    current.itemId === started.itemId &&
    current.doc === started.doc &&
    current.draftText === started.draftText
  );
}

export function decideShellRead({
  exit,
  text,
  started,
  current,
}: {
  exit: ShellReadExit;
  text: string;
  started: ShellReadTarget;
  current: ShellReadCurrent | null;
}): ShellReadDecision {
  if (exit.signal !== null || exit.code !== 0) return { kind: "keep" };
  if (text.trim() === "") return { kind: "message", message: shellReadNoOutput };
  if (!sameShellReadTarget(started, current)) return { kind: "message", message: shellReadChanged };
  const target = current!;
  const plan = shellAppendPlan(target.body, target.cursorLine, text);
  const next = target.body.slice(0, plan.from) + plan.insert + target.body.slice(plan.from);
  const error = insertionError(next, text, target.limits);
  if (error) return { kind: "message", message: error };
  if (!target.allowChange(next, { from: plan.from, insert: plan.insert }))
    return { kind: "blocked" };
  return { kind: "append", plan };
}
