import { describe, expect, it } from "vite-plus/test";
import { mergeElapsed, mergePhaseText, mergeStatusFromRow } from "./merge-status";

const row = (patch: Partial<Parameters<typeof mergeStatusFromRow>[0]> = {}) => ({
  mergingStartedAt: null,
  mergedAt: null,
  mergePhase: null,
  mergeIssue: null,
  mergeError: null,
  mergeFailedIssues: [],
  ...patch,
});

describe("マージの状態の求め方", () => {
  it("merging_started_at があれば、開始時刻と段階と issue の番号を持つ merging になる", () => {
    expect(
      mergeStatusFromRow(
        row({ mergingStartedAt: 1000, mergePhase: "closing_issues", mergeIssue: 12 }),
      ),
    ).toEqual({ state: "merging", startedAt: 1000, phase: "closing_issues", issue: 12 });
  });

  it("merged_at が入っていても merging_started_at があれば merging のままにする", () => {
    expect(
      mergeStatusFromRow(
        row({ mergingStartedAt: 1000, mergedAt: 2000, mergePhase: "pushing", mergeIssue: null }),
      ),
    ).toEqual({ state: "merging", startedAt: 1000, phase: "pushing", issue: null });
  });

  it("merging_started_at が無く、merged_at が空で merge_error があれば failed になる", () => {
    expect(mergeStatusFromRow(row({ mergeError: "マージできませんでした。理由" }))).toEqual({
      state: "failed",
      error: "マージできませんでした。理由",
    });
  });

  it("merged_at があれば merge_error が残っていても merged になり、閉じられなかった issue を持つ", () => {
    expect(
      mergeStatusFromRow(
        row({ mergedAt: 2000, mergeError: "失敗しました", mergeFailedIssues: [12] }),
      ),
    ).toEqual({ state: "merged", failedIssues: [12] });
  });

  it("merged_at があり merge_failed_issues が無ければ failedIssues は空配列になる", () => {
    expect(mergeStatusFromRow(row({ mergedAt: 2000 }))).toEqual({
      state: "merged",
      failedIssues: [],
    });
  });

  it("列に並んでいて位置があれば queued になる", () => {
    expect(mergeStatusFromRow(row(), 2)).toEqual({ state: "queued", position: 2 });
  });

  it("merging_started_at も merged_at も merge_error も queued の位置も無ければ状態を出さない", () => {
    expect(mergeStatusFromRow(row())).toBeNull();
  });

  it("failed と queued が同時に当たるときは failed を出す", () => {
    expect(mergeStatusFromRow(row({ mergeError: "失敗しました" }), 2)).toEqual({
      state: "failed",
      error: "失敗しました",
    });
  });
});

describe("マージの段階の文と経過", () => {
  it.each([
    ["preparing", null, "既定ブランチに反映しています"],
    ["pushing", null, "origin へ push しています"],
    ["closing_issues", 12, "issue #12 を閉じています"],
  ] as const)("段階 %s は %s を出す", (phase, issue, expected) => {
    expect(mergePhaseText(phase, issue)).toBe(expected);
  });

  it.each([
    [1000, 60_000, "59秒"],
    [1000, 61_000, "1分0秒"],
    [1000, 66_000, "1分5秒"],
  ])("開始時刻 %i から %i までの経過は %s と書く", (startedAt, now, expected) => {
    expect(mergeElapsed(startedAt, now)).toBe(expected);
  });
});
