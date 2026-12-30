import { resolve } from "node:path";
import { ok } from "neverthrow";
import {
  buildImplementationRequest,
  implementationRequestTooLong,
  implementationRunsAtRoot,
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
import type {
  ConversationWorktree,
  WorktreeGit,
  WorktreeGitTree,
} from "../../../../shared/workspace/worktree-conversation";

export type ImplementationWorktree = ConversationWorktree;
export type ImplementationGitTree = WorktreeGitTree;
export type ImplementationGit = WorktreeGit;

export type DesignCompletionRow = {
  sourceId: string;
  approvalSeq: number;
  requestHash: string;
  mode: "design_only" | "implement";
  completedAt: number | null;
};

export type ImplementationStore = {
  transaction<T>(fn: () => T): T;
  get(sourceId: string, approvalSeq: number): DesignCompletionRow | null;
  approval(sourceId: string, seq: number): { text: string } | null;
  designSkill(sourceId: string): DesignSkill | null;
  project(id: string): { id: string; path: string; defaultBranch: string; removed: boolean } | null;
  worktree(id: string): ImplementationWorktree | null;
  queuedCount(conversationId: string): number;
  writeDesignOnly(input: {
    sourceId: string;
    approvalSeq: number;
    requestHash: string;
    now: number;
  }): void;
  completeImplement(input: {
    sourceId: string;
    approvalSeq: number;
    requestHash: string;
    queuedId: string;
    text: string;
    now: number;
  }): void;
};

export type ImplementationDependencies = {
  runtime: ConversationRuntime;
  store: ImplementationStore;
  git: ImplementationGit;
  skillCommandName(skill: string): string;
  now(): number;
  id(): string;
  isActiveExecution?(conversationId: string): boolean;
};

export type CompleteDesignSuccess =
  | { result: "design_only" }
  | {
      result: "started" | "existing";
      conversation_id: string;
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
const stateChangedMessage =
  "設計の会話の状態が変わりました。読み直してから、もう一度お知らせください。";
const projectRemovedMessage = "プロジェクトの登録が解除されています。設計の完了を記録できません。";
const requestTooLong =
  "実装の指示が 8,000 文字を超えます。設計書や issue にまとめて参照先を指定し、要件や追加の指示を短くしてから、もう一度お知らせください。";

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
  conversation: Conversation,
): CompleteDesignOutcome {
  return successOutcome({
    result,
    conversation_id: conversation.id,
    run_state: conversation.runState,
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
  if (!project || project.removed) return fail(projectRemovedMessage);

  const startSeq = source.lastSeq;
  const existing = store.get(source.id, request.approvalSeq);
  if (existing) {
    if (existing.mode !== request.mode) return fail(existingDifferent);
    if (request.mode === "design_only") {
      if (!requestMatches(existing.requestHash, request, hash)) return fail(existingDifferent);
      if (existing.completedAt !== null) return successOutcome({ result: "design_only" });
      return completeDesignOnly(deps, source, request, hash);
    }
    if (!requestMatches(existing.requestHash, request, hash)) return fail(existingDifferent);
    const resolved = resolveImplement(store, source.id, request);
    if (!resolved.ok) return fail(resolved.message);
    if (existing.completedAt !== null) return implementSuccess("existing", source);
  }

  const approval = store.approval(source.id, request.approvalSeq);
  if (!approval || approval.text.trim() === "") return fail(missingApproval);
  if (store.queuedCount(source.id) > 0) return fail(undeliveredMessage);
  if (request.mode === "design_only") return completeDesignOnly(deps, source, request, hash);
  const resolved = resolveImplement(store, source.id, request);
  if (!resolved.ok) return fail(resolved.message);
  const invalid = await validateImplement(deps, source, project, resolved.request);
  if (invalid) return fail(invalid);
  const requestText = buildImplementationRequest({
    subject: resolved.request.subject,
    skill: resolved.request.skill,
    skillCommand: `/${deps.skillCommandName(resolved.request.skill)}`,
    documents: resolved.request.documents,
    issues: resolved.request.issues,
    requirements: resolved.request.requirements,
    instructions: resolved.request.instructions,
    worktreePath: source.cwd,
    orchestrator: implementationRunsAtRoot(resolved.request.skill),
  });
  if (implementationRequestTooLong(requestText)) return fail(requestTooLong);
  return finalizeImplement(deps, source, resolved.request, hash, startSeq, requestText);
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
      return "設計の会話の worktree が消えているので、実装を始められません。設計の作業場所を確かめてください。";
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
        throw new FinalizeRefused(stateChangedMessage);
      const project = store.project(current.projectId);
      if (!project || project.removed) throw new FinalizeRefused(projectRemovedMessage);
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

function finalizeImplement(
  deps: ImplementationDependencies,
  source: Conversation,
  request: ImplementRequest,
  hash: string,
  startSeq: number,
  requestText: string,
): CompleteDesignOutcome {
  const { runtime, store } = deps;
  let committed = false;
  try {
    store.transaction(() => {
      const current = runtime.store.get(source.id);
      if (
        !current ||
        current.stage === "withdrawn" ||
        !isWorking(deps, current) ||
        current.projectId !== source.projectId
      )
        throw new FinalizeRefused(stateChangedMessage);
      const project = store.project(current.projectId);
      if (!project || project.removed) throw new FinalizeRefused(projectRemovedMessage);
      if (turnChangedAfter(runtime.store.events(current.id), startSeq))
        throw new FinalizeRefused(stateChangedMessage);
      if (!store.approval(current.id, request.approvalSeq))
        throw new FinalizeRefused(missingApproval);
      if (store.queuedCount(current.id) > 0) throw new FinalizeRefused(undeliveredMessage);
      if (store.get(current.id, request.approvalSeq)) throw new FinalizeRefused(existingDifferent);
      store.completeImplement({
        sourceId: current.id,
        approvalSeq: request.approvalSeq,
        requestHash: hash,
        queuedId: deps.id(),
        text: requestText,
        now: deps.now(),
      });
      committed = true;
    });
    runtime.partsChanged(source.id, ["stage"]);
  } catch (error) {
    if (error instanceof FinalizeRefused) return fail(error.message);
    const existing = store.get(source.id, request.approvalSeq);
    if (
      existing?.completedAt != null &&
      existing.mode === "implement" &&
      requestMatches(existing.requestHash, request, hash)
    )
      return implementSuccess(
        committed ? "started" : "existing",
        runtime.store.get(source.id) ?? source,
      );
    return fail(errorText(error));
  }
  return implementSuccess("started", runtime.store.get(source.id) ?? source);
}
