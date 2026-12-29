import type Database from "better-sqlite3";
import type { LegacyAgent } from "../../../../shared/agent";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { readTimelinePlans } from "../../../../shared/progress/sqlite-timeline";
import { replayTaskSpans } from "../../../../shared/progress/timeline-replay";
import type {
  AggregatedConversation,
  ClassifiedTask,
  StatsConversationInput,
  StatsRecord,
} from "../../../../shared/stats/aggregate";
import { isTaskCategory } from "../../../../shared/stats/categories";
import type { TokenUsage } from "../../../../shared/stats/token-assignment";
import type { StatsAggregateRepository, StatsFingerprint } from "../usecase/aggregate-stats";

const planNames =
  "('mcp__mantra__timeline_tasks', 'mcp__timeline__timeline_tasks', 'timeline_tasks')";

type FingerprintRow = {
  id: string;
  lastSeq: number;
  agent: LegacyAgent;
  timelineEntries: number;
  classifiedAt: number | null;
  usageRows: number;
  usageFinalized: number;
};
type RecordRow = Omit<
  StatsRecord,
  | "input"
  | "background"
  | "backgroundAlive"
  | "usage"
  | "imported"
  | "retractedSeq"
  | "stoppedReason"
> & {
  input: string | null;
  background: number | null;
  backgroundAlive: number | null;
  imported: number | null;
  retractedSeq: number | null;
  stoppedReason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationTokens: number | null;
  cacheReadTokens: number | null;
};
type SubagentUsageRow = { startSeq: number; usageByModel: string | null };
type RawUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
};

