import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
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

const ids = ["a", "b", "c"] as const;

const inputArbitrary: fc.Arbitrary<ConsumedConversationInput> = fc
  .array(
    fc.record({
      kind: fc.constantFrom<"chat" | "thread">("chat", "thread"),
      parentIndex: fc.option(fc.integer({ min: 0, max: ids.length - 1 }), { nil: null }),
      closedAt: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
      lastSeq: fc.integer({ min: 0, max: 3 }),
    }),
    { minLength: 1, maxLength: ids.length },
  )
  .chain((raw) => {
    const conversations: CleanupConversation[] = raw.map((item, index) => ({
      id: ids[index]!,
      kind: item.kind,
      parentConversationId: item.parentIndex === null ? null : ids[item.parentIndex]!,
      stage: item.kind === "chat" ? "done" : null,
      stageChangedAt: item.kind === "chat" ? 100 : null,
      stageManual: false,
      closedAt: item.kind === "thread" ? item.closedAt : null,
      lastSeq: item.lastSeq,
      pullRequests: [],
    }));
    const maxIndex = conversations.length - 1;
    const scans = fc.array(
      fc.record({
        index: fc.integer({ min: 0, max: maxIndex }),
        throughSeq: fc.integer({ min: 0, max: 3 }),
      }),
      { maxLength: 3 },
    );
    const candidates = fc.array(
      fc.record({
        index: fc.integer({ min: 0, max: maxIndex }),
        lessonId: fc.option(fc.constantFrom("l1", "l2"), { nil: null }),
        discardReason: fc.option(fc.constant("duplicate"), { nil: null }),
        flagged: fc.boolean(),
        occurredAt: fc.integer({ min: 0, max: 5 }),
        conversationStartedAt: fc.integer({ min: 0, max: 5 }),
      }),
      { maxLength: 3 },
    );
    const lessons = fc.array(
      fc.record({
        id: fc.constantFrom("l1", "l2"),
        appliedAt: fc.option(fc.integer({ min: 0, max: 5 }), { nil: null }),
        dismissedAt: fc.option(fc.integer({ min: 0, max: 5 }), { nil: null }),
        mergedInto: fc.option(fc.constantFrom("l1", "l2"), { nil: null }),
      }),
      { maxLength: 2 },
    );
    const proposals = fc.array(
      fc.record({
        lessonId: fc.constantFrom("l1", "l2"),
        state: fc.constantFrom("open", "adopted", "applying", "applied", "rejected"),
      }),
      { maxLength: 2 },
    );
    return fc.record({
      conversations: fc.constant(conversations),
      scans,
      candidates,
      lessons,
      proposals,
    });
  })
  .map(({ conversations, scans, candidates, lessons, proposals }): ConsumedConversationInput => ({
    conversations,
    scans: scans.map((item): CleanupScan => ({
      conversationId: conversations[item.index]!.id,
      throughSeq: item.throughSeq,
    })),
    candidates: candidates.map((item): CleanupCandidate => ({
      conversationId: conversations[item.index]!.id,
      lessonId: item.lessonId,
      discardReason: item.discardReason,
      flagged: item.flagged,
      occurredAt: item.occurredAt,
      conversationStartedAt: item.conversationStartedAt,
    })),
    lessons: lessons.map((item): CleanupLesson => ({
      id: item.id,
      kind: "scope",
      appliedAt: item.appliedAt,
      dismissedAt: item.dismissedAt,
      mergedInto: item.mergedInto,
    })),
    proposals: proposals.map((item): CleanupProposal => item),
  }));

const isCompleted = (conversation: CleanupConversation) =>
  conversation.stage === "done" || conversation.stage === "design_completed";
const isClosed = (input: ConsumedConversationInput, conversation: CleanupConversation) => {
  if (conversation.kind === "chat") return isCompleted(conversation);
  if (conversation.closedAt !== null) return true;
  const parent =
    conversation.parentConversationId === null
      ? undefined
      : input.conversations.find((item) => item.id === conversation.parentConversationId);
  return parent !== undefined && isCompleted(parent);
};

