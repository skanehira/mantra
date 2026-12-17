export const STAGE_LABELS = {
  reply: "応答",
  triage: "精査",
  design: "設計",
  design_review: "設計レビュー",
  implement: "実装",
  impl_review: "実装レビュー",
  review: "レビュー",
  pr: "PR",
  ci: "CI 待ち",
  ci_fix: "CI の修正",
  merge: "merge",
  merged: "merge 済み",
} as const;
export type Stage = keyof typeof STAGE_LABELS;
export const stages = Object.keys(STAGE_LABELS) as [Stage, ...Stage[]];
export type ActivityEvent = { type: string; payload: unknown; createdAt: number };
export const conversationStages = [
  "reply",
  "design",
  "design_review",
  "implement",
  "impl_review",
] as const;
export type ConversationStage = (typeof conversationStages)[number];
export const conversationStageEventStages = [...conversationStages, "pr", "merged"] as const;
export type ConversationStageEventStage = (typeof conversationStageEventStages)[number];
export const stageTriggers = ["report", "pull_request", "reopen"] as const;
export type StageTrigger = (typeof stageTriggers)[number];
export type StageCategory = "reply" | "design" | "implement" | "pr" | "done";

export const conversationStageLabels: Record<ConversationStageEventStage, string> = {
  reply: "応答",
  design: "設計",
  design_review: "設計レビュー",
  implement: "実装",
  impl_review: "実装レビュー",
  pr: "PR",
  merged: "merge 済み",
};

export const conversationStagePromptValues = "reply・design・design_review・implement・impl_review";
export const invalidConversationStageMessage = `工程は ${conversationStagePromptValues} のどれかを指定してください`;

export type StageConversation = {
  kind: string;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  closedAt: number | null;
};

export type StagePullRequest = {
  number: number;
  state: string | null;
  isDraft: boolean;
  reviewDecision: string;
  reviewRequested: boolean;
  checks: string | null;
  mergedAt: number | null;
  fetchError: string;
};

export type ConversationStageValue = ConversationStageEventStage;

export type DecidedConversationStage = {
  stage: ConversationStageValue;
  classification: StageCategory;
  start: number | null;
};

export type StageHistoryRow = {
  stage: string;
  at: number;
};

export function countsPullRequest(pr: Pick<StagePullRequest, "state">): boolean {
  return pr.state !== "closed" && pr.state !== "not_found";
}

export function decideConversationStage(input: {
  conversation: StageConversation;
  pullRequests: readonly StagePullRequest[];
  stageEvents: readonly StageHistoryRow[];
}): DecidedConversationStage {
  const { conversation, pullRequests, stageEvents } = input;
  const own = (conversation.stage ?? "reply") as ConversationStageValue;
  const ownStart = conversation.stage === null ? null : conversation.stageChangedAt;
  if (conversation.kind !== "chat")
    return { stage: own, classification: classifyStage(own), start: ownStart };
  const counted = pullRequests.filter(countsPullRequest);
  if (counted.length === 0)
    return { stage: own, classification: classifyStage(own), start: ownStart };
  const allMerged = counted.every((pr) => pr.state === "merged");
  if (!allMerged) {
    const last = stageEvents.findLast((event) => event.stage === "pr");
    return { stage: "pr", classification: "pr", start: last?.at ?? conversation.stageChangedAt };
  }
  const latestMerge = Math.max(...counted.map((pr) => pr.mergedAt ?? 0));
  if (conversation.stageChangedAt !== null && conversation.stageChangedAt > latestMerge)
    return { stage: own, classification: classifyStage(own), start: ownStart };
  const last = stageEvents.findLast((event) => event.stage === "merged");
  return { stage: "merged", classification: "done", start: last?.at ?? latestMerge };
}

export function classifyStage(stage: ConversationStageEventStage | null): StageCategory {
  if (stage === null || stage === "reply") return "reply";
  if (stage === "design" || stage === "design_review") return "design";
  if (stage === "implement" || stage === "impl_review") return "implement";
  if (stage === "pr") return "pr";
  return "done";
}

