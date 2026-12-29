import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { decideChecks, type CheckRow } from "../../../../shared/pull-request/pr-stage";
import type { GhRunner } from "../../../../shared/gh/gh-runner";
import type {
  ImprovementGitHub,
  ImprovementGitHubError,
  ImprovementPullRequestView,
} from "../domain/improvement-github-port";

const firstLine = (text: string) =>
  text
    .split(/\r?\n/)
    .find((line) => line.trim() !== "")
    ?.trim() ?? text.trim();

const listSchema = z.array(z.object({ number: z.number().int(), url: z.string() }));

const rawCheck = z.looseObject({
  __typename: z.string().optional(),
  workflowName: z.string().nullish(),
  name: z.string().nullish(),
  context: z.string().nullish(),
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  state: z.string().nullish(),
  startedAt: z.string().nullish(),
  createdAt: z.string().nullish(),
  detailsUrl: z.string().nullish(),
  targetUrl: z.string().nullish(),
});

const viewSchema = z.object({
  state: z.string(),
  headRefOid: z.string().nullish(),
  statusCheckRollup: z.array(rawCheck).nullish(),
  mergeCommit: z.object({ oid: z.string() }).nullish(),
});

const mergedSchema = z.array(
  z.object({
    mergeCommit: z.object({ oid: z.string() }).nullish(),
    headRefOid: z.string().nullish(),
  }),
);

function toCheckRow(raw: z.infer<typeof rawCheck>): CheckRow {
  if (raw.__typename === "StatusContext")
    return {
      kind: "StatusContext",
      context: raw.context ?? null,
      state: raw.state ?? null,
      startedAt: raw.startedAt ?? null,
      createdAt: raw.createdAt ?? null,
    };
  return {
    kind: "CheckRun",
    workflowName: raw.workflowName ?? null,
    name: raw.name ?? null,
    status: raw.status ?? null,
    conclusion: raw.conclusion ?? null,
    startedAt: raw.startedAt ?? null,
  };
}

const failedConclusion = [
  "FAILURE",
  "CANCELLED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
];

export function createImprovementGitHub(gh: GhRunner): ImprovementGitHub {
  const run = async (
    cwd: string,
    args: string[],
    stdin?: string,
  ): Promise<Result<string, ImprovementGitHubError>> => {
    const result = await gh.run(args, { cwd, ...(stdin === undefined ? {} : { stdin }) });
    if (result.exitCode !== 0)
      return err({ message: firstLine(result.stderr) || firstLine(result.stdout) });
    return ok(result.stdout);
  };
  return {
    async openPullRequest(repositoryPath, branch) {
      const result = await run(repositoryPath, [
        "pr",
        "list",
        "--head",
        branch,
        "--state",
        "open",
        "--json",
        "number,url",
      ]);
      if (result.isErr()) return err(result.error);
      let json: unknown;
      try {
        json = JSON.parse(result.value);
      } catch {
        return err({ message: "gh の応答を読めませんでした" });
      }
      const parsed = listSchema.safeParse(json);
      if (!parsed.success) return err({ message: "gh の応答を読めませんでした" });
      return ok(parsed.data[0] ?? null);
    },
    async createPullRequest(repositoryPath, input) {
      const result = await run(repositoryPath, [
        "pr",
        "create",
        "--base",
        input.base,
        "--head",
        input.head,
        "--title",
        input.title,
        "--body",
        input.body,
      ]);
      if (result.isErr()) return err(result.error);
      const url = result.value.trim().split(/\s+/)[0] ?? "";
      const number = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
      return ok({ number: Number.isInteger(number) ? number : 0, url });
    },
    async viewPullRequest(repositoryPath, pr) {
      const result = await run(repositoryPath, [
        "pr",
        "view",
        String(pr.number || pr.url),
        "--json",
        "state,headRefOid,statusCheckRollup,mergeCommit",
      ]);
      if (result.isErr()) return err(result.error);
      let json: unknown;
      try {
        json = JSON.parse(result.value);
      } catch {
        return err({ message: "gh の応答を読めませんでした" });
      }
      const parsed = viewSchema.safeParse(json);
      if (!parsed.success) return err({ message: "gh の応答を読めませんでした" });
      const rows = parsed.data.statusCheckRollup ?? [];
      const checks = decideChecks(rows.map(toCheckRow));
      const failedChecks =
        checks === "failed"
          ? rows
              .filter((row) =>
                row.__typename === "StatusContext"
                  ? row.state === "FAILURE" || row.state === "ERROR"
                  : failedConclusion.includes(row.conclusion ?? ""),
              )
              .map((row) => ({
                name: row.workflowName
                  ? `${row.workflowName} / ${row.name ?? ""}`
                  : (row.name ?? row.context ?? ""),
                link: row.detailsUrl ?? row.targetUrl ?? null,
              }))
          : [];
      return ok({
        state: parsed.data.state.toLowerCase() as ImprovementPullRequestView["state"],
        headRefOid: parsed.data.headRefOid ?? null,
        checks,
        failedChecks,
        mergeCommit: parsed.data.mergeCommit?.oid ?? null,
      });
    },
    async mergePullRequest(repositoryPath, { pr, head, subject, body }) {
      const result = await run(repositoryPath, [
        "pr",
        "merge",
        String(pr.number || pr.url),
        "--squash",
        "--match-head-commit",
        head,
        "--subject",
        subject,
        "--body",
        body,
      ]);
      return result.map(() => undefined);
    },
    async closePullRequest(repositoryPath, pr) {
      const result = await run(repositoryPath, ["pr", "close", String(pr.number || pr.url)]);
      return result.map(() => undefined);
    },
    async mergedPullRequest(repositoryPath, branch) {
      const result = await run(repositoryPath, [
        "pr",
        "list",
        "--head",
        branch,
        "--state",
        "merged",
        "--json",
        "mergeCommit,headRefOid",
      ]);
      if (result.isErr()) return err(result.error);
      let json: unknown;
      try {
        json = JSON.parse(result.value);
      } catch {
        return err({ message: "gh の応答を読めませんでした" });
      }
      const parsed = mergedSchema.safeParse(json);
      if (!parsed.success) return err({ message: "gh の応答を読めませんでした" });
      const entry = parsed.data[0];
      return ok(
        entry
          ? { mergeCommit: entry.mergeCommit?.oid ?? null, headRefOid: entry.headRefOid ?? null }
          : null,
      );
    },
  };
}
