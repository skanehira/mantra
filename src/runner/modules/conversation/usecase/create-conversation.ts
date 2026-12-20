import { basename, resolve } from "node:path";
import { ok } from "neverthrow";
import type { WorktreeActivity } from "../../../../shared/workspace/worktree-activity";
import type { Conversation } from "../domain/conversation-store";
import {
  conversationCreationRequestHash,
  parseCreateConversationInput,
  type CreateConversationRequest,
} from "../domain/conversation-creation";
import { turnChangedAfter } from "../domain/turn-change";
import type { ConversationRuntime } from "./runtime";
import {
  chooseWorktree,
  cleanupPrepared,
  releasePreparedLock,
  releaseWorktreeLock,
  resumeReservedWorktree,
  WorktreePreparationFailed,
  type ConversationWorktree,
  type PreparedWorktree,
  type ReservationCreation,
  type WorktreeGit,
  type WorktreeReservationOps,
} from "./worktree-conversation";

export type ConversationCreationRow = {
  sourceId: string;
  title: string;
  requestHash: string;
  baseCommit: string | null;
  worktreeId: string | null;
  creation: ReservationCreation | null;
  targetId: string | null;
  sourceSeq: number | null;
  completedAt: number | null;
};

export type ConversationCreationStore = {
  get(sourceId: string, title: string): ConversationCreationRow | null;
  project(id: string): { id: string; path: string; defaultBranch: string; removed: boolean } | null;
  worktrees(projectId: string): ConversationWorktree[];
  worktree(id: string): ConversationWorktree | null;
  queuedCount(conversationId: string): number;
  reserve(input: {
    sourceId: string;
    title: string;
    requestHash: string;
    projectId: string;
    baseCommit: string;
    worktreeId: string;
    path: string;
    branch: string;
    creation: ReservationCreation;
  }): boolean;
  updateCreation(sourceId: string, title: string, creation: ReservationCreation): void;
  abandon(sourceId: string, title: string, worktreeId: string | null, when: number): void;
  complete(input: {
    sourceId: string;
    title: string;
    targetId: string;
    sourceSeq: number;
    now: number;
  }): void;
};

export type ConversationCreationDependencies = {
  runtime: ConversationRuntime;
  store: ConversationCreationStore;
  git: WorktreeGit;
  activity: WorktreeActivity;
  now(): number;
  id(): string;
  fetchDeadline(): AbortSignal;
  directoryIdentity(path: string): string | null;
  reserveDirectory(path: string): Promise<string | null>;
  withDirectory<T>(path: string, identity: string, action: () => Promise<T>): Promise<T | null>;
  removeEmptyDirectory(path: string, identity: string): Promise<void>;
  checkoutIdentity(path: string, linked: boolean): string | null;
  isActiveExecution?(conversationId: string): boolean;
};

export type CreateConversationSuccess = {
  result: "started" | "existing";
  conversation_id: string;
  title: string;
  worktree: string;
  run_state: string;
  notice?: string;
};

export type CreateConversationOutcome =
  | { ok: true; value: CreateConversationSuccess }
  | { ok: false; message: string };

const undeliveredMessage = "届く前の指示があります。作成を保留して、この番を終えてください";
const wrongSource = "新しい会話は、この開発者が始めた会話からだけ作れます。";
const endedExecution =
  "終了した実行からは新しい会話を作れません。開いている会話の実行から呼んでください。";
const closedSource = "閉じた会話では新しい会話を作れません。";
const notWorking = "作業中の会話から新しい会話を作ってください。";
const removedProject = "プロジェクトの登録が解除されています。新しい会話を作れません。";
const sourceStateChanged = "元の会話の状態が変わりました。読み直してから、もう一度お願いします。";
const existingDifferentCreated =
  "同じ題名の会話が別の内容で作成済みです。題名を変えるか、前と同じ内容で送り直してください。";
