import { err, ok, type Result } from "neverthrow";
import {
  improvementErrors,
  type ImprovementComment,
  type ImprovementQuote,
  type ImprovementSessionRecord,
} from "../../../../shared/api/improvements";
import { diffTextFromItems, type ItemDiff } from "../../../../shared/improvements/diff-content";
import { diffHashFromItems } from "../../../../shared/improvements/item-diff";
import {
  checkCommentReply,
  commentReplyPrompt,
  commentReplyResumePrompt,
  editableRange,
  latestDeveloperMessage,
  loosensByItems,
  parsePaths,
  readableRange,
} from "../domain/improvements";
import type { ImprovementItemRow, ImprovementRepository } from "../domain/improvements";
import { improvementLessons, itemBackground, itemEditPaths } from "./improvement-context";
import type { ImprovementOperationError } from "./improvement-items";
import type { ImprovementQueue } from "./improvement-queue";
import type { ImprovementSerializer } from "./improvement-serializer";
import type { ImprovementSessionRunner } from "./improvement-session";
import {
  commentWorkspaceId,
  workspacePrompt,
  workspaceRoots,
  type ImprovementWorkspaceService,
} from "./improvement-workspace";

export type CommentDependencies = {
  repo: ImprovementRepository;
  session: ImprovementSessionRunner;
  queue: ImprovementQueue;
  workspace: ImprovementWorkspaceService;
  serializer: ImprovementSerializer;
  appRepository: string;
  rebasing: ReadonlySet<string>;
  migrating: (repositoryPath: string | null) => boolean;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
};

function itemDiff(item: ImprovementItemRow): ItemDiff {
  return { path: item.path, before: item.before, after: item.after };
}

function diffsOf(items: readonly ImprovementItemRow[]): ItemDiff[] {
  return items
    .filter((item) => !(item.before === null && item.after === null))
    .filter((item) => item.before !== item.after)
    .map(itemDiff);
}

