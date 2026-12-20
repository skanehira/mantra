import type { StatsCall, StatsGroup, StatsItem, StatsResponse, StatsRow } from "../api/stats";
import type { TimelineEntry } from "../progress/schema";
import { replayTaskSpans, type PlanCall, type TaskSpan } from "../progress/timeline-replay";
import type { LegacyAgent } from "../agent";
import { categoryName, pendingCategory, taskCategoryKeys, type TaskCategory } from "./categories";
import {
  partKeys,
  subagentBreakdown,
  taskBreakdown,
  type BreakdownRecord,
  type Parts,
  type WorkParts,
} from "./time-breakdown";
import { assignTokens, tokenTotal, type TokenRecord, type TokenUsage } from "./token-assignment";

export type StatsRecord = BreakdownRecord & {
  input?: unknown;
  taskId?: string | null;
  description?: string | null;
  subagentType?: string | null;
  background?: boolean | null;
  usage?: TokenUsage | null;
};
export type ClassifiedTask = { title: string; category: TaskCategory | null };
export type StatsConversationInput = {
  id: string;
  title: string;
  agent: LegacyAgent;
  journal: readonly TimelineEntry[];
  planCalls: ReadonlyMap<string, number>;
  classified: ReadonlyMap<string, ClassifiedTask>;
  subagentUsage: ReadonlyMap<number, readonly TokenUsage[] | null>;
  records: readonly StatsRecord[];
};

type CallGroup = {
  conversation: StatsConversationInput;
  seq: number;
  at: number;
  end: number;
  tool: string;
  text: string;
  count: number;
};
type Counted = {
  key: string;
  name: string;
  conversation: StatsConversationInput;
  title: string;
  seq: number | null;
  end: number;
  duration: number;
  tokens: number;
  parts: Partial<Parts> & WorkParts;
  calls: CallGroup[];
};

const callLimit = 10;
const textLimit = 200;
const noTypeName = "種類なし";

export function percentiles(values: readonly number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p: number) => {
    const h = (sorted.length - 1) * p;
    const low = sorted[Math.floor(h)]!;
    const high = sorted[Math.ceil(h)]!;
    return Math.round(low + (h - Math.floor(h)) * (high - low));
  };
  return { p25: at(0.25), p50: at(0.5), p75: at(0.75), p90: at(0.9) };
}

const firstLine = (text: string) => Array.from(text.split("\n")[0]!).slice(0, textLimit).join("");
const field = (input: Record<string, unknown>, key: string) =>
  typeof input[key] === "string" ? input[key] : undefined;

export function callText(input: unknown): string {
  const values =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const command = field(values, "command") ?? field(values, "file_path") ?? field(values, "path");
  if (command !== undefined) return firstLine(command);
  const type = field(values, "subagent_type");
  const description = field(values, "description");
  if (type !== undefined && description !== undefined) return firstLine(`${type}: ${description}`);
  const questions = values.questions;
  if (Array.isArray(questions)) {
    const question = (questions[0] as { question?: unknown } | undefined)?.question;
    if (typeof question === "string") return firstLine(question);
  }
  return firstLine(JSON.stringify(input) ?? "");
}

function callGroups(
  conversation: StatsConversationInput,
  records: readonly StatsRecord[],
  fallbackEnd: (seq: number) => number | null,
): CallGroup[] {
  const results = new Map<string, number>();
  for (const record of records)
    if (
      record.type === "tool_result" &&
      record.toolUseId !== null &&
      !results.has(record.toolUseId)
    )
      results.set(record.toolUseId, record.at);
  const groups: CallGroup[] = [];
  let current: { first: StatsRecord; ids: string[] } | null = null;
  const close = () => {
    if (!current) return;
    const { first, ids } = current;
    current = null;
    const ends = ids.map((id) => results.get(id) ?? fallbackEnd(first.seq));
    if (ends.some((end) => end === null)) return;
    const end = Math.max(...(ends as number[]));
    const text = callText(first.input);
    groups.push({
      conversation,
      seq: first.seq,
      at: first.at,
      end,
      tool: first.name ?? "",
      text: ids.length > 1 ? `${text} ほか ${ids.length - 1} 件` : text,
      count: ids.length,
    });
  };
  for (const record of records) {
    if (record.type !== "tool_use" || record.toolUseId === null) {
      close();
      continue;
    }
    if (current) current.ids.push(record.toolUseId);
    else current = { first: record, ids: [record.toolUseId] };
  }
  close();
  return groups;
}

function chooseCategory(span: TaskSpan, classified: ReadonlyMap<string, ClassifiedTask>) {
  if (span.category !== null) return span.category;
  const row = classified.get(span.id);
  return row && row.title === span.title && row.category !== null ? row.category : pendingCategory;
}

type Window = (at: number) => boolean;
type SubagentRound = { started: StatsRecord; ended: StatsRecord | undefined; end: number };

