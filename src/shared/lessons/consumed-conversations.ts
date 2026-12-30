import type { LessonFields } from "../api/lessons";
import type { ConversationKind } from "../conversation/api";
import {
  decideConversationStage,
  isCompletedStage,
  type ConversationStage,
  type StagePullRequest,
} from "../activity/stage";
import { lessonStatus, type LessonProposal } from "./status";

export type CleanupConversation = {
  id: string;
  kind: ConversationKind;
  parentConversationId: string | null;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: boolean;
  closedAt: number | null;
  lastSeq: number;
  pullRequests: readonly StagePullRequest[];
};

export type CleanupScan = { conversationId: string; throughSeq: number };

export type CleanupCandidate = {
  conversationId: string;
  lessonId: string | null;
  discardReason: string | null;
  flagged: boolean;
  occurredAt: number;
  conversationStartedAt: number;
};

export type CleanupLesson = {
  id: string;
  kind: LessonFields["kind"];
  appliedAt: number | null;
  dismissedAt: number | null;
  mergedInto: string | null;
};

export type CleanupProposal = { lessonId: string; state: string };

export type ConsumedConversationInput = {
  conversations: readonly CleanupConversation[];
  scans: readonly CleanupScan[];
  candidates: readonly CleanupCandidate[];
  lessons: readonly CleanupLesson[];
  proposals: readonly CleanupProposal[];
};

function createJudgment(input: ConsumedConversationInput) {
  const conversations = new Map(input.conversations.map((item) => [item.id, item]));
  const scans = new Map(input.scans.map((item) => [item.conversationId, item.throughSeq]));
  const candidatesByConversation = new Map<string, CleanupCandidate[]>();
  for (const candidate of input.candidates) {
    const list = candidatesByConversation.get(candidate.conversationId);
    if (list) list.push(candidate);
    else candidatesByConversation.set(candidate.conversationId, [candidate]);
  }
  const lessons = new Map(input.lessons.map((lesson) => [lesson.id, lesson]));
  const finalLessonId = (id: string) => {
    const visited = new Set<string>();
    let current = id;
    while (!visited.has(current)) {
      visited.add(current);
      const mergedInto = lessons.get(current)?.mergedInto;
      if (!mergedInto) return current;
      current = mergedInto;
    }
    return current;
  };
  const evidence = new Map<
    string,
    {
      conversationId: string;
      flagged: boolean;
      occurredAt: number;
      conversationStartedAt: number;
    }[]
  >();
  for (const candidate of input.candidates) {
    if (candidate.lessonId === null) continue;
    const id = finalLessonId(candidate.lessonId);
    const list = evidence.get(id) ?? [];
    list.push({
      conversationId: candidate.conversationId,
      flagged: candidate.flagged,
      occurredAt: candidate.occurredAt,
      conversationStartedAt: candidate.conversationStartedAt,
    });
    evidence.set(id, list);
  }
  const proposals = new Map<string, LessonProposal[]>();
  for (const proposal of input.proposals) {
    const id = finalLessonId(proposal.lessonId);
    const list = proposals.get(id) ?? [];
    list.push({ state: proposal.state });
    proposals.set(id, list);
  }
  const lessonConsumed = (lessonId: string) => {
    const id = finalLessonId(lessonId);
    const lesson = lessons.get(id);
    if (!lesson) return false;
    const status = lessonStatus(
      {
        kind: lesson.kind,
        appliedAt: lesson.appliedAt,
        dismissedAt: lesson.dismissedAt,
        mergedInto: lesson.mergedInto,
      },
      evidence.get(id) ?? [],
      proposals.get(id) ?? [],
    );
    return status === "applied" || status === "dismissed";
  };
  const consumed = (conversationId: string) =>
    (candidatesByConversation.get(conversationId) ?? []).every(
      (candidate) =>
        candidate.discardReason !== null ||
        (candidate.lessonId !== null && lessonConsumed(candidate.lessonId)),
    );
  const extracted = (conversation: CleanupConversation) =>
    conversation.lastSeq === 0 ||
    (scans.has(conversation.id) && scans.get(conversation.id)! >= conversation.lastSeq);
  const completedChat = (conversation: CleanupConversation) =>
    isCompletedStage(
      decideConversationStage({
        conversation: {
          kind: conversation.kind,
          stage: conversation.stage,
          stageChangedAt: conversation.stageChangedAt,
          stageManual: conversation.stageManual,
        },
        pullRequests: conversation.pullRequests,
      }).stage,
    );
  const completed = (conversation: CleanupConversation) => {
    if (conversation.kind === "chat") return completedChat(conversation);
    if (conversation.closedAt !== null) return true;
    const parent =
      conversation.parentConversationId === null
        ? undefined
        : conversations.get(conversation.parentConversationId);
    return parent !== undefined && completedChat(parent);
  };
  const eligible = (conversation: CleanupConversation) =>
    completed(conversation) && extracted(conversation) && consumed(conversation.id);
  return { completed, extracted, consumed, eligible };
}

export function selectConsumedConversations(input: ConsumedConversationInput): string[] {
  const { eligible } = createJudgment(input);
  const selected = new Set<string>();
  const chats = input.conversations.filter((item) => item.kind === "chat");
  const chatIds = new Set(chats.map((item) => item.id));
  for (const chat of chats) {
    const threads = input.conversations.filter(
      (item) => item.kind === "thread" && item.parentConversationId === chat.id,
    );
    if (eligible(chat) && threads.every(eligible)) {
      selected.add(chat.id);
      for (const thread of threads) selected.add(thread.id);
    } else {
      for (const thread of threads)
        if (thread.closedAt !== null && eligible(thread)) selected.add(thread.id);
    }
  }
  for (const thread of input.conversations) {
    if (thread.kind !== "thread") continue;
    if (thread.parentConversationId !== null && chatIds.has(thread.parentConversationId)) continue;
    if (thread.closedAt !== null && eligible(thread)) selected.add(thread.id);
  }
  return [...selected].sort();
}

export function selectUnconsumedConversations(input: ConsumedConversationInput): string[] {
  const { completed, extracted, consumed } = createJudgment(input);
  return input.conversations
    .filter(
      (conversation) =>
        completed(conversation) && !(extracted(conversation) && consumed(conversation.id)),
    )
    .map((conversation) => conversation.id)
    .sort();
}
