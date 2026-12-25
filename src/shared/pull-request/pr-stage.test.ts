import { describe, expect, it } from "vite-plus/test";
import {
  decideChecks,
  decidePullRequestStage,
  farthestPullRequest,
  pullRequestStageLine,
  type StoredPullRequest,
} from "./pr-stage";

const pr = (values: Partial<StoredPullRequest> = {}): StoredPullRequest => ({
  url: "https://github.com/o/r/pull/1",
  number: 1,
  state: "open",
  isDraft: false,
  reviewDecision: "",
  reviewRequested: false,
  mergeable: null,
  checks: "none",
  mergedAt: null,
  headCommit: null,
  fetchError: "",
  ...values,
});

describe("PR の段階の表", () => {
  it.each([
    {
      name: "state が空で fetch_error があれば読めない",
      value: pr({ state: null, fetchError: "gh: error" }),
      expected: { stage: "unreadable", label: "PR を読めません", order: 0 },
    },
    {
      name: "まだ一度も読めていなければ確認中",
      value: pr({ state: null, fetchError: "" }),
      expected: { stage: "confirming", label: "確認中", order: 3 },
    },
    {
      name: "merge されずに閉じた PR は数えない",
      value: pr({ state: "closed" }),
      expected: { stage: "excluded", label: "", order: null },
    },
    {
      name: "GitHub に PR が無いと返された PR も数えない",
      value: pr({ state: "not_found", fetchError: "Could not resolve to a PullRequest" }),
      expected: { stage: "excluded", label: "", order: null },
    },
    {
      name: "merge 済み",
      value: pr({ state: "merged" }),
      expected: { stage: "merged", label: "merge 済み", order: 9 },
    },
    {
      name: "draft は checks が失敗していても draft",
      value: pr({ isDraft: true, checks: "failed" }),
      expected: { stage: "draft", label: "draft", order: 1 },
    },
    {
      name: "mergeable が conflicting ならコンフリクト",
      value: pr({ mergeable: "conflicting", checks: "failed" }),
      expected: { stage: "conflict", label: "コンフリクト", order: 2 },
    },
    {
      name: "checks が failed なら CI の失敗",
      value: pr({ checks: "failed" }),
      expected: { stage: "checks_failed", label: "CI の失敗", order: 3 },
    },
    {
      name: "checks が running なら CI の実行中",
      value: pr({ checks: "running", reviewDecision: "CHANGES_REQUESTED" }),
      expected: { stage: "checks_running", label: "CI の実行中", order: 4 },
    },
    {
      name: "changes requested は変更の依頼あり",
      value: pr({ reviewDecision: "CHANGES_REQUESTED" }),
      expected: { stage: "changes_requested", label: "変更の依頼あり", order: 5 },
    },
    {
      name: "review requested はレビュー依頼中",
      value: pr({ reviewRequested: true, reviewDecision: "REVIEW_REQUIRED" }),
      expected: { stage: "review_requested", label: "レビュー依頼中", order: 7 },
    },
    {
      name: "review required で依頼されていなければレビューの依頼が要る",
      value: pr({ reviewDecision: "REVIEW_REQUIRED", reviewRequested: false }),
      expected: { stage: "review_required", label: "レビューの依頼が要る", order: 6 },
    },
    {
      name: "上に当たらなければ merge 待ち",
      value: pr({ checks: "passed", reviewDecision: "APPROVED" }),
      expected: { stage: "merge_wait", label: "merge 待ち", order: 8 },
    },
  ])("$name", ({ value, expected }) => {
    expect(decidePullRequestStage(value)).toEqual(expected);
  });
});

