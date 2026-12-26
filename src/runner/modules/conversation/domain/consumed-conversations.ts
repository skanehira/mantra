export type CleanupResult = {
  conversations: number;
  images: number;
};

export type CleanupConversation = {
  id: string;
  kind: "chat" | "thread";
  parentId: string | null;
  closedAt: number | null;
  lastSeq: number;
  scannedThroughSeq: number | null;
};

export type CleanupCandidate = {
  conversationId: string;
  lessonId: string | null;
  discardReason: string | null;
};

export type CleanupLesson = {
  id: string;
  mergedInto: string | null;
  appliedAt: number | null;
  dismissedAt: number | null;
  terminalImprovement: boolean;
};

function lessonConsumed(
  lessonId: string,
  lessons: ReadonlyMap<string, CleanupLesson>,
  seen = new Set<string>(),
): boolean {
  if (seen.has(lessonId)) return false;
  seen.add(lessonId);
  const lesson = lessons.get(lessonId);
  if (!lesson) return false;
  if (lesson.mergedInto !== null) return lessonConsumed(lesson.mergedInto, lessons, seen);
  return lesson.appliedAt !== null || lesson.dismissedAt !== null || lesson.terminalImprovement;
}

export function selectDeletableConversationIds(
  conversations: readonly CleanupConversation[],
  candidates: readonly CleanupCandidate[],
  lessons: readonly CleanupLesson[],
): string[] {
  const byId = new Map(conversations.map((conversation) => [conversation.id, conversation]));
  const lessonById = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  const candidatesByConversation = new Map<string, CleanupCandidate[]>();
  for (const candidate of candidates) {
    const list = candidatesByConversation.get(candidate.conversationId) ?? [];
    list.push(candidate);
    candidatesByConversation.set(candidate.conversationId, list);
  }
  const closed = (conversation: CleanupConversation) =>
    conversation.kind === "chat"
      ? conversation.closedAt !== null
      : conversation.closedAt !== null ||
        (conversation.parentId !== null &&
          (byId.get(conversation.parentId)?.closedAt ?? null) !== null);
  const scanned = (conversation: CleanupConversation) =>
    conversation.lastSeq === 0 ||
    (conversation.scannedThroughSeq !== null &&
      conversation.scannedThroughSeq >= conversation.lastSeq);
  const consumed = new Set<string>();
  for (const conversation of conversations) {
    if (!closed(conversation) || !scanned(conversation)) continue;
    const list = candidatesByConversation.get(conversation.id) ?? [];
    if (
      list.every(
        (candidate) =>
          candidate.discardReason !== null ||
          (candidate.lessonId !== null && lessonConsumed(candidate.lessonId, lessonById)),
      )
    )
      consumed.add(conversation.id);
  }
  const childrenByParent = new Map<string, CleanupConversation[]>();
  for (const conversation of conversations) {
    if (conversation.kind !== "thread" || conversation.parentId === null) continue;
    const list = childrenByParent.get(conversation.parentId) ?? [];
    list.push(conversation);
    childrenByParent.set(conversation.parentId, list);
  }
  const selected = new Set<string>();
  for (const conversation of conversations) {
    if (conversation.kind !== "chat") continue;
    const children = childrenByParent.get(conversation.id) ?? [];
    if (consumed.has(conversation.id) && children.every((child) => consumed.has(child.id))) {
      selected.add(conversation.id);
      for (const child of children) selected.add(child.id);
    } else {
      for (const child of children)
        if (child.closedAt !== null && consumed.has(child.id)) selected.add(child.id);
    }
  }
  for (const conversation of conversations) {
    if (conversation.kind !== "thread") continue;
    if (conversation.parentId !== null && byId.has(conversation.parentId)) continue;
    if (conversation.closedAt !== null && consumed.has(conversation.id))
      selected.add(conversation.id);
  }
  return [...selected].sort();
}
