import { err, ok, type Result } from "neverthrow";
import {
  improvementErrors,
  type ImprovementComment,
  type ImprovementQuote,
  type ImprovementSessionRecord,
} from "../../../../shared/api/improvements";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  checkCommentReply,
  commentReplyPrompt,
  commentReplyResumePrompt,
  editableRange,
  latestDeveloperMessage,
  loosensByFullChanges,
  overlappingPaths,
  parsePaths,
  readableRange,
  verificationFile,
} from "../domain/improvements";
import { diffPaths } from "../../../../shared/improvements/diff-hash";
import type { ImprovementItemRow, ImprovementRepository } from "../domain/improvements";
import {
  improvementCommitMessage,
  improvementLessons,
  itemBackground,
  itemEditPaths,
  otherPendingFiles,
} from "./improvement-context";
import {
  commentWorkspaceId,
  improvementWorkspace,
  workspacePrompt,
  workspaceRoots,
} from "./improvement-workspace";
import type { ImprovementOperationError } from "./improvement-items";
import type { ImprovementQueue } from "./improvement-queue";
import type { ImprovementSessionRunner } from "./improvement-session";

export type CommentDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  session: ImprovementSessionRunner;
  queue: ImprovementQueue;
  rebasing: ReadonlySet<string>;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
  state: string;
  appRepository: string;
};