const existingDifferentPreparing =
  "同じ題名の会話が別の内容で準備されています。題名を変えるか、前と同じ内容で送り直してください。";
const deletedTarget =
  "作った会話は削除されています。同じ依頼で作り直すことはできません。必要なら別の題名で頼んでください。";
const localBranchNotice = "GitHub から取得できなかったので、手元の既定ブランチから作りました";

function fail(message: string): CreateConversationOutcome {
  return { ok: false, message };
}

function successOutcome(value: CreateConversationSuccess): CreateConversationOutcome {
  return { ok: true, value };
}

function samePath(left: string, right: string): boolean {
  return resolve(left) === resolve(right);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "新しい会話を作れませんでした。";
}

class FinalizeRefused extends Error {}

function createdSuccess(
  result: "started" | "existing",
  target: Conversation,
  notice: string | null = null,
): CreateConversationOutcome {
  return successOutcome({
    result,
    conversation_id: target.id,
    title: target.title,
    worktree: basename(target.cwd),
    run_state: target.runState,
    ...(notice ? { notice } : {}),
  });
}

export async function createConversation(
  deps: ConversationCreationDependencies,
  context: { conversationId: string; projectId: string },
  raw: unknown,
): Promise<CreateConversationOutcome> {
  const parsed = parseCreateConversationInput(raw);
  if (!parsed.ok) return fail(parsed.message);
  const request = parsed.request;
  const hash = conversationCreationRequestHash(request);
  const sourceId = context.conversationId;
  const serialized = await deps.runtime.serial(sourceId, async () => {
    try {
      return ok<CreateConversationOutcome, never>(
        await createSerialized(deps, context, request, hash),
      );
    } catch (error) {
      return ok<CreateConversationOutcome, never>(fail(errorText(error)));
    }
  });
  return serialized.isOk() ? serialized.value : fail(serialized.error.message);
}

async function createSerialized(
  deps: ConversationCreationDependencies,
  context: { conversationId: string; projectId: string },
  request: CreateConversationRequest,
  hash: string,
): Promise<CreateConversationOutcome> {
  const { runtime, store } = deps;
  const source = runtime.store.get(context.conversationId);
  if (!source || source.kind !== "chat" || source.projectId !== context.projectId)
    return fail(wrongSource);
  if (deps.isActiveExecution && !deps.isActiveExecution(source.id)) return fail(endedExecution);
  if (source.closedAt !== null) return fail(closedSource);
  if (source.runState !== "working") return fail(notWorking);
  const project = store.project(source.projectId);
  if (!project || project.removed) return fail(removedProject);

  const startSeq = source.lastSeq;
  const existing = store.get(source.id, request.title);
  if (existing) {
    if (existing.requestHash !== hash)
      return fail(
        existing.completedAt !== null ? existingDifferentCreated : existingDifferentPreparing,
      );
    if (existing.completedAt !== null) {
      const target = existing.targetId ? runtime.store.get(existing.targetId) : null;
      if (!target || target.projectId !== source.projectId) return fail(deletedTarget);
      releaseReservationLock(deps, existing);
      return createdSuccess("existing", target);
    }
    if (store.queuedCount(source.id) > 0) return fail(undeliveredMessage);
    return resumeCreation(deps, source, project, existing, request, hash, startSeq);
  }
  if (store.queuedCount(source.id) > 0) return fail(undeliveredMessage);
  return startCreation(deps, source, project, request, hash, startSeq);
}

function creationReservations(
  deps: ConversationCreationDependencies,
  sourceId: string,
  title: string,
  hash: string,
): WorktreeReservationOps {
  return {
    worktrees: (projectId) => deps.store.worktrees(projectId),
    worktree: (id) => deps.store.worktree(id),
    reserve: (input) =>
      deps.store.reserve({
        sourceId,
        title,
        requestHash: hash,
        projectId: input.projectId,
        baseCommit: input.startCommit,
        worktreeId: input.worktreeId,
        path: input.path,
        branch: input.branch,
        creation: input.creation,
      }),
    updateCreation: (_worktreeId, creation) => deps.store.updateCreation(sourceId, title, creation),
    abandon: (worktreeId, when) => deps.store.abandon(sourceId, title, worktreeId, when),
    exists: () => deps.store.get(sourceId, title) !== null,
  };
}

