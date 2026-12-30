import { err, type Result } from "neverthrow";
import type { Agent, ApiProvider } from "../agent";
import type { ConversationEvent, Origin, RunState } from "../events";
import type { TimelineAnchor } from "../progress/draft";
import type { TimelineEntry, TimelineInputComment } from "../progress/schema";
import type {
  ConversationContent,
  ConversationKind,
  QueueDeliveryContext,
  RestoreConversationDraft,
} from "./api";
import type { Conversation, ProjectRunReservation } from "./store";

export type OperationError = {
  code: "conflict" | "not_found" | "internal" | "invalid_input" | "runner_unavailable";
  message: string;
};
export type DeliveryError = OperationError | { code: "worktree_failed"; message: string };
export type SendInput = {
  text: string;
  images: string[];
  clientId?: string;
  expectedAgentRevision?: number;
  interrupt?: boolean;
  origin: Origin;
  timelineComments?: TimelineInputComment[];
  timelineAnchors?: TimelineAnchor[];
  restoreDraft?: RestoreConversationDraft;
  stockIds?: string[];
  deliveryContext?: QueueDeliveryContext;
  acceptedHook?: (receipt: { seq?: number; queuedId?: string }) => void;
};
export type DeliveryOptions = {
  includeQueued?: boolean;
  prefix?: string;
  suffix?: string;
  checkStage?: "owner" | "accepted";
  interrupt?: boolean;
  omitMissingImages?: boolean;
  reopensAfterAcceptance?: boolean | "stock";
  projectRun?: ProjectRunReservation;
  newConversation?: Conversation;
  recordOpeningFailure?: boolean;
  afterAcceptance?: boolean;
  acceptedStockIds?: readonly string[];
  acceptedOriginal?: ConversationContent;
  retractable?: boolean;
};
export type InputAcceptance = {
  workspace?: { path: string; id: string };
  events: ConversationEvent[];
  before?: () => void;
  check?: () => OperationError | null;
  checkBeforeCommit?: () => OperationError | null;
};
export class InputRefused extends Error {
  readonly refusal: OperationError;
  constructor(refusal: OperationError) {
    super(refusal.message);
    this.refusal = refusal;
  }
}
export const activeStates: RunState[] = ["working", "waiting_answer", "waiting_permission"];
export const conflict = (
  message = "会話の状態が変わりました。もう一度操作してください。",
): OperationError => ({ code: "conflict", message });

export type StartInput = {
  projectId: string;
  kind: ConversationKind;
  cwd: string;
  title: string;
  message?: string;
  worktreeId?: string | null;
  removedWorktreeId?: string | null;
  parentConversationId?: string | null;
  sessionId?: string;
  codexImportTools?: boolean;
  inheritedTimeline?: TimelineEntry[];
  callerCancelled?: () => boolean;
  worktreePreparing?: boolean;
  agent?: Agent;
  apiProvider?: ApiProvider | null;
  modelOverride?: string | null;
  onCreated?: (conversationId: string) => void;
};

export type AdmissionRuntime = {
  store: { get(id: string): Conversation | null };
  releases: { has(id: string): boolean };
  serial<T, E extends DeliveryError>(
    id: string,
    operation: () => Promise<Result<T, E>>,
    callerCancelled?: () => boolean,
    options?: { allowedDuringUpdate?: boolean },
  ): Promise<Result<T, E | OperationError>>;
};

export const missingParentConversation: OperationError = {
  code: "not_found",
  message: "元の会話が見つかりません。",
};
const expired: OperationError = {
  code: "runner_unavailable",
  message: "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。",
};

export function withConversationAdmission<T>(
  runtime: AdmissionRuntime,
  id: string,
  kind: "thread" | "stock",
  callerCancelled: () => boolean,
  run: (parent: Conversation) => Promise<Result<T, DeliveryError>>,
): Promise<Result<T, DeliveryError>> {
  const snapshot = runtime.store.get(id);
  const stageChangedAt = snapshot?.stageChangedAt ?? null;
  const reserving = runtime.releases.has(id);
  return runtime.serial(id, async () => {
    const parent = runtime.store.get(id);
    if (callerCancelled() && (kind === "thread" || parent !== null)) return err(expired);
    if (!parent)
      return err(
        kind === "stock"
          ? { code: "not_found", message: "会話が見つかりません。" }
          : missingParentConversation,
      );
    if (parent.ended && (reserving || parent.stageChangedAt !== stageChangedAt))
      return err(conflict("元の会話が終了しました。読み直してから操作してください。"));
    if (kind === "stock" && reserving)
      return err(conflict("会話の終了処理中です。読み直してから操作してください。"));
    return run(parent);
  });
}
