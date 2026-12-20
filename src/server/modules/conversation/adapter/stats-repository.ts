import { err, ok } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { readTimelinePlans } from "../../../../shared/progress/sqlite-timeline";
import { replayTaskSpans } from "../../../../shared/progress/timeline-replay";
import type { LegacyAgent } from "../../../../shared/agent";
import type {
  ClassifiedTask,
  StatsConversationInput,
  StatsRecord,
} from "../../../../shared/stats/aggregate";
import { isTaskCategory } from "../../../../shared/stats/categories";
import type { TokenUsage } from "../../../../shared/stats/token-assignment";
import type { StatsDependencies, StatsScope } from "../usecase/get-stats";
import { workspaceNotFound } from "../../workspace/usecase/workspaces";

const day = 86_400_000;
const planNames =
  "('mcp__sukuna__timeline_tasks', 'mcp__timeline__timeline_tasks', 'timeline_tasks')";
const projectNotFound = {
  code: "not_found" as const,
  message: "プロジェクトが見つかりません。プロジェクトを選び直してください。",
};
const projectOutside = {
  code: "not_found" as const,
  message:
    "選んだワークスペースに、このプロジェクトは登録されていません。プロジェクトを選び直してください。",
};

type ConversationRow = {
  id: string;
  title: string | null;
  agent: LegacyAgent;
};
type RecordRow = Omit<StatsRecord, "input" | "background" | "backgroundAlive" | "usage"> & {
  input: string | null;
  background: number | null;
  backgroundAlive: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationTokens: number | null;
  cacheReadTokens: number | null;
};
type SubagentUsageRow = { id: string; startSeq: number; usageByModel: string | null };

const json = (values: readonly string[]) => JSON.stringify(values);
function parseInput(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

type RawUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
};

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

export function createStatsDependencies(
  database: () => OpenedDatabase,
  now = Date.now,
): StatsDependencies {
  return {
    now,
    read(scope) {
      const { sqlite } = database();
      return sqlite.transaction(() => readScope(sqlite, scope))();
    },
  };
}

function projectFilter(
  sqlite: OpenedDatabase["sqlite"],
  scope: StatsScope,
): { ids: string[] | null } | { error: typeof projectNotFound } {
  let registered: string[] | null = null;
  if (scope.workspaces) {
    const unique = [...new Set(scope.workspaces)];
    const found = sqlite
      .prepare("SELECT COUNT(*) AS n FROM workspaces WHERE id IN (SELECT value FROM json_each(?))")
      .get(json(unique)) as { n: number };
    if (found.n !== unique.length) return { error: workspaceNotFound as typeof projectNotFound };
    registered = (
      sqlite
        .prepare(
          `SELECT id FROM projects WHERE removed_at IS NULL
           AND workspace_id IN (SELECT value FROM json_each(?))`,
        )
        .all(json(unique)) as { id: string }[]
    ).map(({ id }) => id);
  }
  if (scope.project === undefined) return { ids: registered };
  const exists = sqlite.prepare("SELECT 1 FROM projects WHERE id=?").get(scope.project);
  if (!exists) return { error: projectNotFound };
  if (registered && !registered.includes(scope.project)) return { error: projectOutside };
  return { ids: [scope.project] };
}

