import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { conversationStageEventStages } from "../../../../shared/activity/stage";
import { reasonSchema } from "../../../../shared/inbox/schema";
import { startsMergeApprovalNotification, startsNotification } from "./notification";

test.prop([
  fc.constantFrom(undefined, "working" as const),
  fc.constantFrom("decision" as const, "instruction" as const),
  fc.constantFrom(
    ...reasonSchema.options.filter((reason) => reason !== "thread" && reason !== "stopped_by_user"),
  ),
])("一覧に無いか作業中の対象が通知できる待ち状態に入ると知らせる", (previous, section, reason) => {
  expect(startsNotification(previous, { section, reason, unread: true })).toBe(true);
});

it.each([
  {
    previous: "instruction",
    section: "decision",
    reason: "question",
    unread: true,
    expected: true,
  },
  {
    previous: "decision",
    section: "instruction",
    reason: "turn_ended",
    unread: true,
    expected: false,
  },
  {
    previous: "decision",
    section: "decision",
    reason: "permission",
    unread: true,
    expected: false,
  },
  {
    previous: "working",
    section: "working",
    reason: "working",
    unread: true,
    expected: false,
  },
  {
    previous: "working",
    section: "instruction",
    reason: "stopped_by_user",
    unread: true,
    expected: false,
  },
  {
    previous: "working",
    section: "decision",
    reason: "thread",
    unread: true,
    expected: false,
  },
  {
    previous: undefined,
    section: "decision",
    reason: "restarted",
    unread: true,
    alreadyObserved: true,
    expected: false,
  },
  {
    previous: "working",
    section: "instruction",
    reason: "turn_ended",
    unread: false,
    expected: false,
  },
] as const)(
  "通知の条件 $previous → $section $reason $unread",
  ({ previous, section, reason, unread, expected, alreadyObserved }) => {
    expect(startsNotification(previous, { section, reason, unread }, alreadyObserved)).toBe(
      expected,
    );
  },
);

it.each([
  {
    name: "工程が PR の会話は、既読 (unread が偽) でも指示待ちや判断待ちに入ると知らせる",
    previous: undefined,
    row: {
      section: "instruction" as const,
      reason: "turn_ended" as const,
      unread: false,
    },
    options: { isPrStage: true },
    expected: true,
  },
  {
    name: "工程が PR でない会話は、既読 (unread が偽) なら知らせない",
    previous: undefined,
    row: {
      section: "instruction" as const,
      reason: "turn_ended" as const,
      unread: false,
    },
    options: { isPrStage: false },
    expected: false,
  },
  {
    name: "pr_waiting から指示待ちに戻った row は、既読で stopped_by_user でも知らせる",
    previous: "working" as const,
    row: {
      section: "instruction" as const,
      reason: "stopped_by_user" as const,
      unread: false,
    },
    options: { prWaitingToInstruction: true },
    expected: true,
  },
  {
    name: "pr_waiting から pr_waiting のままなら知らせない",
    previous: "working" as const,
    row: {
      section: "working" as const,
      reason: "pr_waiting" as const,
      unread: false,
    },
    options: { prWaitingToInstruction: false },
    expected: false,
  },
])("$name", ({ previous, row, options, expected }) => {
  expect(startsNotification(previous, row, false, options)).toBe(expected);
});

it("マージ承認待ちの通知は、出さない条件を 1 つでも満たせば出さず、どれも満たさなければ出す", () => {
  const state = (mask: number) => ({
    closed: (mask & 1) !== 0,
    stageManual: (mask & 2) !== 0,
    stage: (mask & 4) !== 0 ? ("implement" as const) : ("merge_approval" as const),
    hasMerge: (mask & 8) !== 0,
    hasPrMerge: (mask & 16) !== 0,
    hasSection: (mask & 32) !== 0,
    stoppedByUser: (mask & 64) !== 0,
  });
  expect(
    Array.from({ length: 128 }, (_, mask) => startsMergeApprovalNotification(state(mask))),
  ).toEqual(Array.from({ length: 128 }, (_, mask) => mask === 0));
});

test.prop([fc.constantFrom(...conversationStageEventStages)])(
  "求めた工程がマージ承認でなければ、マージ承認待ちの通知を出さない",
  (stage) => {
    expect(
      startsMergeApprovalNotification({
        closed: false,
        stageManual: false,
        stage,
        hasMerge: false,
        hasPrMerge: false,
        hasSection: false,
        stoppedByUser: false,
      }),
    ).toBe(stage === "merge_approval");
  },
);