function subagentRounds(records: readonly StatsRecord[]): SubagentRound[] {
  const rounds: SubagentRound[] = [];
  for (const started of records) {
    if (started.type !== "subagent_started") continue;
    const limit =
      records.find(
        (record) =>
          record.type === "subagent_started" &&
          record.seq > started.seq &&
          record.taskId === started.taskId,
      )?.seq ?? Infinity;
    const later = records.filter((record) => record.seq > started.seq && record.seq < limit);
    const ended = later.find(
      (record) => record.type === "subagent_ended" && record.taskId === started.taskId,
    );
    const launcher = started.toolUseId ?? started.agentToolUseId;
    const result =
      ended ??
      (started.background === false && launcher !== null
        ? later.find((record) => record.type === "tool_result" && record.toolUseId === launcher)
        : undefined);
    if (!result) continue;
    rounds.push({ started, ended, end: result.at });
  }
  return rounds;
}

function roundTokens(conversation: StatsConversationInput, round: SubagentRound): number {
  if (conversation.agent === "dsh") return 0;
  const usage = conversation.subagentUsage.get(round.started.seq);
  if (usage !== undefined)
    return usage === null ? 0 : usage.reduce((sum, entry) => sum + tokenTotal(entry), 0);
  return round.ended?.usage ? tokenTotal(round.ended.usage) : 0;
}

function tokenRecords(conversation: StatsConversationInput): TokenRecord[] {
  if (conversation.agent === "dsh") return [];
  const records: TokenRecord[] = [];
  for (const record of conversation.records)
    if (record.type === "turn_end" && record.usage)
      records.push({ at: record.at, tokens: tokenTotal(record.usage) });
  for (const round of subagentRounds(conversation.records))
    records.push({ at: round.started.at, tokens: roundTokens(conversation, round) });
  return records;
}

function categoryTasks(
  conversation: StatsConversationInput,
  windows: { current: Window; previous: Window },
  to: number,
) {
  const inherited = (call: PlanCall) =>
    call.phase === 0 && !conversation.planCalls.has(call.toolUseId);
  const own = conversation.records.filter((record) => record.parentToolUseId === null);
  const turnEnd = (seq: number) =>
    own.find(
      (record) => record.seq > seq && (record.type === "turn_end" || record.type === "stopped"),
    )?.at ?? null;
  const spans = replayTaskSpans(conversation.journal);
  const tokensByTask = assignTokens(
    tokenRecords(conversation),
    spans.flatMap((span) =>
      span.leaf && span.started
        ? [
            {
              id: span.id,
              startedAt: span.started.at,
              endedAt: span.completed?.at ?? to,
              inProgressOrder: span.startedOrder ?? 0,
            },
          ]
        : [],
    ),
  );
  let groups: CallGroup[] | undefined;
  const current: Counted[] = [];
  const previous: Counted[] = [];
  let unknown = 0;
  for (const span of spans) {
    if (!span.leaf || span.status !== "completed" || !span.completed) continue;
    const key = chooseCategory(span, conversation.classified);
    if (key === "excluded") continue;
    if (inherited(span.completed) || (span.started && inherited(span.started))) continue;
    const end = span.completed.at;
    const list = windows.current(end) ? current : windows.previous(end) ? previous : null;
    if (!end || !list) continue;
    if (!span.started?.at) {
      if (list === current) unknown++;
      continue;
    }
    const start = span.started.at;
    groups ??= callGroups(conversation, own, turnEnd);
    list.push({
      key,
      name: categoryName(key),
      conversation,
      title: span.title,
      seq: conversation.planCalls.get(span.started.toolUseId) ?? null,
      end,
      duration: Math.max(0, end - start),
      tokens: tokensByTask.get(span.id) ?? 0,
      parts: taskBreakdown(conversation.records, start, end),
      calls: groups.filter((group) => group.at >= start && group.at <= end),
    });
  }
  return { current, previous, unknown };
}

function agentRuns(
  conversation: StatsConversationInput,
  windows: { current: Window; previous: Window },
) {
  const { records } = conversation;
  const spans = replayTaskSpans(conversation.journal).filter((span) => span.leaf);
  const excludedOnly = (at: number) => {
    const running = spans.filter(
      (span) =>
        span.started !== null &&
        span.started.at <= at &&
        (span.completed === null || span.completed.at > at),
    );
    return (
      running.length > 0 &&
      running.every((span) => chooseCategory(span, conversation.classified) === "excluded")
    );
  };
  const current: Counted[] = [];
  const previous: Counted[] = [];
  let noRecord = 0;
  for (const round of subagentRounds(records)) {
    const { started, end } = round;
    const list = windows.current(end) ? current : windows.previous(end) ? previous : null;
    if (!list || excludedOnly(started.at)) continue;
    if (conversation.agent === "codex" || started.agentToolUseId === null) {
      if (list === current) noRecord++;
      continue;
    }
    const inner = records.filter(
      (record) =>
        record.parentToolUseId === started.agentToolUseId &&
        record.at >= started.at &&
        record.at <= end,
    );
    const key = started.subagentType ?? "";
    list.push({
      key,
      name: key || noTypeName,
      conversation,
      title: started.description ?? "",
      seq: started.seq,
      end,
      duration: Math.max(0, end - started.at),
      tokens: roundTokens(conversation, round),
      parts: subagentBreakdown(inner, started.at, end),
      calls: callGroups(conversation, inner, () => end),
    });
  }
  return { current, previous, noRecord };
}

