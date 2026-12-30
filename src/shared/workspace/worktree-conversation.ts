import { basename, join, resolve } from "node:path";
import type { Result } from "neverthrow";
import type { WorktreeActivity, WorktreeActivityLease } from "./worktree-activity";
import { defaultWorktreeName } from "./worktree-creation";

export type ReservationCreation = {
  directory: string;
  startCommit: string;
  lockReason?: string;
  checkout?: string;
};

export function worktreeCreationMatches(input: {
  creation: ReservationCreation | null;
  directoryIdentity: string | null;
  branch: string | null;
  expectedBranch: string;
  head: string | null;
  locked: string | null;
  creationComplete: boolean;
  checkoutIdentity: string | null;
}): boolean {
  const {
    creation,
    directoryIdentity,
    branch,
    expectedBranch,
    head,
    locked,
    creationComplete,
    checkoutIdentity,
  } = input;
  if (!creation || directoryIdentity !== creation.directory) return false;
  if (creation.checkout) return checkoutIdentity !== null && checkoutIdentity === creation.checkout;
  if (!creation.lockReason) return false;
  return (
    branch === expectedBranch &&
    head === creation.startCommit &&
    (locked ?? "").trim() === creation.lockReason &&
    creationComplete
  );
}

export type ConversationWorktree = {
  id: string;
  projectId: string;
  path: string;
  branch: string;
  origin: "user" | "flow";
  removedAt: number | null;
};

export type WorktreeGitTree = {
  path: string;
  branch: string | null;
  head: string;
  locked: string | null;
};

