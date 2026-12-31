import type { Result } from "neverthrow";
import type { StatsGroup, StatsQuery, StatsResponse } from "../../../../shared/api/stats";
import {
  buildStatsResponse,
  type StatsSavedRound,
  type StatsSavedTask,
} from "../../../../shared/stats/response";

export type StatsError = { code: "not_found"; message: string };
export type StatsAggregateError = {
  code: "runner_unavailable" | "internal";
  message: string;
};
export type StatsScope = {
  group: StatsGroup;
  from: number;
  to: number;
  previousFrom: number;
  project?: string;
  workspaces?: readonly string[];
};
export type StatsSavedRows = {
  tasks: StatsSavedTask[];
  rounds: StatsSavedRound[];
  aggregatedAt: number | null;
};
export type StatsDependencies = {
  now(): number;
  read(scope: StatsScope): Result<StatsSavedRows, StatsError>;
  aggregate(): Promise<Result<void, StatsAggregateError>>;
};

const day = 86_400_000;

export function getStats(
  deps: StatsDependencies,
  query: StatsQuery,
): Result<StatsResponse, StatsError> {
  const to = deps.now();
  const from = to - query.days * day;
  return deps
    .read({
      group: query.group,
      from,
      to,
      previousFrom: from - query.days * day,
      ...(query.project === undefined ? {} : { project: query.project }),
      ...(query.workspaces === undefined ? {} : { workspaces: query.workspaces }),
    })
    .map((saved) =>
      buildStatsResponse({
        group: query.group,
        from,
        to,
        aggregatedAt: saved.aggregatedAt,
        tasks: saved.tasks,
        rounds: saved.rounds,
      }),
    );
}

export function aggregateStatsNow(
  deps: StatsDependencies,
): Promise<Result<void, StatsAggregateError>> {
  return deps.aggregate();
}
