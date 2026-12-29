import { dirname, join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import {
  worktreeSafety,
  type WorktreeSafetyInput,
} from "../../../../shared/workspace/worktree-safety";
import type { WorktreeActivityLease } from "../../../../shared/workspace/worktree-activity";
import {
  worktreeConversationCompleted,
  worktreeConversationEnded,
  worktreeConversationStage,
  WORKTREE_CHANGED,
  type WorktreeDependencies,
  type WorktreeError,
  type WorktreeRecord,
  type WorktreeRemovalPlan,
  type WorktreeSnapshot,
  type WorktreeConversation,
} from "../domain/worktree-ports";
import { describeWorktree, mergedPrHeadsAt } from "./list-worktrees";
import {
  removeWorktreeBranch,
  type KeptBranch,
} from "../../../../shared/workspace/worktree-branch";

export type ClosingCheck =
  | {
      kind: "complete" | "withdraw" | "delete";
      conversationId: string;
      background: boolean;
    }
  | {
      kind?: "closing";
      conversationId: string;
      background: boolean;
      requireClosed: boolean;
    };
export type CleanupCheck = {
  kind: "cleanup";
  conversationId: string;
};
export type RemovalCheck = ClosingCheck | CleanupCheck;
export type ClosingOutcome =
  | { kind: "removed"; keptBranch: KeptBranch | null; moved?: string[] }
  | { kind: "protected" | "shared" | "background" | "none" };

export async function removeWorktree(
  id: string,
  deps: WorktreeDependencies,
  closing: RemovalCheck,
  heldLease?: WorktreeActivityLease,
): Promise<Result<ClosingOutcome, WorktreeError>> {
  const found = deps.repository.find(id, true);
  if (found.isErr()) {
    if (closing.kind === "cleanup" && found.error.code === "not_found") return ok({ kind: "none" });
    return err(found.error);
  }
  const record = found.value;
  if (closing.kind === "cleanup" && record.removedAt != null) return ok({ kind: "none" });
  const snapshot = deps.repository.snapshot(record.projectId);
  if (snapshot.isErr()) return err(snapshot.error);
  const state = snapshot.value;
  const { project } = state;
  const access: Result<WorktreeActivityLease, WorktreeError> = heldLease
    ? ok(heldLease)
    : deps.activity.acquire([record.id]);
  if (access.isErr()) return err(access.error);
  try {
    const removed = await removeReserved();
    if (removed.isOk() && removed.value.kind === "removed") deps.inboxChanged([record.projectId]);
    return removed;
  } finally {
    if (!heldLease) access.value.release();
  }
  async function removeReserved(): Promise<Result<ClosingOutcome, WorktreeError>> {
    const stored = await deps.removals.load(project, id);
    if (stored.isErr()) return err(stored.error);
    let plan = stored.value;
    if (record.removedAt != null && !plan)
      return closing.kind === "cleanup"
        ? ok({ kind: "none" })
        : err({ code: "not_found" as const, message: "worktree がありません" });
    const closingSnapshot = deps.repository.snapshot(project.id);
    if (closingSnapshot.isErr()) return err(closingSnapshot.error);
    if (closing.kind === "cleanup" && !cleanupState(closingSnapshot.value, record, closing))
      return ok({ kind: "none" });
    if (closing.kind === "withdraw" && !appCreatedWorktree(record, project))
      return ok({ kind: "none" });
    if (closingSnapshot.value.worktrees.find(({ id }) => id === record.id)?.keepAfterConversation)
      return ok({ kind: "protected" });
    const stop =
      closing.kind === "cleanup"
        ? cleanupStop(closingSnapshot.value, record, closing)
        : closingStop(closingSnapshot.value, record, closing);
    if (stop) return ok(stop);
    const listed = await deps.git.list(project.path);
    if (listed.isErr()) return err(listed.error);
    const entry = listed.value.find((entry) => entry.path === record.path);
    const present = await deps.git.exists(record.path);
    if (present.isErr()) return err(present.error);
    if ((plan?.worktreeRemoved && (present.value || entry)) || (!entry && present.value))
      return err(WORKTREE_CHANGED);
    const identity = await deps.removals.identity(project, record.path);
    if (identity.isErr()) return err(identity.error);
    if (
      entry &&
      record.path !== project.path &&
      (!identity.value || (plan && plan.identity !== identity.value))
    )
      return err(WORKTREE_CHANGED);
    const gone = !entry && !present.value;
    let mergedPrHeads = mergedPrHeadsAt(state, record.path);
    let input: WorktreeSafetyInput = {
      main: record.path === project.path,
      conversations: state.conversations.filter((conversation) => conversation.cwd === record.path),
      locked: null,
      uncommittedCount: 0,
      uncommittedSample: [],
      unpushedCount: 0,
    };
    let current: { path: string; head: string; branch: string | null } | null = null;
    if (!gone) {
      const described = await describeWorktree(state, entry!, record, deps);
      if (described.isErr()) return err(described.error);
      input = described.value.safetyInput;
      mergedPrHeads = described.value.mergedPrHeads;
      if (!described.value.item.missing)
        current = {
          path: record.path,
          head: described.value.head,
          branch: described.value.item.branch,
        };
    }
    const latest = deps.repository.snapshot(project.id);
    if (latest.isErr()) return err(latest.error);
    input = {
      ...input,
      conversations: latest.value.conversations.filter(
        (conversation) => conversation.cwd === record.path,
      ),
    };
    const safety = worktreeSafety(input);
    const conflict = safety.conflict && (!gone || !plan) ? safety.conflict : null;
    if (conflict) return err(conflict);
    const protectedRefs = await deps.git.protect(project, current);
    if (protectedRefs.isErr()) return err(protectedRefs.error);
    let moved: Result<string[], WorktreeError>;
    try {
      if (!gone) {
        const confirmed = deps.repository.snapshot(project.id);
        if (confirmed.isErr()) return err(confirmed.error);
        const safety = worktreeSafety({
          ...input,
          conversations: confirmed.value.conversations.filter(
            (conversation) => conversation.cwd === record.path,
          ),
        });
        if (safety.conflict) return err(safety.conflict);
      }
      if (!plan) {
        plan = {
          worktreeRemoved: gone,
          identity: identity.value,
        };
      }
      const pending: WorktreeRemovalPlan = {
        ...plan,
        worktreeRemoved: gone,
      };
      const saved = await deps.removals.save(project, id, pending);
      if (saved.isErr()) return err(saved.error);
      plan = pending;
      if (gone && deps.terminals) await deps.terminals.sessions.endAt(record.path);
      if (!gone) {
        const confirmed = deps.repository.snapshot(project.id);
        if (confirmed.isErr()) return err(confirmed.error);
        if (closing.kind !== "cleanup" && closing.kind !== "delete") {
          const confirmedById = new Map(
            confirmed.value.conversations.map((conversation) => [conversation.id, conversation]),
          );
          const target = confirmedById.get(closing.conversationId);
          if (!target || !worktreeConversationEnded(target, confirmedById))
            return ok({ kind: "none" });
        }
        const latestSafety = worktreeSafety({
          ...input,
          conversations: confirmed.value.conversations.filter(
            (conversation) => conversation.cwd === record.path,
          ),
        });
        if (latestSafety.conflict) return err(latestSafety.conflict);
        if (deps.terminals) await deps.terminals.sessions.endAt(record.path);
        const removed = present.value
          ? await deps.git.remove(project.path, record.path)
          : await deps.git.prune(project.path);
        if (removed.isErr()) return err(removed.error);
        plan = { ...plan, worktreeRemoved: true };
      }
      const updated = await deps.removals.save(project, id, plan);
      moved = deps.unitOfWork.run((repository) => repository.remove(record, project, deps.now()));
      if (updated.isErr()) return err(updated.error);
    } finally {
      await protectedRefs.value.release();
    }
    if (moved.isErr()) return err(moved.error);
    const cleared = await deps.removals.clear(project, id);
    if (cleared.isErr()) return err(cleared.error);
    const branch =
      closing.kind === "withdraw"
        ? {
            removed: false,
            kept: record.branchCreated
              ? { name: record.branch, message: "取り下げではブランチを残します" }
              : null,
          }
        : await removeWorktreeBranch(deps.git, project, record, {
            mergedPrHeads,
            ...(deps.log ? { log: (message) => deps.log!(message) } : {}),
          });
    return ok({
      kind: "removed" as const,
      keptBranch: branch.kept,
      ...(closing.kind === "cleanup" ? { moved: moved.value } : {}),
    });
  }
}

function appCreatedWorktree(record: WorktreeRecord, project: { path: string }) {
  return dirname(record.path) === join(project.path, ".claude/worktrees");
}

function cleanupState(snapshot: WorktreeSnapshot, record: WorktreeRecord, check: CleanupCheck) {
  const conversation = snapshot.conversations.find(
    (conversation) => conversation.id === check.conversationId,
  );
  return (
    !!conversation &&
    worktreeConversationCompleted(conversation) &&
    conversation.worktreeId === record.id &&
    conversation.approvalMergedAt !== null
  );
}

function designCompletedIn(
  byId: Map<string, WorktreeConversation>,
  conversation: WorktreeConversation,
): boolean {
  if (conversation.kind === "chat")
    return worktreeConversationStage(conversation) === "design_completed";
  const parent = conversation.parentId ? byId.get(conversation.parentId) : undefined;
  return parent !== undefined && designCompletedIn(byId, parent);
}

function cleanupStop(
  snapshot: WorktreeSnapshot,
  record: WorktreeRecord,
  _check: CleanupCheck,
): ClosingOutcome | null {
  const byId = new Map(
    snapshot.conversations.map((conversation) => [conversation.id, conversation]),
  );
  const open = snapshot.conversations.filter(
    (conversation) =>
      conversation.cwd === record.path &&
      !worktreeConversationEnded(conversation, byId) &&
      !designCompletedIn(byId, conversation),
  );
  if (open.length > 0) return { kind: "shared" };
  if (byId.get(_check.conversationId)?.liveBackground) return { kind: "background" };
  return null;
}

function inDeletedFamily(
  conversation: WorktreeConversation,
  byId: Map<string, WorktreeConversation>,
  targetId: string,
): boolean {
  let current: WorktreeConversation | undefined = conversation;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    if (current.id === targetId) return true;
    seen.add(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return false;
}

function closingStop(
  snapshot: WorktreeSnapshot,
  record: WorktreeRecord,
  closing: ClosingCheck,
): ClosingOutcome | null {
  const byId = new Map(
    snapshot.conversations.map((conversation) => [conversation.id, conversation]),
  );
  const target = byId.get(closing.conversationId);
  if (closing.kind !== "delete") {
    if (!target || !worktreeConversationEnded(target, byId)) return { kind: "none" };
  }
  const shared = snapshot.conversations.some(
    (conversation) =>
      conversation.cwd === record.path &&
      !worktreeConversationEnded(conversation, byId) &&
      !(closing.kind === "delete" && inDeletedFamily(conversation, byId, closing.conversationId)),
  );
  if (shared) return { kind: "shared" };
  if (closing.background || target?.liveBackground) return { kind: "background" };
  return null;
}