export function createImprovementComments(deps: CommentDependencies) {
  const { repo, git, session, queue, id } = deps;
  const workspace = improvementWorkspace({
    git,
    state: deps.state,
    id,
    appRepository: deps.appRepository,
  });

  async function failureComment(item: ImprovementItemRow, reason: string) {
    const at = deps.now();
    repo.transaction(() => {
      const current = repo.getItem(item.id);
      if (!current) return;
      repo.updateItem(item.id, { replyingSince: null, updatedAt: at });
      repo.addComment({
        id: id(),
        itemId: item.id,
        author: "ai",
        body: `返信できませんでした: ${reason.split(/\r?\n/)[0]}`,
        quote: null,
        changedDiff: false,
        failed: true,
        createdAt: at,
      });
    });
    deps.changed(item.improvementId);
  }

  async function reply(itemId: string) {
    const item = repo.getItem(itemId);
    if (!item) return;
    const improvement = repo.get(item.improvementId);
    if (!improvement) {
      await failureComment(item, "改善案が見つかりません。");
      return;
    }
    try {
      const criteria = await workspace.loadCriteria();
      if (criteria.isErr()) {
        await failureComment(item, criteria.error);
        return;
      }
      const repositoryPath = improvement.repositoryPath;
      const baseCommit = improvement.baseCommit;
      const headCommit = improvement.headCommit;
      const branch = improvement.branch;
      if (!repositoryPath || !baseCommit || !headCommit || !branch) {
        await failureComment(item, "ブランチがありません。");
        return;
      }
      const personalPaths = parsePaths(repo.settings().personalPaths);
      const scope = { target: improvement.target, personalPaths };
      const paths = itemEditPaths(improvement, repo.settings(), parsePaths);
      const editable = editableRange(improvement.target, improvement.source, personalPaths, paths);
      const readable = readableRange(improvement.target, personalPaths);
      const before = repo.comments(item.id);
      const { comment, thread } = latestDeveloperMessage(before);
      const quote = before.findLast((entry) => entry.author === "developer")?.quote ?? null;
      const lessons = improvementLessons(repo, improvement.id);
      const why = itemBackground(repo, improvement, lessons);
      const diffResult = await git.diff(repositoryPath, baseCommit, headCommit, item.path);
      const diff = diffResult.isOk() ? diffResult.value : "";
      const saved = item.session;
      const headChanged = saved !== null && saved.headCommit !== headCommit;
      const criteriaChanged = saved !== null && saved.criteriaTip !== criteria.value.tip;
      let sessionRecord: ImprovementSessionRecord | null = null;
      const saveSession = (opened: {
        id: string;
        model: string;
        agent: ImprovementSessionRecord["agent"];
        apiProvider: ImprovementSessionRecord["apiProvider"];
      }) => {
        sessionRecord = {
          id: opened.id,
          agent: opened.agent,
          apiProvider: opened.apiProvider,
          model: opened.model,
          criteriaTip: criteria.value.tip,
          headCommit,
        };
        repo.updateItem(item.id, { session: sessionRecord });
      };
      const result = await workspace.withWorkspace(
        repositoryPath,
        commentWorkspaceId(item.id),
        headCommit,
        async (workspacePath): Promise<Result<void, string>> => {
          const info = workspacePrompt(workspacePath, scope, { editable, readable });
          const baseContents = new Map<string, string | null>();
          const currentContents = new Map<string, string | null>();
          if (improvement.target === "harness") {
            const fullDiff = await git.diff(repositoryPath, baseCommit, headCommit);
            if (fullDiff.isOk()) {
              for (const path of diffPaths(fullDiff.value).filter(verificationFile)) {
                baseContents.set(path, await git.readFileAt(workspacePath, baseCommit, path));
                currentContents.set(path, await git.readFile(workspacePath, path));
              }
            }
          }
          const context = {
            criteria: criteria.value.text,
            target: improvement.target,
            repositoryPath,
            branch,
            source: improvement.source,
            title: improvement.title,
            body: improvement.body,
            why,
            diff,
            lessons,
            judgments: (improvement.judgments ?? []).map((judgment) => ({
              title: judgment.title,
              reason: judgment.reason,
            })),
            thread,
            comment,
            quote,
            workspace: info,
          };
          const checked = await session.run({
            purpose: "improvement_comment_reply",
            cwd: workspacePath,
            roots: workspaceRoots(workspacePath, scope),
            context: {
              improvementId: improvement.id,
              projectId: improvement.projectId ?? "",
            },
            saved: saved
              ? {
                  id: saved.id,
                  agent: saved.agent,
                  apiProvider: saved.apiProvider,
                  model: saved.model,
                }
              : null,
            freshPrompt: commentReplyPrompt(context),
            resumePrompt: commentReplyResumePrompt(context, { headChanged, criteriaChanged }),
            requireEnabled: false,
            onSession: saveSession,
            validate: async (text, attempt) => {
              const read = new Map<string, string | null>();
              try {
                const value = JSON.parse(text) as { edits?: { path?: unknown }[] | null };
                for (const edit of Array.isArray(value.edits) ? value.edits : [])
                  if (typeof edit?.path === "string") {
                    read.set(edit.path, await git.readFile(workspacePath, edit.path));
                    if (
                      improvement.target === "harness" &&
                      verificationFile(edit.path) &&
                      !baseContents.has(edit.path)
                    ) {
                      baseContents.set(
                        edit.path,
                        await git.readFileAt(workspacePath, baseCommit, edit.path),
                      );
                      currentContents.set(edit.path, read.get(edit.path) ?? null);
                    }
                  }
              } catch {
                read.clear();
              }
              const checked = checkCommentReply(text, attempt, {
                target: improvement.target,
                source: improvement.source,
                paths,
                read: (path) => read.get(path) ?? null,
                appLoosens: (changes) =>
                  loosensByFullChanges(improvement.target, baseContents, currentContents, changes),
              });
              if (checked.isErr()) return checked;
              if (checked.value.changes) {
                const otherFiles = otherPendingFiles(repo, repositoryPath, improvement.id);
                const overlap = overlappingPaths([...checked.value.changes.keys()], otherFiles);
                if (overlap.length > 0)
                  return err(
                    `変えるファイルが同じリポジトリのほかの未反映の案と重なります: ${overlap.join(", ")}`,
                  );
              }
              return checked;
            },
          });
          if (checked.isErr()) return err(checked.error.message);
          const outcome = checked.value;
          const at = deps.now();
          if (outcome.edits !== null && outcome.changes && outcome.changes.size > 0) {
            const title = outcome.title ?? improvement.title;
            const body = outcome.body ?? improvement.body;
            const fixedPaths = [...outcome.changes.keys()];
            const committed = await git.commit(
              workspacePath,
              new Map([...outcome.changes].map(([path, change]) => [path, change.after])),
              improvementCommitMessage(repo, improvement, [outcome.reply], { title, body }),
            );
            if (committed.isErr()) return err(committed.error.message);
            const newHead = committed.value;
            const updated = await git.updateBranch(repositoryPath, branch, newHead);
            if (updated.isErr()) return err(updated.error.message);
            const changedPaths = await git.changedPaths(repositoryPath, baseCommit, newHead);
            const syncedPaths = changedPaths.isOk() ? changedPaths.value : null;
            if (sessionRecord !== null) sessionRecord = { ...sessionRecord, headCommit: newHead };
            repo.transaction(() => {
              repo.update(improvement.id, {
                headCommit: newHead,
                title,
                body,
                appliedCommit: null,
                loosensVerification: outcome.loosensVerification,
                justification: outcome.justification,
                updatedAt: at,
              });
              if (syncedPaths !== null) repo.syncItemPaths(improvement.id, syncedPaths, at, id);
              const current = repo.getItem(item.id);
              if (!current) return;
              repo.updateItem(item.id, {
                replyingSince: null,
                updatedAt: at,
                ...(sessionRecord ? { session: sessionRecord } : {}),
              });
              for (const path of fixedPaths) {
                const fixedItem = repo.items(improvement.id).find((entry) => entry.path === path);
                if (fixedItem && fixedItem.conflictResolved)
                  repo.updateItem(fixedItem.id, { conflictResolved: false, updatedAt: at });
              }
              repo.addComment({
                id: id(),
                itemId: item.id,
                author: "ai",
                body: outcome.reply,
                quote: null,
                changedDiff: true,
                failed: false,
                createdAt: at,
              });
              for (const path of fixedPaths)
                repo.addEvent({
                  improvementId: improvement.id,
                  at,
                  kind: "diff_fixed",
                  path,
                });
            });
          } else {
            repo.transaction(() => {
              const current = repo.getItem(item.id);
              if (!current) return;
              repo.updateItem(item.id, {
                replyingSince: null,
                updatedAt: at,
                ...(sessionRecord ? { session: sessionRecord } : {}),
              });
              repo.addComment({
                id: id(),
                itemId: item.id,
                author: "ai",
                body: outcome.reply,
                quote: null,
                changedDiff: false,
                failed: false,
                createdAt: at,
              });
            });
          }
          deps.changed(improvement.id);
          return ok(undefined);
        },
        scope,
      );
      if (result.isErr()) {
        await failureComment(item, result.error);
      }
    } catch {
      await failureComment(item, "処理に失敗しました。");
    }
  }

  return {
    submit(
      itemId: string,
      body: string,
      quote: ImprovementQuote | null = null,
    ): Result<{ comment: ImprovementComment }, ImprovementOperationError> {
      const item = repo.getItem(itemId);
      if (!item) return err(improvementErrors.itemNotFound);
      const improvement = repo.get(item.improvementId);
      if (!improvement) return err(improvementErrors.notFound);
      if (improvement.state === "applying") return err(improvementErrors.applying);
      if (improvement.state !== "open" && improvement.state !== "adopted")
        return err(improvementErrors.itemUnavailable);
      if (deps.rebasing.has(improvement.id)) return err(improvementErrors.rebasing);
      if (item.replyingSince !== null) return err(improvementErrors.replying);
      const at = deps.now();
      const comment = {
        id: id(),
        itemId,
        author: "developer" as const,
        body,
        quote,
        changedDiff: false,
        failed: false,
        createdAt: at,
      };
      repo.transaction(() => {
        repo.addComment(comment);
        repo.updateItem(itemId, { replyingSince: at, updatedAt: at });
        repo.update(item.improvementId, { updatedAt: at });
      });
      deps.changed(item.improvementId);
      void queue.enqueue(() => reply(itemId));
      const { itemId: _item, ...view } = comment;
      return ok({ comment: view });
    },
  };
}
