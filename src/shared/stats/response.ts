import type {
  Percentiles,
  StatsCall,
  StatsGroup,
  StatsItem,
  StatsResponse,
  StatsRow,
} from "../api/stats";
import { categoryName, pendingCategory, taskCategoryKeys, type TaskCategory } from "./categories";
import type { StatsSavedCall, StatsSubagentRoundRow, StatsTaskRow } from "./aggregate";
import { partKeys, type Parts } from "./time-breakdown";

export type StatsSavedTask = StatsTaskRow & { conversationTitle: string };
export type StatsSavedRound = StatsSubagentRoundRow & { conversationTitle: string };
export type StatsResponseInput = {
  group: StatsGroup;
  from: number;
  to: number;
  aggregatedAt: number | null;
  tasks: readonly StatsSavedTask[];
  rounds: readonly StatsSavedRound[];
};

type Entry = {
  key: string;
  name: string;
  conversationId: string;
  conversationTitle: string;
  seq: number | null;
  title: string;
  endedAt: number;
  durationMs: number;
  tokens: number;
  parts: Partial<Parts>;
  calls: StatsSavedCall[];
};

const callLimit = 10;
const noTypeName = "種類なし";

export function percentiles(values: readonly number[]): Percentiles {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p: number) => {
    const h = (sorted.length - 1) * p;
    const low = sorted[Math.floor(h)]!;
    const high = sorted[Math.ceil(h)]!;
    return Math.round(low + (h - Math.floor(h)) * (high - low));
  };
  return { p25: at(0.25), p50: at(0.5), p75: at(0.75), p90: at(0.9) };
}

const byDuration = (
  a: { durationMs: number; endedAt: number },
  b: { durationMs: number; endedAt: number },
) => b.durationMs - a.durationMs || b.endedAt - a.endedAt;

function buildRow(group: StatsGroup, name: string, entries: Entry[], before: Entry[]): StatsRow {
  const keys = group === "category" ? partKeys : (["think", "tool"] as const);
  const parts = Object.fromEntries(keys.map((key) => [key, 0])) as StatsRow["parts"];
  for (const entry of entries)
    for (const key of keys) (parts as Record<string, number>)[key]! += entry.parts[key] ?? 0;
  const seen = new Set<string>();
  const calls: StatsCall[] = entries
    .flatMap((entry) =>
      entry.calls.map((call) => ({
        ...call,
        conversationId: entry.conversationId,
        conversationTitle: entry.conversationTitle,
      })),
    )
    .filter((call) => {
      const id = `${call.conversationId}:${call.seq}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .toSorted(byDuration)
    .slice(0, callLimit)
    .map(({ conversationId, conversationTitle, seq, tool, text, count, durationMs }) => ({
      conversationId,
      conversationTitle,
      seq,
      tool,
      text,
      count,
      durationMs,
    }));
  const items: StatsItem[] = entries
    .toSorted(byDuration)
    .slice(0, callLimit)
    .map((entry) => ({
      conversationId: entry.conversationId,
      conversationTitle: entry.conversationTitle,
      seq: entry.seq,
      title: entry.title,
      durationMs: entry.durationMs,
      tokens: entry.tokens,
      endedAt: entry.endedAt,
      parts: Object.fromEntries(
        keys.map((key) => [key, entry.parts[key] ?? 0]),
      ) as StatsItem["parts"],
    }));
  const durations = entries.map((entry) => entry.durationMs);
  return {
    key: entries[0]!.key,
    name,
    count: entries.length,
    durationMs: durations.reduce((sum, value) => sum + value, 0),
    tokens: entries.reduce((sum, entry) => sum + entry.tokens, 0),
    percentiles: percentiles(durations),
    previous: before.length
      ? {
          count: before.length,
          percentiles:
            before.length >= 3 ? percentiles(before.map((entry) => entry.durationMs)) : null,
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

function categoryEntries(input: StatsResponseInput) {
  const { from, to } = input;
  const length = to - from;
  let unknown = 0;
  const current: Entry[] = [];
  const previous: Entry[] = [];
  for (const task of input.tasks) {
    if (task.category === "excluded") continue;
    const inCurrent = task.endedAt >= from && task.endedAt <= to;
    const inPrevious = task.endedAt >= from - length && task.endedAt < from;
    if (!inCurrent && !inPrevious) continue;
    if (task.startedAt === null || task.durationMs === null) {
      if (inCurrent) unknown++;
      continue;
    }
    const entry: Entry = {
      key: task.category,
      name: categoryName(task.category),
      conversationId: task.conversationId,
      conversationTitle: task.conversationTitle,
      seq: task.seq,
      title: task.title,
      endedAt: task.endedAt,
      durationMs: task.durationMs,
      tokens: task.tokens,
      parts: task.parts,
      calls: task.calls,
    };
    if (inCurrent) current.push(entry);
    else previous.push(entry);
  }
  return { current, previous, unknown };
}

function agentEntries(input: StatsResponseInput) {
  const { from, to } = input;
  const length = to - from;
  let noRecord = 0;
  const current: Entry[] = [];
  const previous: Entry[] = [];
  for (const round of input.rounds) {
    const inCurrent = round.endedAt >= from && round.endedAt <= to;
    const inPrevious = round.endedAt >= from - length && round.endedAt < from;
    if (!inCurrent && !inPrevious) continue;
    if (round.noRecord) {
      if (inCurrent) noRecord++;
      continue;
    }
    const entry: Entry = {
      key: round.subagentType,
      name: round.subagentType || noTypeName,
      conversationId: round.conversationId,
      conversationTitle: round.conversationTitle,
      seq: round.startSeq,
      title: round.description,
      endedAt: round.endedAt,
      durationMs: round.durationMs ?? 0,
      tokens: round.tokens ?? 0,
      parts: round.parts ?? { think: 0, tool: 0 },
      calls: round.calls ?? [],
    };
    if (inCurrent) current.push(entry);
    else previous.push(entry);
  }
  return { current, previous, noRecord };
}

const keyed = (list: Entry[]) => {
  const map = new Map<string, Entry[]>();
  for (const entry of list) map.set(entry.key, [...(map.get(entry.key) ?? []), entry]);
  return map;
};

export function buildStatsResponse(input: StatsResponseInput): StatsResponse {
  const { group } = input;
  const found = group === "category" ? categoryEntries(input) : agentEntries(input);
  const before = keyed(found.previous);
  const rows = [...keyed(found.current)]
    .map(([key, entries]) => buildRow(group, entries[0]!.name, entries, before.get(key) ?? []))
    .toSorted(order(group));
  const sum = (list: Entry[]) => list.reduce((total, entry) => total + entry.durationMs, 0);
  return {
    group,
    from: input.from,
    to: input.to,
    aggregatedAt: input.aggregatedAt,
    total: {
      count: found.current.length,
      durationMs: sum(found.current),
      previousDurationMs: found.previous.length ? sum(found.previous) : null,
      tokens: rows.reduce((total, row) => total + row.tokens, 0),
    },
    unknownCount: "unknown" in found ? found.unknown : 0,
    noRecordCount: "noRecord" in found ? found.noRecord : 0,
    rows,
  };
}
