import { describe, expect, it } from "vite-plus/test";
import {
  prMergeSpinning,
  prMergeStateText,
  prMergeStatusFromRow,
  type PrMergePullRequest,
  type PrMergeRow,
} from "./pr-merge-status";

const row = (patch: Partial<PrMergeRow> = {}): PrMergeRow => ({
  conversationId: "c",
  url: null,
  number: 12,
  state: "fixing",
  waitingKind: null,
  reason: null,
  autoFixes: 0,
  fixHeadCommit: null,
  ciSince: null,
  createdAt: 100,
  ...patch,
});

const pr = (patch: Partial<PrMergePullRequest> = {}): PrMergePullRequest => ({
  mergeable: "mergeable",
  checks: "passed",
  ...patch,
});

describe("PR の自動マージの状態の求め方", () => {
  it("fixing で PR がコンフリクトし CI も失敗しているときは cause を conflict にする", () => {
    expect(prMergeStatusFromRow(row(), pr({ mergeable: "conflicting", checks: "failed" }))).toEqual(
      { state: "fixing", number: 12, reason: null, cause: "conflict" },
    );
  });

  it("fixing で CI だけが失敗しているときは cause を checks_failed にする", () => {
    expect(prMergeStatusFromRow(row(), pr({ checks: "failed" }))).toEqual({
      state: "fixing",
      number: 12,
      reason: null,
      cause: "checks_failed",
    });
  });

  it("fixing で PR の値が無いか、コンフリクトも CI の失敗も当たらないときは cause を null にする", () => {
    expect(prMergeStatusFromRow(row(), null)).toEqual({
      state: "fixing",
      number: 12,
      reason: null,
      cause: null,
    });
    expect(prMergeStatusFromRow(row(), pr())).toEqual({
      state: "fixing",
      number: 12,
      reason: null,
      cause: null,
    });
  });

  it("fixing 以外の状態では PR がコンフリクトし CI も失敗していても cause を null にする", () => {
    expect(
      prMergeStatusFromRow(
        row({ state: "waiting_ci" }),
        pr({ mergeable: "conflicting", checks: "failed" }),
      ),
    ).toEqual({ state: "waiting_ci", number: 12, reason: null, cause: null });
  });

  it("waiting_human のときだけ reason を入れ、ほかの状態では null にする", () => {
    expect(
      prMergeStatusFromRow(
        row({ state: "waiting_human", reason: "PR のレビューが必要です。" }),
        null,
      ),
    ).toEqual({
      state: "waiting_human",
      number: 12,
      reason: "PR のレビューが必要です。",
      cause: null,
    });
    expect(prMergeStatusFromRow(row({ state: "waiting_ci", reason: "残った理由" }), null)).toEqual({
      state: "waiting_ci",
      number: 12,
      reason: null,
      cause: null,
    });
  });
});

describe("PR の自動マージの状態の文", () => {
  it.each([
    ["waiting_ci", 12, null, "PR #12 の CI を待っています"],
    ["waiting_ci", null, null, "PR の CI を待っています"],
    ["fixing", 12, "conflict", "PR #12 のコンフリクトを解いています"],
    ["fixing", 12, "checks_failed", "PR #12 の CI の失敗を直しています"],
    ["fixing", null, null, "PR を直しています"],
    ["merging", 12, null, "PR #12 をマージしています"],
    ["merging", null, null, "PR をマージしています"],
  ] as const)("%s (number %s, cause %s) は %s を出す", (state, number, cause, expected) => {
    expect(prMergeStateText({ state, number, reason: null, cause })).toBe(expected);
  });
});

describe("PR の自動マージの回る印", () => {
  it.each([
    ["creating", true],
    ["waiting_ci", false],
    ["fixing", true],
    ["merging", true],
    ["waiting_human", false],
  ] as const)("状態 %s の回る印は %s", (state, expected) => {
    expect(prMergeSpinning({ state, number: 12, reason: null, cause: null })).toBe(expected);
  });
});
