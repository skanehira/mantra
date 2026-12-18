import { basename, join, resolve } from "node:path";
import { ok, type Result } from "neverthrow";
import type {
  WorktreeActivity,
  WorktreeActivityLease,
} from "../../../../shared/workspace/worktree-activity";
import { defaultWorktreeName } from "../../../../shared/workspace/worktree-creation";
import {
  buildImplementationRequest,
  implementationRequestTooLong,
  implementationTitle,
  mentionsSkill,
  parseCompleteDesignInput,
  requestHash,
  type CompleteDesignRequest,
  type ImplementRequest,
} from "../domain/implementation-request";
import type { Conversation } from "../domain/conversation-store";
import type { ConversationEvent } from "../../../../shared/events";
import { worktreeCreationMatches } from "./prepare-cli-worktree";
import type { ConversationRuntime } from "./runtime";

export type ReservationCreation = {
  directory: string;
  startCommit: string;
  lockReason?: string;
  checkout?: string;
};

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

export type ImplementationWorktree = {
  id: string;
  projectId: string;
  path: string;
  branch: string;
  origin: "user" | "flow";
  removedAt: number | null;
};

export type ImplementationGitTree = {
  path: string;
  branch: string | null;
  head: string;
  locked: string | null;
};

export type ImplementationGit = {
  list(cwd: string): Promise<Result<ImplementationGitTree[], { message: string }>>;
  exists(path: string): Promise<Result<boolean, { message: string }>>;
  branchExists(cwd: string, branch: string): Promise<Result<boolean, { message: string }>>;
  exclude(cwd: string): Promise<Result<void, { message: string }>>;
  fetch(
    cwd: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<Result<void, { message: string }>>;
  add(
    cwd: string,
    path: string,
    branch: string,
    start: string,
    lockReason: string,
  ): Promise<Result<void, { message: string }>>;
  remove(cwd: string, path: string): Promise<Result<void, { message: string }>>;
  deleteBranch(
    cwd: string,
    branch: string,
    tip: string,
  ): Promise<Result<void, { message: string }>>;
  status(
    project: { id: string; path: string; defaultBranch: string },
    tree: ImplementationGitTree,
  ): Promise<Result<{ uncommittedCount: number }, { message: string }>>;
  resolveCommit(cwd: string, ref: string): Promise<Result<string | null, { message: string }>>;
  isAncestor(
    cwd: string,
    ancestor: string,
    descendant: string,
  ): Promise<Result<boolean, { message: string }>>;
  regularFileAt(
    cwd: string,
    rev: string,
    path: string,
  ): Promise<Result<boolean, { message: string }>>;
  readFileAt(
    cwd: string,
    rev: string,
    path: string,
  ): Promise<Result<string | null, { message: string }>>;
  worktreeCreationComplete(path: string, identity: string, lockReason: string): boolean;
  releaseCreationLock(path: string, identity: string, lockReason: string): void;
};

export type ImplementationStore = {
  transaction<T>(fn: () => T): T;
  get(sourceId: string, approvalSeq: number): DesignCompletionRow | null;
  approval(sourceId: string, seq: number): { text: string } | null;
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
};

export type ImplementationDependencies = {
  runtime: ConversationRuntime;
  store: ImplementationStore;
  git: ImplementationGit;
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
      worktree: string;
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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "実装を始められませんでした。";
}

class FinalizeRefused extends Error {}

class PreparationFailed extends Error {}

function changesTurn(event: ConversationEvent): boolean {
  switch (event.type) {
    case "user_message":
    case "answer":
    case "resumed":
    case "turn_end":
    case "stopped":
    case "agent_changed":
    case "api_provider_changed":
    case "model_changed":
    case "session_restarted":
    case "retracted":
    case "auto_closed":
      return true;
    default:
      return false;
  }
}

function turnChangedAfter(runtime: ConversationRuntime, id: string, fromSeq: number): boolean {
  return runtime.store.events(id).some((event) => event.seq > fromSeq && changesTurn(event));
}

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
    worktree: basename(target.cwd),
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
  if (source.closedAt !== null) return fail("閉じた会話では設計の完了を知らせられません。");
  if (source.runState !== "working") return fail("作業中の会話から設計の完了を知らせてください。");
  const project = store.project(source.projectId);
  if (!project || project.removed)
    return fail("プロジェクトの登録が解除されています。設計の完了を記録できません。");

  const startSeq = source.lastSeq;
  const existing = store.get(source.id, request.approvalSeq);
  if (existing) {
    if (existing.requestHash !== hash) return fail(existingDifferent);
    return handleExisting(deps, source, project, existing, request, hash, startSeq);
  }

  const approval = store.approval(source.id, request.approvalSeq);
  if (!approval || approval.text.trim() === "") return fail(missingApproval);
  if (store.queuedCount(source.id) > 0) return fail(undeliveredMessage);
  if (request.mode === "implement") {
    const invalid = await validateImplement(deps, source, project, request);
    if (invalid) return fail(invalid);
  }

  if (request.mode === "design_only") return completeDesignOnly(deps, source, request, hash);
  return startImplementation(deps, source, project, request, hash, startSeq);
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
  if (existing.completedAt !== null) {
    const target = existing.targetId ? deps.runtime.store.get(existing.targetId) : null;
    if (!target || target.projectId !== source.projectId) return fail(deletedTarget);
    releaseReservationLock(deps, existing);
    return implementSuccess("existing", target);
  }
  const approval = deps.store.approval(source.id, request.approvalSeq);
  if (!approval || approval.text.trim() === "") return fail(missingApproval);
  if (deps.store.queuedCount(source.id) > 0) return fail(undeliveredMessage);
  const invalid = await validateImplement(deps, source, project, request);
  if (invalid) return fail(invalid);
  return resumeImplementation(deps, source, project, existing, request, hash, startSeq);
}

