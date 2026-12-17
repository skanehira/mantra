import type Database from "better-sqlite3";
import {
  timelineCommentSchema,
  timelineReportSchema,
  type TimelineComment,
  type TimelineEntry,
  type TimelineReport,
} from "./schema";
import { objectOf } from "../activity/stage";
import { parseTimelineOps, timelineJournal, type TimelineEvent } from "./timeline-replay";
import type { TimelineSummary } from "./timeline-summary";
import { timelineRecapSchema, type TimelineRecap } from "./timeline-recap";

type PlanRow = { id: string; timeline_seed: string | null; journal: string | null };
type EventRow = Omit<TimelineEvent, "payload"> & { payload: string };
type EntryRow = {
  id: string;
  phase: number;
  seq: number;
  at: number;
  toolUseId: string;
  agentId: string | null;
  ops: string;
};
type SummaryRow = TimelineSummary & { id: string };
type ReportRow = TimelineReport & { throughSeq: number };

const parseJson = (value: string | null) => (value === null ? null : JSON.parse(value));
const timelineWriteNames =
  "('mcp__sukuna__timeline_tasks', 'mcp__timeline__timeline_tasks', 'timeline_tasks')";

export function readTimelinePlans(database: Database.Database, ids: readonly string[]) {
  const plans = new Map<string, TimelineEntry[]>();
  if (!ids.length) return plans;
  const rows = database
    .prepare(
      `SELECT conversation_id AS id, phase, seq, at, tool_use_id AS toolUseId, agent_id AS agentId, ops
       FROM timeline_entries
       WHERE conversation_id IN (SELECT value FROM json_each(?))
       ORDER BY conversation_id, phase, seq`,
    )
    .all(JSON.stringify(ids)) as EntryRow[];
  for (const { id, phase, seq, at, toolUseId, agentId, ops } of rows) {
    const parsed = parseTimelineOps(JSON.parse(ops));
    if (!parsed.length) continue;
    const journal = plans.get(id) ?? [];
    journal.push({
      at,
      toolUseId,
      ops: parsed,
      phase,
      seq,
      ...(agentId === null ? {} : { agentId }),
    });
    plans.set(id, journal);
  }
  return plans;
}

export function readTimelineSummaries(database: Database.Database, ids: readonly string[]) {
  if (!ids.length) return new Map<string, TimelineSummary>();
  const rows = database
    .prepare(
      `SELECT conversation_id AS id, completed, task, started_at AS startedAt
       FROM timeline_summaries WHERE conversation_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids)) as SummaryRow[];
  return new Map(rows.map(({ id, ...summary }) => [id, summary]));
}

export function readRecordedTimelinePlans(database: Database.Database) {
  const plans = database
    .prepare(
      `SELECT c.id, c.timeline_seed, i.journal FROM conversations c
       LEFT JOIN timeline_imports i ON i.conversation_id=c.id`,
    )
    .all() as PlanRow[];
  const calls = database.prepare(
    `SELECT seq, type, payload, created_at AS createdAt FROM conversation_events
     WHERE conversation_id=? AND type='tool_use'
       AND json_extract(payload, '$.name') IN ${timelineWriteNames}
     ORDER BY seq`,
  );
  const results = database.prepare(
    `SELECT seq, type, payload, created_at AS createdAt FROM conversation_events
     WHERE conversation_id=? AND (
       type='subagent_started' OR
       (type='tool_result' AND json_extract(payload, '$.tool_use_id') IN (SELECT value FROM json_each(?)))
     )
     ORDER BY seq`,
  );
  const parse = (row: EventRow): TimelineEvent => ({ ...row, payload: JSON.parse(row.payload) });
  return new Map(
    plans.map(({ id, timeline_seed, journal }) => {
      const found = (calls.all(id) as EventRow[]).map(parse);
      const callIds = found.flatMap(({ payload }) => {
        const callId = objectOf(payload).tool_use_id;
        return typeof callId === "string" ? [callId] : [];
      });
      const events = callIds.length
        ? [...found, ...(results.all(id, JSON.stringify(callIds)) as EventRow[]).map(parse)]
        : found;
      return [id, timelineJournal(events, parseJson(journal), parseJson(timeline_seed))] as const;
    }),
  );
}

export function readTimelineReports(database: Database.Database, id: string) {
  return database
    .prepare(
      `SELECT created_at AS at, text, through_seq AS throughSeq FROM timeline_reports
       WHERE conversation_id=? ORDER BY created_at DESC, through_seq DESC`,
    )
    .all(id) as ReportRow[];
}

function parsedArray<T>(
  value: string | null,
  schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } },
): T[] {
  const entries = parseJson(value);
  return Array.isArray(entries)
    ? entries.flatMap((entry) => {
        const parsed = schema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
}

export function readLatestRecap(
  database: Database.Database,
  id: string,
): { at: number; recap: TimelineRecap } | null {
  const row = database
    .prepare(
      `SELECT created_at AS at, recap FROM timeline_reports
       WHERE conversation_id=? AND recap IS NOT NULL
       ORDER BY created_at DESC, through_seq DESC LIMIT 1`,
    )
    .get(id) as { at: number; recap: string } | undefined;
  const parsed = row ? timelineRecapSchema.safeParse(parseJson(row.recap)) : null;
  return row && parsed?.success ? { at: row.at, recap: parsed.data } : null;
}

export function readTimeline(database: Database.Database, id: string) {
  const journal = readTimelinePlans(database, [id]).get(id) ?? [];
  const imported = database
    .prepare("SELECT reports, comments FROM timeline_imports WHERE conversation_id=?")
    .get(id) as { reports: string; comments: string } | undefined;
  const reports = [
    ...readTimelineReports(database, id).map(({ at, text }) => ({ at, text })),
    ...parsedArray<TimelineReport>(imported?.reports ?? null, timelineReportSchema).reverse(),
  ].sort((a, b) => b.at - a.at);
  const comments = parsedArray<TimelineComment>(imported?.comments ?? null, timelineCommentSchema);
  const latest = readLatestRecap(database, id);
  return { journal, reports, comments, recap: latest ? { at: latest.at, ...latest.recap } : null };
}

export function readLatestTimelineReport(database: Database.Database, id: string) {
  const generated = database
    .prepare(
      `SELECT created_at AS at, text, MAX(through_seq) OVER () AS throughSeq FROM timeline_reports
       WHERE conversation_id=? ORDER BY created_at DESC, through_seq DESC LIMIT 1`,
    )
    .get(id) as ReportRow | undefined;
  const row = database
    .prepare("SELECT reports FROM timeline_imports WHERE conversation_id=?")
    .get(id) as { reports: string } | undefined;
  const imported = parsedArray(row?.reports ?? null, timelineReportSchema)
    .reverse()
    .sort((a, b) => b.at - a.at)[0];
  const latest = imported && imported.at > (generated?.at ?? -Infinity) ? imported : generated;
  return {
    throughSeq: generated?.throughSeq,
    savedAt: generated?.at,
    text: latest?.text,
    recap: readLatestRecap(database, id)?.recap,
  };
}
