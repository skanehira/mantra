import type { Result } from "neverthrow";
import {
  branchDeleteFailedMessage,
  branchRemoval,
  type BranchDeleteOutcome,
  type BranchRemovalDecision,
  type BranchRemovalInput,
} from "./worktree-safety";

type Failure = { message: string };
export type WorktreeBranchGit = {
  list(cwd: string): Promise<Result<{ path: string; branch: string | null }[], Failure>>;
  branchTip(cwd: string, branch: string): Promise<Result<string | null, Failure>>;
  unmergedAt(
    project: { path: string; defaultBranch: string },
    tip: string,
    mergedPrHeads?: string[],
  ): Promise<Result<number, Failure>>;
  hasOrigin(cwd: string): Promise<Result<boolean, Failure>>;
  remoteBranchTip(
    cwd: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<Result<string | null, Failure & { timedOut?: boolean }>>;
  deleteRemoteBranch(
    cwd: string,
    branch: string,
    tip: string,
    signal?: AbortSignal,
  ): Promise<Result<void, Failure & { changed?: boolean; timedOut?: boolean }>>;
  deleteBranch(
    cwd: string,
    branch: string,
    tip: string,
  ): Promise<Result<void, Failure & { changed?: boolean }>>;
};
export type KeptBranch = { name: string; message: string };
export type BranchOutcome = { removed: boolean; kept: KeptBranch | null };

export async function removeWorktreeBranch(
  git: WorktreeBranchGit,
  project: { path: string; defaultBranch: string },
  worktree: { path: string; branch: string; branchCreated: boolean },
  options: {
    mergedPrHeads?: string[];
    log?: (message: string) => void;
    remoteTimeoutMs?: number;
  } = {},
): Promise<BranchOutcome> {
  const { branch } = worktree;
  const keep = (message: string): BranchOutcome => ({
    removed: false,
    kept: { name: branch, message },
  });
  const none: BranchOutcome = { removed: false, kept: null };
  if (!worktree.branchCreated) return none;
  const base: BranchRemovalInput = {
    branchCreated: worktree.branchCreated,
    tip: null,
    openedElsewhere: false,
    unmergedCount: 0,
    origin: false,
    remoteTip: null,
    failure: null,
    changed: false,
  };
  const decide = (patch: Partial<BranchRemovalInput>) => branchRemoval({ ...base, ...patch });
  const early = (decision: BranchRemovalDecision): BranchOutcome =>
    decision.action === "keep" ? keep(decision.message) : none;
  const remoteTimeout = () => AbortSignal.timeout(options.remoteTimeoutMs ?? 5_000);
  const tipResult = await git.branchTip(project.path, branch);
  if (tipResult.isErr()) return keep(branchDeleteFailedMessage(tipResult.error.message));
  const tip = tipResult.value;
  if (tip === null) return none;
  const listed = await git.list(project.path);
  if (listed.isErr()) return early(decide({ tip, failure: listed.error.message }));
  const openedElsewhere = listed.value.some(
    (entry) => entry.branch === branch && entry.path !== worktree.path,
  );
  if (openedElsewhere) return early(decide({ tip, openedElsewhere }));
  const unmerged = await git.unmergedAt(project, tip, options.mergedPrHeads ?? []);
  if (unmerged.isErr()) return early(decide({ tip, failure: unmerged.error.message }));
  if (unmerged.value > 0) return early(decide({ tip, unmergedCount: unmerged.value }));
  const origin = await git.hasOrigin(project.path);
  if (origin.isErr()) return early(decide({ tip, failure: origin.error.message }));
  let remoteTip: string | null = null;
  if (origin.value) {
    const remote = await git.remoteBranchTip(project.path, branch, remoteTimeout());
    if (remote.isErr())
      return early(
        decide({
          tip,
          origin: true,
          failure: remote.error.timedOut
            ? "リモートの応答がありませんでした"
            : remote.error.message,
        }),
      );
    remoteTip = remote.value;
    if (remoteTip !== null && remoteTip !== tip)
      return early(decide({ tip, origin: true, remoteTip }));
  }
  const latest = await git.branchTip(project.path, branch);
  if (latest.isErr())
    return early(
      decide({
        tip,
        openedElsewhere,
        unmergedCount: unmerged.value,
        origin: origin.value,
        remoteTip,
        failure: latest.error.message,
      }),
    );
  if (latest.value !== tip)
    return early(
      decide({
        tip,
        openedElsewhere,
        unmergedCount: unmerged.value,
        origin: origin.value,
        remoteTip,
        changed: true,
      }),
    );
  const decision = branchRemoval({
    ...base,
    tip,
    openedElsewhere,
    unmergedCount: unmerged.value,
    origin: origin.value,
    remoteTip,
  });
  if (decision.action !== "delete") return early(decision);
  let remoteDelete: BranchDeleteOutcome | null = null;
  if (decision.remote) {
    const deleted = await git.deleteRemoteBranch(
      project.path,
      branch,
      decision.tip,
      remoteTimeout(),
    );
    if (deleted.isErr()) {
      if (!deleted.error.changed && deleted.error.timedOut)
        return early(
          decide({
            tip,
            openedElsewhere,
            unmergedCount: unmerged.value,
            origin: origin.value,
            remoteTip,
            failure: "リモートの応答がありませんでした",
          }),
        );
      remoteDelete = {
        ok: false,
        changed: Boolean(deleted.error.changed),
        message: deleted.error.message,
      };
      const final = branchRemoval({
        ...base,
        tip,
        openedElsewhere,
        unmergedCount: unmerged.value,
        origin: origin.value,
        remoteTip,
        remoteDelete,
      });
      return early(final);
    }
    remoteDelete = { ok: true };
  }
  const deleted = await git.deleteBranch(project.path, branch, decision.tip);
  if (deleted.isErr()) {
    if (remoteDelete?.ok)
      options.log?.(`ローカルのブランチ ${branch} を消せずに残しました: ${deleted.error.message}`);
    const final = branchRemoval({
      ...base,
      tip,
      openedElsewhere,
      unmergedCount: unmerged.value,
      origin: origin.value,
      remoteTip,
      remoteDelete,
      localDelete: {
        ok: false,
        changed: Boolean(deleted.error.changed),
        message: deleted.error.message,
      },
    });
    return early(final);
  }
  return { removed: true, kept: null };
}