async function validateImplement(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: ImplementRequest,
): Promise<string | null> {
  const { git, store } = deps;
  const fetched = await git.fetch(project.path, project.defaultBranch, deps.fetchDeadline());
  const base = await git.resolveCommit(project.path, request.baseCommit);
  if (base.isErr()) return base.error.message;
  if (base.value === null)
    return `実装を始められませんでした。指定したコミット ${request.baseCommit} をこのプロジェクトで確認できませんでした。反映先のコミットを確認してください。`;
  const designHead = await git.resolveCommit(source.cwd, "HEAD");
  const remoteTip = fetched.isOk()
    ? await git.resolveCommit(project.path, `refs/remotes/origin/${project.defaultBranch}`)
    : await git.resolveCommit(project.path, `refs/heads/${project.defaultBranch}`);
  const localTip =
    remoteTip.isOk() && remoteTip.value !== null
      ? remoteTip
      : await git.resolveCommit(project.path, `refs/heads/${project.defaultBranch}`);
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

  if ("seq" in request.skillSource) {
    const specified = store.approval(source.id, request.skillSource.seq);
    if (!specified || !mentionsSkill(specified.text, request.skill))
      return `実装スキル「${request.skill}」の指定を会話の発言 ${request.skillSource.seq} で確認できませんでした。開発者が今回の実装に使うスキルを指定した発言を確かめ、skill_source を直してください。`;
  } else {
    const path = request.skillSource.path;
    const regular = await git.regularFileAt(project.path, request.baseCommit, path);
    if (regular.isErr()) return regular.error.message;
    if (!regular.value)
      return `実装スキル「${request.skill}」の指定を ${path} で確認できませんでした。指定したコミットで追跡している ${path} を確かめてください。`;
    const content = await git.readFileAt(project.path, request.baseCommit, path);
    if (content.isErr()) return content.error.message;
    if (content.value === null || !mentionsSkill(content.value, request.skill))
      return `実装スキル「${request.skill}」の指定を ${path} で確認できませんでした。プロジェクトの指示に今回使うスキルが明記されているか確かめ、skill_source を直してください。`;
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
        current.closedAt !== null ||
        current.runState !== "working" ||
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
        if (existing.requestHash !== hash) throw new FinalizeRefused(existingDifferent);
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
    if (finished) runtime.partsChanged(source.id, ["stage"]);
    return successOutcome({ result: "design_only" });
  } catch (error) {
    if (error instanceof FinalizeRefused) return fail(error.message);
    const existing = store.get(source.id, approvalSeq);
    if (existing?.completedAt !== null && existing?.mode === "design_only")
      return successOutcome({ result: "design_only" });
    return fail(errorText(error));
  }
}

