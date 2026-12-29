import { basename } from "node:path";
import { err, ok } from "neverthrow";
import type { WorktreeItem } from "../../../../shared/api/worktree";
import { worktreeSafety } from "../../../../shared/workspace/worktree-safety";
import {
  worktreeConversationEnded,
  type GitWorktree,
  type WorktreeDependencies,
  type WorktreeRecord,
  type WorktreeSnapshot,
} from "../domain/worktree-ports";

export function mergedPrHeadsAt(snapshot: WorktreeSnapshot, path: string): string[] {
  return [
    ...new Set(
      snapshot.conversations
        .filter((conversation) => conversation.cwd === path)
        .flatMap((conversation) => conversation.mergedPrHeads),
    ),
  ];
}

export async function describeWorktree(
  snapshot: WorktreeSnapshot,
  entry: GitWorktree,
  record: WorktreeRecord | null,
  deps: WorktreeDependencies,
) {
  const mergedPrHeads = mergedPrHeadsAt(snapshot, entry.path);
  const status = await deps.git.status(snapshot.project, entry, mergedPrHeads);
  if (status.isErr()) return err(status.error);
  const conversations = snapshot.conversations.filter(
    (conversation) => conversation.cwd === entry.path,
  );
  const byId = new Map(
    snapshot.conversations.map((conversation) => [conversation.id, conversation]),
  );
  const safetyInput = {
    main: entry.path === snapshot.project.path,
    conversations,
    locked: entry.locked,
    uncommittedCount: status.value.uncommittedCount,
    uncommittedSample: status.value.uncommittedSample,
    unpushedCount: status.value.unpushedCount,
  };
  const safety = worktreeSafety(safetyInput);
  const item: WorktreeItem = {
    id: safetyInput.main ? null : record!.id,
    name: safetyInput.main ? "main" : basename(entry.path),
    path: entry.path,
    branch: status.value.branch,
    origin: safetyInput.main ? "main" : record!.origin,
    conversations: conversations
      .filter((conversation) => !worktreeConversationEnded(conversation, byId))
      .map(({ id, title, runState }) => ({ id, title, runState })),
    uncommittedCount: status.value.uncommittedCount,
    uncommittedSample: status.value.uncommittedSample,
    unpushedCount: status.value.unpushedCount,
    locked: entry.locked,
    missing: status.value.missing,
    terminalId: status.value.missing
      ? null
      : (deps.terminals?.sessions.runningId(entry.path) ?? null),
  };
  return ok({ item, safety, safetyInput, mergedPrHeads, head: status.value.head });
}

export async function listWorktrees(projectId: string, deps: WorktreeDependencies) {
  const snapshot = deps.repository.snapshot(projectId);
  if (snapshot.isErr()) return err(snapshot.error);
  const listed = await deps.git.list(snapshot.value.project.path);
  if (listed.isErr()) return err(listed.error);
  const blocked = deps.preparations.blockedWorktreeIds(projectId);
  if (blocked.isErr()) return err(blocked.error);
  const blockedIds = new Set(blocked.value);
  const entries = [
    ...listed.value.filter((entry) => entry.path === snapshot.value.project.path),
    ...listed.value.filter((entry) => entry.path !== snapshot.value.project.path),
  ];
  const worktrees: WorktreeItem[] = [];
  for (const entry of entries) {
    let record = snapshot.value.worktrees.find((record) => record.path === entry.path) ?? null;
    if (entry.path !== snapshot.value.project.path && record === null) {
      const discovered = deps.repository.discover({
        id: deps.id(),
        projectId,
        path: entry.path,
        branch: entry.branch ?? "",
        branchCreated: false,
        origin: "user",
      });
      if (discovered.isErr()) return err(discovered.error);
      record = discovered.value;
    }
    if (record && blockedIds.has(record.id)) continue;
    const described = await describeWorktree(snapshot.value, entry, record, deps);
    if (described.isErr()) return err(described.error);
    worktrees.push(described.value.item);
  }
  return ok({ worktrees });
}