function releaseReservationLock(
  deps: ConversationCreationDependencies,
  reservation: ConversationCreationRow,
): void {
  if (!reservation.worktreeId || !reservation.creation?.lockReason) return;
  const wt = deps.store.worktree(reservation.worktreeId);
  if (wt) releaseWorktreeLock(deps, wt.path, reservation.creation);
}

async function resolveStart(
  deps: ConversationCreationDependencies,
  project: { id: string; path: string; defaultBranch: string },
): Promise<{ startCommit: string; notice: string | null } | { message: string }> {
  const fetched = await deps.git.fetch(project.path, project.defaultBranch, deps.fetchDeadline());
  let startCommit: string | null = null;
  if (fetched.isOk()) {
    const remote = await deps.git.resolveCommit(
      project.path,
      `refs/remotes/origin/${project.defaultBranch}`,
    );
    if (remote.isErr()) return { message: remote.error.message };
    startCommit = remote.value;
  }
  if (startCommit !== null) return { startCommit, notice: null };
  const local = await deps.git.resolveCommit(project.path, `refs/heads/${project.defaultBranch}`);
  if (local.isErr()) return { message: local.error.message };
  if (local.value === null)
    return {
      message:
        "既定ブランチのコミットを確認できませんでした。プロジェクトの設定を確認してください。",
    };
  return { startCommit: local.value, notice: localBranchNotice };
}

async function startCreation(
  deps: ConversationCreationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: CreateConversationRequest,
  hash: string,
  startSeq: number,
): Promise<CreateConversationOutcome> {
  const start = await resolveStart(deps, project);
  if ("message" in start) return fail(start.message);
  let prepared: PreparedWorktree | null = null;
  const reservation = creationReservations(deps, source.id, request.title, hash);
  try {
    prepared = await chooseWorktree(deps, {
      project,
      startCommit: start.startCommit,
      lockReasonPrefix: "mantra-conversation",
      reservation,
      duplicateMessage:
        "同じ題名の会話の準備が進んでいます。少し待ってから、もう一度お願いします。",
    });
    return await launchConversation(
      deps,
      source,
      project,
      request,
      hash,
      prepared,
      startSeq,
      start.notice,
    );
  } catch (error) {
    if (prepared) {
      prepared.lease.release();
      const left = await cleanupPrepared(deps, project, prepared, (worktreeId, when) =>
        reservation.abandon(worktreeId, when),
      );
      return fail(
        error instanceof WorktreePreparationFailed && left
          ? `${error.message} 場所: ${left}`
          : errorText(error),
      );
    }
    if (error instanceof WorktreePreparationFailed) return fail(error.message);
    return fail(errorText(error));
  }
}

async function resumeCreation(
  deps: ConversationCreationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  existing: ConversationCreationRow,
  request: CreateConversationRequest,
  hash: string,
  startSeq: number,
): Promise<CreateConversationOutcome> {
  let prepared: PreparedWorktree | null = null;
  const reservation = creationReservations(deps, source.id, request.title, hash);
  try {
    prepared = await resumeReservedWorktree(deps, {
      project,
      worktreeId: existing.worktreeId,
      creation: existing.creation,
      reservation,
    });
    if (!prepared) return startCreation(deps, source, project, request, hash, startSeq);
    return await launchConversation(deps, source, project, request, hash, prepared, startSeq, null);
  } catch (error) {
    if (prepared) {
      prepared.lease.release();
      const left = await cleanupPrepared(deps, project, prepared, (worktreeId, when) =>
        reservation.abandon(worktreeId, when),
      );
      return fail(
        error instanceof WorktreePreparationFailed && left
          ? `${error.message} 場所: ${left}`
          : errorText(error),
      );
    }
    if (error instanceof WorktreePreparationFailed) return fail(error.message);
    return fail(errorText(error));
  }
}

