import { resolve } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { Agent, ApiProvider } from "../../../../shared/agent";
import type { SendInput } from "../../../../shared/conversation/operation";
import { worktreeFetchNotice } from "../../../../shared/workspace/worktree-preparation";
import type { ScheduleConversationPort } from "../domain/conversation-port";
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
  type WorktreePreparationDependencies,
  type WorktreeReservationOps,
} from "../../../../shared/workspace/worktree-conversation";
import type { TargetProject } from "./deliver";

export type ScheduleWorktreeReservation = {
  taskId: string;
  projectId: string;
  worktreeId: string;
  creation: ReservationCreation;
  notice: string | null;
  createdAt: number;
};

export type ScheduleWorktreeRepository = {
  project: (id: string | null) => TargetProject | undefined;
  reservation: (taskId: string) => ScheduleWorktreeReservation | null;
  worktrees: (projectId: string) => ConversationWorktree[];
  worktree: (id: string) => ConversationWorktree | null;
  reserveWorktree: (input: {
    taskId: string;
    projectId: string;
    path: string;
    branch: string;
    worktreeId: string;
    creation: ReservationCreation;
    notice: string | null;
    createdAt: number;
  }) => boolean;
  updateReservationCreation: (taskId: string, creation: ReservationCreation) => void;
  abandonReservation: (taskId: string, worktreeId: string | null, when: number) => void;
  deleteReservation: (taskId: string) => void;
  insertWorktreePreparation: (input: {
    conversationId: string;
    worktreeId: string;
    startedAt: number;
    finishedAt: number;
    notice: string;
  }) => void;
};

export type ScheduleWorktreeDependencies = WorktreePreparationDependencies & {
  fetchDeadline(): AbortSignal;
  log(message: string, error?: unknown): void;
};

export type PrepareScheduleWorktreeResult =
  | { ok: true; prepared: PreparedWorktree; notice: string | null }
  | { ok: false; reason: string };

class FinalizeRefused extends Error {}

function samePath(left: string, right: string): boolean {
  return resolve(left) === resolve(right);
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "新しい会話を作れませんでした";
}

function reservationOps(
  deps: ScheduleWorktreeDependencies,
  repo: ScheduleWorktreeRepository,
  taskId: string,
): WorktreeReservationOps {
  return {
    worktrees: (projectId) => repo.worktrees(projectId),
    worktree: (id) => repo.worktree(id),
    reserve: (input) =>
      repo.reserveWorktree({
        taskId,
        projectId: input.projectId,
        path: input.path,
        branch: input.branch,
        worktreeId: input.worktreeId,
        creation: input.creation,
        notice: input.notice ?? null,
        createdAt: deps.now(),
      }),
    updateCreation: (_worktreeId, creation) => repo.updateReservationCreation(taskId, creation),
    abandon: (worktreeId, when) => repo.abandonReservation(taskId, worktreeId, when),
    exists: () => repo.reservation(taskId) !== null,
  };
}

async function resolveStart(
  deps: ScheduleWorktreeDependencies,
  project: TargetProject,
): Promise<{ startCommit: string; notice: string | null } | { reason: string }> {
  const fetched = await deps.git.fetch(project.path, project.defaultBranch, deps.fetchDeadline());
  const notice = fetched.isOk() ? null : worktreeFetchNotice;
  const ref = fetched.isOk()
    ? `refs/remotes/origin/${project.defaultBranch}`
    : `refs/heads/${project.defaultBranch}`;
  const resolved = await deps.git.resolveCommit(project.path, ref);
  if (resolved.isErr()) return { reason: resolved.error.message };
  if (resolved.value === null)
    return {
      reason:
        "既定ブランチのコミットを確認できませんでした。プロジェクトの設定を確認してください。",
    };
  return { startCommit: resolved.value, notice };
}

async function discardReservation(
  deps: ScheduleWorktreeDependencies,
  repo: ScheduleWorktreeRepository,
  taskId: string,
  reservation: ScheduleWorktreeReservation,
  project: TargetProject,
): Promise<string | null> {
  const wt = repo.worktree(reservation.worktreeId);
  if (!wt || wt.removedAt !== null || wt.projectId !== reservation.projectId) {
    repo.deleteReservation(taskId);
    return null;
  }
  const lease = deps.activity.acquire([reservation.worktreeId]);
  if (lease.isErr()) {
    releaseWorktreeLock(deps, wt.path, reservation.creation);
    repo.deleteReservation(taskId);
    return wt.path;
  }
  try {
    const prepared: PreparedWorktree = {
      path: wt.path,
      branch: wt.branch,
      worktreeId: wt.id,
      creation: reservation.creation,
      lease: lease.value,
    };
    const left = await cleanupPrepared(deps, project, prepared, (worktreeId, when) =>
      repo.abandonReservation(taskId, worktreeId, when),
    );
    if (left) repo.deleteReservation(taskId);
    return left;
  } finally {
    lease.value.release();
  }
}

