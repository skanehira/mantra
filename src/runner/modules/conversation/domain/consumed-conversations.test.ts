import { expect, it } from "vite-plus/test";
import {
  selectDeletableConversationIds,
  type CleanupCandidate,
  type CleanupConversation,
  type CleanupLesson,
} from "./consumed-conversations";

const chat = (id: string, overrides: Partial<CleanupConversation> = {}): CleanupConversation => ({
  id,
  kind: "chat",
  parentId: null,
  closedAt: 100,
  lastSeq: 5,
  scannedThroughSeq: 5,
  ...overrides,
});
const thread = (id: string, parentId: string, overrides: Partial<CleanupConversation> = {}) => ({
  ...chat(id, overrides),
  kind: "thread" as const,
  parentId,
});
const candidate = (
  conversationId: string,
  overrides: Partial<CleanupCandidate> = {},
): CleanupCandidate => ({
  conversationId,
  lessonId: "l1",
  discardReason: null,
  ...overrides,
});
const lesson = (id: string, overrides: Partial<CleanupLesson> = {}): CleanupLesson => ({
  id,
  mergedInto: null,
  appliedAt: null,
  dismissedAt: null,
  terminalImprovement: false,
  ...overrides,
});

it("閉じて教訓の抽出が終わり、候補が無いかすべて消費された会話を選ぶ", () => {
  expect(
    selectDeletableConversationIds(
      [chat("no-candidates"), chat("discarded"), chat("applied"), chat("dismissed")],
      [
        candidate("discarded", { discardReason: "重複" }),
        candidate("applied", { lessonId: "applied" }),
        candidate("dismissed", { lessonId: "dismissed" }),
      ],
      [lesson("applied", { appliedAt: 1 }), lesson("dismissed", { dismissedAt: 1 })],
    ),
  ).toEqual(["applied", "discarded", "dismissed", "no-candidates"]);
});

it("未抽出・候補の整理待ち・進行中の教訓・未閉鎖の会話は選ばない", () => {
  expect(
    selectDeletableConversationIds(
      [
        chat("unscanned", { scannedThroughSeq: null }),
        chat("behind", { scannedThroughSeq: 4 }),
        chat("pending"),
        chat("active"),
        chat("open", { closedAt: null }),
      ],
      [candidate("pending", { lessonId: null }), candidate("active", { lessonId: "active" })],
      [lesson("active")],
    ),
  ).toEqual([]);
});

it("まとめ先と改善案の状態で教訓が消費済みかを決める", () => {
  expect(
    selectDeletableConversationIds(
      [chat("merged-applied"), chat("merged-active"), chat("improvement-rejected"), chat("cycle")],
      [
        candidate("merged-applied", { lessonId: "old" }),
        candidate("merged-active", { lessonId: "old-active" }),
        candidate("improvement-rejected", { lessonId: "rejected" }),
        candidate("cycle", { lessonId: "a" }),
      ],
      [
        lesson("old", { mergedInto: "target" }),
        lesson("target", { appliedAt: 1 }),
        lesson("old-active", { mergedInto: "target-active" }),
        lesson("target-active"),
        lesson("rejected", { terminalImprovement: true }),
        lesson("a", { mergedInto: "b" }),
        lesson("b", { mergedInto: "a" }),
      ],
    ),
  ).toEqual(["improvement-rejected", "merged-applied"]);
});

it("スレッドに未消費の教訓が残るあいだは親の会話も選ばず、閉じたスレッドだけを選ぶ", () => {
  expect(
    selectDeletableConversationIds(
      [
        chat("family"),
        thread("child-consumed", "family", { closedAt: null }),
        thread("child-active", "family", { closedAt: null }),
        chat("parent-active"),
        thread("closed-thread", "parent-active"),
      ],
      [
        candidate("child-consumed", { lessonId: "applied" }),
        candidate("child-active", { lessonId: "active" }),
        candidate("parent-active", { lessonId: "active" }),
        candidate("closed-thread", { lessonId: "applied" }),
      ],
      [lesson("applied", { appliedAt: 1 }), lesson("active")],
    ),
  ).toEqual(["closed-thread"]);
});

it("親の会話が閉じていれば、閉じていないスレッドも親とまとめて選ぶ", () => {
  expect(
    selectDeletableConversationIds(
      [chat("family"), thread("child", "family", { closedAt: null })],
      [],
      [],
    ),
  ).toEqual(["child", "family"]);
});
