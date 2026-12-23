import { describe, expect, it } from "vite-plus/test";
import {
  classifyStage,
  decideConversationStage,
  nextStageEvent,
  normalizedStage,
  shouldWriteReportedStage,
  type ConversationStageEventStage,
  type StageConversation,
  type StagePullRequest,
} from "./stage";

const chat = (values: Partial<StageConversation> = {}): StageConversation => ({
  kind: "chat",
  stage: null,
  stageChangedAt: null,
  closedAt: null,
  stageManual: false,
  ...values,
});

const pr = (values: Partial<StagePullRequest> = {}): StagePullRequest => ({
  number: 1,
  state: null,
  isDraft: false,
  reviewDecision: "",
  reviewRequested: false,
  checks: null,
  mergedAt: null,
  fetchError: "",
  ...values,
});

describe("会話の工程の決め方の表", () => {
  it.each([
    {
      name: "数える PR が無く、知らせが空なら応答",
      conversation: chat(),
      pullRequests: [],
      stageEvents: [],
      expected: { stage: "reply", classification: "reply", start: null },
    },
    {
      name: "数える PR が無く、知らせが implement なら implement",
      conversation: chat({ stage: "implement", stageChangedAt: 100 }),
      pullRequests: [],
      stageEvents: [],
      expected: { stage: "implement", classification: "implement", start: 100 },
    },
    {
      name: "merge 済みでない PR が 1 件以上あり、知らせが implement でも PR",
      conversation: chat({ stage: "implement", stageChangedAt: 100 }),
      pullRequests: [pr({ state: "open" })],
      stageEvents: [{ stage: "pr", at: 200 }],
      expected: { stage: "pr", classification: "pr", start: 200 },
    },
    {
      name: "merge 済みでない PR が 1 件以上あり、知らせが空でも PR",
      conversation: chat(),
      pullRequests: [pr({ state: null })],
      stageEvents: [],
      expected: { stage: "pr", classification: "pr", start: null },
    },
    {
      name: "数える PR がすべて merge 済みで、知らせが merged_at より後なら知らせた工程",
      conversation: chat({ stage: "design", stageChangedAt: 300 }),
      pullRequests: [pr({ state: "merged", mergedAt: 200 })],
      stageEvents: [{ stage: "merged", at: 200 }],
      expected: { stage: "design", classification: "design", start: 300 },
    },
    {
      name: "数える PR がすべて merge 済みで、知らせが merged_at と同じ時刻なら merge 済み",
      conversation: chat({ stage: "design", stageChangedAt: 200 }),
      pullRequests: [pr({ state: "merged", mergedAt: 200 })],
      stageEvents: [{ stage: "merged", at: 200 }],
      expected: { stage: "merged", classification: "pr", start: 200 },
    },
    {
      name: "数える PR がすべて merge 済みで、知らせが無ければ merge 済み",
      conversation: chat(),
      pullRequests: [pr({ state: "merged", mergedAt: 200 })],
      stageEvents: [{ stage: "merged", at: 210 }],
      expected: { stage: "merged", classification: "pr", start: 210 },
    },
    {
      name: "数える PR がすべて merge 済みで、保存した工程が done なら done",
      conversation: chat({ stage: "done", stageChangedAt: 100 }),
      pullRequests: [pr({ state: "merged", mergedAt: 200 })],
      stageEvents: [{ stage: "done", at: 100 }],
      expected: { stage: "done", classification: "done", start: 100 },
    },
    {
      name: "数える PR がすべて merge 済みで、保存した工程が design_completed なら design_completed",
      conversation: chat({ stage: "design_completed", stageChangedAt: 100 }),
      pullRequests: [pr({ state: "merged", mergedAt: 200 })],
      stageEvents: [{ stage: "design_completed", at: 100 }],
      expected: { stage: "design_completed", classification: "done", start: 100 },
    },
    {
      name: "merge 済みでない PR が 1 件以上あり、保存した工程が done でも PR",
      conversation: chat({ stage: "done", stageChangedAt: 100 }),
      pullRequests: [pr({ state: "open" })],
      stageEvents: [{ stage: "pr", at: 200 }],
      expected: { stage: "pr", classification: "pr", start: 200 },
    },
    {
      name: "merge されずに閉じた PR と not_found は数えない",
      conversation: chat({ stage: "implement", stageChangedAt: 100 }),
      pullRequests: [pr({ state: "closed" }), pr({ state: "not_found" })],
      stageEvents: [],
      expected: { stage: "implement", classification: "implement", start: 100 },
    },
    {
      name: "手動で設定した印があり、open の PR があっても保存した工程を返す",
      conversation: chat({ stage: "pending", stageChangedAt: 100, stageManual: true }),
      pullRequests: [pr({ state: "open" })],
      stageEvents: [{ stage: "pr", at: 200 }],
      expected: { stage: "pending", classification: "pending", start: 100 },
    },
    {
      name: "open の PR と merge 済みの PR が混ざれば PR",
      conversation: chat(),
      pullRequests: [
        pr({ number: 1, state: "merged", mergedAt: 100 }),
        pr({ number: 2, state: "open" }),
      ],
      stageEvents: [{ stage: "pr", at: 150 }],
      expected: { stage: "pr", classification: "pr", start: 150 },
    },
  ])("$name", ({ conversation, pullRequests, stageEvents, expected }) => {
    expect(decideConversationStage({ conversation, pullRequests, stageEvents })).toEqual(expected);
  });

  it("スレッドは AI が知らせる工程だけを返す", () => {
    expect(
      decideConversationStage({
        conversation: chat({ kind: "thread", stage: "reply", stageChangedAt: 10 }),
        pullRequests: [pr({ state: "open" })],
        stageEvents: [],
      }),
    ).toEqual({ stage: "reply", classification: "reply", start: 10 });
  });

  it.each<[ConversationStageEventStage, string]>([
    ["reply", "reply"],
    ["design", "design"],
    ["design_review", "design"],
    ["implement", "implement"],
    ["impl_review", "implement"],
    ["done", "done"],
    ["pending", "pending"],
    ["pr", "pr"],
    ["merged", "pr"],
  ])("工程 %s は分類 %s になる", (stage, classification) => {
    expect(classifyStage(stage)).toBe(classification);
  });
});

