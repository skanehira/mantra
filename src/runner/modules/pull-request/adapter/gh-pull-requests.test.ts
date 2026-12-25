import { describe, expect, it } from "vite-plus/test";
import { ScriptedGh } from "../../../../shared/gh/scripted-gh";
import { createGhPullRequests } from "./gh-pull-requests";

const viewJson = (values: Partial<Record<string, unknown>> = {}) =>
  JSON.stringify({
    url: "https://github.com/o/r/pull/12",
    number: 12,
    state: "OPEN",
    isDraft: false,
    reviewDecision: "",
    reviewRequests: [],
    mergedAt: null,
    headRefOid: "abcdef0123456789abcdef0123456789abcdef01",
    statusCheckRollup: [],
    ...values,
  });

describe("PR を読む", () => {
  it("gh pr view の結果を写し、checks と review_requested と merged_at を決める", async () => {
    const gh = new ScriptedGh({
      responses: [
        {
          match:
            "^pr view https://github.com/o/r/pull/12 --json url,number,state,isDraft,reviewDecision,reviewRequests,mergedAt,headRefOid,mergeable,statusCheckRollup$",
          stdout: viewJson({
            state: "MERGED",
            reviewDecision: "APPROVED",
            reviewRequests: [{ asCodeOwner: true }],
            mergedAt: "2026-12-01T10:00:00Z",
            statusCheckRollup: [
              {
                __typename: "CheckRun",
                workflowName: "CI",
                name: "test",
                status: "COMPLETED",
                conclusion: "SUCCESS",
              },
            ],
          }),
          exit_code: 0,
        },
      ],
      fallback: { stdout: "", stderr: "unexpected", exit_code: 1 },
    });
    const client = createGhPullRequests(gh);
    const result = await client.view("https://github.com/o/r/pull/12", "/repo");
    expect(result.isOk() && result.value).toEqual({
      url: "https://github.com/o/r/pull/12",
      number: 12,
      state: "merged",
      isDraft: false,
      reviewDecision: "APPROVED",
      reviewRequested: true,
      mergeable: null,
      checks: "passed",
      mergedAt: Date.parse("2026-12-01T10:00:00Z"),
      headCommit: "abcdef0123456789abcdef0123456789abcdef01",
    });
    expect(gh.calls).toEqual([
      {
        args: [
          "pr",
          "view",
          "https://github.com/o/r/pull/12",
          "--json",
          "url,number,state,isDraft,reviewDecision,reviewRequests,mergedAt,headRefOid,mergeable,statusCheckRollup",
        ],
        cwd: "/repo",
      },
    ]);
  });

  it("gh が失敗したら標準エラーの 1 行目を返す", async () => {
    const gh = new ScriptedGh({
      responses: [{ match: "^pr view ", stdout: "", stderr: "auth required\nmore", exit_code: 1 }],
      fallback: { stdout: "", stderr: "", exit_code: 1 },
    });
    const result = await createGhPullRequests(gh).view("https://github.com/o/r/pull/12", "/repo");
    expect(result.isErr() && result.error).toEqual({ kind: "failed", message: "auth required" });
  });

  it("GitHub が PR が無いと返したら not_found の状態で返す", async () => {
    const gh = new ScriptedGh({
      responses: [
        {
          match: "^pr view ",
          stdout: "",
          stderr: "GraphQL: Could not resolve to a PullRequest with the number of 999.",
          exit_code: 1,
        },
      ],
      fallback: { stdout: "", stderr: "", exit_code: 1 },
    });
    const result = await createGhPullRequests(gh).view("https://github.com/o/r/pull/999", "/repo");
    expect(result.isOk() && result.value.state).toBe("not_found");
  });

  it("PR が作られた時刻と番号と URL の一覧を返す", async () => {
    const gh = new ScriptedGh({
      responses: [
        {
          match: "^pr list --head feature/x --state all --json url,number,createdAt --limit 5$",
          stdout: JSON.stringify([
            { url: "https://github.com/o/r/pull/3", number: 3, createdAt: "2026-12-01T10:00:00Z" },
          ]),
          exit_code: 0,
        },
      ],
      fallback: { stdout: "", stderr: "unexpected", exit_code: 1 },
    });
    const result = await createGhPullRequests(gh).listByHead("feature/x", "/repo");
    expect(result.isOk() && result.value).toEqual([
      {
        url: "https://github.com/o/r/pull/3",
        number: 3,
        createdAt: Date.parse("2026-12-01T10:00:00Z"),
      },
    ]);
  });
});