type PreparedWorktree = {
  path: string;
  branch: string;
  worktreeId: string;
  creation: ReservationCreation;
  lease: WorktreeActivityLease;
};

async function validateWorktreeReservation(
  deps: ImplementationDependencies,
  project: { id: string; path: string; defaultBranch: string },
  wt: ImplementationWorktree,
  creation: ReservationCreation,
): Promise<boolean> {
  const list = await deps.git.list(project.path);
  if (list.isErr()) return false;
  const entry = list.value.find((candidate) => samePath(candidate.path, wt.path));
  if (!entry || !creation.lockReason) return false;
  const identity = deps.directoryIdentity(wt.path);
  const checkout = deps.checkoutIdentity(wt.path, true);
  return worktreeCreationMatches({
    creation,
    directoryIdentity: identity,
    branch: entry.branch,
    expectedBranch: wt.branch,
    head: entry.head,
    locked: entry.locked,
    creationComplete: deps.git.worktreeCreationComplete(
      wt.path,
      checkout ?? creation.directory,
      creation.lockReason,
    ),
    checkoutIdentity: checkout,
  });
}

async function addWorktree(
  deps: ImplementationDependencies,
  project: { id: string; path: string; defaultBranch: string },
  path: string,
  branch: string,
  creation: ReservationCreation,
): Promise<string | null> {
  if (!creation.lockReason) return "worktree の作成予約を確認できませんでした。";
  const added = await deps.withDirectory(path, creation.directory, () =>
    deps.git.add(project.path, path, branch, creation.startCommit, creation.lockReason!),
  );
  if (added === null) return "worktree の作成先の実体を確認できませんでした。";
  if (added.isErr()) return added.error.message;
  const list = await deps.git.list(project.path);
  if (list.isErr()) return list.error.message;
  const entry = list.value.find((candidate) => samePath(candidate.path, path));
  const entity = deps.checkoutIdentity(path, true);
  if (
    !entry ||
    !creation.lockReason ||
    !entity ||
    !worktreeCreationMatches({
      creation: { ...creation, checkout: undefined },
      directoryIdentity: deps.directoryIdentity(path),
      branch: entry.branch,
      expectedBranch: branch,
      head: entry.head,
      locked: entry.locked,
      creationComplete: deps.git.worktreeCreationComplete(path, entity, creation.lockReason),
      checkoutIdentity: entity,
    })
  )
    return `作成した worktree ${path} を予約と照合できませんでした。`;
  return null;
}

