import { describe, expect, it } from "vitest";
import {
  formatStageElapsed,
  formatTokenCount,
  formatTurnElapsed,
  filterConversationStatusCandidates,
  formatWorkDuration,
  resolveStage,
  stageCategory,
} from "./stage";

describe("作業の工程", () => {
  it("会話が無ければ応答を返し、番の始まりを工程の始まりにする", () => {
    expect(resolveStage({ turnStartedAt: 100 })).toEqual({
      stage: "reply",
      stageLabel: "応答",
      stageStartedAt: 100,
    });
  });
  it.each<["implement" | "design" | "reply", string, number]>([
    ["implement", "実装", 300],
    ["design", "設計", 300],
    ["reply", "応答", 300],
  ])(
    "会話の工程が %s なら、画面の工程の名前 %s と知らせた時刻を返す",
    (stage, stageLabel, startedAt) => {
      expect(
        resolveStage({
          turnStartedAt: 500,
          conversation: { stage, changedAt: 300 },
        }),
      ).toEqual({ stage, stageLabel, stageStartedAt: startedAt });
    },
  );
  it("会話の工程が空なら応答として扱い、始まりは番の始まりにする", () => {
    expect(
      resolveStage({ turnStartedAt: 500, conversation: { stage: null, changedAt: null } }),
    ).toEqual({ stage: "reply", stageLabel: "応答", stageStartedAt: 500 });
  });
  it("PR と merge 済みの画面の工程の名前を返す", () => {
    expect(
      resolveStage({
        turnStartedAt: 0,
        conversation: {
          stage: "implement",
          changedAt: 10,
          conversationStage: { stage: "pr", classification: "pr", start: 20 },
        },
      }),
    ).toEqual({ stage: "pr", stageLabel: "PR", stageStartedAt: 20 });
  });
});

describe("経過の書き方", () => {
  it.each([
    [59000, "1分未満"],
    [60000, "1分"],
    [3599999, "59分"],
    [3600000, "1時間0分"],
    [3660000, "1時間1分"],
  ])("経過 %i ms を境界に従って表す", (now, expected) => {
    expect(formatStageElapsed(0, { now: () => now })).toBe(expected);
  });
  it("開発者が始めた会話で AI が応答に戻したと知らせた工程は、応答に分類する", () => {
    expect(stageCategory("reply")).toBe("reply");
  });
  it.each([
    [59_999, "1分未満"],
    [60_000, "1分"],
    [3_599_999, "59分"],
    [3_600_000, "1時間0分"],
    [366_000_000, "101時間40分"],
  ])("作業にかかった時間 %i ms を %s と書く", (duration, expected) => {
    expect(formatWorkDuration(duration)).toBe(expected);
  });
  it("設計完了の工程を完了に分類し、画面の工程の名前を設計完了とする", () => {
    expect(stageCategory("design_completed")).toBe("done");
    expect(
      resolveStage({
        turnStartedAt: 0,
        conversation: { stage: "design_completed", changedAt: 10 },
      }),
    ).toEqual({ stage: "design_completed", stageLabel: "設計完了", stageStartedAt: 10 });
  });
  it.each([
    [-1, "0秒"],
    [59_999, "59秒"],
    [60_000, "1分0秒"],
    [3_599_999, "59分59秒"],
    [3_600_000, "1時間0分"],
  ])("番の経過 %i ms を境界に従って秒まで表す", (now, expected) => {
    expect(formatTurnElapsed(0, { now: () => now })).toBe(expected);
  });
  it.each([
    [999, "999"],
    [1000, "1.0k"],
    [2149, "2.1k"],
    [999_999, "999.9k"],
    [1_000_000, "1.0M"],
    [999_999_999, "999.9M"],
    [1_000_000_000, "1.0B"],
    [1_180_000_000, "1.1B"],
  ])("出力トークンの数 %i を %s と書く", (tokens, expected) => {
    expect(formatTokenCount(tokens)).toBe(expected);
  });
});

describe("ステータスの候補", () => {
  it("打った文字が空なら、表の値とカラムの名前を表の順にすべて返す", () => {
    expect(filterConversationStatusCandidates("")).toEqual([
      { value: "reply", column: "応答" },
      { value: "design", column: "設計" },
      { value: "design_review", column: "設計" },
      { value: "implement", column: "実装" },
      { value: "impl_review", column: "実装" },
      { value: "pending", column: "ペンディング" },
      { value: "done", column: "完了" },
    ]);
  });
  it("大文字と小文字を区別せずに値に含む候補を残し、値が打った文字で始まるものを先に、ほかを後に表の順で並べる", () => {
    expect(filterConversationStatusCandidates("P")).toEqual([
      { value: "pending", column: "ペンディング" },
      { value: "reply", column: "応答" },
      { value: "implement", column: "実装" },
      { value: "impl_review", column: "実装" },
    ]);
    expect(filterConversationStatusCandidates("review")).toEqual([
      { value: "design_review", column: "設計" },
      { value: "impl_review", column: "実装" },
    ]);
    expect(filterConversationStatusCandidates("IN")).toEqual([
      { value: "pending", column: "ペンディング" },
    ]);
    expect(filterConversationStatusCandidates("IM")).toEqual([
      { value: "implement", column: "実装" },
      { value: "impl_review", column: "実装" },
    ]);
  });
  it("当てはまる候補が無ければ空を返す", () => {
    expect(filterConversationStatusCandidates("zzz")).toEqual([]);
  });
});
