import { err, ok, type Result } from "neverthrow";
import { improvementErrors, type ImprovementComment } from "../../../../shared/api/improvements";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  checkCommentReply,
  commentReplyPrompt,
  commitMessage,
  editablePath,
  historyText,
  lessonText,
  maxSelectedFiles,
  parseFileSelection,
  parsePaths,
  selectContents,
} from "../domain/improvements";
import type { ImprovementItemRow, ImprovementRepository } from "../domain/improvements";
import { askLessons, type LessonDependencies } from "./lesson-queue";
import { improvementLessons, itemBackground, itemEditPaths } from "./improvement-context";
import { improvementWorkspace } from "./improvement-workspace";
import { recomputeImprovement } from "./improvement-items";
import type { ImprovementOperationError } from "./improvement-items";
import type { ImprovementQueue } from "./improvement-queue";

export type CommentDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  ask: Omit<LessonDependencies, "round">;
  queue: ImprovementQueue;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
  state: string;
  appRepository: string;
};

export function createImprovementComments(deps: CommentDependencies) {
  const { repo, git, ask, queue, id } = deps;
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
        changedDiff: false,
        failed: true,
        createdAt: at,
      });
      recomputeImprovement(repo, item.improvementId, at);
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
      const paths = itemEditPaths(improvement, repo.settings(), parsePaths);
      const before = repo.comments(item.id);
      const lessons = improvementLessons(repo, improvement.id);
      const why = itemBackground(repo, improvement, item, lessons);
      const diffResult = await git.diff(repositoryPath, baseCommit, headCommit, item.path);
      const diff = diffResult.isOk() ? diffResult.value : "";
      const result = await workspace.withWorkspace(
        repositoryPath,
        improvement.id,
        headCommit,
        async (workspacePath): Promise<Result<void, string>> => {
          const listed = await git.listFiles(workspacePath);
          if (listed.isErr()) return err(listed.error.message);
          const files = listed.value.filter((file) =>
            editablePath(improvement.target, file.path, paths),
          );
          const tracked = new Set(files.map((file) => file.path));
          const selection = await askLessons(
            ask,
            "improvement_comment_files",
            [
              `コメントへの返信のために読むファイルを ${maxSelectedFiles} 件まで選び、パスの JSON 配列だけを返す。`,
              "改善案を作る基準",
              criteria.value.text,
              "改善案",
              JSON.stringify({ title: improvement.title, body: improvement.body }),
              "変更背景",
              why,
              "変更の単位の現在の差分",
              diff,
              improvement.source === "lessons" ? "関係する教訓" : "判断の記録",
              improvement.source === "lessons"
                ? lessonText(lessons)
                : JSON.stringify(improvement.judgments ?? []),
              "スレッドの履歴",
              historyText(before),
              "ファイルの一覧 (パスと大きさ)",
              files.map(({ path, size }) => `${path} ${size}`).join("\n"),
            ].join("\n"),
            (text) => parseFileSelection(text, tracked),
          );
          if (selection.isErr()) return err(selection.error.message);
          const selected = [...selection.value];
          if (tracked.has(item.path) && !selected.includes(item.path)) selected.unshift(item.path);
          const contents = selectContents(
            await Promise.all(
              selected.map(async (path) => ({
                path,
                content: (await git.readFile(workspacePath, path)) ?? "",
              })),
            ),
          );
          const checked = await askLessons(
            ask,
            "improvement_comment_reply",
            commentReplyPrompt({
              criteria: criteria.value.text,
              target: improvement.target,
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
              thread: before,
              contents,
            }),
            async (text, attempt) => {
              const read = new Map<string, string | null>();
              try {
                const value = JSON.parse(text) as { edits?: { path?: unknown }[] | null };
                for (const edit of Array.isArray(value.edits) ? value.edits : [])
                  if (typeof edit?.path === "string" && tracked.has(edit.path))
                    read.set(edit.path, await git.readFile(workspacePath, edit.path));
              } catch {
                read.clear();
              }
              return checkCommentReply(text, attempt, {
                target: improvement.target,
                source: improvement.source,
                paths,
                read: (path) => read.get(path) ?? null,
              });
            },
          );
          if (checked.isErr()) return err(checked.error.message);
          const outcome = checked.value;
          const at = deps.now();
          if (outcome.edits !== null && outcome.changes && outcome.changes.size > 0) {
            const title = outcome.title ?? improvement.title;
            const body = outcome.body ?? improvement.body;
            const committed = await git.commit(
              workspacePath,
              new Map([...outcome.changes].map(([path, change]) => [path, change.after])),
              commitMessage(title, body, repo.lessonIds(improvement.id)),
            );
            if (committed.isErr()) return err(committed.error.message);
            const newHead = committed.value;
            const updated = await git.updateBranch(repositoryPath, branch, newHead);
            if (updated.isErr()) return err(updated.error.message);
            const changedPaths = await git.changedPaths(repositoryPath, baseCommit, newHead);
            repo.transaction(() => {
              repo.update(improvement.id, {
                headCommit: newHead,
                title,
                body,
                loosensVerification: outcome.loosensVerification,
                justification: outcome.justification,
                updatedAt: at,
              });
              repo.syncItemPaths(improvement.id, changedPaths, at, id);
              const current = repo.getItem(item.id);
              if (!current) return;
              repo.updateItem(item.id, { replyingSince: null, updatedAt: at });
              repo.addComment({
                id: id(),
                itemId: item.id,
                author: "ai",
                body: outcome.reply,
                changedDiff: true,
                failed: false,
                createdAt: at,
              });
              recomputeImprovement(repo, improvement.id, at);
            });
          } else {
            repo.transaction(() => {
              const current = repo.getItem(item.id);
              if (!current) return;
              repo.updateItem(item.id, { replyingSince: null, updatedAt: at });
              repo.addComment({
                id: id(),
                itemId: item.id,
                author: "ai",
                body: outcome.reply,
                changedDiff: false,
                failed: false,
                createdAt: at,
              });
              recomputeImprovement(repo, improvement.id, at);
            });
          }
          deps.changed(improvement.id);
          return ok(undefined);
        },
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
    ): Result<{ comment: ImprovementComment }, ImprovementOperationError> {
      const item = repo.getItem(itemId);
      if (!item) return err(improvementErrors.itemNotFound);
      const improvement = repo.get(item.improvementId);
      if (!improvement) return err(improvementErrors.notFound);
      if (item.replyingSince !== null) return err(improvementErrors.replying);
      if (item.state === "applying") return err(improvementErrors.applying);
      if (item.state !== "open" && item.state !== "adopted")
        return err(improvementErrors.itemUnavailable);
      const at = deps.now();
      const comment = {
        id: id(),
        itemId,
        author: "developer" as const,
        body,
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
