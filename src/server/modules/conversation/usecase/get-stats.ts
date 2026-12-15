import type { Result } from "neverthrow";
import type {
  StatsGroup,
  StatsKind,
  StatsQuery,
  StatsResponse,
} from "../../../../shared/api/stats";
import { aggregateStats, type StatsConversationInput } from "../../../../shared/stats/aggregate";

export type StatsError = { code: "not_found"; message: string };
export type StatsScope = {
  group: StatsGroup;
  previousFrom: number;
  project?: string;
  kind?: StatsKind;
  workspaces?: readonly string[];
};
export type StatsDependencies = {
  now(): number;
  read(scope: StatsScope): Result<StatsConversationInput[], StatsError>;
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
      previousFrom: from - query.days * day,
      ...(query.project === undefined ? {} : { project: query.project }),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.workspaces === undefined ? {} : { workspaces: query.workspaces }),
    })
    .map((conversations) => aggregateStats({ group: query.group, from, to, conversations }));
}