const byDuration = <T extends { duration: number; end: number }>(a: T, b: T) =>
  b.duration - a.duration || b.end - a.end;

function buildRow(group: StatsGroup, entries: Counted[], before: Counted[]): StatsRow {
  const keys = group === "category" ? partKeys : (["think", "tool"] as const);
  const parts = Object.fromEntries(keys.map((key) => [key, 0])) as StatsRow["parts"];
  for (const entry of entries)
    for (const key of keys) (parts as Record<string, number>)[key]! += entry.parts[key] ?? 0;
  const seen = new Set<string>();
  const calls: StatsCall[] = entries
    .flatMap((entry) => entry.calls)
    .filter((call) => {
      const id = `${call.conversation.id}:${call.seq}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .map((call) => ({ ...call, duration: call.end - call.at }))
    .toSorted(byDuration)
    .slice(0, callLimit)
    .map((call) => ({
      conversationId: call.conversation.id,
      conversationTitle: call.conversation.title,
      seq: call.seq,
      tool: call.tool,
      text: call.text,
      count: call.count,
      durationMs: call.duration,
    }));
  const items: StatsItem[] = entries
    .toSorted(byDuration)
    .slice(0, callLimit)
    .map((entry) => ({
      conversationId: entry.conversation.id,
      conversationTitle: entry.conversation.title,
      seq: entry.seq,
      title: entry.title,
      durationMs: entry.duration,
      tokens: entry.tokens,
      endedAt: entry.end,
      parts: Object.fromEntries(
        keys.map((key) => [key, entry.parts[key] ?? 0]),
      ) as StatsItem["parts"],
    }));
  const durations = entries.map((entry) => entry.duration);
  return {
    key: entries[0]!.key,
    name: entries[0]!.name,
    count: entries.length,
    durationMs: durations.reduce((sum, value) => sum + value, 0),
    tokens: entries.reduce((sum, entry) => sum + entry.tokens, 0),
    percentiles: percentiles(durations),
    previous: before.length
      ? {
          count: before.length,
          percentiles:
            before.length >= 3 ? percentiles(before.map((entry) => entry.duration)) : null,
        }
      : null,
    maxMs: Math.max(...durations),
    parts,
    calls,
    items,
  };
}

function order(group: StatsGroup) {
  const rank = (key: string) =>
    key === pendingCategory ? Infinity : taskCategoryKeys.indexOf(key as TaskCategory);
  return (a: StatsRow, b: StatsRow) => {
    if (group === "category" && (a.key === pendingCategory) !== (b.key === pendingCategory))
      return a.key === pendingCategory ? 1 : -1;
    return (
      b.durationMs - a.durationMs ||
      (group === "category" ? rank(a.key) - rank(b.key) : a.key.localeCompare(b.key))
    );
  };
}

export function aggregateStats(input: {
  group: StatsGroup;
  from: number;
  to: number;
  conversations: readonly StatsConversationInput[];
}): StatsResponse {
  const { group, from, to } = input;
  const length = to - from;
  const windows = {
    current: (at: number) => at >= from && at <= to,
    previous: (at: number) => at >= from - length && at < from,
  };
  const current: Counted[] = [];
  const previous: Counted[] = [];
  let unknownCount = 0;
  let noRecordCount = 0;
  for (const conversation of input.conversations) {
    if (group === "category") {
      const found = categoryTasks(conversation, windows, to);
      current.push(...found.current);
      previous.push(...found.previous);
      unknownCount += found.unknown;
    } else {
      const found = agentRuns(conversation, windows);
      current.push(...found.current);
      previous.push(...found.previous);
      noRecordCount += found.noRecord;
    }
  }
  const keyed = (list: Counted[]) => {
    const map = new Map<string, Counted[]>();
    for (const entry of list) map.set(entry.key, [...(map.get(entry.key) ?? []), entry]);
    return map;
  };
  const before = keyed(previous);
  const rows = [...keyed(current)]
    .map(([key, entries]) => buildRow(group, entries, before.get(key) ?? []))
    .toSorted(order(group));
  const sum = (list: Counted[]) => list.reduce((total, entry) => total + entry.duration, 0);
  return {
    group,
    from,
    to,
    total: {
      count: current.length,
      durationMs: sum(current),
      previousDurationMs: previous.length ? sum(previous) : null,
      tokens: rows.reduce((total, row) => total + row.tokens, 0),
    },
    unknownCount,
    noRecordCount,
    rows,
  };
}
