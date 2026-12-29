import type { TimelineEntry } from "../progress/schema";
import { replayTaskSpans, type PlanCall, type TaskSpan } from "../progress/timeline-replay";
import type { LegacyAgent } from "../agent";
import { pendingCategory, type TaskCategory } from "./categories";
import { breakdownRecords } from "../activity/work-time";
import {
  emptyParts,
  subagentBreakdown,
  taskBreakdown,
  type BreakdownRecord,
  type Parts,
  type WorkParts,
} from "./time-breakdown";
import { assignTokens, tokenTotal, type TokenRecord, type TokenUsage } from "./token-assignment";

export type StatsRecord = BreakdownRecord & {
  imported?: boolean;
  retractedSeq?: number | null;
  stoppedReason?: string | null;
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
  agent: LegacyAgent;
  journal: readonly TimelineEntry[];
  planCalls: ReadonlyMap<string, number>;
  classified: ReadonlyMap<string, ClassifiedTask>;
  subagentUsage: ReadonlyMap<number, readonly TokenUsage[] | null>;
  records: readonly StatsRecord[];
};

export type StatsSavedCall = {
  seq: number;
  tool: string;
  text: string;
  count: number;
  durationMs: number;
  endedAt: number;
};
export type StatsTaskRow = {
  conversationId: string;
  taskId: string;
  category: string;
  title: string;
  seq: number | null;
  startedAt: number | null;
  endedAt: number;
  durationMs: number | null;
  tokens: number;
  parts: Parts;
  calls: StatsSavedCall[];
};
export type StatsSubagentRoundRow = {
  conversationId: string;
  startSeq: number;
  subagentType: string;
  description: string;
  startedAt: number;
  endedAt: number;
  durationMs: number | null;
  tokens: number | null;
  parts: WorkParts | null;
  calls: StatsSavedCall[] | null;
  noRecord: boolean;
};
export type AggregatedConversation = {
  tasks: StatsTaskRow[];
  rounds: StatsSubagentRoundRow[];
};

type CallGroup = {
  seq: number;
  at: number;
  end: number;
  tool: string;
  text: string;
  count: number;
};

const callLimit = 10;
const textLimit = 200;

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

const bySavedCall = (a: StatsSavedCall, b: StatsSavedCall) =>
  b.durationMs - a.durationMs || b.endedAt - a.endedAt;

function savedCalls(groups: CallGroup[]): StatsSavedCall[] {
  return groups
    .map((group) => ({
      seq: group.seq,
      tool: group.tool,
      text: group.text,
      count: group.count,
      durationMs: group.end - group.at,
      endedAt: group.end,
    }))
    .toSorted(bySavedCall)
    .slice(0, callLimit);
}

function chooseCategory(span: TaskSpan, classified: ReadonlyMap<string, ClassifiedTask>) {
  if (span.category !== null) return span.category;
  const row = classified.get(span.id);
  return row && row.title === span.title && row.category !== null ? row.category : pendingCategory;
}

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

function taskRows(conversation: StatsConversationInput, aggregatedAt: number): StatsTaskRow[] {
  const inherited = (call: PlanCall) =>
    call.phase === 0 && !conversation.planCalls.has(call.toolUseId);
  const own = conversation.records.filter((record) => record.parentToolUseId === null);
  const records = breakdownRecords(conversation.records);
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
              endedAt: span.completed?.at ?? aggregatedAt,
              inProgressOrder: span.startedOrder ?? 0,
            },
          ]
        : [],
    ),
  );
  let groups: CallGroup[] | undefined;
  const rows: StatsTaskRow[] = [];
  for (const span of spans) {
    if (!span.leaf || span.status !== "completed" || !span.completed) continue;
    const category = chooseCategory(span, conversation.classified);
    if (category === "excluded") continue;
    if (inherited(span.completed) || (span.started && inherited(span.started))) continue;
    const end = span.completed.at;
    if (!span.started) {
      rows.push({
        conversationId: conversation.id,
        taskId: span.id,
        category,
        title: span.title,
        seq: null,
        startedAt: null,
        endedAt: end,
        durationMs: null,
        tokens: 0,
        parts: emptyParts(),
        calls: [],
      });
      continue;
    }
    const start = span.started.at;
    groups ??= callGroups(own, turnEnd);
    const parts = taskBreakdown(records, start, end);
    rows.push({
      conversationId: conversation.id,
      taskId: span.id,
      category,
      title: span.title,
      seq: conversation.planCalls.get(span.started.toolUseId) ?? null,
      startedAt: start,
      endedAt: end,
      durationMs: parts.think + parts.tool + parts.agent + parts.background,
      tokens: tokensByTask.get(span.id) ?? 0,
      parts,
      calls: savedCalls(groups.filter((group) => group.at >= start && group.at <= end)),
    });
  }
  return rows;
}

function roundRows(conversation: StatsConversationInput): StatsSubagentRoundRow[] {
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
  const rows: StatsSubagentRoundRow[] = [];
  for (const round of subagentRounds(records)) {
    const { started, end } = round;
    if (excludedOnly(started.at)) continue;
    const subagentType = started.subagentType ?? "";
    const description = started.description ?? "";
    if (conversation.agent === "codex" || started.agentToolUseId === null) {
      rows.push({
        conversationId: conversation.id,
        startSeq: started.seq,
        subagentType,
        description,
        startedAt: started.at,
        endedAt: end,
        durationMs: null,
        tokens: null,
        parts: null,
        calls: null,
        noRecord: true,
      });
      continue;
    }
    const inner = records.filter(
      (record) =>
        record.parentToolUseId === started.agentToolUseId &&
        record.at >= started.at &&
        record.at <= end,
    );
    rows.push({
      conversationId: conversation.id,
      startSeq: started.seq,
      subagentType,
      description,
      startedAt: started.at,
      endedAt: end,
      durationMs: Math.max(0, end - started.at),
      tokens: roundTokens(conversation, round),
      parts: subagentBreakdown(inner, started.at, end),
      calls: savedCalls(callGroups(inner, () => end)),
      noRecord: false,
    });
  }
  return rows;
}

export function aggregateConversation(
  conversation: StatsConversationInput,
  aggregatedAt: number,
): AggregatedConversation {
  return {
    tasks: taskRows(conversation, aggregatedAt),
    rounds: roundRows(conversation),
  };
}
