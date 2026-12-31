import { err, ok, type Result } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import type { StatsSavedCall } from "../../../../shared/stats/aggregate";
import type { StatsSavedRound, StatsSavedTask } from "../../../../shared/stats/response";
import type {
  StatsAggregateError,
  StatsDependencies,
  StatsSavedRows,
  StatsScope,
} from "../usecase/get-stats";
import type { RunnerLink } from "../../../runner-link";
import { unavailableRunnerError } from "../../../../shared/ipc";
import { workspaceNotFound } from "../../../../shared/api/workspaces";

const aggregateTimeoutMs = 120_000;
const aggregateMissingRouteMessage = "ランナーを更新してから、もう一度集計してください。";
const aggregateInternalMessage = "統計を集計できませんでした。もう一度試してください。";
const projectNotFound = {
  code: "not_found" as const,
  message: "プロジェクトが見つかりません。プロジェクトを選び直してください。",
};
const projectOutside = {
  code: "not_found" as const,
  message:
    "選んだワークスペースに、このプロジェクトは登録されていません。プロジェクトを選び直してください。",
};

const json = (values: readonly string[]) => JSON.stringify(values);

type TaskRow = {
  conversationId: string;
  taskId: string;
  category: string;
  title: string;
  seq: number | null;
  startedAt: number | null;
  endedAt: number;
  durationMs: number | null;
  tokens: number;
  think: number;
  tool: number;
  agent: number;
  background: number;
  calls: string | null;
  conversationTitle: string | null;
};
type RoundRow = {
  conversationId: string;
  startSeq: number;
  subagentType: string;
  description: string;
  startedAt: number;
  endedAt: number;
  durationMs: number | null;
  tokens: number | null;
  think: number | null;
  tool: number | null;
  calls: string | null;
  noRecord: number;
  conversationTitle: string | null;
};

export function createStatsDependencies(
  database: () => OpenedDatabase,
  runner: () => Pick<RunnerLink, "forward">,
  now = Date.now,
): StatsDependencies {
  return {
    now,
    read(scope) {
      const { sqlite } = database();
      return sqlite.transaction(() => readScope(sqlite, scope))();
    },
    async aggregate() {
      const response = await runner().forward("POST", "/stats/aggregate", undefined, {
        timeoutMs: aggregateTimeoutMs,
        missingRouteMessage: aggregateMissingRouteMessage,
      });
      if (response.ok) return ok(undefined);
      const body = (await response.json().catch(() => null)) as {
        error?: { message?: unknown };
      } | null;
      if (response.status === 503) {
        const message =
          typeof body?.error?.message === "string"
            ? body.error.message
            : unavailableRunnerError.message;
        return err<never, StatsAggregateError>({ code: "runner_unavailable", message });
      }
      return err<never, StatsAggregateError>({
        code: "internal",
        message: aggregateInternalMessage,
      });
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

function readAggregatedAt(sqlite: OpenedDatabase["sqlite"]): number | null {
  const row = sqlite.prepare("SELECT value FROM settings WHERE key='stats_aggregated_at'").get() as
    | { value: string }
    | undefined;
  if (!row) return null;
  const value: unknown = JSON.parse(row.value);
  return typeof value === "number" ? value : null;
}

function parseCalls(value: string | null): StatsSavedCall[] | null {
  if (value === null) return null;
  return JSON.parse(value) as StatsSavedCall[];
}

function byEndAndConversation(a: TaskRow | RoundRow, b: TaskRow | RoundRow) {
  if (a.endedAt !== b.endedAt) return a.endedAt - b.endedAt;
  if (a.conversationId === b.conversationId) return 0;
  return a.conversationId < b.conversationId ? -1 : 1;
}

function readScope(
  sqlite: OpenedDatabase["sqlite"],
  scope: StatsScope,
): Result<StatsSavedRows, typeof projectNotFound> {
  const filter = projectFilter(sqlite, scope);
  if ("error" in filter) return err(filter.error);
  const parameters = {
    lower: scope.previousFrom,
    from: scope.from,
    to: scope.to,
    projects: filter.ids === null ? null : json(filter.ids),
  };
  const aggregatedAt = readAggregatedAt(sqlite);
  if (scope.group === "category") {
    const rows = sqlite
      .prepare(
        `SELECT t.conversation_id AS conversationId, t.task_id AS taskId, t.category, t.title,
           t.seq, t.started_at AS startedAt, t.ended_at AS endedAt, t.duration_ms AS durationMs,
           t.tokens, t.think, t.tool, t.agent, t.background,
           CASE WHEN t.ended_at >= @from THEN t.calls END AS calls,
           c.title AS conversationTitle
         FROM stats_tasks t JOIN conversations c ON c.id = t.conversation_id
         WHERE t.ended_at >= @lower AND t.ended_at <= @to
           AND (@projects IS NULL OR c.project_id IN (SELECT value FROM json_each(@projects)))
         ORDER BY t.ended_at`,
      )
      .all(parameters) as TaskRow[];
    rows.sort(
      (a, b) =>
        byEndAndConversation(a, b) || Buffer.compare(Buffer.from(a.taskId), Buffer.from(b.taskId)),
    );
    const tasks: StatsSavedTask[] = rows.map((row) => ({
      conversationId: row.conversationId,
      conversationTitle: row.conversationTitle ?? "",
      taskId: row.taskId,
      category: row.category,
      title: row.title,
      seq: row.seq,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      durationMs: row.durationMs,
      tokens: row.tokens,
      parts: {
        think: row.think,
        tool: row.tool,
        agent: row.agent,
        background: row.background,
      },
      calls: parseCalls(row.calls) ?? [],
    }));
    return ok({ tasks, rounds: [], aggregatedAt });
  }
  const rows = sqlite
    .prepare(
      `SELECT r.conversation_id AS conversationId, r.start_seq AS startSeq,
         r.subagent_type AS subagentType, r.description, r.started_at AS startedAt,
         r.ended_at AS endedAt, r.duration_ms AS durationMs, r.tokens, r.think, r.tool,
         CASE WHEN r.ended_at >= @from THEN r.calls END AS calls,
         r.no_record AS noRecord, c.title AS conversationTitle
       FROM stats_subagent_rounds r JOIN conversations c ON c.id = r.conversation_id
       WHERE r.ended_at >= @lower AND r.ended_at <= @to
         AND (@projects IS NULL OR c.project_id IN (SELECT value FROM json_each(@projects)))
       ORDER BY r.ended_at`,
    )
    .all(parameters) as RoundRow[];
  rows.sort((a, b) => byEndAndConversation(a, b) || a.startSeq - b.startSeq);
  const rounds: StatsSavedRound[] = rows.map((row) => ({
    conversationId: row.conversationId,
    conversationTitle: row.conversationTitle ?? "",
    startSeq: row.startSeq,
    subagentType: row.subagentType,
    description: row.description,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    durationMs: row.durationMs,
    tokens: row.tokens,
    parts: row.think === null || row.tool === null ? null : { think: row.think, tool: row.tool },
    calls: parseCalls(row.calls),
    noRecord: row.noRecord === 1,
  }));
  return ok({ tasks: [], rounds, aggregatedAt });
}
