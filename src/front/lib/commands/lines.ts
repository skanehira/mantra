import type { ReactNode } from "react";
import { formatStageElapsed } from "../../../shared/activity/stage";
import {
  commandDetailText,
  commandDisplayName,
  type Command,
  type CommandStatus,
} from "../../../shared/conversation/commands";
import type { ColumnDef, LineInfo } from "../../buffer/line";
import { startTime } from "../subagent/lines";
import { hasVisibleOutput, parseAnsiOutput } from "./ansi";

type Tone = "wait" | "doing" | "done" | "muted";

export const commandStatus: Record<CommandStatus, { word: string; tone: Tone }> = {
  unknown: { word: "不明", tone: "muted" },
  running: { word: "実行中", tone: "doing" },
  unresponsive: { word: "反応なし", tone: "wait" },
  completed: { word: "完了", tone: "done" },
  failed: { word: "失敗", tone: "wait" },
  stopped: { word: "止まった", tone: "muted" },
};

export function commandStatusWord(status: CommandStatus): string {
  return commandStatus[status].word;
}

export const commandColumns: ColumnDef[] = [{ name: "command-head", widths: [4, 0] }];

export type CommandListRow = {
  status: CommandStatus;
  tone: Tone;
  word: ReactNode;
  name: ReactNode;
  time: ReactNode;
  started: string;
};

export function commandListLines(
  commands: readonly Command[],
  now: number,
  open: (command: Command) => void,
  render: (row: CommandListRow) => ReactNode,
): LineInfo[] {
  if (!commands.length)
    return [
      { kind: "note", text: "この会話にバックグラウンドのコマンドはありません。" },
      { kind: "note", text: "AI が Bash を裏で動かすと、ここに並びます。" },
    ];
  return commands.map((command) => {
    const { word, tone } = commandStatus[command.status];
    const name = commandDisplayName(command);
    const time = startTime(command.startedAt, now);
    const nameAt = word.length + 2;
    const timeAt = nameAt + name.length + 2;
    return {
      kind: "row",
      id: `command:${command.id}`,
      text: `${word}  ${name}  ${time}`,
      node: (mark) =>
        render({
          status: command.status,
          tone,
          word: mark(word, 0),
          name: mark(name, nameAt),
          time: mark(time, timeAt),
          started: time,
        }),
      open: () => open(command),
    };
  });
}

export function commandListFooter({
  status,
  openKey,
  stopKey,
}: {
  status: CommandStatus | undefined;
  openKey: string | null;
  stopKey: string | null;
}): string | null {
  if (status === undefined) return null;
  const stoppable = status === "running" || status === "unresponsive";
  const parts = [
    openKey ? `${openKey} 開く` : null,
    stoppable && stopKey ? `${stopKey} 止める` : null,
  ].filter((part): part is string => part !== null);
  return parts.length ? parts.join(" · ") : null;
}

export function commandElapsed(command: Command, now: number): string {
  if (command.status === "running" || command.status === "unresponsive")
    return formatStageElapsed(command.startedAt, { now: () => now });
  const endedAt = command.endedAt;
  if (endedAt === null) return "—";
  return formatStageElapsed(command.startedAt, { now: () => endedAt });
}

export type CommandOutputDisplay = {
  loading: boolean;
  error: string | null;
  data: {
    output: string;
    totalBytes: number;
    truncated: boolean;
  } | null;
};

export function commandOutputLines(command: Command, output: CommandOutputDisplay): LineInfo[] {
  if (command.status === "unknown") return [{ kind: "note", text: "出力は分かりません。" }];
  const lines: LineInfo[] = [];
  if (output.error !== null)
    lines.push(
      { kind: "note", text: "出力を読み取れませんでした。" },
      { kind: "note", text: output.error },
    );
  if (output.data === null) {
    if (output.error === null && output.loading)
      lines.push({ kind: "note", text: "出力を読み込み中…" });
    return lines;
  }
  const parsed = parseAnsiOutput(output.data.output, {
    truncated: output.data.truncated,
  });
  if (!hasVisibleOutput(parsed)) {
    const pending = command.status === "running" || command.status === "unresponsive";
    lines.push({ kind: "note", text: pending ? "まだ出力はありません。" : "出力はありません。" });
    return lines;
  }
  if (output.data.truncated)
    lines.push({
      kind: "note",
      text: `末尾 8 KiB を出しています (全体 ${output.data.totalBytes} バイト)。`,
    });
  for (const line of parsed) lines.push({ kind: "output", text: line.text, ansi: line.ansi });
  return lines;
}

export function commandWindowLines(
  command: Command,
  { now, output }: { now: number; output: CommandOutputDisplay },
): LineInfo[] {
  const pair = (label: string, value: string): LineInfo => ({
    kind: "pair",
    text: `${label}  ${value}`,
    cols: [label, value],
    colDef: "command-head",
  });
  const stoppable = command.status === "running" || command.status === "unresponsive";
  const lines: LineInfo[] = [
    pair("状態", commandStatusWord(command.status)),
    pair("開始", startTime(command.startedAt, now)),
    pair("経過", commandElapsed(command, now)),
  ];
  if (stoppable)
    lines.push({
      kind: "menu",
      text: "このコマンドを止める",
      action: "command.stop",
    });
  lines.push({ kind: "heading", text: "コマンド" });
  for (const line of commandDetailText(command).split(/\r\n?|\n/))
    lines.push({ kind: "code", text: line });
  lines.push({ kind: "heading", text: "出力" });
  lines.push(...commandOutputLines(command, output));
  return lines;
}
