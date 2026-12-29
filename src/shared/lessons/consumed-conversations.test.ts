import { describe, expect, it } from "vite-plus/test";
import {
  selectConsumedConversations,
  selectUnconsumedConversations,
  type CleanupCandidate,
  type CleanupConversation,
  type CleanupLesson,
  type CleanupProposal,
  type CleanupScan,
  type ConsumedConversationInput,
} from "./consumed-conversations";

const chat = (id: string, values: Partial<CleanupConversation> = {}): CleanupConversation => ({
  id,
  kind: "chat",
  parentConversationId: null,
  stage: "done",
  stageChangedAt: 100,
  stageManual: false,
  closedAt: null,
  lastSeq: 1,
  pullRequests: [],
  ...values,
});
const thread = (id: string, parent: string, values: Partial<CleanupConversation> = {}) =>
  chat(id, {
    kind: "thread",
    parentConversationId: parent,
    stage: null,
    stageChangedAt: null,
    closedAt: 100,
    ...values,
  });
const scan = (conversationId: string, throughSeq = 1): CleanupScan => ({
  conversationId,
  throughSeq,
});
const candidate = (
  conversationId: string,
  values: Partial<CleanupCandidate> = {},
): CleanupCandidate => ({
  conversationId,
  lessonId: null,
  discardReason: null,
  flagged: false,
  occurredAt: 10,
  conversationStartedAt: 1,
  ...values,
});
const lesson = (id: string, values: Partial<CleanupLesson> = {}): CleanupLesson => ({
  id,
  kind: "scope",
  appliedAt: null,
  dismissedAt: null,
  mergedInto: null,
  ...values,
});
const proposal = (lessonId: string, state: string): CleanupProposal => ({ lessonId, state });
const select = (input: Partial<ConsumedConversationInput>) =>
  selectConsumedConversations({
    conversations: [],
    scans: [],
    candidates: [],
    lessons: [],
    proposals: [],
    ...input,
  });
const unconsumed = (input: Partial<ConsumedConversationInput>) =>
  selectUnconsumedConversations({
    conversations: [],
    scans: [],
    candidates: [],
    lessons: [],
    proposals: [],
    ...input,
  });

describe("過去の会話の削除の対象", () => {
  it("閉じていて教訓の抽出が済み、候補が無い会話は削除する", () => {
    expect(select({ conversations: [chat("a")], scans: [scan("a")] })).toEqual(["a"]);
  });

  it("記録が無い会話は教訓の抽出の記録が無くても削除する", () => {
    expect(select({ conversations: [chat("a", { lastSeq: 0 })] })).toEqual(["a"]);
  });

  it("設計完了の会話も削除する", () => {
    expect(
      select({
        conversations: [chat("a", { stage: "design_completed" })],
        scans: [scan("a")],
      }),
    ).toEqual(["a"]);
  });

  it.each([
    ["閉じていない", { stage: null, stageChangedAt: null }],
    ["取り下げた", { stage: "withdrawn" as const }],
    ["設計完了でない", { stage: "implement" as const }],
    [
      "open の PR がある",
      {
        pullRequests: [
          {
            number: 1,
            state: "open",
            isDraft: false,
            reviewDecision: "",
            reviewRequested: false,
            checks: null,
            mergedAt: null,
            fetchError: "",
          },
        ],
      },
    ],
    ["抽出の記録が無い", {}],
    ["抽出が最後まで届いていない", {}],
  ])("%s会話は削除しない", (_label, values) => {
    const conversation = chat("a", values);
    expect(
      select({
        conversations: [conversation],
        scans:
          _label === "抽出の記録が無い"
            ? []
            : [scan("a", _label === "抽出が最後まで届いていない" ? 0 : 1)],
      }),
    ).toEqual([]);
  });

  it.each([
    ["捨てた候補だけ", [candidate("a", { discardReason: "duplicate" })], [], []],
    ["applied の教訓", [candidate("a", { lessonId: "l" })], [lesson("l", { appliedAt: 50 })], []],
    [
      "dismissed の教訓",
      [candidate("a", { lessonId: "l" })],
      [lesson("l", { dismissedAt: 50 })],
      [],
    ],
    [
      "まとめ先が applied の教訓",
      [candidate("a", { lessonId: "l1" })],
      [lesson("l1", { mergedInto: "l2" }), lesson("l2", { appliedAt: 50 })],
      [],
    ],
    [
      "まとめ先をたどった applied の教訓",
      [candidate("a", { lessonId: "l1" })],
      [
        lesson("l1", { mergedInto: "l2" }),
        lesson("l2", { mergedInto: "l3" }),
        lesson("l3", { appliedAt: 50 }),
      ],
      [],
    ],
  ] as const)("候補が消費済み (%s) の会話は削除する", (_label, candidates, lessons, proposals) => {
    expect(
      select({
        conversations: [chat("a")],
        scans: [scan("a")],
        candidates,
        lessons,
        proposals,
      }),
    ).toEqual(["a"]);
  });

  it.each([
    ["教訓がまだ作られていない候補", [candidate("a")], [], []],
    ["ready の教訓", [candidate("a", { lessonId: "l", flagged: true })], [lesson("l")], []],
    ["提案中の教訓", [candidate("a", { lessonId: "l" })], [lesson("l")], [proposal("l", "open")]],
    [
      "再発した教訓",
      [candidate("a", { lessonId: "l", conversationStartedAt: 100 })],
      [lesson("l", { appliedAt: 50 })],
      [],
    ],
    [
      "まとめ先が消費済みでない教訓",
      [candidate("a", { lessonId: "l1" })],
      [lesson("l1", { mergedInto: "l2" }), lesson("l2")],
      [],
    ],
  ] as const)(
    "候補が消費済みでない (%s) 会話は削除しない",
    (_label, candidates, lessons, proposals) => {
      expect(
        select({
          conversations: [chat("a")],
          scans: [scan("a")],
          candidates,
          lessons,
          proposals,
        }),
      ).toEqual([]);
    },
  );

  it("親とすべてのスレッドが消せるなら、親とスレッドをまとめて削除する", () => {
    expect(
      select({
        conversations: [chat("p"), thread("t", "p")],
        scans: [scan("p"), scan("t")],
      }),
    ).toEqual(["p", "t"]);
  });

  it("スレッドに未消費の教訓が残るあいだは親を残し、自分で閉じて消費済みのスレッドだけを削除する", () => {
    expect(
      select({
        conversations: [
          chat("p"),
          thread("t1", "p", { closedAt: null }),
          thread("t2", "p", { closedAt: 100 }),
        ],
        scans: [scan("p"), scan("t1"), scan("t2")],
        candidates: [candidate("t1")],
      }),
    ).toEqual(["t2"]);
  });

  it("親が閉じていなければ、自分で閉じて消費済みのスレッドだけを削除する", () => {
    expect(
      select({
        conversations: [
          chat("p", { stage: null, stageChangedAt: null }),
          thread("t1", "p", { closedAt: 100 }),
          thread("t2", "p", { closedAt: null }),
        ],
        scans: [scan("p"), scan("t1"), scan("t2")],
      }),
    ).toEqual(["t1"]);
  });

  it("親の無い自分で閉じたスレッドも消費済みなら削除する", () => {
    expect(
      select({
        conversations: [thread("t", "missing", { closedAt: 100 })],
        scans: [scan("t")],
      }),
    ).toEqual(["t"]);
  });
});

