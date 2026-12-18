import { describe, expect, it } from "vite-plus/test";
import { boardPlacement, urgentStage } from "./board";

describe("ボードのカラムと記号", () => {
  it.each([
    [
      { section: "decision", reason: "question" },
      { category: "reply", closed: false },
      "urgent",
      "decision",
    ],
    [
      { section: "decision", reason: "restarted" },
      { category: "implement", closed: false },
      "urgent",
      "decision",
    ],
    [
      { section: "instruction", reason: "turn_ended" },
      { category: "design", closed: false },
      "urgent",
      "instruction",
    ],
    [
      { section: "working", reason: "pr_waiting" },
      { category: "pr", closed: false },
      "pr",
      "waiting",
    ],
    [
      { section: "working", reason: "working" },
      { category: "design", closed: false },
      "design",
      "working",
    ],
    [
      { section: "working", reason: "working" },
      { category: "implement", closed: false },
      "implement",
      "working",
    ],
    [{ section: "working", reason: "working" }, { category: "pr", closed: false }, "pr", "working"],
    [
      { section: "working", reason: "working" },
      { category: "done", closed: false },
      "done",
      "working",
    ],
  ] as const)(
    "開いた会話のセクション %j のカードは %s のカラムに記号 %s で出る",
    (placement, conversation, column, sign) => {
      expect(boardPlacement(placement, conversation)).toEqual({ column, sign });
    },
  );
  it("セクションが無い開いた会話は、工程の分類が完了なら完了のカラムに完了として出す", () => {
    expect(boardPlacement(null, { category: "done", closed: false })).toEqual({
      column: "done",
      sign: "done",
    });
  });
  it.each(["pr", "implement", "done"] as const)(
    "閉じた会話で工程の分類が %s なら、完了のカラムに完了として出す",
    (category) => {
      expect(boardPlacement(null, { category, closed: true })).toEqual({
        column: "done",
        sign: "done",
      });
    },
  );
  it.each(["reply", "design"] as const)(
    "閉じた会話で工程の分類が %s なら、ボードに出さない",
    (category) => {
      expect(boardPlacement(null, { category, closed: true })).toBeNull();
    },
  );
});

describe("要対応のカードの止まっている工程", () => {
  it.each([
    ["reply", "応答"],
    ["design", "設計"],
    ["design_review", "設計レビュー"],
    ["implement", "実装"],
    ["impl_review", "実装レビュー"],
    ["pr", "PR"],
    ["merged", "merge 済み"],
  ] as const)("工程 %s の会話のカードは %s と出す", (stage, expected) => {
    expect(urgentStage(stage)).toBe(expected);
  });
});
