import { join, basename } from "node:path";
import { err, ok, type Result } from "neverthrow";
import {
  worktreeFetchNotice,
  type WorktreePreparationPhase,
} from "../../../../shared/workspace/worktree-preparation";
import {
  defaultWorktreeName,
  validWorktreeName,
  WORKTREE_NAME_RULE,
} from "../domain/worktree-rules";
import {
  WORKTREE_CONFLICT,
  type WorktreeDependencies,
  type WorktreeError,
  type WorktreeGitPort,
  type WorktreeProject,
  type WorktreeRecord,
} from "../domain/worktree-ports";
export async function reserveWorktree(
  projectId: string,
  name: string | undefined,
  deps: Pick<WorktreeDependencies, "repository" | "git" | "now" | "id">,
): Promise<Result<WorktreeRecord, WorktreeError>> {
  if (name !== undefined && !validWorktreeName(name))
    return err({ code: "invalid_input" as const, message: WORKTREE_NAME_RULE });
  const snapshot = deps.repository.snapshot(projectId);
  if (snapshot.isErr()) return err(snapshot.error);
  const { project } = snapshot.value;
  const listed = await deps.git.list(project.path);
  if (listed.isErr()) return err(listed.error);
  const occupied = listed.value.flatMap((entry) =>
    entry.branch === null ? [basename(entry.path)] : [basename(entry.path), entry.branch],
  );
  const date = new Date(deps.now());
  const useNextName = (candidate: string) => {
    if (name !== undefined) return false;
    occupied.push(candidate);
    return true;
  };
  for (;;) {
    const candidate = name ?? defaultWorktreeName(date, occupied, []);
    const path = join(project.path, ".claude/worktrees", candidate);
    const exists = await deps.git.exists(path);
    if (exists.isErr()) return err(exists.error);
    if (exists.value || occupied.includes(candidate)) {
      if (useNextName(candidate)) continue;
      return err(WORKTREE_CONFLICT);
    }
    const branch = await deps.git.branchExists(project.path, candidate);
    if (branch.isErr()) return err(branch.error);
    if (branch.value && useNextName(candidate)) continue;
    const record: WorktreeRecord = {
      id: deps.id(),
      projectId,
      path,
      branch: candidate,
      branchCreated: !branch.value,
      origin: "user",
    };
    const reserved = deps.repository.reserve(record);
    if (reserved.isErr()) {
      if (name === undefined && reserved.error.code === "conflict") {
        const latest = deps.repository.snapshot(projectId);
        if (latest.isErr()) return err(latest.error);
        if (latest.value.worktrees.some((existing) => existing.path === path)) {
          occupied.push(candidate);
          continue;
        }
      }
      return err(reserved.error);
    }
    return ok(record);
  }
}

export type CreateReservedWorktreeHooks = {
  onPhase?(phase: WorktreePreparationPhase): Promise<void> | void;
  signal?: AbortSignal;
  fetchTimeoutMs?: number;
  schedule?: (callback: () => void, milliseconds: number) => () => void;
};

const defaultSchedule = (callback: () => void, milliseconds: number) => {
  const timer = setTimeout(callback, milliseconds);
  return () => clearTimeout(timer);
};

function abortMessage(signal: AbortSignal): string {
  return typeof signal.reason === "string" && signal.reason
    ? signal.reason
    : "worktree の作成が中断されました。作り直してください";
}

export async function createReservedWorktree(
  record: WorktreeRecord,
  project: WorktreeProject,
  git: Pick<WorktreeGitPort, "list" | "exclude" | "fetch" | "add" | "resolveStart">,
  hooks: CreateReservedWorktreeHooks = {},
): Promise<Result<{ notice: string | null }, WorktreeError>> {
  const { signal, schedule = defaultSchedule } = hooks;
  const aborted = () =>
    signal?.aborted
      ? err<never, WorktreeError>({ code: "worktree_failed", message: abortMessage(signal) })
      : null;
  const stoppedAtStart = aborted();
  if (stoppedAtStart) return stoppedAtStart;
  const excluded = await git.exclude(project.path);
  if (excluded.isErr()) return err(excluded.error);
  let start: string | null = null;
  let notice: string | null = null;
  if (record.branchCreated) {
    await hooks.onPhase?.("fetching");
    let fetched;
    if (signal) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) controller.abort();
      const cancel = schedule(() => controller.abort(), hooks.fetchTimeoutMs ?? 5_000);
      fetched = await git.fetch(project.path, project.defaultBranch, controller.signal);
      cancel();
      signal.removeEventListener("abort", abort);
    } else fetched = await git.fetch(project.path, project.defaultBranch);
    const stopped = aborted();
    if (stopped) return stopped;
    if (fetched.isOk()) start = `refs/remotes/origin/${project.defaultBranch}`;
    else {
      start = `refs/heads/${project.defaultBranch}`;
      notice = worktreeFetchNotice;
    }
  }
  await hooks.onPhase?.("creating");
  const stoppedBeforeAdd = aborted();
  if (stoppedBeforeAdd) return stoppedBeforeAdd;
  const added = signal
    ? await git.add(project.path, record.path, record.branch, start, undefined, signal)
    : await git.add(project.path, record.path, record.branch, start);
  if (added.isErr()) {
    const stopped = aborted();
    return stopped ?? err(added.error);
  }
  await hooks.onPhase?.("verifying");
  const stoppedAfterAdd = aborted();
  if (stoppedAfterAdd) return stoppedAfterAdd;
  const expectedRef = record.branchCreated ? start! : `refs/heads/${record.branch}`;
  const expected = await git.resolveStart(project.path, expectedRef);
  if (expected.isErr()) return err(expected.error);
  const listed = await git.list(project.path);
  if (listed.isErr()) return err(listed.error);
  const entry = listed.value.find((candidate) => candidate.path === record.path);
  if (!entry || entry.branch !== record.branch || entry.head !== expected.value)
    return err({
      code: "worktree_failed",
      message: "作った worktree が予約と一致しませんでした",
    });
  return ok({ notice });
}