describe("まだ消費していない会話の数", () => {
  it("閉じていて教訓の抽出が済んでいない会話は、抽出の記録が無いときも途中のときも数える", () => {
    expect(
      unconsumed({
        conversations: [chat("a"), chat("b")],
        scans: [scan("b", 0)],
      }),
    ).toEqual(["a", "b"]);
  });

  it("閉じていて教訓の抽出が済みでも、未消費の候補がある会話は数える", () => {
    expect(
      unconsumed({
        conversations: [chat("a"), chat("b")],
        scans: [scan("a"), scan("b")],
        candidates: [candidate("a"), candidate("b", { lessonId: "l", flagged: true })],
        lessons: [lesson("l")],
      }),
    ).toEqual(["a", "b"]);
  });

  it("閉じていて教訓の抽出が済み、候補がすべて消費済みの会話は数えない", () => {
    expect(
      unconsumed({
        conversations: [chat("a")],
        scans: [scan("a")],
        candidates: [
          candidate("a", { discardReason: "duplicate" }),
          candidate("a", { lessonId: "l" }),
        ],
        lessons: [lesson("l", { appliedAt: 50 })],
      }),
    ).toEqual([]);
  });

  it("記録が無い閉じた会話は教訓の抽出が済んでいるので数えない", () => {
    expect(unconsumed({ conversations: [chat("a", { lastSeq: 0 })] })).toEqual([]);
  });

  it("閉じていない会話と取り下げの会話は数えず、スレッドは親の会話が完了していれば完了とみなす", () => {
    expect(
      unconsumed({
        conversations: [
          chat("open", { stage: null, stageChangedAt: null }),
          chat("closed", { lastSeq: 0 }),
          thread("thread-open", "open", { closedAt: null, lastSeq: 0 }),
          thread("thread-closed", "closed", { closedAt: null, lastSeq: 1 }),
          chat("withdrawn", { stage: "withdrawn", lastSeq: 0 }),
        ],
      }),
    ).toEqual(["thread-closed"]);
  });

  it("親の会話とスレッドを 1 件ずつ判定し、親が消費済みでスレッドが未消費のときはスレッドだけを数える", () => {
    expect(
      unconsumed({
        conversations: [chat("p"), thread("t", "p")],
        scans: [scan("p")],
      }),
    ).toEqual(["t"]);
    expect(
      unconsumed({
        conversations: [chat("p"), thread("t", "p")],
        scans: [scan("t")],
      }),
    ).toEqual(["p"]);
  });
});
