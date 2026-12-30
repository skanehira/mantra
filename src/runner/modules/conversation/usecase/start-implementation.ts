import { basename, resolve } from "node:path";
import { ok } from "neverthrow";
import type { WorktreeActivity } from "../../../../shared/workspace/worktree-activity";
import {
  buildImplementationRequest,
  implementationRequestTooLong,
  implementationRunsAtRoot,
  implementationTitle,
  parseCompleteDesignInput,
  requestHash,
  requestMatches,
  resolveImplementationSkill,
  type CompleteDesignRequest,
  type DesignSkill,
  type ImplementRequest,
} from "../domain/implementation-request";
import type { Conversation } from "../../../../shared/conversation/store";
import type { ConversationRuntime } from "./runtime";
import { turnChangedAfter } from "../domain/turn-change";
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
  type WorktreeGitTree,
  type WorktreeReservationOps,
} from "../../../../shared/workspace/worktree-conversation";

export type { ReservationCreation } from "../../../../shared/workspace/worktree-conversation";
export type ImplementationWorktree = ConversationWorktree;
export type ImplementationGitTree = WorktreeGitTree;
export type ImplementationGit = WorktreeGit;

export type DesignCompletionRow = {
  sourceId: string;
  approvalSeq: number;
  requestHash: string;
  mode: "design_only" | "implement";
  baseCommit: string | null;
  worktreeId: string | null;
  creation: ReservationCreation | null;
  targetId: string | null;
  sourceSeq: number | null;
  completedAt: number | null;
};

export type ImplementationStore = {
  transaction<T>(fn: () => T): T;
  get(sourceId: string, approvalSeq: number): DesignCompletionRow | null;
  approval(sourceId: string, seq: number): { text: string } | null;
  designSkill(sourceId: string): DesignSkill | null;
  project(id: string): { id: string; path: string; defaultBranch: string; removed: boolean } | null;
  worktrees(projectId: string): ImplementationWorktree[];
  worktree(id: string): ImplementationWorktree | null;
  queuedCount(conversationId: string): number;
  reserve(input: {
    sourceId: string;
    approvalSeq: number;
    requestHash: string;
    projectId: string;
    baseCommit: string;
    worktreeId: string;
    path: string;
    branch: string;
    creation: ReservationCreation;
  }): boolean;
  updateCreation(sourceId: string, approvalSeq: number, creation: ReservationCreation): void;
  abandon(sourceId: string, approvalSeq: number, worktreeId: string | null, when: number): void;
  writeDesignOnly(input: {
    sourceId: string;
    approvalSeq: number;
    requestHash: string;
    sourceSeq: number;
    now: number;
  }): void;
  completeImplement(input: {
    sourceId: string;
    approvalSeq: number;
    targetId: string;
    sourceSeq: number;
    now: number;
    creation?: ReservationCreation;
  }): void;
  completeInherited(input: {
    sourceId: string;
    approvalSeq: number;
    requestHash: string;
    baseCommit: string;
    worktreeId: string;
    targetId: string;
    sourceSeq: number;
    now: number;
  }): void;
  completeRoot(input: {
    sourceId: string;
    approvalSeq: number;
    requestHash: string;
    baseCommit: string;
    targetId: string;
    sourceSeq: number;
    now: number;
  }): void;
};

