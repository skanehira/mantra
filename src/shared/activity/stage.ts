export type ActivityEvent = { type: string; payload: unknown; createdAt: number };
export type StageApprovalInput = {
  worktreeId: string;
  branch: string;
  commit: string;
  issues: number[];
  autoMerge?: boolean;
};
export type StageReportResult =
  | "recorded"
  | "unchanged"
  | "input_arrived"
  | "withdrawn"
  | "auto_merged"
  | "auto_merge_limit"
  | "auto_merge_unavailable";
export const reportedConversationStages = [
  "reply",
  "design",
  "design_review",
  "implement",
  "impl_review",
  "merge_approval",
  "done",
] as const;
export type ReportedConversationStage = (typeof reportedConversationStages)[number];
export const conversationStatuses = [
  "reply",
  "design",
  "design_review",
  "implement",
  "impl_review",
  "pending",
  "done",
] as const;
export type ConversationStatus = (typeof conversationStatuses)[number];
export const conversationStages = [
  ...reportedConversationStages,
  "pending",
  "design_completed",
  "withdrawn",
] as const;
export type ConversationStage = (typeof conversationStages)[number];
export const conversationStageEventStages = [...conversationStages, "pr", "merged"] as const;
export type ConversationStageEventStage = (typeof conversationStageEventStages)[number];
export function isEndedStage(
  stage: ConversationStage | ConversationStageEventStage | null,
): boolean {
  return stage === "done" || stage === "design_completed" || stage === "withdrawn";
}
export function isCompletedStage(
  stage: ConversationStage | ConversationStageEventStage | null,
): boolean {
  return stage === "done" || stage === "design_completed";
}
export const stages = conversationStageEventStages;
export type Stage = ConversationStageEventStage;
export const stageTriggers = [
  "report",
  "manual",
  "pull_request",
  "reopen",
  "input",
  "merge",
] as const;
export type StageTrigger = (typeof stageTriggers)[number];
export type StageCategory = "reply" | "design" | "implement" | "merge" | "pr" | "pending" | "done";
export const developerMessageOrigins = [
  "developer",
  "queued",
  "interrupt",
  "stock",
  "answer_text",
] as const;

export const conversationStageLabels: Record<ConversationStageEventStage, string> = {
  reply: "応答",
  design: "設計",
  design_review: "設計レビュー",
  implement: "実装",
  impl_review: "実装レビュー",
  merge_approval: "マージ承認",
  done: "完了",
  pending: "ペンディング",
  design_completed: "設計完了",
  withdrawn: "取り下げ",
  pr: "PR",
  merged: "merge 済み",
};

export const conversationStagePromptValues =
  "reply・design・design_review・implement・impl_review・merge_approval・done";
export const invalidConversationStageMessage = `工程は ${conversationStagePromptValues} のどれかを指定してください`;
export const conversationStatusPromptValues =
  "reply・design・design_review・implement・impl_review・pending・done";
export const invalidConversationStatusMessage = `ステータスは ${conversationStatusPromptValues} のどれかを指定してください`;
export const conversationStatusOptions: readonly { value: ConversationStatus; column: string }[] = [
  { value: "reply", column: "応答" },
  { value: "design", column: "設計" },
  { value: "design_review", column: "設計" },
  { value: "implement", column: "実装" },
  { value: "impl_review", column: "実装" },
  { value: "pending", column: "ペンディング" },
  { value: "done", column: "完了" },
];
export function filterConversationStatusCandidates(query: string) {
  const needle = query.toLowerCase();
  const matched = conversationStatusOptions.filter(({ value }) =>
    value.toLowerCase().includes(needle),
  );
  return [
    ...matched.filter(({ value }) => value.toLowerCase().startsWith(needle)),
    ...matched.filter(({ value }) => !value.toLowerCase().startsWith(needle)),
  ];
}

export type StageConversation = {
  kind: string;
  stage: ConversationStage | null;
  stageChangedAt: number | null;
  stageManual: boolean;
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
};

export function countsPullRequest(pr: Pick<StagePullRequest, "state">): boolean {
  return pr.state !== "closed" && pr.state !== "not_found";
}