export async function discardScheduleWorktree(
  deps: ScheduleWorktreeDependencies,
  repo: ScheduleWorktreeRepository,
  taskId: string,
): Promise<void> {
  const reservation = repo.reservation(taskId);
  if (!reservation) return;
  try {
    const project = repo.project(reservation.projectId);
    if (!project) {
      const wt = repo.worktree(reservation.worktreeId);
      if (wt) releaseWorktreeLock(deps, wt.path, reservation.creation);
      repo.deleteReservation(taskId);
      if (wt) deps.log(`定期タスクの worktree を片付けられませんでした: ${wt.path}`);
      return;
    }
    const left = await discardReservation(deps, repo, taskId, reservation, project);
    if (left) deps.log(`定期タスクの worktree を片付けられませんでした: ${left}`);
  } catch (error) {
    deps.log(`定期タスクの worktree を片付けられませんでした: ${taskId}`, error);
    const wt = repo.worktree(reservation.worktreeId);
    if (wt) releaseWorktreeLock(deps, wt.path, reservation.creation);
    repo.deleteReservation(taskId);
  }
}

export async function prepareScheduleWorktree(
  deps: ScheduleWorktreeDependencies,
  repo: ScheduleWorktreeRepository,
  taskId: string,
  project: TargetProject,
): Promise<PrepareScheduleWorktreeResult> {
  const ops = reservationOps(deps, repo, taskId);
  let prepared: PreparedWorktree | null = null;
  let notice: string | null = null;
  try {
    const existing = repo.reservation(taskId);
    if (existing) {
      if (existing.projectId !== project.id) {
        await discardScheduleWorktree(deps, repo, taskId);
      } else {
        notice = existing.notice;
        prepared = await resumeReservedWorktree(deps, {
          project,
          worktreeId: existing.worktreeId,
          creation: existing.creation,
          reservation: ops,
        });
        if (!prepared) notice = null;
      }
    }
    if (!prepared) {
      const start = await resolveStart(deps, project);
      if ("reason" in start) return { ok: false, reason: start.reason };
      notice = start.notice;
      prepared = await chooseWorktree(deps, {
        project,
        startCommit: start.startCommit,
        lockReasonPrefix: "mantra-schedule",
        reservation: ops,
        duplicateMessage:
          "同じタスクの worktree の準備が進んでいます。少し待ってから、もう一度お試しください。",
        notice,
      });
    }
    return { ok: true, prepared, notice };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof WorktreePreparationFailed ? error.message : errorText(error),
    };
  }
}

export type LaunchScheduleConversationInput = {
  runtime: ScheduleConversationPort;
  repo: ScheduleWorktreeRepository;
  taskId: string;
  project: TargetProject;
  prepared: PreparedWorktree;
  notice: string | null;
  title: string;
  message: SendInput;
  agent: Agent;
  apiProvider: ApiProvider | null;
  modelOverride: string | null;
  deliveredAt: number;
  verify: () => string | null;
  commit: (conversationId: string) => void;
};

export async function launchScheduleConversation(
  deps: ScheduleWorktreeDependencies,
  input: LaunchScheduleConversationInput,
): Promise<Result<{ conversationId: string; conversationTitle: string }, { reason: string }>> {
  const { runtime, repo, prepared, project } = input;
  const abandon = (worktreeId: string | null, when: number) =>
    repo.abandonReservation(input.taskId, worktreeId, when);
  prepared.lease.release();
  let targetId: string | null = null;
  try {
    const result = await runtime.start(
      {
        projectId: project.id,
        kind: "chat",
        cwd: prepared.path,
        title: input.title,
        worktreeId: prepared.worktreeId,
        agent: input.agent,
        apiProvider: input.apiProvider,
        modelOverride: input.modelOverride,
      },
      {
        message: input.message,
        acceptance: (id) => ({
          workspace: { path: prepared.path, id: prepared.worktreeId },
          events: [],
          before: () => {
            const refused = input.verify();
            if (refused) throw new FinalizeRefused(refused);
            const target = runtime.store.get(id);
            if (
              !target ||
              target.kind !== "chat" ||
              !samePath(target.cwd, prepared.path) ||
              target.worktreeId !== prepared.worktreeId
            )
              throw new FinalizeRefused(
                "新しい会話を作成できませんでした。もう一度お試しください。",
              );
            targetId = id;
            repo.deleteReservation(input.taskId);
            if (input.notice)
              repo.insertWorktreePreparation({
                conversationId: id,
                worktreeId: prepared.worktreeId,
                startedAt: input.deliveredAt,
                finishedAt: input.deliveredAt,
                notice: input.notice,
              });
            input.commit(id);
          },
        }),
      },
    );
    if (result.isOk()) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      return ok({ conversationId: result.value.conversationId, conversationTitle: input.title });
    }
    if (targetId && repo.reservation(input.taskId) === null) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      return ok({ conversationId: targetId, conversationTitle: input.title });
    }
    const left = await cleanupPrepared(deps, project, prepared, abandon);
    return err({
      reason: left ? `${result.error.message} 場所: ${left}` : result.error.message,
    });
  } catch (error) {
    if (targetId && repo.reservation(input.taskId) === null) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      return ok({ conversationId: targetId, conversationTitle: input.title });
    }
    const left = await cleanupPrepared(deps, project, prepared, abandon);
    const message = error instanceof FinalizeRefused ? error.message : errorText(error);
    return err({ reason: left ? `${message} 場所: ${left}` : message });
  }
}