export type WorktreeGit = {
  list(cwd: string): Promise<Result<WorktreeGitTree[], { message: string }>>;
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
    tree: WorktreeGitTree,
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

export type WorktreePreparationDependencies = {
  git: WorktreeGit;
  activity: WorktreeActivity;
  now(): number;
  id(): string;
  directoryIdentity(path: string): string | null;
  reserveDirectory(path: string): Promise<string | null>;
  withDirectory<T>(path: string, identity: string, action: () => Promise<T>): Promise<T | null>;
  removeEmptyDirectory(path: string, identity: string): Promise<void>;
  checkoutIdentity(path: string, linked: boolean): string | null;
};

export type WorktreeReservationOps = {
  worktrees(projectId: string): ConversationWorktree[];
  worktree(id: string): ConversationWorktree | null;
  reserve(input: {
    projectId: string;
    path: string;
    branch: string;
    worktreeId: string;
    startCommit: string;
    creation: ReservationCreation;
    notice?: string | null;
  }): boolean;
  updateCreation(worktreeId: string, creation: ReservationCreation): void;
  abandon(worktreeId: string | null, when: number): void;
  exists(): boolean;
};

export type PreparedWorktree = {
  path: string;
  branch: string;
  worktreeId: string;
  creation: ReservationCreation;
  lease: WorktreeActivityLease;
};

export class WorktreePreparationFailed extends Error {}

function samePath(left: string, right: string): boolean {
  return resolve(left) === resolve(right);
}

async function validateWorktreeReservation(
  deps: WorktreePreparationDependencies,
  project: { id: string; path: string; defaultBranch: string },
  wt: ConversationWorktree,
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
  deps: WorktreePreparationDependencies,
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

export async function chooseWorktree(
  deps: WorktreePreparationDependencies,
  input: {
    project: { id: string; path: string; defaultBranch: string };
    startCommit: string;
    lockReasonPrefix: string;
    reservation: WorktreeReservationOps;
    duplicateMessage: string;
    notice?: string | null;
  },
): Promise<PreparedWorktree> {
  const { git } = deps;
  const { project, reservation } = input;
  const excluded = await git.exclude(project.path);
  if (excluded.isErr()) throw new WorktreePreparationFailed(excluded.error.message);
  const listed = await git.list(project.path);
  if (listed.isErr()) throw new WorktreePreparationFailed(listed.error.message);
  const occupied = new Set<string>();
  for (const entry of listed.value) occupied.add(basename(entry.path));
  for (const entry of reservation.worktrees(project.id)) occupied.add(basename(entry.path));
  for (const entry of listed.value) if (entry.branch) occupied.add(entry.branch);
  for (const entry of reservation.worktrees(project.id)) occupied.add(entry.branch);
  const date = new Date(deps.now());
  const root = project.path;
  const directory = join(root, ".claude", "worktrees");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const branch = defaultWorktreeName(date, [...occupied], []);
    occupied.add(branch);
    const path = join(directory, branch);
    const exists = await git.exists(path);
    if (exists.isErr()) throw new WorktreePreparationFailed(exists.error.message);
    if (exists.value) continue;
    const branchExists = await git.branchExists(project.path, branch);
    if (branchExists.isErr()) throw new WorktreePreparationFailed(branchExists.error.message);
    if (branchExists.value) continue;
    const identity = await deps.reserveDirectory(path);
    if (identity === null) continue;
    const worktreeId = deps.id();
    const lockReason = `${input.lockReasonPrefix}-${worktreeId}`;
    const creation: ReservationCreation = {
      directory: identity,
      startCommit: input.startCommit,
      lockReason,
    };
    const reserved = reservation.reserve({
      projectId: project.id,
      path,
      branch,
      worktreeId,
      startCommit: input.startCommit,
      creation,
      notice: input.notice ?? null,
    });
    if (!reserved) {
      await deps.removeEmptyDirectory(path, identity);
      if (reservation.exists()) throw new WorktreePreparationFailed(input.duplicateMessage);
      continue;
    }
    const lease = deps.activity.acquire([worktreeId]);
    if (lease.isErr()) {
      reservation.abandon(worktreeId, deps.now());
      await deps.removeEmptyDirectory(path, identity);
      throw new WorktreePreparationFailed(
        "worktree の削除中です。完了してから、もう一度お知らせください。",
      );
    }
    const held = lease.value;
    try {
      const failed = await addWorktree(deps, project, path, branch, creation);
      if (failed) {
        if (/already exists|already checked out|already used|already registered/.test(failed)) {
          await deps.removeEmptyDirectory(path, identity).catch(() => undefined);
          await safeWithdraw(deps, reservation, worktreeId, creation, project, path, branch);
          held.release();
          continue;
        }
        const left = await cleanupPrepared(
          deps,
          project,
          { path, branch, worktreeId, creation, lease: held },
          (worktreeId, when) => reservation.abandon(worktreeId, when),
        );
        held.release();
        throw new WorktreePreparationFailed(left ? `${failed} 場所: ${left}` : failed);
      }
      const checkout = deps.checkoutIdentity(path, true) ?? undefined;
      const recorded = { ...creation, ...(checkout ? { checkout } : {}) };
      if (checkout) reservation.updateCreation(worktreeId, recorded);
      return { path, branch, worktreeId, creation: recorded, lease: held };
    } catch (error) {
      held.release();
      throw error;
    }
  }
  throw new WorktreePreparationFailed(
    "空いている worktree の名前を決められませんでした。作業場所を確認してください。",
  );
}

export async function resumeReservedWorktree(
  deps: WorktreePreparationDependencies,
  input: {
    project: { id: string; path: string; defaultBranch: string };
    worktreeId: string | null;
    creation: ReservationCreation | null;
    reservation: WorktreeReservationOps;
  },
): Promise<PreparedWorktree | null> {
  const { git } = deps;
  const { project, reservation } = input;
  const worktreeId = input.worktreeId;
  if (!worktreeId || !input.creation) return null;
  const wt = reservation.worktree(worktreeId);
  if (!wt || wt.projectId !== project.id || wt.removedAt !== null) {
    reservation.abandon(worktreeId, deps.now());
    return null;
  }
  const creation = input.creation;
  const lease = deps.activity.acquire([worktreeId]);
  if (lease.isErr())
    throw new WorktreePreparationFailed(
      "worktree の削除中です。完了してから、もう一度お知らせください。",
    );
  const held = lease.value;
  try {
    if (await validateWorktreeReservation(deps, project, wt, creation)) {
      return { path: wt.path, branch: wt.branch, worktreeId, creation, lease: held };
    }
    const listed = await git.list(project.path);
    if (listed.isErr()) throw new WorktreePreparationFailed(listed.error.message);
    const entry = listed.value.find((candidate) => samePath(candidate.path, wt.path));
    if (entry) {
      throw new WorktreePreparationFailed(
        `予約した worktree ${wt.path} と実体が一致しません。手で確かめてから、もう一度お知らせください。`,
      );
    }
    const present = await git.exists(wt.path);
    if (present.isErr()) throw new WorktreePreparationFailed(present.error.message);
    const branch = await git.branchExists(project.path, wt.branch);
    if (branch.isErr()) throw new WorktreePreparationFailed(branch.error.message);
    if (!present.value && !branch.value) {
      held.release();
      reservation.abandon(worktreeId, deps.now());
      return null;
    }
    if (present.value) {
      if (deps.directoryIdentity(wt.path) !== creation.directory)
        throw new WorktreePreparationFailed(
          `予約した worktree の作成先 ${wt.path} に別のファイルがあります。手で確かめてください。`,
        );
    } else {
      const identity = await deps.reserveDirectory(wt.path);
      if (identity === null)
        throw new WorktreePreparationFailed(
          `worktree の作成先 ${wt.path} に別のファイルがあります。`,
        );
      creation.directory = identity;
      reservation.updateCreation(worktreeId, creation);
    }
    const failed = await addWorktree(deps, project, wt.path, wt.branch, creation);
    if (failed) throw new WorktreePreparationFailed(failed);
    const checkout = deps.checkoutIdentity(wt.path, true) ?? undefined;
    const recorded = { ...creation, ...(checkout ? { checkout } : {}) };
    if (checkout) reservation.updateCreation(worktreeId, recorded);
    return { path: wt.path, branch: wt.branch, worktreeId, creation: recorded, lease: held };
  } catch (error) {
    held.release();
    throw error;
  }
}

async function safeWithdraw(
  deps: WorktreePreparationDependencies,
  reservation: WorktreeReservationOps,
  worktreeId: string,
  creation: ReservationCreation,
  project: { id: string; path: string; defaultBranch: string },
  path: string,
  branch: string,
) {
  reservation.abandon(worktreeId, deps.now());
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

export async function cleanupPrepared(
  deps: WorktreePreparationDependencies,
  project: { id: string; path: string; defaultBranch: string },
  prepared: PreparedWorktree,
  abandon: WorktreeReservationOps["abandon"],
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
      abandon(prepared.worktreeId, deps.now());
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
        abandon(prepared.worktreeId, deps.now());
        return null;
      }
    }
  }
  if (prepared.creation.lockReason)
    deps.git.releaseCreationLock(prepared.path, entity, prepared.creation.lockReason);
  return prepared.path;
}

export function releaseWorktreeLock(
  deps: Pick<WorktreePreparationDependencies, "git" | "checkoutIdentity">,
  path: string,
  creation: ReservationCreation | null,
): void {
  if (!creation?.lockReason) return;
  const entity = creation.checkout ?? deps.checkoutIdentity(path, true) ?? creation.directory;
  deps.git.releaseCreationLock(path, entity, creation.lockReason);
}

export function releasePreparedLock(
  deps: Pick<WorktreePreparationDependencies, "git" | "checkoutIdentity">,
  path: string,
  creation: ReservationCreation,
): void {
  releaseWorktreeLock(deps, path, creation);
}