export type ImplementationDependencies = {
  runtime: ConversationRuntime;
  store: ImplementationStore;
  git: ImplementationGit;
  skillCommandName(skill: string, projectId: string): string;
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

export type CompleteDesignSuccess =
  | { result: "design_only" }
  | {
      result: "started" | "existing";
      conversation_id: string;
      title: string;
      worktree: string | null;
      run_state: string;
    };

export type CompleteDesignOutcome =
  | { ok: true; value: CompleteDesignSuccess }
  | { ok: false; message: string };

const undeliveredMessage = "届く前の指示があります。実装を保留して、この番を終えてください";
const missingApproval =
  "承認した発言を確認できませんでした。history_read で承認した発言の番号を確かめ、取り消されていない発言を指定してください。";
const existingDifferent =
  "この承認には別の内容で実装の依頼が記録されています。内容を変えずに再送するか、承認し直してください。";
const deletedTarget =
  "実装先の会話は削除されています。同じ承認で作り直すことはできません。必要なら設計を確認して新しい承認を受けてください。";

function fail(message: string): CompleteDesignOutcome {
  return { ok: false, message };
}

function samePath(left: string, right: string): boolean {
  return resolve(left) === resolve(right);
}

function isWorking(
  deps: ImplementationDependencies,
  source: Pick<Conversation, "id" | "runState">,
): boolean {
  return source.runState === "working" || deps.isActiveExecution?.(source.id) === true;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "実装を始められませんでした。";
}

class FinalizeRefused extends Error {}

function successOutcome(value: CompleteDesignSuccess): CompleteDesignOutcome {
  return { ok: true, value };
}

function implementSuccess(
  result: "started" | "existing",
  target: Conversation,
): CompleteDesignOutcome {
  return successOutcome({
    result,
    conversation_id: target.id,
    title: target.title,
    worktree: target.worktreeId === null ? null : basename(target.cwd),
    run_state: target.runState,
  });
}

export async function completeDesign(
  deps: ImplementationDependencies,
  context: { conversationId: string; projectId: string },
  raw: unknown,
): Promise<CompleteDesignOutcome> {
  const parsed = parseCompleteDesignInput(raw);
  if (!parsed.ok) return fail(parsed.message);
  const request = parsed.request;
  const hash = requestHash(request);
  const sourceId = context.conversationId;
  const serialized = await deps.runtime.serial(sourceId, async () => {
    try {
      return ok<CompleteDesignOutcome, never>(
        await completeSerialized(deps, context, request, hash),
      );
    } catch (error) {
      return ok<CompleteDesignOutcome, never>(fail(errorText(error)));
    }
  });
  return serialized.isOk() ? serialized.value : fail(serialized.error.message);
}

async function completeSerialized(
  deps: ImplementationDependencies,
  context: { conversationId: string; projectId: string },
  request: CompleteDesignRequest,
  hash: string,
): Promise<CompleteDesignOutcome> {
  const { runtime, store } = deps;
  const source = runtime.store.get(context.conversationId);
  if (!source || source.kind !== "chat" || source.projectId !== context.projectId)
    return fail("設計の完了は、この開発者が始めた会話からだけ知らせてください。");
  if (deps.isActiveExecution && !deps.isActiveExecution(source.id))
    return fail(
      "終了した実行からは設計の完了を知らせられません。開いている会話の実行から呼んでください。",
    );
  if (source.stage === "withdrawn") return fail("取り下げの会話では設計の完了を知らせられません。");
  if (!isWorking(deps, source)) return fail("作業中の会話から設計の完了を知らせてください。");
  const project = store.project(source.projectId);
  if (!project || project.removed)
    return fail("プロジェクトの登録が解除されています。設計の完了を記録できません。");

  const startSeq = source.lastSeq;
  const existing = store.get(source.id, request.approvalSeq);
  if (existing) {
    if (!requestMatches(existing.requestHash, request, hash)) return fail(existingDifferent);
    return handleExisting(deps, source, project, existing, request, hash, startSeq);
  }

  const approval = store.approval(source.id, request.approvalSeq);
  if (!approval || approval.text.trim() === "") return fail(missingApproval);
  if (store.queuedCount(source.id) > 0) return fail(undeliveredMessage);
  if (request.mode === "design_only") return completeDesignOnly(deps, source, request, hash);
  const resolved = resolveImplement(store, source.id, request);
  if (!resolved.ok) return fail(resolved.message);
  const invalid = await validateImplement(deps, source, project, resolved.request);
  if (invalid) return fail(invalid);
  if (implementationRunsAtRoot(resolved.request.skill))
    return startRootImplementation(deps, source, project, resolved.request, hash, startSeq);
  return startImplementation(deps, source, project, resolved.request, hash, startSeq);
}

function resolveImplement(
  store: ImplementationStore,
  sourceId: string,
  request: ImplementRequest,
): { ok: true; request: ImplementRequest } | { ok: false; message: string } {
  const designSkill = store.designSkill(sourceId);
  const resolved = resolveImplementationSkill(designSkill, request.skill);
  if (!resolved.ok) return resolved;
  return { ok: true, request: { ...request, skill: resolved.skill } };
}

async function handleExisting(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  existing: DesignCompletionRow,
  request: CompleteDesignRequest,
  hash: string,
  startSeq: number,
): Promise<CompleteDesignOutcome> {
  if (existing.mode === "design_only") {
    if (request.mode !== "design_only") return fail(existingDifferent);
    if (existing.completedAt !== null) return successOutcome({ result: "design_only" });
    return completeDesignOnly(deps, source, request, hash);
  }
  if (request.mode !== "implement") return fail(existingDifferent);
  if (!requestMatches(existing.requestHash, request, hash)) return fail(existingDifferent);
  const resolved = resolveImplement(deps.store, source.id, request);
  if (!resolved.ok) return fail(resolved.message);
  if (existing.completedAt !== null) {
    const target = existing.targetId ? deps.runtime.store.get(existing.targetId) : null;
    if (!target || target.projectId !== source.projectId) return fail(deletedTarget);
    releaseReservationLock(deps, existing);
    return implementSuccess("existing", target);
  }
  const approval = deps.store.approval(source.id, request.approvalSeq);
  if (!approval || approval.text.trim() === "") return fail(missingApproval);
  if (deps.store.queuedCount(source.id) > 0) return fail(undeliveredMessage);
  const invalid = await validateImplement(deps, source, project, resolved.request);
  if (invalid) return fail(invalid);
  if (implementationRunsAtRoot(resolved.request.skill))
    return startRootImplementation(deps, source, project, resolved.request, hash, startSeq);
  return resumeImplementation(deps, source, project, existing, resolved.request, hash, startSeq);
}

async function validateImplement(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: ImplementRequest,
): Promise<string | null> {
  const { git, store } = deps;
  const base = await git.resolveCommit(project.path, request.baseCommit);
  if (base.isErr()) return base.error.message;
  if (base.value === null)
    return `実装を始められませんでした。指定したコミット ${request.baseCommit} をこのプロジェクトで確認できませんでした。反映先のコミットを確認してください。`;
  const sourceWorktree = source.worktreeId ? store.worktree(source.worktreeId) : null;
  if (source.worktreeId) {
    if (
      !sourceWorktree ||
      sourceWorktree.removedAt !== null ||
      !samePath(sourceWorktree.path, source.cwd)
    )
      return "設計の会話の worktree が消えているので、実装を引き継げません。設計の作業場所を確かめてください。";
    const designHead = await git.resolveCommit(sourceWorktree.path, "HEAD");
    if (designHead.isErr()) return designHead.error.message;
    if (designHead.value !== request.baseCommit)
      return `実装を始められませんでした。指定したコミット ${request.baseCommit} が設計の worktree の HEAD と一致しません。base_commit を確認してください。`;
    const listed = await git.list(project.path);
    if (listed.isErr()) return listed.error.message;
    const entry = listed.value.find((candidate) => samePath(candidate.path, sourceWorktree.path));
    if (!entry) return "設計の会話の worktree を確認できませんでした。作業場所を確かめてください。";
    const status = await git.status(project, entry);
    if (status.isErr()) return status.error.message;
    if (status.value.uncommittedCount > 0)
      return `作業場所に未コミットの変更が ${status.value.uncommittedCount} 件あるので、実装に引き渡せません。変更をコミットするか片付けてから、もう一度お知らせください。`;
  } else {
    const designHead = await git.resolveCommit(source.cwd, "HEAD");
    const localTip = await git.resolveCommit(project.path, `refs/heads/${project.defaultBranch}`);
    let allowed = false;
    if (designHead.isOk() && designHead.value !== null) {
      const ancestor = await git.isAncestor(project.path, request.baseCommit, designHead.value);
      if (ancestor.isErr()) return ancestor.error.message;
      allowed ||= ancestor.value;
    }
    if (!allowed && localTip.isOk() && localTip.value !== null) {
      const ancestor = await git.isAncestor(project.path, request.baseCommit, localTip.value);
      if (ancestor.isErr()) return ancestor.error.message;
      allowed = ancestor.value;
    }
    if (!allowed)
      return `実装を始められませんでした。指定したコミット ${request.baseCommit} は設計の作業場所または既定ブランチの履歴にありません。base_commit を確認してください。`;
  }

  for (const document of request.documents) {
    const regular = await git.regularFileAt(project.path, request.baseCommit, document);
    if (regular.isErr()) return regular.error.message;
    if (!regular.value)
      return `実装を始められませんでした。指定したコミットに ${document} がありません。反映先を確認してください。`;
  }
  return null;
}

function completeDesignOnly(
  deps: ImplementationDependencies,
  source: Conversation,
  request: CompleteDesignRequest,
  hash: string,
): CompleteDesignOutcome {
  const { store, runtime } = deps;
  const approvalSeq = request.approvalSeq;
  try {
    const finished = store.transaction(() => {
      const current = runtime.store.get(source.id);
      if (
        !current ||
        current.stage === "withdrawn" ||
        !isWorking(deps, current) ||
        current.projectId !== source.projectId
      )
        throw new FinalizeRefused(
          "設計の会話の状態が変わりました。読み直してから、もう一度お知らせください。",
        );
      const project = store.project(current.projectId);
      if (!project || project.removed)
        throw new FinalizeRefused(
          "プロジェクトの登録が解除されています。設計の完了を記録できません。",
        );
      const existing = store.get(current.id, approvalSeq);
      if (existing) {
        if (!requestMatches(existing.requestHash, request, hash))
          throw new FinalizeRefused(existingDifferent);
        if (existing.mode !== "design_only") throw new FinalizeRefused(existingDifferent);
        return false;
      }
      if (!store.approval(current.id, approvalSeq)) throw new FinalizeRefused(missingApproval);
      if (store.queuedCount(current.id) > 0) throw new FinalizeRefused(undeliveredMessage);
      store.writeDesignOnly({
        sourceId: current.id,
        approvalSeq,
        requestHash: hash,
        sourceSeq: current.lastSeq,
        now: deps.now(),
      });
      return true;
    });
    if (finished) {
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
    }
    return successOutcome({ result: "design_only" });
  } catch (error) {
    if (error instanceof FinalizeRefused) return fail(error.message);
    const existing = store.get(source.id, approvalSeq);
    if (existing?.completedAt !== null && existing?.mode === "design_only")
      return successOutcome({ result: "design_only" });
    return fail(errorText(error));
  }
}

function implementationReservations(
  deps: ImplementationDependencies,
  sourceId: string,
  approvalSeq: number,
  hash: string,
): WorktreeReservationOps {
  return {
    worktrees: (projectId) => deps.store.worktrees(projectId),
    worktree: (id) => deps.store.worktree(id),
    reserve: (input) =>
      deps.store.reserve({
        sourceId,
        approvalSeq,
        requestHash: hash,
        projectId: input.projectId,
        baseCommit: input.startCommit,
        worktreeId: input.worktreeId,
        path: input.path,
        branch: input.branch,
        creation: input.creation,
      }),
    updateCreation: (_worktreeId, creation) =>
      deps.store.updateCreation(sourceId, approvalSeq, creation),
    abandon: (worktreeId, when) => deps.store.abandon(sourceId, approvalSeq, worktreeId, when),
    exists: () => deps.store.get(sourceId, approvalSeq) !== null,
  };
}

function releaseReservationLock(
  deps: ImplementationDependencies,
  reservation: DesignCompletionRow,
): void {
  if (!reservation.worktreeId || !reservation.creation?.lockReason) return;
  const wt = deps.store.worktree(reservation.worktreeId);
  if (!wt) return;
  releaseWorktreeLock(deps, wt.path, reservation.creation);
}

async function startImplementation(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: ImplementRequest,
  hash: string,
  startSeq: number,
): Promise<CompleteDesignOutcome> {
  const sourceWorktree = source.worktreeId ? deps.store.worktree(source.worktreeId) : null;
  if (sourceWorktree && sourceWorktree.removedAt === null)
    return startInheritedImplementation(
      deps,
      source,
      project,
      request,
      hash,
      startSeq,
      sourceWorktree,
    );
  let prepared: PreparedWorktree | null = null;
  const reservation = implementationReservations(deps, source.id, request.approvalSeq, hash);
  try {
    prepared = await chooseWorktree(deps, {
      project,
      startCommit: request.baseCommit,
      lockReasonPrefix: "mantra-implementation",
      reservation,
      duplicateMessage:
        "同じ承認で実装の準備が進んでいます。少し待ってから、もう一度お知らせください。",
    });
    return await launchImplementation(deps, source, project, request, hash, prepared, startSeq);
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

async function resumeImplementation(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  existing: DesignCompletionRow,
  request: ImplementRequest,
  hash: string,
  startSeq: number,
): Promise<CompleteDesignOutcome> {
  let prepared: PreparedWorktree | null = null;
  const reservation = implementationReservations(deps, source.id, request.approvalSeq, hash);
  try {
    prepared = await resumeReservedWorktree(deps, {
      project,
      worktreeId: existing.worktreeId,
      creation: existing.creation,
      reservation,
    });
    if (!prepared) return startImplementation(deps, source, project, request, hash, startSeq);
    return await launchImplementation(deps, source, project, request, hash, prepared, startSeq);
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

async function startRootImplementation(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: ImplementRequest,
  hash: string,
  startSeq: number,
): Promise<CompleteDesignOutcome> {
  const { runtime, store } = deps;
  const requestText = buildImplementationRequest({
    subject: request.subject,
    skill: request.skill,
    skillCommand: `/${deps.skillCommandName(request.skill, project.id)}`,
    documents: request.documents,
    issues: request.issues,
    requirements: request.requirements,
    instructions: request.instructions,
    worktreePath: project.path,
    orchestrator: true,
  });
  if (implementationRequestTooLong(requestText))
    return fail(
      "最初の指示が 8,000 文字を超えます。設計書や issue にまとめて参照先を指定し、要件や追加の指示を短くしてから、もう一度お知らせください。",
    );
  const title = implementationTitle(request.subject);
  let committedTarget: string | null = null;
  try {
    const result = await runtime.start(
      {
        projectId: project.id,
        kind: "chat",
        cwd: project.path,
        title,
      },
      {
        message: { text: requestText, images: [], origin: "implementation" },
        acceptance: (targetId) => ({
          events: [],
          before: () => {
            const current = runtime.store.get(source.id);
            if (
              !current ||
              current.stage === "withdrawn" ||
              current.runState !== "working" ||
              current.projectId !== source.projectId ||
              turnChangedAfter(runtime.store.events(source.id), startSeq)
            )
              throw new FinalizeRefused(
                "設計の会話の状態が変わりました。読み直してから、もう一度お知らせください。",
              );
            const currentProject = store.project(current.projectId);
            if (
              !currentProject ||
              currentProject.removed ||
              !samePath(currentProject.path, project.path)
            )
              throw new FinalizeRefused(
                "プロジェクトの登録が解除されました。実装を始められません。",
              );
            if (!store.approval(current.id, request.approvalSeq))
              throw new FinalizeRefused(missingApproval);
            if (store.queuedCount(current.id) > 0) throw new FinalizeRefused(undeliveredMessage);
            if (store.get(current.id, request.approvalSeq))
              throw new FinalizeRefused(existingDifferent);
            const target = runtime.store.get(targetId);
            if (
              !target ||
              target.kind !== "chat" ||
              !samePath(target.cwd, project.path) ||
              target.worktreeId !== null
            )
              throw new FinalizeRefused(
                "実装の会話を作成できませんでした。もう一度お知らせください。",
              );
            store.completeRoot({
              sourceId: current.id,
              approvalSeq: request.approvalSeq,
              requestHash: hash,
              baseCommit: request.baseCommit,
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
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      const target = runtime.store.get(result.value.conversationId);
      if (!target) return fail("実装の会話を確認できませんでした。");
      return implementSuccess("started", target);
    }
    const after = store.get(source.id, request.approvalSeq);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target && committedTarget) {
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      return implementSuccess("started", target);
    }
    return fail(result.error.message);
  } catch (error) {
    const after = store.get(source.id, request.approvalSeq);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target) {
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      return implementSuccess("started", target);
    }
    return fail(error instanceof FinalizeRefused ? error.message : errorText(error));
  }
}

async function startInheritedImplementation(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: ImplementRequest,
  hash: string,
  startSeq: number,
  worktree: { id: string; path: string; branch: string; removedAt: number | null },
): Promise<CompleteDesignOutcome> {
  const { runtime, store } = deps;
  const requestText = buildImplementationRequest({
    subject: request.subject,
    skill: request.skill,
    skillCommand: `/${deps.skillCommandName(request.skill, project.id)}`,
    documents: request.documents,
    issues: request.issues,
    requirements: request.requirements,
    instructions: request.instructions,
    worktreePath: worktree.path,
  });
  if (implementationRequestTooLong(requestText))
    return fail(
      "最初の指示が 8,000 文字を超えます。設計書や issue にまとめて参照先を指定し、要件や追加の指示を短くしてから、もう一度お知らせください。",
    );
  const title = implementationTitle(request.subject);
  let committedTarget: string | null = null;
  try {
    const result = await runtime.start(
      {
        projectId: project.id,
        kind: "chat",
        cwd: worktree.path,
        title,
        worktreeId: worktree.id,
      },
      {
        message: { text: requestText, images: [], origin: "implementation" },
        acceptance: (targetId) => ({
          workspace: { path: worktree.path, id: worktree.id },
          events: [],
          before: () => {
            const current = runtime.store.get(source.id);
            if (
              !current ||
              current.stage === "withdrawn" ||
              !isWorking(deps, current) ||
              current.projectId !== source.projectId ||
              turnChangedAfter(runtime.store.events(source.id), startSeq)
            )
              throw new FinalizeRefused(
                "設計の会話の状態が変わりました。読み直してから、もう一度お知らせください。",
              );
            const currentProject = store.project(current.projectId);
            if (
              !currentProject ||
              currentProject.removed ||
              !samePath(currentProject.path, project.path)
            )
              throw new FinalizeRefused(
                "プロジェクトの登録が解除されました。実装を始められません。",
              );
            if (!store.approval(current.id, request.approvalSeq))
              throw new FinalizeRefused(missingApproval);
            if (store.queuedCount(current.id) > 0) throw new FinalizeRefused(undeliveredMessage);
            if (store.get(current.id, request.approvalSeq))
              throw new FinalizeRefused(existingDifferent);
            const currentWorktree = store.worktree(worktree.id);
            if (
              !currentWorktree ||
              currentWorktree.removedAt !== null ||
              !samePath(currentWorktree.path, worktree.path)
            )
              throw new FinalizeRefused(
                "設計の会話の worktree が変わりました。もう一度お知らせください。",
              );
            const target = runtime.store.get(targetId);
            if (
              !target ||
              target.kind !== "chat" ||
              !samePath(target.cwd, worktree.path) ||
              target.worktreeId !== worktree.id
            )
              throw new FinalizeRefused(
                "実装の会話を作成できませんでした。もう一度お知らせください。",
              );
            store.completeInherited({
              sourceId: current.id,
              approvalSeq: request.approvalSeq,
              requestHash: hash,
              baseCommit: request.baseCommit,
              worktreeId: worktree.id,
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
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      const target = runtime.store.get(result.value.conversationId);
      if (!target) return fail("実装の会話を確認できませんでした。");
      return implementSuccess("started", target);
    }
    const after = store.get(source.id, request.approvalSeq);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target && committedTarget) {
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      return implementSuccess("started", target);
    }
    return fail(result.error.message);
  } catch (error) {
    const after = store.get(source.id, request.approvalSeq);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target) {
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      return implementSuccess("started", target);
    }
    return fail(error instanceof FinalizeRefused ? error.message : errorText(error));
  }
}

async function launchImplementation(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: ImplementRequest,
  hash: string,
  prepared: PreparedWorktree,
  startSeq: number,
): Promise<CompleteDesignOutcome> {
  const { runtime, store } = deps;
  const abandon = (worktreeId: string | null, when: number) =>
    store.abandon(source.id, request.approvalSeq, worktreeId, when);
  const requestText = buildImplementationRequest({
    subject: request.subject,
    skill: request.skill,
    skillCommand: `/${deps.skillCommandName(request.skill, project.id)}`,
    documents: request.documents,
    issues: request.issues,
    requirements: request.requirements,
    instructions: request.instructions,
    worktreePath: prepared.path,
  });
  if (implementationRequestTooLong(requestText)) {
    prepared.lease.release();
    const left = await cleanupPrepared(deps, project, prepared, abandon);
    const message =
      "最初の指示が 8,000 文字を超えます。設計書や issue にまとめて参照先を指定し、要件や追加の指示を短くしてから、もう一度お知らせください。";
    return fail(left ? `${message} 場所: ${left}` : message);
  }
  const title = implementationTitle(request.subject);
  const creation = prepared.creation;
  prepared.lease.release();
  let committedTarget: string | null = null;
  try {
    const result = await runtime.start(
      {
        projectId: project.id,
        kind: "chat",
        cwd: prepared.path,
        title,
        worktreeId: prepared.worktreeId,
      },
      {
        message: { text: requestText, images: [], origin: "implementation" },
        acceptance: (targetId) => ({
          workspace: { path: prepared.path, id: prepared.worktreeId },
          events: [],
          before: () => {
            const current = runtime.store.get(source.id);
            if (
              !current ||
              current.stage === "withdrawn" ||
              !isWorking(deps, current) ||
              current.projectId !== source.projectId ||
              turnChangedAfter(runtime.store.events(source.id), startSeq)
            )
              throw new FinalizeRefused(
                "設計の会話の状態が変わりました。読み直してから、もう一度お知らせください。",
              );
            const currentProject = store.project(current.projectId);
            if (
              !currentProject ||
              currentProject.removed ||
              !samePath(currentProject.path, project.path)
            )
              throw new FinalizeRefused(
                "プロジェクトの登録が解除されました。実装を始められません。",
              );
            if (!store.approval(current.id, request.approvalSeq))
              throw new FinalizeRefused(missingApproval);
            if (store.queuedCount(current.id) > 0) throw new FinalizeRefused(undeliveredMessage);
            const reservation = store.get(current.id, request.approvalSeq);
            if (
              !reservation ||
              reservation.completedAt !== null ||
              !requestMatches(reservation.requestHash, request, hash) ||
              reservation.worktreeId !== prepared.worktreeId
            )
              throw new FinalizeRefused("実装の予約が変わりました。もう一度お知らせください。");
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
              throw new FinalizeRefused(
                "実装の会話を作成できませんでした。もう一度お知らせください。",
              );
            if (prepared.creation.lockReason)
              store.completeImplement({
                sourceId: current.id,
                approvalSeq: request.approvalSeq,
                targetId,
                sourceSeq: current.lastSeq,
                now: deps.now(),
                creation,
              });
            committedTarget = targetId;
          },
        }),
      },
    );
    if (result.isOk()) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      const target = runtime.store.get(result.value.conversationId);
      if (!target) return fail("実装の会話を確認できませんでした。");
      return implementSuccess("started", target);
    }
    const after = store.get(source.id, request.approvalSeq);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target && committedTarget) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      return implementSuccess("started", target);
    }
    const left = await cleanupPrepared(deps, project, prepared, abandon);
    return fail(left ? `${result.error.message} 場所: ${left}` : result.error.message);
  } catch (error) {
    const after = store.get(source.id, request.approvalSeq);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      runtime.partsChanged(source.id, ["stage"]);
      runtime.conversationCompleted(source.id);
      return implementSuccess("started", target);
    }
    const left = await cleanupPrepared(deps, project, prepared, abandon);
    const message = error instanceof FinalizeRefused ? error.message : errorText(error);
    return fail(left ? `${message} 場所: ${left}` : message);
  }
}