const isExtracted = (scans: ReadonlyMap<string, number>, conversation: CleanupConversation) =>
  conversation.lastSeq === 0 ||
  (scans.has(conversation.id) && scans.get(conversation.id)! >= conversation.lastSeq);

test.prop([
  fc.integer({ min: 1, max: 3 }),
  fc.option(fc.integer({ min: 0, max: 2 }), { nil: null }),
  fc.boolean(),
])(
  "閉じていて教訓の抽出が済んでいない会話は数え、済んでいれば数えない",
  (lastSeq, throughSeq, parentClosed) => {
    const conversation: CleanupConversation = parentClosed
      ? {
          id: "t",
          kind: "thread",
          parentConversationId: "p",
          stage: null,
          stageChangedAt: null,
          stageManual: false,
          closedAt: null,
          lastSeq,
          pullRequests: [],
        }
      : {
          id: "a",
          kind: "chat",
          parentConversationId: null,
          stage: "done",
          stageChangedAt: 100,
          stageManual: false,
          closedAt: null,
          lastSeq,
          pullRequests: [],
        };
    const input: ConsumedConversationInput = {
      conversations: parentClosed
        ? [
            {
              id: "p",
              kind: "chat",
              parentConversationId: null,
              stage: "done",
              stageChangedAt: 100,
              stageManual: false,
              closedAt: null,
              lastSeq: 0,
              pullRequests: [],
            },
            conversation,
          ]
        : [conversation],
      scans: throughSeq === null ? [] : [{ conversationId: conversation.id, throughSeq }],
      candidates: [],
      lessons: [],
      proposals: [],
    };
    const extracted = throughSeq !== null && throughSeq >= lastSeq;
    expect(selectUnconsumedConversations(input)).toEqual(extracted ? [] : [conversation.id]);
  },
);

test.prop([fc.boolean()])(
  "閉じていて教訓の抽出が済んでいても、未消費の候補がある会話は数える",
  (withLesson) => {
    const input: ConsumedConversationInput = {
      conversations: [
        {
          id: "a",
          kind: "chat",
          parentConversationId: null,
          stage: "done",
          stageChangedAt: 100,
          stageManual: false,
          closedAt: null,
          lastSeq: 0,
          pullRequests: [],
        },
      ],
      scans: [],
      candidates: [
        {
          conversationId: "a",
          lessonId: withLesson ? "l" : null,
          discardReason: null,
          flagged: true,
          occurredAt: 1,
          conversationStartedAt: 0,
        },
      ],
      lessons: withLesson
        ? [
            {
              id: "l",
              kind: "scope",
              appliedAt: null,
              dismissedAt: null,
              mergedInto: null,
            },
          ]
        : [],
      proposals: [],
    };
    expect(selectUnconsumedConversations(input)).toEqual(["a"]);
  },
);

test.prop([inputArbitrary])(
  "削除の対象に選ばれた会話は数えず、閉じていない会話も数えない",
  (input) => {
    const unconsumed = new Set(selectUnconsumedConversations(input));
    for (const id of selectConsumedConversations(input)) expect(unconsumed.has(id)).toBe(false);
    for (const conversation of input.conversations) {
      if (!isClosed(input, conversation)) expect(unconsumed.has(conversation.id)).toBe(false);
    }
  },
);

test.prop([inputArbitrary])(
  "閉じていて教訓の抽出が済んでいない会話は数え、抽出が済んで候補が無い会話は数えない",
  (input) => {
    const unconsumed = new Set(selectUnconsumedConversations(input));
    const scans = new Map(input.scans.map((item) => [item.conversationId, item.throughSeq]));
    const withCandidates = new Set(input.candidates.map((item) => item.conversationId));
    for (const conversation of input.conversations) {
      if (!isClosed(input, conversation)) continue;
      const extracted = isExtracted(scans, conversation);
      if (!extracted) expect(unconsumed.has(conversation.id)).toBe(true);
      if (extracted && !withCandidates.has(conversation.id))
        expect(unconsumed.has(conversation.id)).toBe(false);
    }
  },
);