export function decideConversationStage(input: {
  conversation: StageConversation;
  pullRequests: readonly StagePullRequest[];
}): DecidedConversationStage {
  const { conversation, pullRequests } = input;
  const own = (conversation.stage ?? "reply") as ConversationStageValue;
  if (conversation.kind !== "chat") return { stage: own, classification: classifyStage(own) };
  if (conversation.stageManual) return { stage: own, classification: classifyStage(own) };
  if (conversation.stage === "withdrawn") return { stage: "withdrawn", classification: "done" };
  const counted = pullRequests.filter(countsPullRequest);
  if (counted.length === 0) return { stage: own, classification: classifyStage(own) };
  const allMerged = counted.every((pr) => pr.state === "merged");
  if (!allMerged) return { stage: "pr", classification: "pr" };
  if (own === "done" || own === "design_completed") return { stage: own, classification: "done" };
  const latestMerge = Math.max(...counted.map((pr) => pr.mergedAt ?? 0));
  if (conversation.stageChangedAt !== null && conversation.stageChangedAt > latestMerge)
    return { stage: own, classification: classifyStage(own) };
  return { stage: "merged", classification: "pr" };
}

export function classifyStage(stage: ConversationStageEventStage | null): StageCategory {
  if (stage === null || stage === "reply") return "reply";
  if (stage === "design" || stage === "design_review") return "design";
  if (stage === "implement" || stage === "impl_review") return "implement";
  if (stage === "merge_approval") return "merge";
  if (stage === "pr" || stage === "merged") return "pr";
  if (stage === "pending") return "pending";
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
    stageChangedAt: number | null;
    stageManual: boolean;
  };
  reported: ReportedConversationStage;
  pullRequests: readonly StagePullRequest[];
}): boolean {
  const { current, reported, pullRequests } = input;
  if (current.stageManual) return true;
  const mergedAfter = pullRequests.some(
    (pr) =>
      pr.state === "merged" &&
      (current.stageChangedAt === null || (pr.mergedAt ?? 0) > current.stageChangedAt),
  );
  return !(normalizedStage(current.stage) === reported && !mergedAfter);
}

export function nextStageEvent(
  previous: ConversationStageEventStage | null,
  decided: ConversationStageValue,
): ConversationStageEventStage | null {
  return (previous ?? "reply") === decided ? null : decided;
}

export function minimalStagePullRequest(row: {
  state: string | null;
  mergedAt: number | null;
}): StagePullRequest {
  return {
    number: 0,
    state: row.state,
    isDraft: false,
    reviewDecision: "",
    reviewRequested: false,
    checks: null,
    mergedAt: row.mergedAt,
    fetchError: "",
  };
}

export function nextRecordedStage(input: {
  conversation: StageConversation;
  pullRequests: readonly StagePullRequest[];
  lastStage: ConversationStageEventStage | null;
}): ConversationStageEventStage | null {
  const decided = decideConversationStage({
    conversation: input.conversation,
    pullRequests: input.pullRequests,
  });
  return nextStageEvent(input.lastStage, decided.stage);
}

export function resolveStage(input: {
  conversation?: {
    stage: ConversationStage | null;
    changedAt: number | null;
    conversationStage?: DecidedConversationStage;
  };
}): { stage: Stage; stageLabel: string } {
  const { conversation } = input;
  if (conversation === undefined)
    return { stage: "reply", stageLabel: conversationStageLabels.reply };
  const decided =
    conversation.conversationStage ??
    decideConversationStage({
      conversation: {
        kind: "chat",
        stage: conversation.stage,
        stageChangedAt: conversation.changedAt,
        stageManual: false,
      },
      pullRequests: [],
    });
  return { stage: decided.stage, stageLabel: conversationStageLabels[decided.stage] };
}

export function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export function formatWorkDuration(durationMs: number): string {
  const minutes = Math.max(0, Math.floor(durationMs / 60000));
  if (minutes === 0) return "1分未満";
  if (minutes < 60) return `${minutes}分`;
  return `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

export function formatStageElapsed(startedAt: number, clock: { now(): number }): string {
  return formatWorkDuration(clock.now() - startedAt);
}

export function formatTurnElapsed(startedAt: number, clock: { now(): number }): string {
  const seconds = Math.max(0, Math.floor((clock.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分${seconds % 60}秒`;
  return `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

export function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return `${tokens}`;
  const [unit, suffix] =
    tokens < 1_000_000 ? [100, "k"] : tokens < 1_000_000_000 ? [100_000, "M"] : [100_000_000, "B"];
  const tenths = Math.floor(tokens / unit);
  return `${Math.floor(tenths / 10)}.${tenths % 10}${suffix}`;
}