function parseInput(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function parseUsageByModel(value: string | null): TokenUsage[] | null {
  if (value === null) return null;
  const parsed = JSON.parse(value) as RawUsage[] | null;
  return (
    parsed?.map((entry) => ({
      input: entry.input_tokens,
      output: entry.output_tokens,
      cacheCreation: entry.cache_creation_input_tokens,
      cacheRead: entry.cache_read_input_tokens,
    })) ?? null
  );
}

function fingerprintOf(row: FingerprintRow): StatsFingerprint {
  return {
    lastSeq: row.lastSeq,
    agent: row.agent,
    timelineEntries: row.timelineEntries,
    classifiedAt: row.classifiedAt,
    usageRows: row.usageRows,
    usageFinalized: row.usageFinalized,
  };
}

function readPlanCalls(sqlite: Database.Database, id: string) {
  const rows = sqlite
    .prepare(
      `SELECT seq, json_extract(payload, '$.tool_use_id') AS toolUseId
       FROM conversation_events
       WHERE conversation_id=? AND type='tool_use'
         AND json_valid(payload) AND json_extract(payload, '$.name') IN ${planNames}`,
    )
    .all(id) as { seq: number; toolUseId: string | null }[];
  const calls = new Map<string, number>();
  for (const { seq, toolUseId } of rows) {
    if (toolUseId === null) continue;
    if (!calls.has(toolUseId)) calls.set(toolUseId, seq);
  }
  return calls;
}

function readClassified(sqlite: Database.Database, id: string) {
  const rows = sqlite
    .prepare(
      `SELECT task_id AS taskId, title, category FROM task_categories
       WHERE conversation_id=?`,
    )
    .all(id) as { taskId: string; title: string; category: string | null }[];
  const tasks = new Map<string, ClassifiedTask>();
  for (const { taskId, title, category } of rows)
    tasks.set(taskId, { title, category: isTaskCategory(category) ? category : null });
  return tasks;
}

function readSubagentUsage(sqlite: Database.Database, id: string) {
  const rows = sqlite
    .prepare(
      `SELECT start_seq AS startSeq, usage_by_model AS usageByModel
       FROM subagent_usage WHERE conversation_id=?`,
    )
    .all(id) as SubagentUsageRow[];
  const usage = new Map<number, readonly TokenUsage[] | null>();
  for (const { startSeq, usageByModel } of rows)
    usage.set(startSeq, parseUsageByModel(usageByModel));
  return usage;
}

function readRecords(sqlite: Database.Database, id: string, since: number): StatsRecord[] {
  const anchor = sqlite
    .prepare(
      `SELECT MAX(seq) AS seq FROM conversation_events e
       WHERE e.conversation_id=? AND e.type IN ('user_message', 'turn_end', 'stopped', 'resumed')
         AND e.created_at <= ?
         AND NOT EXISTS (
           SELECT 1 FROM conversation_events r
           WHERE r.conversation_id = e.conversation_id AND r.type = 'retracted'
             AND json_extract(r.payload, '$.seq') = e.seq
         )`,
    )
    .get(id, since) as { seq: number | null };
  const from = anchor.seq ?? 0;
  const background = sqlite
    .prepare(
      `SELECT seq FROM conversation_events
       WHERE conversation_id=? AND type='background_tasks' AND seq < ?
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(id, from) as { seq: number } | undefined;
  const start = background?.seq ?? from;
  const rows = sqlite
    .prepare(
      `SELECT seq, type, created_at AS at,
         json_extract(payload, '$.tool_use_id') AS toolUseId,
         json_extract(payload, '$.parent_tool_use_id') AS parentToolUseId,
         CASE WHEN type='tool_use' THEN json_extract(payload, '$.name') END AS name,
         json_extract(payload, '$.request_id') AS requestId,
         json_extract(payload, '$.agent_tool_use_id') AS agentToolUseId,
         json_extract(payload, '$.task_id') AS taskId,
         CASE WHEN type='subagent_started' THEN json_extract(payload, '$.description') END AS description,
         CASE WHEN type='subagent_started' THEN json_extract(payload, '$.subagent_type') END AS subagentType,
         CASE WHEN type='subagent_started' THEN json_extract(payload, '$.background') END AS background,
         CASE WHEN type='background_tasks' THEN EXISTS (
           SELECT 1 FROM json_each(payload, '$.tasks') t
           WHERE json_extract(t.value, '$.counted')='alive'
             AND json_extract(t.value, '$.parent_task_id') IS NULL
         ) END AS backgroundAlive,
         CASE WHEN type IN ('user_message', 'assistant_text') THEN json_extract(payload, '$.imported') END AS imported,
         CASE WHEN type='retracted' THEN json_extract(payload, '$.seq') END AS retractedSeq,
         CASE WHEN type='stopped' THEN json_extract(payload, '$.reason') END AS stoppedReason,
         CASE WHEN type='tool_use' THEN json_extract(payload, '$.input') END AS input,
         CASE WHEN type='turn_end' THEN json_extract(payload, '$.usage.input_tokens')
              WHEN type='subagent_ended' THEN json_extract(payload, '$.tokens.input_tokens')
         END AS inputTokens,
         CASE WHEN type='turn_end' THEN json_extract(payload, '$.usage.output_tokens')
              WHEN type='subagent_ended' THEN json_extract(payload, '$.tokens.output_tokens')
         END AS outputTokens,
         CASE WHEN type='turn_end' THEN json_extract(payload, '$.usage.cache_creation_input_tokens')
              WHEN type='subagent_ended' THEN json_extract(payload, '$.tokens.cache_creation_input_tokens')
         END AS cacheCreationTokens,
         CASE WHEN type='turn_end' THEN json_extract(payload, '$.usage.cache_read_input_tokens')
              WHEN type='subagent_ended' THEN json_extract(payload, '$.tokens.cache_read_input_tokens')
         END AS cacheReadTokens
       FROM conversation_events
       WHERE conversation_id=@id AND seq >= @start AND json_valid(payload)
       ORDER BY seq`,
    )
    .all({ id, start }) as RecordRow[];
  return rows.map(
    ({
      input,
      background: launchedInBackground,
      backgroundAlive,
      imported,
      retractedSeq,
      stoppedReason,
      inputTokens,
      outputTokens,
      cacheCreationTokens,
      cacheReadTokens,
      ...row
    }) => ({
      ...row,
      input: parseInput(input),
      background: launchedInBackground === null ? null : launchedInBackground === 1,
      backgroundAlive: backgroundAlive === null ? null : backgroundAlive === 1,
      imported: imported === 1,
      retractedSeq,
      stoppedReason,
      usage:
        inputTokens === null ||
        outputTokens === null ||
        cacheCreationTokens === null ||
        cacheReadTokens === null
          ? null
          : {
              input: inputTokens,
              output: outputTokens,
              cacheCreation: cacheCreationTokens,
              cacheRead: cacheReadTokens,
            },
    }),
  );
}

export function createStatsAggregateRepository(
  database: () => OpenedDatabase,
): StatsAggregateRepository {
  return {
    changedConversations() {
      const { sqlite } = database();
      const rows = sqlite
        .prepare(
          `WITH fingerprints AS (
             SELECT c.id, c.last_seq AS lastSeq, c.agent AS agent,
               (SELECT COUNT(*) FROM timeline_entries t WHERE t.conversation_id = c.id) AS timelineEntries,
               (SELECT MAX(classified_at) FROM task_categories tc WHERE tc.conversation_id = c.id) AS classifiedAt,
               (SELECT COUNT(*) FROM subagent_usage su WHERE su.conversation_id = c.id) AS usageRows,
               (SELECT COUNT(*) FROM subagent_usage su WHERE su.conversation_id = c.id AND su.usage_by_model IS NOT NULL) AS usageFinalized
             FROM conversations c
           )
           SELECT f.* FROM fingerprints f
           LEFT JOIN stats_conversations sc ON sc.conversation_id = f.id
           WHERE sc.conversation_id IS NULL
             OR sc.last_seq IS NOT f.lastSeq
             OR sc.agent IS NOT f.agent
             OR sc.timeline_entries IS NOT f.timelineEntries
             OR sc.classified_at IS NOT f.classifiedAt
             OR sc.usage_rows IS NOT f.usageRows
             OR sc.usage_finalized IS NOT f.usageFinalized
           ORDER BY f.id`,
        )
        .all() as FingerprintRow[];
      return rows.map((row) => ({ id: row.id, fingerprint: fingerprintOf(row) }));
    },
    readConversation(id) {
      const { sqlite } = database();
      const conversation = sqlite.prepare("SELECT agent FROM conversations WHERE id=?").get(id) as
        | { agent: LegacyAgent }
        | undefined;
      if (!conversation) throw new Error("集計する会話が見つかりませんでした。");
      const journal = readTimelinePlans(sqlite, [id]).get(id) ?? [];
      const planCalls = readPlanCalls(sqlite, id);
      const classified = readClassified(sqlite, id);
      const subagentUsage = readSubagentUsage(sqlite, id);
      const taskStarts = replayTaskSpans(journal).flatMap((span) =>
        span.leaf && span.started ? [span.started.at] : [],
      );
      const firstRound = sqlite
        .prepare(
          `SELECT MIN(created_at) AS at FROM conversation_events
           WHERE conversation_id=? AND type='subagent_started'`,
        )
        .get(id) as { at: number | null };
      const starts = [...taskStarts, ...(firstRound.at === null ? [] : [firstRound.at])];
      const records = starts.length === 0 ? [] : readRecords(sqlite, id, Math.min(...starts));
      const input: StatsConversationInput = {
        id,
        agent: conversation.agent,
        journal,
        planCalls,
        classified,
        subagentUsage,
        records,
      };
      return input;
    },
    saveConversation(id, fingerprint, rows) {
      const { sqlite } = database();
      const removeTasks = sqlite.prepare("DELETE FROM stats_tasks WHERE conversation_id=?");
      const removeRounds = sqlite.prepare(
        "DELETE FROM stats_subagent_rounds WHERE conversation_id=?",
      );
      const insertTask = sqlite.prepare(
        `INSERT INTO stats_tasks (
           conversation_id, task_id, category, title, seq, started_at, ended_at, duration_ms,
           tokens, think, tool, agent, background, calls
         ) VALUES (
           @conversationId, @taskId, @category, @title, @seq, @startedAt, @endedAt, @durationMs,
           @tokens, @think, @tool, @agent, @background, @calls
         )`,
      );
      const insertRound = sqlite.prepare(
        `INSERT INTO stats_subagent_rounds (
           conversation_id, start_seq, subagent_type, description, started_at, ended_at,
           duration_ms, tokens, think, tool, calls, no_record
         ) VALUES (
           @conversationId, @startSeq, @subagentType, @description, @startedAt, @endedAt,
           @durationMs, @tokens, @think, @tool, @calls, @noRecord
         )`,
      );
      const upsertFingerprint = sqlite.prepare(
        `INSERT INTO stats_conversations (
           conversation_id, last_seq, agent, timeline_entries, classified_at, usage_rows,
           usage_finalized
         ) VALUES (
           @id, @lastSeq, @agent, @timelineEntries, @classifiedAt, @usageRows, @usageFinalized
         )
         ON CONFLICT(conversation_id) DO UPDATE SET
           last_seq = excluded.last_seq,
           agent = excluded.agent,
           timeline_entries = excluded.timeline_entries,
           classified_at = excluded.classified_at,
           usage_rows = excluded.usage_rows,
           usage_finalized = excluded.usage_finalized`,
      );
      const save = (data: AggregatedConversation) => {
        removeTasks.run(id);
        removeRounds.run(id);
        for (const task of data.tasks)
          insertTask.run({
            conversationId: task.conversationId,
            taskId: task.taskId,
            category: task.category,
            title: task.title,
            seq: task.seq,
            startedAt: task.startedAt,
            endedAt: task.endedAt,
            durationMs: task.durationMs,
            tokens: task.tokens,
            ...task.parts,
            calls: JSON.stringify(task.calls),
          });
        for (const round of data.rounds)
          insertRound.run({
            conversationId: round.conversationId,
            startSeq: round.startSeq,
            subagentType: round.subagentType,
            description: round.description,
            startedAt: round.startedAt,
            endedAt: round.endedAt,
            durationMs: round.durationMs,
            tokens: round.tokens,
            think: round.parts?.think ?? null,
            tool: round.parts?.tool ?? null,
            calls: round.calls === null ? null : JSON.stringify(round.calls),
            noRecord: round.noRecord ? 1 : 0,
          });
        upsertFingerprint.run({ id, ...fingerprint });
      };
      sqlite.transaction(() => save(rows))();
    },
    saveAggregatedAt(at) {
      const { sqlite } = database();
      sqlite
        .prepare(
          `INSERT INTO settings (key, value) VALUES ('stats_aggregated_at', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(JSON.stringify(at));
    },
  };
}