async function chooseWorktree(
  deps: ImplementationDependencies,
  project: { id: string; path: string; defaultBranch: string },
  source: Conversation,
  request: ImplementRequest,
  hash: string,
): Promise<PreparedWorktree> {
  const { git, store } = deps;
  const excluded = await git.exclude(project.path);
  if (excluded.isErr()) throw new PreparationFailed(excluded.error.message);
  const listed = await git.list(project.path);
  if (listed.isErr()) throw new PreparationFailed(listed.error.message);
  const occupied = new Set<string>();
  for (const entry of listed.value) occupied.add(basename(entry.path));
  for (const entry of store.worktrees(project.id)) occupied.add(basename(entry.path));
  for (const entry of listed.value) if (entry.branch) occupied.add(entry.branch);
  for (const entry of store.worktrees(project.id)) occupied.add(entry.branch);
  const date = new Date(deps.now());
  const root = project.path;
  const directory = join(root, ".claude", "worktrees");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const branch = defaultWorktreeName(date, [...occupied], []);
    occupied.add(branch);
    const path = join(directory, branch);
    const exists = await git.exists(path);
    if (exists.isErr()) throw new PreparationFailed(exists.error.message);
    if (exists.value) continue;
    const branchExists = await git.branchExists(project.path, branch);
    if (branchExists.isErr()) throw new PreparationFailed(branchExists.error.message);
    if (branchExists.value) continue;
    const identity = await deps.reserveDirectory(path);
    if (identity === null) continue;
    const worktreeId = deps.id();
    const lockReason = `sukuna-implementation-${worktreeId}`;
    const creation: ReservationCreation = {
      directory: identity,
      startCommit: request.baseCommit,
      lockReason,
    };
    const reserved = store.reserve({
      sourceId: source.id,
      approvalSeq: request.approvalSeq,
      requestHash: hash,
      projectId: project.id,
      baseCommit: request.baseCommit,
      worktreeId,
      path,
      branch,
      creation,
    });
    if (!reserved) {
      await deps.removeEmptyDirectory(path, identity);
      if (store.get(source.id, request.approvalSeq)) {
        throw new PreparationFailed(
          "同じ承認で実装の準備が進んでいます。少し待ってから、もう一度お知らせください。",
        );
      }
      continue;
    }
    const lease = deps.activity.acquire([worktreeId]);
    if (lease.isErr()) {
      store.abandon(source.id, request.approvalSeq, worktreeId, deps.now());
      await deps.removeEmptyDirectory(path, identity);
      throw new PreparationFailed(
        "worktree の削除中です。完了してから、もう一度お知らせください。",
      );
    }
    const held = lease.value;
    try {
      const failed = await addWorktree(deps, project, path, branch, creation);
      if (failed) {
        if (/already exists|already checked out|already used|already registered/.test(failed)) {
          await deps.removeEmptyDirectory(path, identity).catch(() => undefined);
          await safeWithdraw(
            deps,
            source.id,
            request.approvalSeq,
            worktreeId,
            creation,
            project,
            path,
            branch,
          );
          held.release();
          continue;
        }
        const left = await cleanupPrepared(
          deps,
          project,
          { path, branch, worktreeId, creation, lease: held },
          source.id,
          request.approvalSeq,
        );
        held.release();
        throw new PreparationFailed(left ? `${failed} 場所: ${left}` : failed);
      }
      const checkout = deps.checkoutIdentity(path, true) ?? undefined;
      const recorded = { ...creation, ...(checkout ? { checkout } : {}) };
      if (checkout) store.updateCreation(source.id, request.approvalSeq, recorded);
      return { path, branch, worktreeId, creation: recorded, lease: held };
    } catch (error) {
      held.release();
      throw error;
    }
  }
  throw new PreparationFailed(
    "空いている worktree の名前を決められませんでした。作業場所を確認してください。",
  );
}

async function resumeReservedWorktree(
  deps: ImplementationDependencies,
  project: { id: string; path: string; defaultBranch: string },
  reservation: DesignCompletionRow,
  sourceId: string,
): Promise<PreparedWorktree | null> {
  const { git, store } = deps;
  const worktreeId = reservation.worktreeId;
  if (!worktreeId || !reservation.creation) return null;
  const wt = store.worktree(worktreeId);
  if (!wt || wt.projectId !== project.id || wt.removedAt !== null) return null;
  const creation = reservation.creation;
  const lease = deps.activity.acquire([worktreeId]);
  if (lease.isErr())
    throw new PreparationFailed("worktree の削除中です。完了してから、もう一度お知らせください。");
  const held = lease.value;
  try {
    if (await validateWorktreeReservation(deps, project, wt, creation)) {
      return { path: wt.path, branch: wt.branch, worktreeId, creation, lease: held };
    }
    const listed = await git.list(project.path);
    if (listed.isErr()) throw new PreparationFailed(listed.error.message);
    const entry = listed.value.find((candidate) => samePath(candidate.path, wt.path));
    if (entry) {
      throw new PreparationFailed(
        `予約した worktree ${wt.path} と実体が一致しません。手で確かめてから、もう一度お知らせください。`,
      );
    }
    const present = await git.exists(wt.path);
    if (present.isErr()) throw new PreparationFailed(present.error.message);
    const branch = await git.branchExists(project.path, wt.branch);
    if (branch.isErr()) throw new PreparationFailed(branch.error.message);
    if (!present.value && !branch.value) {
      held.release();
      store.abandon(sourceId, reservation.approvalSeq, worktreeId, deps.now());
      return null;
    }
    if (present.value) {
      if (deps.directoryIdentity(wt.path) !== creation.directory)
        throw new PreparationFailed(
          `予約した worktree の作成先 ${wt.path} に別のファイルがあります。手で確かめてください。`,
        );
    } else {
      const identity = await deps.reserveDirectory(wt.path);
      if (identity === null)
        throw new PreparationFailed(`worktree の作成先 ${wt.path} に別のファイルがあります。`);
      creation.directory = identity;
      store.updateCreation(sourceId, reservation.approvalSeq, creation);
    }
    const failed = await addWorktree(deps, project, wt.path, wt.branch, creation);
    if (failed) throw new PreparationFailed(failed);
    const checkout = deps.checkoutIdentity(wt.path, true) ?? undefined;
    const recorded = { ...creation, ...(checkout ? { checkout } : {}) };
    if (checkout) store.updateCreation(sourceId, reservation.approvalSeq, recorded);
    return { path: wt.path, branch: wt.branch, worktreeId, creation: recorded, lease: held };
  } catch (error) {
    held.release();
    throw error;
  }
}

