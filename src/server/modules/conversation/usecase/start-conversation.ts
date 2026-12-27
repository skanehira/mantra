import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import type { ConversationWorkspaceChoice } from "../../../../shared/conversation/api";
import type {
  ConversationDependencies,
  ConversationError,
  ConversationWorktrees,
} from "../domain/ports";

type RunnerResponse = {
  status: number;
  body: unknown;
};

export async function startConversation(
  { projectId, workspace }: { projectId: string; workspace: ConversationWorkspaceChoice },
  deps: ConversationDependencies,
  worktrees?: ConversationWorktrees,
) {
  const project = deps.repository.project(projectId);
  if (!project)
    return err<never, ConversationError>({
      code: "not_found",
      message: "プロジェクトが見つかりません。",
    });
  if (workspace.kind === "new_worktree") {
    if (!worktrees)
      return err<never, ConversationError>({
        code: "internal",
        message: "worktree を読み込めません。",
      });
    const reserved = await worktrees.reserve(projectId, workspace.name);
    if (reserved.isErr()) return err(reserved.error);
    const reservation = reserved.value;
    const call = () =>
      deps.runner.call("POST", "/conversations", {
        project_id: projectId,
        kind: "chat",
        cwd: reservation.path,
        worktree_id: reservation.id,
        title: "新しい会話",
        worktree_preparing: true,
      });
    const noResponse = (result: Result<RunnerResponse, { code: string; message: string }>) =>
      result.isErr() || result.value.status === 503;
    let result = await call();
    if (noResponse(result)) result = await call();
    const respondCreated = (conversationId: string) => {
      const conversation = deps.repository.conversation(conversationId);
      if (!conversation)
        return err<never, ConversationError>({
          code: "internal",
          message: "作った会話を読み込めませんでした。",
        });
      deps.changed(conversationId, ["workspace"]);
      deps.inboxChanged?.([projectId]);
      worktrees.begin({
        conversationId,
        worktreeId: reservation.id,
        projectId,
        lease: reservation.lease,
      });
      return ok({ status: 201, body: { conversation, notice: null } });
    };
    if (noResponse(result)) {
      const existing = deps.repository.worktreePreparationByWorktree(reservation.id);
      if (existing) return respondCreated(existing.conversationId);
      reservation.lease.release();
      await worktrees.abandon(reservation.id);
      return result.isErr() ? err(result.error) : ok(result.value);
    }
    if (result.isErr()) return err(result.error);
    if (result.value.status >= 400) {
      reservation.lease.release();
      await worktrees.abandon(reservation.id);
      return ok(result.value);
    }
    const body = z.object({ conversation_id: z.string() }).parse(result.value.body);
    return respondCreated(body.conversation_id);
  }
  let cwd = project.path;
  let worktreeId: string | undefined;
  if (workspace.kind === "worktree") {
    if (!worktrees)
      return err<never, ConversationError>({
        code: "internal",
        message: "worktree を読み込めません。",
      });
    const found = await worktrees.find(projectId, workspace.worktreeId);
    if (found.isErr()) return err(found.error);
    ({ id: worktreeId, path: cwd } = found.value);
  }
  const result = await deps.runner.call("POST", "/conversations", {
    project_id: projectId,
    kind: "chat",
    cwd,
    ...(worktreeId === undefined ? {} : { worktree_id: worktreeId }),
    title: "新しい会話",
  });
  if (result.isErr()) return err(result.error);
  if (result.value.status >= 400) return ok(result.value);
  const body = z.object({ conversation_id: z.string() }).parse(result.value.body);
  return ok({
    status: 201,
    body: { conversation: deps.repository.conversation(body.conversation_id), notice: null },
  });
}
