import { z } from "zod";
import {
  createBreakdownMachine,
  type BreakdownMachine,
  type BreakdownRecord,
  type PartKey,
} from "../stats/time-breakdown";
import { formatWorkDuration } from "./stage";

export const workTimeSchema = z.strictObject({
  workTimeMs: z.number(),
  growingSince: z.number().nullable(),
});
export type WorkTime = z.infer<typeof workTimeSchema>;

export type WorkEvent = {
  seq: number;
  type: string;
  payload: unknown;
  createdAt: number;
};

const workParts: ReadonlySet<PartKey> = new Set(["think", "tool", "agent", "background"]);

export function isWorkPart(part: PartKey): boolean {
  return workParts.has(part);
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function stringField(value: unknown, key: string): string | null {
  const found = field(value, key);
  return typeof found === "string" ? found : null;
}

function backgroundAlive(payload: unknown): boolean {
  const tasks = field(payload, "tasks");
  return (
    Array.isArray(tasks) &&
    tasks.some(
      (task) => field(task, "counted") === "alive" && field(task, "parent_task_id") == null,
    )
  );
}

function isImported(event: WorkEvent): boolean {
  return (
    (event.type === "user_message" || event.type === "assistant_text") &&
    field(event.payload, "imported") === true
  );
}

export function toBreakdownRecord(
  event: WorkEvent,
  previousAt: number | null = null,
  lastSavedAt: number | null = null,
): BreakdownRecord | null {
  if (isImported(event)) return null;
  const payload = event.payload;
  const parentToolUseId = stringField(payload, "parent_tool_use_id");
  if (parentToolUseId !== null) return null;
  let at = event.createdAt;
  if (event.type === "stopped" && field(payload, "reason") === "restarted" && lastSavedAt !== null)
    at = lastSavedAt;
  if (previousAt !== null && at < previousAt) at = previousAt;
  return {
    seq: event.seq,
    type: event.type,
    at,
    toolUseId: stringField(payload, "tool_use_id"),
    parentToolUseId: null,
    name: event.type === "tool_use" ? stringField(payload, "name") : null,
    requestId: stringField(payload, "request_id"),
    agentToolUseId: stringField(payload, "agent_tool_use_id"),
    backgroundAlive: event.type === "background_tasks" ? backgroundAlive(payload) : null,
  };
}

function activeWorkEvents(events: readonly WorkEvent[]): WorkEvent[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const ranges: [number, number][] = [];
  for (const event of sorted) {
    if (event.type !== "retracted") continue;
    const target = field(event.payload, "seq");
    if (typeof target === "number") ranges.push([target, event.seq]);
  }
  const excluded = (event: WorkEvent) =>
    ranges.some(([from, to]) => event.seq >= from && event.seq <= to);
  return sorted.filter((event) => !excluded(event) && !isImported(event));
}

export type WorkTimeState = {
  machine: BreakdownMachine;
  cursor: number | null;
  lastSavedAt: number | null;
  workTimeMs: number;
  growingSince: number | null;
};

export function createWorkTimeState(): WorkTimeState {
  return {
    machine: createBreakdownMachine(),
    cursor: null,
    lastSavedAt: null,
    workTimeMs: 0,
    growingSince: null,
  };
}

export function applyWorkTimeRecord(state: WorkTimeState, record: BreakdownRecord): void {
  const at = state.cursor === null ? record.at : Math.max(record.at, state.cursor);
  const wasWorking = state.growingSince !== null;
  state.machine.apply(record);
  const working = isWorkPart(state.machine.part());
  if (wasWorking && !working) {
    state.workTimeMs += at - state.growingSince!;
    state.growingSince = null;
  } else if (!wasWorking && working) {
    state.growingSince = at;
  }
  state.cursor = at;
}

export function workTimeOf(state: WorkTimeState): WorkTime {
  return { workTimeMs: state.workTimeMs, growingSince: state.growingSince };
}

export function workTimeStateFromRecords(records: readonly BreakdownRecord[]): WorkTimeState {
  const state = createWorkTimeState();
  for (const record of records) applyWorkTimeRecord(state, record);
  return state;
}

export function workTimeFromRecords(records: readonly BreakdownRecord[]): WorkTime {
  return workTimeOf(workTimeStateFromRecords(records));
}

export function applyWorkTimeEvent(state: WorkTimeState, event: WorkEvent): void {
  if (isImported(event)) return;
  const record = toBreakdownRecord(event, state.cursor, state.lastSavedAt);
  if (record !== null) applyWorkTimeRecord(state, record);
  state.lastSavedAt = event.createdAt;
}

export function workTimeStateFromEvents(events: readonly WorkEvent[]): WorkTimeState {
  const state = createWorkTimeState();
  for (const event of activeWorkEvents(events)) applyWorkTimeEvent(state, event);
  return state;
}

export function workTimeFromEvents(events: readonly WorkEvent[]): WorkTime {
  return workTimeOf(workTimeStateFromEvents(events));
}

export function workTimeTotal(workTime: WorkTime, now: number, runnerConnected = true): number {
  if (!runnerConnected || workTime.growingSince === null) return workTime.workTimeMs;
  return workTime.workTimeMs + Math.max(0, now - workTime.growingSince);
}

export function formatWorkTime(workTime: WorkTime, now: number, runnerConnected = true): string {
  return formatWorkDuration(workTimeTotal(workTime, now, runnerConnected));
}