async function safeWithdraw(
  deps: ImplementationDependencies,
  sourceId: string,
  approvalSeq: number,
  worktreeId: string,
  creation: ReservationCreation,
  project: { id: string; path: string; defaultBranch: string },
  path: string,
  branch: string,
) {
  deps.store.abandon(sourceId, approvalSeq, worktreeId, deps.now());
  const present = await deps.git.exists(path);
  if (present.isOk() && !present.value) {
    if (creation.directory)
      await deps.removeEmptyDirectory(path, creation.directory).catch(() => undefined);
  }
  const branchExists = await deps.git.branchExists(project.path, branch);
  if (branchExists.isOk() && !branchExists.value) return;
  if (branchExists.isOk() && branchExists.value) {
    const tip = await deps.git.resolveCommit(project.path, `refs/heads/${branch}`);
    if (tip.isOk() && tip.value === creation.startCommit) {
      const listed = await deps.git.list(project.path);
      if (listed.isOk() && !listed.value.some((entry) => samePath(entry.path, path)))
        await deps.git.deleteBranch(project.path, branch, creation.startCommit);
    }
  }
}

async function cleanupPrepared(
  deps: ImplementationDependencies,
  project: { id: string; path: string; defaultBranch: string },
  prepared: PreparedWorktree,
  sourceId: string,
  approvalSeq: number,
): Promise<string | null> {
  const entity =
    prepared.creation.checkout ??
    deps.checkoutIdentity(prepared.path, true) ??
    prepared.creation.directory;
  const listed = await deps.git.list(project.path);
  if (listed.isErr()) {
    if (prepared.creation.lockReason)
      deps.git.releaseCreationLock(prepared.path, entity, prepared.creation.lockReason);
    return prepared.path;
  }
  const entry = listed.value.find((candidate) => samePath(candidate.path, prepared.path));
  if (!entry) {
    if (deps.directoryIdentity(prepared.path) === prepared.creation.directory)
      await deps
        .removeEmptyDirectory(prepared.path, prepared.creation.directory)
        .catch(() => undefined);
    const present = await deps.git.exists(prepared.path);
    const branch = await deps.git.branchExists(project.path, prepared.branch);
    if (present.isOk() && !present.value && branch.isOk() && !branch.value) {
      deps.store.abandon(sourceId, approvalSeq, prepared.worktreeId, deps.now());
      return null;
    }
  }
  if (
    entry &&
    prepared.creation.lockReason &&
    entry.branch === prepared.branch &&
    entry.head === prepared.creation.startCommit &&
    (entry.locked ?? "").trim() === prepared.creation.lockReason &&
    deps.directoryIdentity(prepared.path) === prepared.creation.directory &&
    deps.git.worktreeCreationComplete(prepared.path, entity, prepared.creation.lockReason)
  ) {
    const status = await deps.git.status(project, entry);
    if (status.isOk() && status.value.uncommittedCount === 0) {
      deps.git.releaseCreationLock(prepared.path, entity, prepared.creation.lockReason);
      const removed = await deps.git.remove(project.path, prepared.path);
      if (removed.isOk()) {
        await deps.git.deleteBranch(project.path, prepared.branch, prepared.creation.startCommit);
        deps.store.abandon(sourceId, approvalSeq, prepared.worktreeId, deps.now());
        return null;
      }
    }
  }
  if (prepared.creation.lockReason)
    deps.git.releaseCreationLock(prepared.path, entity, prepared.creation.lockReason);
  return prepared.path;
}

