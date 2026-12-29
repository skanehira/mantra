import { err, ok, type Result } from "neverthrow";
import { decideConversationStage, isEndedStage } from "../../../../shared/activity/stage";
import type { WorktreeActivityLease } from "../../../../shared/workspace/worktree-activity";
import { worktreeInterruptedMessage } from "../../../../shared/workspace/worktree-preparation";
import type {
  WorktreeError,
  WorktreeGitPort,
  WorktreeRecord,
  WorktreeRepositoryPort,
} from "../domain/worktree-ports";
import type {
  PreparationProject,
  WorktreePreparationRepositoryPort,
} from "../domain/worktree-preparation";
import { createReservedWorktree } from "./create-worktree";

export type WorktreePreparationError = {
  code: "not_found" | "invalid_input" | "conflict" | "internal" | "worktree_failed";
  message: string;
};

export type WorktreePreparationDeps = {
  repository: WorktreePreparationRepositoryPort;
  worktrees: Pick<WorktreeRepositoryPort, "find" | "abandon">;
  git: Pick<
    WorktreeGitPort,
    | "list"
    | "exists"
    | "branchTip"
    | "removeForce"
    | "deleteBranch"
    | "exclude"
    | "fetch"
    | "add"
    | "resolveStart"
  >;
  now(): number;
  schedule(callback: () => void, milliseconds: number): () => void;
  fetchTimeoutMs?: number;
  changed(conversationId: string, projectId: string): void;
  deliver(conversationId: string): Promise<void>;
  acquire(worktreeId: string): Result<WorktreeActivityLease, WorktreeError>;
  log?(message: string, error?: unknown): void;
};

export type RetryStarted = {
  conversationId: string;
  worktreeId: string;
  projectId: string;
  lease: WorktreeActivityLease;
};

export async function runWorktreePreparation(
  input: {
    conversationId: string;
    worktreeId: string;
    projectId: string;
    lease: WorktreeActivityLease;
    signal?: AbortSignal;
  },
  deps: WorktreePreparationDeps,
): Promise<void> {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    input.lease.release();
  };
  try {
    const foundWorktree = deps.worktrees.find(input.worktreeId, true);
    const foundProject = deps.repository.project(input.projectId);
    if (foundWorktree.isErr() || foundProject.isErr() || !foundProject.value) {
      const message = foundWorktree.isErr()
        ? foundWorktree.error.message
        : "プロジェクトがありません";
      await failPreparation(input, message, undefined, undefined, deps);
      return;
    }
    const record = foundWorktree.value;
    const project = foundProject.value;
    const created = await createReservedWorktree(record, project, deps.git, {
      signal: input.signal,
      fetchTimeoutMs: deps.fetchTimeoutMs,
      schedule: (callback, milliseconds) => deps.schedule(callback, milliseconds),
      onPhase: async (phase) => {
        const updated = deps.repository.updatePhase(input.conversationId, phase);
        if (updated.isOk() && updated.value) deps.changed(input.conversationId, input.projectId);
      },
    });
    if (created.isErr()) {
      await failPreparation(input, created.error.message, record, project, deps);
      return;
    }
    const completed = deps.repository.complete(
      input.conversationId,
      created.value.notice,
      deps.now(),
    );
    if (completed.isOk() && completed.value) deps.changed(input.conversationId, input.projectId);
    release();
    const queued = deps.repository.queuedCount(input.conversationId);
    if (queued.isOk() && queued.value > 0) {
      try {
        await deps.deliver(input.conversationId);
      } catch (error) {
        deps.log?.("預けた指示を届けられませんでした。", error);
      }
    }
  } catch (error) {
    deps.log?.("worktree の作成に失敗しました。", error);
    const message = error instanceof Error ? error.message : "worktree を作成できませんでした";
    const failed = deps.repository.fail(input.conversationId, message, deps.now());
    if (failed.isOk() && failed.value) deps.changed(input.conversationId, input.projectId);
  } finally {
    release();
  }
}

async function failPreparation(
  input: { conversationId: string; worktreeId: string; projectId: string },
  baseError: string,
  record: WorktreeRecord | undefined,
  project: PreparationProject | undefined,
  deps: WorktreePreparationDeps,
): Promise<void> {
  let error = baseError;
  if (record && project) {
    const cleaned = await cleanupFailedWorktree(
      { conversationId: input.conversationId, worktreeId: input.worktreeId },
      record,
      project,
      deps,
    );
    if (cleaned.isErr()) error = `${baseError} (${cleaned.error.message})`;
  }
  const failed = deps.repository.fail(input.conversationId, error, deps.now());
  if (failed.isOk() && failed.value) deps.changed(input.conversationId, input.projectId);
}