export function createImprovementComments(deps: CommentDependencies) {
  const { repo, session, queue, workspace, id } = deps;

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
    const repositoryPath = improvement.repositoryPath;
    const defaultBranch = improvement.defaultBranch;
    if (!repositoryPath || !defaultBranch) {
      await failureComment(item, "リポジトリがありません。");
      return;
    }
    await deps.serializer.runMany([repositoryPath, deps.appRepository], async () => {
      try {
        const criteria = await workspace.loadCriteria();
        if (criteria.isErr()) {
          await failureComment(item, criteria.error);
          return;
        }
        const fetched = await workspace.fetchTip(repositoryPath, defaultBranch);
        if (fetched.isErr()) {
          await failureComment(item, fetched.error.message);
          return;
        }
        const tip = fetched.value.tip;
        workspace.noteTip(repositoryPath, defaultBranch, tip);
        const personalPaths = parsePaths(repo.settings().personalPaths);
        const scope = { target: improvement.target, personalPaths };
        const paths = itemEditPaths(improvement, repo.settings(), parsePaths);
        const editable = editableRange(
          improvement.target,
          improvement.source,
          personalPaths,
          paths,
        );
        const readable = readableRange(improvement.target, personalPaths);
        const before = repo.comments(item.id);
        const { comment, thread } = latestDeveloperMessage(before);
        const quote = before.findLast((entry) => entry.author === "developer")?.quote ?? null;
        const lessons = improvementLessons(repo, improvement.id);
        const why = itemBackground(repo, improvement, lessons);
        const currentItems = repo.items(improvement.id);
        const currentDiffHash = diffHashFromItems(diffsOf(currentItems));
        const diff = diffTextFromItems([itemDiff(item)]);
        const saved = item.session;
        const diffChanged = saved !== null && saved.diffHash !== currentDiffHash;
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
            diffHash: currentDiffHash,
          };
          repo.updateItem(item.id, { session: sessionRecord });
        };
        const result = await workspace.withPreparedWorkspace(
          {
            repositoryPath,
            defaultBranch,
            workspaceId: commentWorkspaceId(item.id),
            tip,
            scope,
            upTo: { createdAt: improvement.createdAt, id: improvement.id },
            criteria: criteria.value.text,
          },
          async (workspacePath): Promise<Result<void, string>> => {
            const info = workspacePrompt(workspacePath, scope, { editable, readable });
            const context = {
              criteria: criteria.value.text,
              target: improvement.target,
              repositoryPath,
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
              resumePrompt: commentReplyResumePrompt(context, { diffChanged, criteriaChanged }),
              requireEnabled: false,
              onSession: saveSession,
              validate: async (text, attempt) => {
                const read = new Map<string, string | null>();
                try {
                  const value = JSON.parse(text) as { edits?: { path?: unknown }[] | null };
                  for (const edit of Array.isArray(value.edits) ? value.edits : [])
                    if (typeof edit?.path === "string")
                      read.set(edit.path, await workspace.readFile(workspacePath, edit.path));
                } catch {
                  read.clear();
                }
                return checkCommentReply(text, attempt, {
                  target: improvement.target,
                  source: improvement.source,
                  paths,
                  read: (path) => read.get(path) ?? null,
                  appLoosens: (changes) => {
                    const merged = new Map(
                      diffsOf(repo.items(improvement.id)).map((entry) => [
                        entry.path,
                        { before: entry.before, after: entry.after },
                      ]),
                    );
                    for (const [path, change] of changes ?? [])
                      merged.set(path, { before: change.before, after: change.after });
                    return loosensByItems(
                      improvement.target,
                      [...merged].map(([path, change]) => ({ path, ...change })),
                    );
                  },
                });
              },
            });
            if (checked.isErr()) return err(checked.error.message);
            const outcome = checked.value;
            const at = deps.now();
            const fixedEntries =
              outcome.edits !== null && outcome.changes
                ? [...outcome.changes].filter(([, change]) => change.before !== change.after)
                : [];
            if (fixedEntries.length > 0 && outcome.changes) {
              const title = outcome.title ?? improvement.title;
              const body = outcome.body ?? improvement.body;
              const next = new Map<string, ItemDiff>(
                diffsOf(repo.items(improvement.id)).map((entry) => [entry.path, entry]),
              );
              for (const [path, change] of outcome.changes) {
                if (change.before === change.after) next.delete(path);
                else next.set(path, { path, before: change.before, after: change.after });
              }
              const newDiffHash = diffHashFromItems([...next.values()]);
              if (sessionRecord !== null)
                sessionRecord = { ...sessionRecord, diffHash: newDiffHash };
              const fixedPaths = fixedEntries.map(([path]) => path);
              repo.transaction(() => {
                repo.update(improvement.id, {
                  title,
                  body,
                  appliedCommit: null,
                  loosensVerification: outcome.loosensVerification,
                  justification: outcome.justification,
                  updatedAt: at,
                });
                repo.syncItems(improvement.id, [...next.values()], at, id);
                for (const path of fixedPaths) {
                  const fixedItem = repo.items(improvement.id).find((entry) => entry.path === path);
                  if (fixedItem)
                    repo.updateItem(fixedItem.id, {
                      conflictResolved: false,
                      error: outcome.reply,
                      updatedAt: at,
                    });
                }
                const current = repo.getItem(item.id);
                if (current) {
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
                    changedDiff: true,
                    failed: false,
                    createdAt: at,
                  });
                }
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
        );
        if (result.isErr()) await failureComment(item, result.error);
      } catch {
        await failureComment(item, "処理に失敗しました。");
      }
    });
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
      if (deps.rebasing.has(improvement.id)) return err(improvementErrors.rebasing);
      if (deps.migrating(improvement.repositoryPath)) return err(improvementErrors.migrating);
      if (improvement.state === "applying") return err(improvementErrors.applying);
      if (improvement.state !== "open" && improvement.state !== "adopted")
        return err(improvementErrors.itemUnavailable);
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
