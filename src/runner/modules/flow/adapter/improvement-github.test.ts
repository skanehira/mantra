import { describe, expect, it } from "vite-plus/test";
import { ScriptedGh } from "../../../../shared/gh/scripted-gh";
import { createImprovementGitHub } from "./improvement-github";

const response = (stdout: string, exitCode = 0, stderr = "") => ({
  stdout,
  stderr,
  exit_code: exitCode,
});
const fallback = response("", 1, "unexpected");

describe("改善案の gh の口", () => {
  it("開いている PR をブランチから探し、引数と応答を写す", async () => {
    const gh = new ScriptedGh({
      responses: [
        {
          match: "^pr list --head mantra/improve-1 --state open --json number,url$",
          stdout: JSON.stringify([{ number: 7, url: "https://github.com/o/r/pull/7" }]),
          stderr: "",
          exit_code: 0,
        },
      ],
      fallback,
    });
    const result = await createImprovementGitHub(gh).openPullRequest("/repo", "mantra/improve-1");
    expect(result.isOk() && result.value).toEqual({
      number: 7,
      url: "https://github.com/o/r/pull/7",
    });
    expect(gh.calls).toEqual([
      {
        args: [
          "pr",
          "list",
          "--head",
          "mantra/improve-1",
          "--state",
          "open",
          "--json",
          "number,url",
        ],
        cwd: "/repo",
      },
    ]);
  });

  it("開いている PR が無ければ null を返す", async () => {
    const gh = new ScriptedGh({ responses: [], fallback: response("[]") });
    const result = await createImprovementGitHub(gh).openPullRequest("/repo", "branch");
    expect(result.isOk() && result.value).toBeNull();
  });

  it("PR を作り、gh が返した URL から番号を読む", async () => {
    const gh = new ScriptedGh({
      responses: [
        {
          match: "^pr create --base main --head mantra/improve-1 --title 題 --body 本文$",
          stdout: "https://github.com/o/r/pull/9\n",
          stderr: "",
          exit_code: 0,
        },
      ],
      fallback,
    });
    const result = await createImprovementGitHub(gh).createPullRequest("/repo", {
      base: "main",
      head: "mantra/improve-1",
      title: "題",
      body: "本文",
    });
    expect(result.isOk() && result.value).toEqual({
      number: 9,
      url: "https://github.com/o/r/pull/9",
    });
    expect(gh.calls[0]).toEqual({
      args: [
        "pr",
        "create",
        "--base",
        "main",
        "--head",
        "mantra/improve-1",
        "--title",
        "題",
        "--body",
        "本文",
      ],
      cwd: "/repo",
    });
  });

  it("PR の状態・先頭・検査を読み、失敗した検査の名前とリンクを並べる", async () => {
    const gh = new ScriptedGh({
      responses: [
        {
          match: "^pr view 9 --json state,headRefOid,statusCheckRollup,mergeCommit$",
          stdout: JSON.stringify({
            state: "OPEN",
            headRefOid: "abc123",
            statusCheckRollup: [
              {
                __typename: "CheckRun",
                workflowName: "CI",
                name: "test",
                status: "COMPLETED",
                conclusion: "FAILURE",
                detailsUrl: "https://ci.example/run/1",
              },
              {
                __typename: "StatusContext",
                context: "lint",
                state: "ERROR",
                targetUrl: "https://ci.example/lint/2",
              },
            ],
            mergeCommit: null,
          }),
          stderr: "",
          exit_code: 0,
        },
      ],
      fallback,
    });
    const result = await createImprovementGitHub(gh).viewPullRequest("/repo", {
      number: 9,
      url: "https://github.com/o/r/pull/9",
    });
    expect(result.isOk() && result.value).toEqual({
      state: "open",
      headRefOid: "abc123",
      checks: "failed",
      failedChecks: [
        { name: "CI / test", link: "https://ci.example/run/1" },
        { name: "lint", link: "https://ci.example/lint/2" },
      ],
      mergeCommit: null,
    });
  });

  it("merge 済みの PR の状態と merge のコミットを読む", async () => {
    const gh = new ScriptedGh({
      responses: [
        {
          match: "^pr view 9 --json ",
          stdout: JSON.stringify({
            state: "MERGED",
            headRefOid: "abc123",
            statusCheckRollup: [],
            mergeCommit: { oid: "merge-sha" },
          }),
          stderr: "",
          exit_code: 0,
        },
      ],
      fallback,
    });
    const result = await createImprovementGitHub(gh).viewPullRequest("/repo", {
      number: 9,
      url: "https://github.com/o/r/pull/9",
    });
    expect(result.isOk() && result.value).toMatchObject({
      state: "merged",
      checks: "none",
      mergeCommit: "merge-sha",
    });
  });

  it("PR を squash で merge し、先頭のコミットを照合して subject と body を渡す", async () => {
    const gh = new ScriptedGh({ responses: [], fallback: response("") });
    const result = await createImprovementGitHub(gh).mergePullRequest("/repo", {
      pr: { number: 9, url: "https://github.com/o/r/pull/9" },
      head: "abc123",
      subject: "📝 docs: [BEHAVIORAL] 題",
      body: "本文",
    });
    expect(result.isOk()).toBe(true);
    expect(gh.calls[0]).toEqual({
      args: [
        "pr",
        "merge",
        "9",
        "--squash",
        "--match-head-commit",
        "abc123",
        "--subject",
        "📝 docs: [BEHAVIORAL] 題",
        "--body",
        "本文",
      ],
      cwd: "/repo",
    });
  });

  it("開いている PR を番号で閉じ、番号が 0 なら URL で閉じる", async () => {
    const gh = new ScriptedGh({ responses: [], fallback: response("") });
    const byNumber = await createImprovementGitHub(gh).closePullRequest("/repo", {
      number: 9,
      url: "https://github.com/o/r/pull/9",
    });
    const byUrl = await createImprovementGitHub(gh).closePullRequest("/repo", {
      number: 0,
      url: "https://github.com/o/r/pull/9",
    });
    expect([byNumber.isOk(), byUrl.isOk()]).toEqual([true, true]);
    expect(gh.calls.map((call) => ({ args: call.args, cwd: call.cwd }))).toEqual([
      { args: ["pr", "close", "9"], cwd: "/repo" },
      { args: ["pr", "close", "https://github.com/o/r/pull/9"], cwd: "/repo" },
    ]);
  });

  it("merge 済みの PR の merge のコミットと先頭のコミットをブランチから探す", async () => {
    const gh = new ScriptedGh({
      responses: [
        {
          match: "^pr list --head mantra/improve-1 --state merged --json mergeCommit,headRefOid$",
          stdout: JSON.stringify([{ mergeCommit: { oid: "merge-sha" }, headRefOid: "head-sha" }]),
          stderr: "",
          exit_code: 0,
        },
      ],
      fallback,
    });
    const result = await createImprovementGitHub(gh).mergedPullRequest("/repo", "mantra/improve-1");
    expect(result.isOk() && result.value).toEqual({
      mergeCommit: "merge-sha",
      headRefOid: "head-sha",
    });
    const none = new ScriptedGh({
      responses: [
        {
          match: "^pr list --head mantra/improve-1 --state merged --json mergeCommit,headRefOid$",
          stdout: "[]",
          stderr: "",
          exit_code: 0,
        },
      ],
      fallback,
    });
    const empty = await createImprovementGitHub(none).mergedPullRequest(
      "/repo",
      "mantra/improve-1",
    );
    expect(empty.isOk() && empty.value).toBeNull();
  });

  it("gh が失敗したら標準エラーの 1 行目を返し、読めない応答は理由を付けて断る", async () => {
    const failed = new ScriptedGh({
      responses: [{ match: "^pr merge ", stdout: "", stderr: "cannot merge\nmore", exit_code: 1 }],
      fallback,
    });
    const merge = await createImprovementGitHub(failed).mergePullRequest("/repo", {
      pr: { number: 9, url: "https://github.com/o/r/pull/9" },
      head: "abc123",
      subject: "📝 docs: [BEHAVIORAL] 題",
      body: "本文",
    });
    expect(merge.isErr() && merge.error).toEqual({ message: "cannot merge" });
    const broken = new ScriptedGh({ responses: [], fallback: response("not json") });
    const view = await createImprovementGitHub(broken).viewPullRequest("/repo", {
      number: 9,
      url: "https://github.com/o/r/pull/9",
    });
    expect(view.isErr() && view.error).toEqual({ message: "gh の応答を読めませんでした" });
  });
});
