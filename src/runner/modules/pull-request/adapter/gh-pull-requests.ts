import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import type { GhRunner } from "../../../../shared/gh/gh-runner";
import {
  decideChecks,
  type CheckRow,
  type PullRequestMergeable,
  type PullRequestState,
} from "../../../../shared/pull-request/pr-stage";
import type {
  GhPullRequestCandidate,
  GhPullRequestError,
  GhPullRequests,
  GhPullRequestView,
} from "../domain/ports";

const viewFieldArgs = [
  "url",
  "number",
  "state",
  "isDraft",
  "reviewDecision",
  "reviewRequests",
  "mergedAt",
  "headRefOid",
  "mergeable",
  "statusCheckRollup",
];

const rawCheckSchema = z.looseObject({
  __typename: z.string().optional(),
  workflowName: z.string().nullish(),
  name: z.string().nullish(),
  context: z.string().nullish(),
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  state: z.string().nullish(),
  startedAt: z.string().nullish(),
  createdAt: z.string().nullish(),
});

const rawReviewRequestSchema = z.looseObject({
  asCodeOwner: z.boolean().nullish(),
  login: z.string().nullish(),
  name: z.string().nullish(),
});

const viewSchema = z.object({
  url: z.string(),
  number: z.number().int(),
  state: z.string(),
  isDraft: z.boolean(),
  reviewDecision: z.string().nullish(),
  reviewRequests: z.array(rawReviewRequestSchema).nullish(),
  mergedAt: z.string().nullish(),
  headRefOid: z.string().nullish(),
  mergeable: z.string().nullish(),
  statusCheckRollup: z.array(rawCheckSchema).nullish(),
});

const listItemSchema = z.object({
  url: z.string(),
  number: z.number().int(),
  createdAt: z.string(),
});

const listSchema = z.array(listItemSchema);

const notFoundMarker = "Could not resolve to a PullRequest";

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .find((line) => line.trim() !== "")
      ?.trim() ?? text.trim()
  );
}

function toCheckRow(raw: z.infer<typeof rawCheckSchema>): CheckRow {
  if (raw.__typename === "StatusContext") {
    return {
      kind: "StatusContext",
      context: raw.context ?? null,
      state: raw.state ?? null,
      startedAt: raw.startedAt ?? null,
      createdAt: raw.createdAt ?? null,
    };
  }
  return {
    kind: "CheckRun",
    workflowName: raw.workflowName ?? null,
    name: raw.name ?? null,
    status: raw.status ?? null,
    conclusion: raw.conclusion ?? null,
    startedAt: raw.startedAt ?? null,
  };
}

export function parsePullRequestNotFound(
  url: string,
): Result<GhPullRequestView, GhPullRequestError> {
  return ok({
    url,
    number: 0,
    state: "not_found",
    isDraft: false,
    reviewDecision: "",
    reviewRequested: false,
    mergeable: null,
    checks: "none",
    mergedAt: null,
    headCommit: "",
  });
}

export function parsePullRequestView(
  url: string,
  stdout: string,
): Result<GhPullRequestView, GhPullRequestError> {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return err({ kind: "failed", message: "gh の応答を読めませんでした" });
  }
  const parsed = viewSchema.safeParse(json);
  if (!parsed.success) return err({ kind: "failed", message: "gh の応答を読めませんでした" });
  const data = parsed.data;
  const state = data.state.toLowerCase() as PullRequestState;
  const reviewRequests = data.reviewRequests ?? [];
  const mergeableRaw = (data.mergeable ?? "").toLowerCase();
  const mergeable: PullRequestMergeable | null =
    mergeableRaw === "mergeable" || mergeableRaw === "conflicting" || mergeableRaw === "unknown"
      ? mergeableRaw
      : null;
  return ok({
    url,
    number: data.number,
    state,
    isDraft: data.isDraft,
    reviewDecision: data.reviewDecision ?? "",
    reviewRequested: reviewRequests.length > 0,
    mergeable,
    checks: decideChecks((data.statusCheckRollup ?? []).map(toCheckRow)),
    mergedAt: data.mergedAt ? Date.parse(data.mergedAt) : null,
    headCommit: data.headRefOid ?? "",
  });
}

export function createGhPullRequests(gh: GhRunner): GhPullRequests {
  return {
    async view(url, cwd) {
      const result = await gh.run(["pr", "view", url, "--json", viewFieldArgs.join(",")], { cwd });
      if (result.exitCode !== 0) {
        if (result.stderr.includes(notFoundMarker)) return parsePullRequestNotFound(url);
        return err({ kind: "failed", message: firstLine(result.stderr) });
      }
      return parsePullRequestView(url, result.stdout);
    },
    async merge(url, cwd) {
      const result = await gh.run(["pr", "merge", url, "--squash"], { cwd });
      if (result.exitCode !== 0) return err(firstLine(result.stderr));
      return ok(undefined);
    },
    async listByHead(head, cwd) {
      const result = await gh.run(
        [
          "pr",
          "list",
          "--head",
          head,
          "--state",
          "all",
          "--json",
          "url,number,createdAt",
          "--limit",
          "5",
        ],
        { cwd },
      );
      if (result.exitCode !== 0) return err({ kind: "failed", message: firstLine(result.stderr) });
      let json: unknown;
      try {
        json = JSON.parse(result.stdout);
      } catch {
        return err({ kind: "failed", message: "gh の応答を読めませんでした" });
      }
      const parsed = listSchema.safeParse(json);
      if (!parsed.success) return err({ kind: "failed", message: "gh の応答を読めませんでした" });
      return ok<GhPullRequestCandidate[]>(
        parsed.data.map((item) => ({
          url: item.url,
          number: item.number,
          createdAt: Date.parse(item.createdAt),
        })),
      );
    },
  };
}
