import type { Agent, ApiProvider } from "../../../../shared/agent";
import type { TimelineEntry } from "../../../../shared/progress/schema";
import { ConversationWorkspaceChanged, ProjectRunBlocked } from "../domain/conversation-store";
import { WorktreeActivityBusy } from "../../../../shared/workspace/worktree-activity";
import { err, ok, type Result } from "neverthrow";
import {
  conflict,
  type ConversationRuntime,
  type DeliveryError,
  type InputAcceptance,
  type SendInput,
} from "./runtime";
import type {
  Conversation,
  ConversationKind,
  ConversationStore,
  ProjectRunReservation,
} from "../domain/conversation-store";
const missingParent = { code: "not_found" as const, message: "元の会話が見つかりません。" };
const expired = {
  code: "runner_unavailable" as const,
  message: "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。",
};
class StartCancelled extends Error {}
class StartGated extends Error {}

export function withConversationAdmission<T>(
  runtime: ConversationRuntime,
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
        kind === "stock" ? { code: "not_found", message: "会話が見つかりません。" } : missingParent,
      );
    if (parent.ended && (reserving || parent.stageChangedAt !== stageChangedAt))
      return err(conflict("元の会話が終了しました。読み直してから操作してください。"));
    if (kind === "stock" && reserving)
      return err(conflict("会話の終了処理中です。読み直してから操作してください。"));
    return run(parent);
  });
}

export function createConversation(store: ConversationStore, conversation: Conversation): void {
  store.create(conversation);
}

export async function start(
  this: ConversationRuntime,
  input: {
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
  },
  firstInput?: { message: SendInput; acceptance(id: string): InputAcceptance },
): Promise<Result<{ conversationId: string }, DeliveryError>> {
  const leave = this.enterPendingWork();
  try {
    const gated = this.updateGateConflict();
    if (gated) return err(gated);
    const id = this.options.id();
    const parent =
      input.kind === "thread" && input.parentConversationId
        ? this.store.get(input.parentConversationId)
        : null;
    const source = parent ?? this.store.projectOptions(input.projectId);
    const agent = input.agent ?? source.agent;
    const apiProvider =
      input.agent !== undefined ? (input.apiProvider ?? null) : source.apiProvider;
    const modelOverride =
      input.agent !== undefined
        ? (input.modelOverride ?? null)
        : parent
          ? (parent.modelOverride ?? null)
          : null;
    const conversation: Conversation = {
      id,
      projectId: input.projectId,
      kind: input.kind,
      parentConversationId: input.parentConversationId ?? null,
      title: input.title,
      agent,
      apiProvider,
      modelOverride,
      sessionId: input.sessionId ?? null,
      ...(input.codexImportTools && { codexImportTools: true }),
      cwd: input.cwd,
      worktreeId: input.worktreeId ?? null,
      removedWorktreeId: input.removedWorktreeId ?? null,
      runState: "idle",
      stopReason: null,
      resetsAt: null,
      lastSeq: 0,
      lastActivityAt: null,
      backgroundTasks: 0,
      closedAt: null,
      stage: null,
      stageChangedAt: null,
      stageManual: false,
      ended: false,
      completed: false,
      ...(input.inheritedTimeline?.length && { inheritedTimeline: input.inheritedTimeline }),
    };
    let projectRun: ProjectRunReservation | undefined;
    const preparing = input.worktreePreparing === true && input.worktreeId != null;
    let prepared: { conversationId: string; created: boolean } | undefined;
    try {
      projectRun = this.store.reserveProjectRun(input.projectId);
      if (preparing) {
        const created = this.store.transaction(() => {
          if (input.callerCancelled?.()) throw new StartCancelled();
          if (this.updateGated()) throw new StartGated();
          prepared = this.store.createPreparing(conversation, this.options.clock.now());
          if (input.callerCancelled?.()) throw new StartCancelled();
          return true;
        });
        if (!created) return err(missingParent);
        return ok({ conversationId: prepared!.conversationId });
      }
      if (firstInput) {
        const base = firstInput.acceptance(id);
        const acceptance = {
          ...base,
          check: () => this.updateGateConflict() ?? base.check?.() ?? null,
          checkBeforeCommit: () => this.updateGateConflict() ?? base.checkBeforeCommit?.() ?? null,
        };
        const delivered = await this.deliver(id, firstInput.message, acceptance, {
          newConversation: conversation,
          includeQueued: false,
          projectRun,
        });
        return delivered.map(() => ({ conversationId: id }));
      }
      const created = this.store.transaction(() => {
        if (input.callerCancelled?.()) throw new StartCancelled();
        if (this.updateGated()) throw new StartGated();
        const parent = input.parentConversationId;
        if (input.kind === "thread" && parent && !this.store.get(parent)) return false;
        createConversation(this.store, conversation);
        input.onCreated?.(id);
        if (input.callerCancelled?.()) throw new StartCancelled();
        return true;
      });
      if (!created) return err(missingParent);
      if (input.message) {
        const sent = await this.send(
          id,
          { text: input.message, images: [], origin: "developer" },
          undefined,
          projectRun,
        );
        if (sent.isErr()) return err(sent.error);
      }
      return ok({ conversationId: id });
    } catch (error) {
      if (error instanceof StartCancelled) return err(expired);
      if (error instanceof StartGated) return err(this.updateGateConflict() ?? conflict());
      if (
        error instanceof WorktreeActivityBusy ||
        error instanceof ConversationWorkspaceChanged ||
        error instanceof ProjectRunBlocked
      )
        return err({ code: "conflict", message: error.message });
      throw error;
    } finally {
      projectRun?.release();
    }
  } finally {
    leave();
  }
}