function releasePreparedLock(
  deps: ImplementationDependencies,
  path: string,
  creation: ReservationCreation,
): void {
  if (!creation.lockReason) return;
  const entity = creation.checkout ?? deps.checkoutIdentity(path, true) ?? creation.directory;
  deps.git.releaseCreationLock(path, entity, creation.lockReason);
}

function releaseReservationLock(
  deps: ImplementationDependencies,
  reservation: DesignCompletionRow,
): void {
  if (!reservation.worktreeId || !reservation.creation?.lockReason) return;
  const wt = deps.store.worktree(reservation.worktreeId);
  if (!wt) return;
  releasePreparedLock(deps, wt.path, reservation.creation);
}

async function startImplementation(
  deps: ImplementationDependencies,
  source: Conversation,
  project: { id: string; path: string; defaultBranch: string; removed: boolean },
  request: ImplementRequest,
  hash: string,
  startSeq: number,
): Promise<CompleteDesignOutcome> {
  let prepared: PreparedWorktree | null = null;
  try {
    prepared = await chooseWorktree(deps, project, source, request, hash);
    return await launchImplementation(deps, source, project, request, hash, prepared, startSeq);
  } catch (error) {
    if (prepared) {
      prepared.lease.release();
      const left = await cleanupPrepared(deps, project, prepared, source.id, request.approvalSeq);
      return fail(
        error instanceof PreparationFailed && left
          ? `${error.message} 場所: ${left}`
          : errorText(error),
      );
    }
    if (error instanceof PreparationFailed) return fail(error.message);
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
  try {
    prepared = await resumeReservedWorktree(deps, project, existing, source.id);
    if (!prepared) return startImplementation(deps, source, project, request, hash, startSeq);
    return await launchImplementation(deps, source, project, request, hash, prepared, startSeq);
  } catch (error) {
    if (prepared) {
      prepared.lease.release();
      const left = await cleanupPrepared(deps, project, prepared, source.id, request.approvalSeq);
      return fail(
        error instanceof PreparationFailed && left
          ? `${error.message} 場所: ${left}`
          : errorText(error),
      );
    }
    if (error instanceof PreparationFailed) return fail(error.message);
    return fail(errorText(error));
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
  const requestText = buildImplementationRequest({
    subject: request.subject,
    skill: request.skill,
    documents: request.documents,
    issues: request.issues,
    requirements: request.requirements,
    instructions: request.instructions,
    worktreePath: prepared.path,
  });
  if (implementationRequestTooLong(requestText)) {
    prepared.lease.release();
    const left = await cleanupPrepared(deps, project, prepared, source.id, request.approvalSeq);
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
              current.closedAt !== null ||
              current.runState !== "working" ||
              current.projectId !== source.projectId ||
              turnChangedAfter(runtime, source.id, startSeq)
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
              reservation.requestHash !== hash ||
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
      return implementSuccess("started", target);
    }
    const left = await cleanupPrepared(deps, project, prepared, source.id, request.approvalSeq);
    return fail(left ? `${result.error.message} 場所: ${left}` : result.error.message);
  } catch (error) {
    const after = store.get(source.id, request.approvalSeq);
    const target =
      after?.completedAt != null && after.targetId ? runtime.store.get(after.targetId) : null;
    if (after?.completedAt != null && target) {
      releasePreparedLock(deps, prepared.path, prepared.creation);
      runtime.partsChanged(source.id, ["stage"]);
      return implementSuccess("started", target);
    }
    const left = await cleanupPrepared(deps, project, prepared, source.id, request.approvalSeq);
    const message = error instanceof FinalizeRefused ? error.message : errorText(error);
    return fail(left ? `${message} 場所: ${left}` : message);
  }
}
