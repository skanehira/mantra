import { basename } from "node:path";
import type { EndedWorktree } from "../../../../shared/lifecycle";
import type { EndWorktreeTarget } from "../../../../shared/workspace/end-worktree-target";
import type { WorktreeDependencies, WorktreeError, WorktreeRecord } from "../domain/worktree-ports";
import { removeWorktree } from "./remove-worktree";

const backgroundRetainedMessage = "裏の作業が動いているため消していません";

export type ClosedWorktreeTarget = EndWorktreeTarget;

export async function removeClosedWorktree(
  target: ClosedWorktreeTarget,
  deps: WorktreeDependencies,
): Promise<EndedWorktree | null> {
  const record = closedWorktreeRecord(
    target.kind === "delete"
      ? target.worktreeId
      : conversationWorktree(target.conversationId, deps),
    deps,
  );
  if (!record) return null;
  const name = basename(record.path);
  const removed = await removeWorktree(record.id, deps, {
    kind: target.kind,
    conversationId: target.conversationId,
    background: target.background,
  });
  if (removed.isErr()) {
    if (removed.error.code === "not_found") return null;
    const reason = retainedReason(removed.error);
    return reason
      ? { name, result: "blocked", message: removed.error.message, keptBranch: null }
      : { name, result: "unknown", message: null, keptBranch: null };
  }
  switch (removed.value.kind) {
    case "removed":
      return { name, result: "removed", message: null, keptBranch: removed.value.keptBranch };
    case "shared":
      return { name, result: "shared", message: null, keptBranch: null };
    case "background":
      return { name, result: "blocked", message: backgroundRetainedMessage, keptBranch: null };
    case "protected":
    case "none":
      return null;
  }
}

function conversationWorktree(conversationId: string, deps: WorktreeDependencies) {
  const current = deps.repository.conversationWorkspace(conversationId);
  return current.isOk() ? (current.value?.worktreeId ?? null) : null;
}

function closedWorktreeRecord(
  worktreeId: string | null,
  deps: WorktreeDependencies,
): WorktreeRecord | null {
  if (worktreeId === null) return null;
  const found = deps.repository.find(worktreeId);
  if (found.isErr() || found.value.origin !== "user") return null;
  return found.value;
}

function retainedReason(error: WorktreeError) {
  const reason = error.code === "conflict" ? error.details?.reason : undefined;
  return reason === "uncommitted" ||
    reason === "unpushed" ||
    reason === "locked" ||
    reason === "running"
    ? reason
    : null;
}