export function stageCategory(stage: ConversationStage | null): StageCategory {
  return classifyStage(stage);
}

export function normalizedStage(stage: ConversationStage | null): ConversationStage {
  return stage ?? "reply";
}

export function shouldWriteReportedStage(input: {
  current: {
    stage: ConversationStage | null;
    closedAt: number | null;
    stageChangedAt: number | null;
  };
  reported: ConversationStage;
  pullRequests: readonly StagePullRequest[];
}): boolean {
  const { current, reported, pullRequests } = input;
  const mergedAfter = pullRequests.some(
    (pr) =>
      pr.state === "merged" &&
      (current.stageChangedAt === null || (pr.mergedAt ?? 0) > current.stageChangedAt),
  );
  return !(
    normalizedStage(current.stage) === reported &&
    current.closedAt === null &&
    !mergedAfter
  );
}

export function nextStageEvent(
  previous: ConversationStageEventStage | null,
  decided: ConversationStageValue,
): ConversationStageEventStage | null {
  return (previous ?? "reply") === decided ? null : decided;
}

export function resolveStage(input: {
  issueState: string | null;
  events: readonly ActivityEvent[];
  turnStartedAt: number;
  conversation?: {
    stage: ConversationStage | null;
    changedAt: number | null;
    conversationStage?: DecidedConversationStage;
  };
}): { stage: Stage; stageLabel: string; stageStartedAt: number } {
  const { issueState, events, turnStartedAt, conversation } = input;
  const changes = events.filter((event) => event.type === "state_changed");
  const entered = changes.findLast((event) => objectOf(event.payload).to === issueState);
  const enteredAt = entered?.createdAt ?? turnStartedAt;
  let stage: Stage = "reply";
  let stageStartedAt = turnStartedAt;
  let round: unknown;
  if (conversation?.conversationStage) {
    const decided = conversation.conversationStage;
    stage = decided.stage;
    stageStartedAt = decided.start ?? conversation.changedAt ?? turnStartedAt;
  } else if (
    conversation?.stage &&
    conversation.stage !== "reply" &&
    conversation.changedAt !== null
  ) {
    stage = conversation.stage;
    stageStartedAt = conversation.changedAt;
  } else if (issueState === "triage" || issueState === "design") {
    stage = issueState;
    stageStartedAt = enteredAt;
  } else if (issueState === "implementing") {
    const last = events.findLast(
      (event) =>
        event.type === "stage_changed" && isImplementationStage(objectOf(event.payload).stage),
    );
    const payload = objectOf(last?.payload);
    stage = isImplementationStage(payload.stage) ? payload.stage : "implement";
    stageStartedAt = Math.max(enteredAt, last?.createdAt ?? 0);
    round = payload.round;
  }
  const stageLabel =
    stage === "ci_fix" ? `${STAGE_LABELS.ci_fix} (${String(round)} 回目)` : STAGE_LABELS[stage];
  return { stage, stageLabel, stageStartedAt };
}

function isImplementationStage(
  value: unknown,
): value is "implement" | "review" | "pr" | "ci" | "ci_fix" | "merge" {
  return (
    value === "implement" ||
    value === "review" ||
    value === "pr" ||
    value === "ci" ||
    value === "ci_fix" ||
    value === "merge"
  );
}

export function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export function formatStageElapsed(startedAt: number, clock: { now(): number }): string {
  const minutes = Math.max(0, Math.floor((clock.now() - startedAt) / 60000));
  if (minutes === 0) return "1分未満";
  if (minutes < 60) return `${minutes}分`;
  return `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

export function formatTurnElapsed(startedAt: number, clock: { now(): number }): string {
  const seconds = Math.max(0, Math.floor((clock.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分${seconds % 60}秒`;
  return `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

export function formatOutputTokens(tokens: number): string {
  if (tokens < 1000) return `${tokens}`;
  const [unit, suffix] = tokens < 1_000_000 ? [100, "k"] : [100_000, "M"];
  const tenths = Math.floor(tokens / unit);
  return `${Math.floor(tenths / 10)}.${tenths % 10}${suffix}`;
}