export async function cleanupFailedWorktree(
  input: { conversationId: string; worktreeId: string },
  record: WorktreeRecord,
  project: Pick<PreparationProject, "path">,
  deps: Pick<WorktreePreparationDeps, "repository" | "git">,
  signal?: AbortSignal,
): Promise<Result<void, WorktreeError>> {
  const used = deps.repository.otherConversationsUsing(
    record.id,
    record.path,
    input.conversationId,
  );
  if (used.isErr()) return err(used.error);
  if (used.value)
    return err({
      code: "conflict",
      message: `${record.path} はほかの会話が使っているため片付けられませんでした`,
    });
  const listed = await deps.git.list(project.path);
  if (listed.isErr()) return err(listed.error);
  const entry = listed.value.find((candidate) => candidate.path === record.path);
  const present = await deps.git.exists(record.path);
  if (present.isErr()) return err(present.error);
  if (entry) {
    if (entry.branch !== record.branch)
      return err({
        code: "conflict",
        message: `${record.path} は予約したブランチと一致しないため片付けられませんでした`,
      });
    const removed = await deps.git.removeForce(project.path, record.path, signal);
    if (removed.isErr())
      return err({
        code: removed.error.code,
        message: `${record.path} を片付けられませんでした: ${removed.error.message}`,
      });
  } else if (present.value) {
    return err({
      code: "conflict",
      message: `${record.path} を片付けられませんでした`,
    });
  }
  if (record.branchCreated) {
    const tip = await deps.git.branchTip(project.path, record.branch);
    if (tip.isErr()) return err(tip.error);
    if (tip.value !== null) {
      const deleted = await deps.git.deleteBranch(project.path, record.branch, tip.value);
      if (deleted.isErr())
        return err({
          code: "worktree_failed",
          message: `${record.branch} のブランチを消せませんでした: ${deleted.error.message}`,
        });
    }
  }
  return ok(undefined);
}

export async function retryWorktreePreparation(
  conversationId: string,
  deps: WorktreePreparationDeps,
): Promise<Result<RetryStarted, WorktreePreparationError>> {
  const conversation = deps.repository.conversation(conversationId);
  if (conversation.isErr()) return err({ code: "internal", message: conversation.error.message });
  if (!conversation.value) return err({ code: "not_found", message: "会話が見つかりません。" });
  const current = conversation.value;
  const found = deps.repository.find(conversationId);
  if (found.isErr()) return err({ code: "internal", message: found.error.message });
  const preparation = found.value;
  if (!preparation)
    return err({ code: "conflict", message: "worktree を作成する会話ではありません。" });
  if (preparation.state === "preparing")
    return err({ code: "conflict", message: "worktree を作成中です。" });
  if (preparation.state === "ready")
    return err({ code: "conflict", message: "worktree は作成済みです。" });
  const ended = isEndedStage(
    decideConversationStage({
      conversation: {
        kind: current.kind,
        stage: current.stage,
        stageChangedAt: current.stageChangedAt,
        stageManual: current.stageManual,
      },
      pullRequests: current.pullRequests,
    }).stage,
  );
  if (ended)
    return err({ code: "conflict", message: "終了した会話では worktree を作り直せません。" });
  const project = deps.repository.project(current.projectId);
  if (project.isErr()) return err({ code: "internal", message: project.error.message });
  if (!project.value || project.value.removedAt !== null)
    return err({ code: "conflict", message: "プロジェクトの登録が解除されています。" });
  const started = deps.repository.startRetry(conversationId, deps.now());
  if (started.isErr()) return err({ code: "internal", message: started.error.message });
  if (!started.value) return err({ code: "conflict", message: "worktree を作成中です。" });
  const revert = (reason: string): Result<RetryStarted, WorktreePreparationError> => {
    deps.repository.failRetry(conversationId, reason, deps.now());
    deps.changed(conversationId, current.projectId);
    return err({ code: "conflict", message: reason });
  };
  const foundWorktree = deps.worktrees.find(preparation.worktreeId, true);
  if (foundWorktree.isErr())
    return revert(`${foundWorktree.error.message} (${project.value.path})`);
  const record = foundWorktree.value;
  const lease = deps.acquire(record.id);
  if (lease.isErr()) return revert(`${lease.error.message} (${record.path})`);
  const cleaned = await cleanupFailedWorktree(
    { conversationId, worktreeId: record.id },
    record,
    project.value,
    deps,
  );
  if (cleaned.isErr()) {
    lease.value.release();
    return revert(cleaned.error.message);
  }
  deps.changed(conversationId, current.projectId);
  return ok({
    conversationId,
    worktreeId: record.id,
    projectId: current.projectId,
    lease: lease.value,
  });
}

export function recoverInterruptedPreparations(
  deps: Pick<WorktreePreparationDeps, "repository" | "now">,
): string[] {
  const result = deps.repository.failPreparing(worktreeInterruptedMessage, deps.now());
  return result.isOk() ? result.value : [];
}

export async function abortPreparingForProject(
  projectId: string,
  reason: string,
  deps: Pick<
    WorktreePreparationDeps,
    "repository" | "worktrees" | "git" | "now" | "changed" | "acquire"
  >,
): Promise<void> {
  const rows = deps.repository.preparingForProject(projectId);
  if (rows.isErr()) return;
  for (const preparation of rows.value) {
    const project = deps.repository.project(projectId);
    const foundWorktree = deps.worktrees.find(preparation.worktreeId, true);
    const lease = deps.acquire(preparation.worktreeId);
    let error = reason;
    if (project.isOk() && project.value && foundWorktree.isOk()) {
      const cleaned = await cleanupFailedWorktree(
        { conversationId: preparation.conversationId, worktreeId: preparation.worktreeId },
        foundWorktree.value,
        project.value,
        deps,
      );
      if (cleaned.isErr()) error = `${reason} (${cleaned.error.message})`;
    }
    deps.repository.fail(preparation.conversationId, error, deps.now());
    if (lease.isOk()) lease.value.release();
    deps.changed(preparation.conversationId, projectId);
  }
}
