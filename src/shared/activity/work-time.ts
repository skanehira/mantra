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

export type BreakdownSource = BreakdownRecord & {
  imported?: boolean;
  retractedSeq?: number | null;
  stoppedReason?: string | null;
};

export function isWorkPart(part: PartKey | null): boolean {
  return part !== null;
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

function eventSource(event: WorkEvent): BreakdownSource {
  const payload = event.payload;
  return {
    seq: event.seq,
    type: event.type,
    at: event.createdAt,
    toolUseId: stringField(payload, "tool_use_id"),
    parentToolUseId: stringField(payload, "parent_tool_use_id"),
    name: event.type === "tool_use" ? stringField(payload, "name") : null,
    requestId: stringField(payload, "request_id"),
    agentToolUseId: stringField(payload, "agent_tool_use_id"),
    backgroundAlive: event.type === "background_tasks" ? backgroundAlive(payload) : null,
    imported:
      (event.type === "user_message" || event.type === "assistant_text") &&
      field(payload, "imported") === true,
    retractedSeq:
      event.type === "retracted" && typeof field(payload, "seq") === "number"
        ? (field(payload, "seq") as number)
        : null,
    stoppedReason: event.type === "stopped" ? stringField(payload, "reason") : null,
  };
}

function normalizeRecord(
  source: BreakdownSource,
  previousAt: number | null,
  lastSavedAt: number | null,
): BreakdownRecord | null {
  if (source.parentToolUseId !== null) return null;
  let at = source.at;
  if (source.type === "stopped" && source.stoppedReason === "restarted" && lastSavedAt !== null)
    at = lastSavedAt;
  if (previousAt !== null && at < previousAt) at = previousAt;
  return {
    seq: source.seq,
    type: source.type,
    at,
    toolUseId: source.toolUseId,
    parentToolUseId: null,
    name: source.type === "tool_use" ? source.name : null,
    requestId: source.requestId,
    agentToolUseId: source.agentToolUseId,
    backgroundAlive: source.type === "background_tasks" ? source.backgroundAlive : null,
  };
}

export function breakdownRecords(records: readonly BreakdownSource[]): BreakdownRecord[] {
  const sorted = [...records].sort((a, b) => a.seq - b.seq);
  const ranges: [number, number][] = [];
  for (const record of sorted) {
    if (record.type === "retracted" && typeof record.retractedSeq === "number")
      ranges.push([record.retractedSeq, record.seq]);
  }
  const excluded = (record: BreakdownSource) =>
    ranges.some(([from, to]) => record.seq >= from && record.seq <= to);
  const result: BreakdownRecord[] = [];
  let previousAt: number | null = null;
  let lastSavedAt: number | null = null;
  for (const source of sorted) {
    if (excluded(source) || source.imported === true) continue;
    const record = normalizeRecord(source, previousAt, lastSavedAt);
    if (record !== null) {
      result.push(record);
      previousAt = record.at;
    }
    lastSavedAt = source.at;
  }
  return result;
}

export function normalizedRecords(events: readonly WorkEvent[]): BreakdownRecord[] {
  return breakdownRecords(events.map(eventSource));
}

export function toBreakdownRecord(
  event: WorkEvent,
  previousAt: number | null = null,
  lastSavedAt: number | null = null,
): BreakdownRecord | null {
  const source = eventSource(event);
  if (source.imported === true) return null;
  return normalizeRecord(source, previousAt, lastSavedAt);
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
  if (eventSource(event).imported === true) return;
  const record = toBreakdownRecord(event, state.cursor, state.lastSavedAt);
  if (record !== null) applyWorkTimeRecord(state, record);
  state.lastSavedAt = event.createdAt;
}

export function workTimeStateFromEvents(events: readonly WorkEvent[]): WorkTimeState {
  return workTimeStateFromRecords(normalizedRecords(events));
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

export function taskWorkTime(
  records: readonly BreakdownRecord[],
  start: number,
  end: number | null,
): WorkTime {
  const state = createWorkTimeState();
  let index = 0;
  for (; index < records.length; index++) {
    const record = records[index]!;
    if (record.at > start) break;
    state.machine.apply(record);
    state.cursor = state.cursor === null ? record.at : Math.max(state.cursor, record.at);
  }
  state.cursor = start;
  state.workTimeMs = 0;
  state.growingSince = isWorkPart(state.machine.part()) ? start : null;
  const limit = end ?? Infinity;
  for (; index < records.length; index++) {
    const record = records[index]!;
    if (record.at > limit) break;
    applyWorkTimeRecord(state, record);
  }
  if (end !== null) {
    if (state.growingSince !== null) {
      state.workTimeMs += Math.max(0, end - state.growingSince);
      state.growingSince = null;
    }
    return { workTimeMs: state.workTimeMs, growingSince: null };
  }
  return { workTimeMs: state.workTimeMs, growingSince: state.growingSince };
}