async function launchConversation(
  deps: ConversationCreationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: CreateConversationRequest,
  hash: string,
  prepared: PreparedWorktree,
  startSeq: number,
  notice: string | null,
): Promise<CreateConversationOutcome> {
  const { runtime, store } = deps;
  const abandon = (worktreeId: string | null, when: number) =>
    store.abandon(source.id, request.title, worktreeId, when);
  prepared.lease.release();
  let committedTarget: string | null = null;
  try {
    const result = await runtime.start(
      {
        projectId: project.id,
        kind: "chat",
        cwd: prepared.path,
        title: request.title,
        worktreeId: prepared.worktreeId,
      },
      {
        message: { text: request.instruction, images: [], origin: "delegation" },
        acceptance: (targetId) => ({
          workspace: { path: prepared.path, id: prepared.worktreeId },
          events: [],
          before: () => {
            const current = runtime.store.get(source.id);
            if (
              !current ||
              current.closedAt !== null ||
              current.runState !== "working" ||
              current.projectId !== source.projectId ||
              turnChangedAfter(runtime.store.events(source.id), startSeq)
            )
              throw new FinalizeRefused(sourceStateChanged);
            const currentProject = store.project(current.projectId);
            if (
              !currentProject ||
              currentProject.removed ||
              !samePath(currentProject.path, project.path)
            )
              throw new FinalizeRefused(removedProject);
            if (store.queuedCount(current.id) > 0) throw new FinalizeRefused(undeliveredMessage);
            const reservation = store.get(current.id, request.title);
            if (
              !reservation ||
              reservation.completedAt !== null ||
              reservation.requestHash !== hash ||
              reservation.worktreeId !== prepared.worktreeId
            )
              throw new FinalizeRefused("新しい会話の予約が変わりました。もう一度お願いします。");
            const wt = store.worktree(prepared.worktreeId);
            if (
              !wt ||
              wt.removedAt !== null ||
              wt.projectId !== project.id ||
              !samePath(wt.path, prepared.path)
            )
              throw new FinalizeRefused(
                "予約した worktree がありません。作業場所を確認してください。",
              );
            const target = runtime.store.get(targetId);
            if (
              !target ||
              target.kind !== "chat" ||
              !samePath(target.cwd, prepared.path) ||
              target.worktreeId !== prepared.worktreeId
            )
              throw new FinalizeRefused("新しい会話を作成できませんでした。もう一度お願いします。");
            if (prepared.creation.lockReason)
              store.complete({
                sourceId: current.id,
                title: request.title,
                targetId,
                sourceSeq: current.lastSeq,
                now: deps.now(),
              });
            committedTarget = targetId;
          },
        }),
      },
    );
    if (result.isOk()) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      runtime.partsChanged(source.id, []);
      const target = runtime.store.get(result.value.conversationId);
      if (!target) return fail("新しい会話を確認できませんでした。");
      return createdSuccess("started", target, notice);
    }
    const after = store.get(source.id, request.title);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target && committedTarget) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      runtime.partsChanged(source.id, []);
      return createdSuccess("started", target, notice);
    }
    const left = await cleanupPrepared(deps, project, prepared, abandon);
    return fail(left ? `${result.error.message} 場所: ${left}` : result.error.message);
  } catch (error) {
    const after = store.get(source.id, request.title);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      runtime.partsChanged(source.id, []);
      return createdSuccess("started", target, notice);
    }
    const left = await cleanupPrepared(deps, project, prepared, abandon);
    const message = error instanceof FinalizeRefused ? error.message : errorText(error);
    return fail(left ? `${message} 場所: ${left}` : message);
  }
}