function readScope(sqlite: OpenedDatabase["sqlite"], scope: StatsScope) {
  const filter = projectFilter(sqlite, scope);
  if ("error" in filter) return err(filter.error);
  const lower = scope.group === "agent" ? scope.previousFrom - day : scope.previousFrom;
  const relevant =
    scope.group === "category"
      ? "EXISTS (SELECT 1 FROM timeline_entries t WHERE t.conversation_id=c.id AND t.at >= @lower)"
      : `EXISTS (SELECT 1 FROM conversation_events e WHERE e.conversation_id=c.id
           AND e.type IN ('subagent_started', 'subagent_ended') AND e.created_at >= @lower)`;
  const rows = sqlite
    .prepare(
      `SELECT c.id, c.title, c.agent
       FROM conversations c
       WHERE ${relevant}
         AND (@projects IS NULL OR c.project_id IN (SELECT value FROM json_each(@projects)))
       ORDER BY c.id`,
    )
    .all({
      lower,
      projects: filter.ids === null ? null : json(filter.ids),
    }) as ConversationRow[];
  const ids = rows.map(({ id }) => id);
  const plans = readTimelinePlans(sqlite, ids);
  const classified = readClassified(sqlite, ids);
  const planCalls = readPlanCalls(sqlite, ids);
  const subagentUsage = readSubagentUsage(sqlite, ids);
  return ok(
    rows.map((row): StatsConversationInput => {
      const journal = plans.get(row.id) ?? [];
      const starts = replayTaskSpans(journal).flatMap((span) =>
        span.leaf && span.started?.at && span.completed && span.completed.at >= scope.previousFrom
          ? [span.started.at]
          : [],
      );
      const since = scope.group === "agent" ? lower : starts.length ? Math.min(...starts) : null;
      return {
        id: row.id,
        title: row.title ?? "",
        agent: row.agent,
        journal,
        planCalls: planCalls.get(row.id) ?? new Map(),
        classified: classified.get(row.id) ?? new Map(),
        subagentUsage: subagentUsage.get(row.id) ?? new Map(),
        records: since === null ? [] : readRecords(sqlite, row.id, since),
      };
    }),
  );
}

function readSubagentUsage(sqlite: OpenedDatabase["sqlite"], ids: readonly string[]) {
  const map = new Map<string, Map<number, readonly TokenUsage[] | null>>();
  const rows = sqlite
    .prepare(
      `SELECT conversation_id AS id, start_seq AS startSeq, usage_by_model AS usageByModel
       FROM subagent_usage WHERE conversation_id IN (SELECT value FROM json_each(?))`,
    )
    .all(json(ids)) as SubagentUsageRow[];
  for (const { id, startSeq, usageByModel } of rows) {
    const usage = map.get(id) ?? new Map<number, readonly TokenUsage[] | null>();
    usage.set(startSeq, parseUsageByModel(usageByModel));
    map.set(id, usage);
  }
  return map;
}

function readClassified(sqlite: OpenedDatabase["sqlite"], ids: readonly string[]) {
  const rows = sqlite
    .prepare(
      `SELECT conversation_id AS id, task_id AS taskId, title, category FROM task_categories
       WHERE conversation_id IN (SELECT value FROM json_each(?))`,
    )
    .all(json(ids)) as { id: string; taskId: string; title: string; category: string | null }[];
  const map = new Map<string, Map<string, ClassifiedTask>>();
  for (const { id, taskId, title, category } of rows) {
    const tasks = map.get(id) ?? new Map<string, ClassifiedTask>();
    tasks.set(taskId, { title, category: isTaskCategory(category) ? category : null });
    map.set(id, tasks);
  }
  return map;
}

function readPlanCalls(sqlite: OpenedDatabase["sqlite"], ids: readonly string[]) {
  const rows = sqlite
    .prepare(
      `SELECT conversation_id AS id, seq, json_extract(payload, '$.tool_use_id') AS toolUseId
       FROM conversation_events
       WHERE conversation_id IN (SELECT value FROM json_each(?)) AND type='tool_use'
         AND json_valid(payload) AND json_extract(payload, '$.name') IN ${planNames}`,
    )
    .all(json(ids)) as { id: string; seq: number; toolUseId: string | null }[];
  const map = new Map<string, Map<string, number>>();
  for (const { id, seq, toolUseId } of rows) {
    if (toolUseId === null) continue;
    const calls = map.get(id) ?? new Map<string, number>();
    if (!calls.has(toolUseId)) calls.set(toolUseId, seq);
    map.set(id, calls);
  }
  return map;
}

function readRecords(sqlite: OpenedDatabase["sqlite"], id: string, since: number): StatsRecord[] {
  const anchor = sqlite
    .prepare(
      `SELECT MAX(seq) AS seq FROM conversation_events
       WHERE conversation_id=? AND type IN ('user_message', 'turn_end', 'stopped', 'resumed')
         AND created_at <= ?`,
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
       WHERE conversation_id=@id AND (seq >= @from OR seq = @background) AND json_valid(payload)
       ORDER BY seq`,
    )
    .all({ id, from, background: background?.seq ?? -1 }) as RecordRow[];
  return rows.map(
    ({
      input,
      background: launchedInBackground,
      backgroundAlive,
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