describe("複数の PR から代表を選ぶ", () => {
  it("merge からいちばん遠い PR (順が最小) を代表にし、件数は数える PR の数にする", () => {
    const result = farthestPullRequest([
      pr({ number: 1, state: "merged" }),
      pr({ number: 2, checks: "running" }),
      pr({ number: 3, checks: "failed" }),
    ]);
    expect(result).toEqual({
      stage: "checks_failed",
      label: "CI の失敗",
      order: 3,
      number: 3,
      count: 3,
    });
  });

  it("順が同じ PR が複数あれば番号の小さい PR を選ぶ", () => {
    expect(
      farthestPullRequest([
        pr({ number: 7, checks: "running" }),
        pr({ number: 4, checks: "running" }),
      ]),
    ).toMatchObject({ number: 4, stage: "checks_running" });
  });

  it("数える PR が無ければ null", () => {
    expect(farthestPullRequest([pr({ state: "closed" }), pr({ state: "not_found" })])).toBeNull();
  });

  it.each([
    {
      name: "1 件の PR は PR #番号 · 段階",
      value: [pr({ number: 12, checks: "running" })],
      expected: "PR #12 · CI の実行中",
    },
    {
      name: "2 件以上の PR は PR 件数 件 · 段階 (#番号)",
      value: [
        pr({ number: 1, state: "merged" }),
        pr({ number: 2, checks: "running" }),
        pr({ number: 14, checks: "failed" }),
      ],
      expected: "PR 3 件 · CI の失敗 (#14)",
    },
    {
      name: "数える PR が無ければ null",
      value: [pr({ state: "closed" })],
      expected: null,
    },
  ])("$name", ({ value, expected }) => {
    expect(pullRequestStageLine(value)).toBe(expected);
  });
});

describe("checks の決め方", () => {
  it("行が無ければ none", () => {
    expect(decideChecks([])).toBe("none");
  });

  it("終わっていない行があれば running", () => {
    expect(
      decideChecks([
        { kind: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: null },
        { kind: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
      ]),
    ).toBe("running");
  });

  it("失敗した行があれば failed", () => {
    expect(
      decideChecks([
        { kind: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" },
        { kind: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
      ]),
    ).toBe("failed");
  });

  it("StatusContext の FAILURE も failed", () => {
    expect(decideChecks([{ kind: "StatusContext", context: "ci", state: "FAILURE" }])).toBe(
      "failed",
    );
  });

  it("終わっていて失敗も無ければ passed", () => {
    expect(
      decideChecks([
        { kind: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
      ]),
    ).toBe("passed");
  });

  it("同じ検査の名前では startedAt がいちばん新しい行だけを見て、前の失敗で CI 失敗と出さない", () => {
    expect(
      decideChecks([
        {
          kind: "CheckRun",
          workflowName: "CI",
          name: "test",
          status: "COMPLETED",
          conclusion: "FAILURE",
          startedAt: "2026-01-01T00:00:00Z",
        },
        {
          kind: "CheckRun",
          workflowName: "CI",
          name: "test",
          status: "COMPLETED",
          conclusion: "SUCCESS",
          startedAt: "2026-01-01T01:00:00Z",
        },
      ]),
    ).toBe("passed");
  });

  it("startedAt がゼロ時刻か無い行はまだ始まっていない行として扱い、あればそれを残す", () => {
    expect(
      decideChecks([
        {
          kind: "CheckRun",
          workflowName: "CI",
          name: "test",
          status: "COMPLETED",
          conclusion: "FAILURE",
          startedAt: "2026-01-01T01:00:00Z",
        },
        {
          kind: "CheckRun",
          workflowName: "CI",
          name: "test",
          status: "IN_PROGRESS",
          conclusion: null,
          startedAt: "0001-01-01T00:00:00Z",
        },
      ]),
    ).toBe("running");
  });

  it("workflowName が違う CheckRun は別の検査として数える", () => {
    expect(
      decideChecks([
        {
          kind: "CheckRun",
          workflowName: "A",
          name: "test",
          status: "COMPLETED",
          conclusion: "SUCCESS",
          startedAt: "2026-01-01T00:00:00Z",
        },
        {
          kind: "CheckRun",
          workflowName: "B",
          name: "test",
          status: "COMPLETED",
          conclusion: "FAILURE",
          startedAt: "2026-01-01T00:00:00Z",
        },
      ]),
    ).toBe("failed");
  });
});
