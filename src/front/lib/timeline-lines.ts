import { formatWorkDuration } from "../../shared/activity/stage";
import { normalizedRecords, workTimeTotal, type WorkEvent } from "../../shared/activity/work-time";
import type { TaskStatus, Timeline } from "../../shared/progress/schema";
import type { LineInfo } from "../buffer/line";

export const taskStates: Record<
  TaskStatus,
  { label: string; mark: string; tone: NonNullable<LineInfo["tone"]> }
> = {
  pending: { label: "未着手", mark: "○", tone: "muted" },
  in_progress: { label: "進行中", mark: "◐", tone: "doing" },
  completed: { label: "完了", mark: "●", tone: "done" },
  blocked: { label: "停止", mark: "✕", tone: "wait" },
};
export const timelineFailure = (hasContent: boolean) =>
  hasContent
    ? "タイムラインを読み込めませんでした。前に読めた内容を出しています。"
    : "タイムラインを読み込めませんでした。";

export const recapEmpty = "概要はまだありません。AI が作業を始めると、3 分ごとにまとめます。";

export const percent = (value: number) => `${(value * 100).toFixed(2)}%`;

export function taskElapsed(
  task: Pick<Timeline["tasks"][number], "status" | "workTimeMs" | "growingSince">,
  now: number,
  runnerConnected = true,
): string {
  if (task.status === "pending" || task.workTimeMs === null) return "—";
  return formatWorkDuration(
    workTimeTotal(
      { workTimeMs: task.workTimeMs, growingSince: task.growingSince },
      now,
      runnerConnected,
    ),
  );
}

function objectField(payload: unknown, key: string): unknown {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)[key]
    : undefined;
}

function stringField(payload: unknown, key: string): string | null {
  const value = objectField(payload, key);
  return typeof value === "string" ? value : null;
}

export function changesTaskWorkTime(events: readonly WorkEvent[], event: WorkEvent): boolean {
  const payload = event.payload;
  const parent = stringField(payload, "parent_tool_use_id");
  switch (event.type) {
    case "user_message":
    case "turn_end":
    case "stopped":
    case "resumed":
    case "question":
    case "answer":
    case "permission_request":
    case "permission_decision":
    case "background_tasks":
    case "retracted":
      return true;
    case "assistant_text":
    case "tool_use": {
      if (parent !== null) return false;
      if (event.type === "tool_use" && stringField(payload, "name") === "AskUserQuestion")
        return true;
      const before = normalizedRecords(events.filter((item) => item.seq < event.seq));
      let inTurn = false;
      for (const record of before) {
        if (
          record.type === "user_message" ||
          record.type === "assistant_text" ||
          record.type === "tool_use"
        )
          inTurn = true;
        else if (record.type === "turn_end" || record.type === "stopped") inTurn = false;
      }
      return !inTurn;
    }
    case "tool_result": {
      if (parent !== null) return false;
      const before = normalizedRecords(events.filter((item) => item.seq < event.seq));
      const toolUseId = stringField(payload, "tool_use_id");
      const pendingQuestions = new Set<string>();
      for (const record of before) {
        if (
          record.type === "tool_use" &&
          record.name === "AskUserQuestion" &&
          record.toolUseId !== null
        )
          pendingQuestions.add(record.toolUseId);
        else if (record.type === "tool_result" && record.toolUseId !== null)
          pendingQuestions.delete(record.toolUseId);
      }
      if (toolUseId !== null && pendingQuestions.has(toolUseId)) return true;
      const last = [...before]
        .reverse()
        .find((record) => record.type === "answer" || record.type === "tool_result");
      return last?.type === "answer";
    }
    default:
      return false;
  }
}
export const timelineNote = (text: string): LineInfo => ({ kind: "note", text });
export const timelineHeading = (text: string): LineInfo => ({ kind: "heading", text });

export function textLines(text: string, prefix = ""): LineInfo[] {
  return text.split(/\r\n?|\n/).map((line, index) => ({
    kind: "text",
    text: index === 0 ? prefix + line : line,
  }));
}

export function taskRows(
  data: Timeline,
  treeId: string,
): { task: Timeline["tasks"][number]; depth: number }[] {
  const levels = new Map<string, number>([[treeId, 0]]);
  return data.tasks.flatMap((task) => {
    if (task.id === treeId) return [{ task, depth: 0 }];
    if (task.parent === null) return [];
    const parent = levels.get(task.parent);
    if (parent === undefined) return [];
    const depth = parent + 1;
    levels.set(task.id, depth);
    return [{ task, depth }];
  });
}

function digits(value: number): string {
  return String(value).padStart(2, "0");
}

function day(date: Date): string {
  return `${digits(date.getMonth() + 1)}/${digits(date.getDate())}`;
}

function time(date: Date): string {
  return `${digits(date.getHours())}:${digits(date.getMinutes())}`;
}

export function reportTime(at: number, now: Date): string {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toDateString() === now.toDateString() ? time(date) : `${day(date)} ${time(date)}`;
}

export function historyTime(at: number): string {
  const date = new Date(at);
  if (!at || !Number.isFinite(date.getTime())) return "—";
  return `${date.getFullYear()}/${day(date)} ${time(date)}:${digits(date.getSeconds())}`;
}