describe("工程の知らせを書くかの判定", () => {
  it("同じ工程で閉じておらず、stage_changed_at より後に merge された PR が無ければ書かない", () => {
    expect(
      shouldWriteReportedStage({
        current: { stage: "implement", closedAt: null, stageChangedAt: 100, stageManual: false },
        reported: "implement",
        pullRequests: [],
      }),
    ).toBe(false);
  });

  it("空の工程に reply を知らせても書かない", () => {
    expect(
      shouldWriteReportedStage({
        current: { stage: null, closedAt: null, stageChangedAt: null, stageManual: false },
        reported: "reply",
        pullRequests: [],
      }),
    ).toBe(false);
  });

  it("工程が違えば書く", () => {
    expect(
      shouldWriteReportedStage({
        current: { stage: "implement", closedAt: null, stageChangedAt: 100, stageManual: false },
        reported: "impl_review",
        pullRequests: [],
      }),
    ).toBe(true);
  });

  it("閉じていれば同じ工程でも書く", () => {
    expect(
      shouldWriteReportedStage({
        current: { stage: "implement", closedAt: 50, stageChangedAt: 100, stageManual: false },
        reported: "implement",
        pullRequests: [],
      }),
    ).toBe(true);
  });

  it("stage_changed_at より後に merge された PR があれば同じ工程でも書く", () => {
    expect(
      shouldWriteReportedStage({
        current: { stage: "implement", closedAt: null, stageChangedAt: 100, stageManual: false },
        reported: "implement",
        pullRequests: [pr({ state: "merged", mergedAt: 200 })],
      }),
    ).toBe(true);
  });

  it("merge の時刻が stage_changed_at と同じなら書かない", () => {
    expect(
      shouldWriteReportedStage({
        current: { stage: "implement", closedAt: null, stageChangedAt: 200, stageManual: false },
        reported: "implement",
        pullRequests: [pr({ state: "merged", mergedAt: 200 })],
      }),
    ).toBe(false);
  });

  it("完了の工程の会話に別の工程を知らせると書く", () => {
    expect(
      shouldWriteReportedStage({
        current: { stage: "done", closedAt: null, stageChangedAt: 100, stageManual: false },
        reported: "design",
        pullRequests: [],
      }),
    ).toBe(true);
  });

  it("手動で設定した印が付いていれば、同じ工程でも書く", () => {
    expect(
      shouldWriteReportedStage({
        current: { stage: "implement", closedAt: null, stageChangedAt: 100, stageManual: true },
        reported: "implement",
        pullRequests: [],
      }),
    ).toBe(true);
  });
});

describe("工程の移り変わりの記録の判定", () => {
  it.each<
    [
      ConversationStageEventStage | null,
      ConversationStageEventStage,
      ConversationStageEventStage | null,
    ]
  >([
    [null, "reply", null],
    [null, "design", "design"],
    ["design", "design", null],
    ["design", "implement", "implement"],
    ["implement", "pr", "pr"],
    ["pr", "merged", "merged"],
    ["merged", "reply", "reply"],
  ])("最後の記録 %s に %s を求めると %s を足すか決める", (previous, decided, expected) => {
    expect(nextStageEvent(previous, decided)).toBe(expected);
  });
});

it("空の工程を比べるときは reply として扱う", () => {
  expect(normalizedStage(null)).toBe("reply");
  expect(normalizedStage("design")).toBe("design");
});
