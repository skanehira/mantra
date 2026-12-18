import { err, ok, type Result } from "neverthrow";
import {
  improvementErrors,
  type ImprovementComment,
  type ImprovementEdit,
} from "../../../../shared/api/improvements";
import { redactLessonText } from "../../../../shared/api/lessons";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  checkFailureReply,
  commitMessage,
  failureReplyPrompt,
  type FileChanges,
  type ImprovementItemRow,
  type ImprovementRepository,
  type ImprovementRow,
} from "../domain/improvements";
import { askLessons, type LessonDependencies } from "./lesson-queue";
import { improvementLessons, itemBackground } from "./improvement-context";
import { improvementWorkspace } from "./improvement-workspace";
import { recomputeImprovement, type ImprovementOperationError } from "./improvement-items";
import type { ImprovementQueue } from "./improvement-queue";

export type FailureChatDependencies = {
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

function formatRange(range: { start: number; end: number } | null): string | null {
  if (!range) return null;
  return range.start === range.end ? `行 ${range.start}` : `行 ${range.start}〜${range.end}`;
}

type CheckedFailureReply = {
  reply: string;
  edits: ImprovementEdit[] | null;
  changes: FileChanges | null;
  title: string | null;
  body: string | null;
  loosensVerification: boolean;
  justification: string | null;
};

type FailureTarget = {
  improvement: ImprovementRow;
  selected: ImprovementItemRow[];
  repositoryPath: string;
  headCommit: string;
  branch: string;
  editPaths: string[];
  contents: Map<string, string | null>;
  adopted: {
    title: string;
    path: string;
    branch: string;
    why: string;
    diff: string;
    contents: { path: string; content: string }[];
  }[];
};

export function createImprovementFailureChat(deps: FailureChatDependencies) {
  const { repo, git, ask, queue, id } = deps;
  const workspace = improvementWorkspace({
    git,
    state: deps.state,
    id,
    appRepository: deps.appRepository,
  });
  const replying = new Set<string>();

  async function failureMessage(runId: string | null, threadId: string, reason: string) {
    const at = deps.now();
    const improvements = runId ? runImprovementIds(runId) : [];
    repo.transaction(() => {
      repo.addFailureMessage({
        id: id(),
        threadId,
        author: "ai",
        body: `返信できませんでした: ${reason.split(/\r?\n/)[0]}`,
        changedDiff: false,
        failed: true,
        createdAt: at,
      });
    });
    replying.delete(threadId);
    for (const improvementId of improvements) deps.changed(improvementId);
  }

  function runImprovementIds(runId: string): string[] {
    const run = repo.getRun(runId);
    if (!run) return [];
    const ids = new Set<string>();
    for (const itemId of run.itemIds) {
      const item = repo.getItem(itemId);
      if (item) ids.add(item.improvementId);
    }
    return [...ids];
  }

  async function reply(runId: string, threadId: string) {
    const run = repo.getRun(runId);
    if (!run) {
      replying.delete(threadId);
      return;
    }
    const improvementIds = runImprovementIds(runId);
    const items = run.itemIds
      .map((itemId) => repo.getItem(itemId))
      .filter((item): item is ImprovementItemRow => item !== null);
    try {
      const criteria = await workspace.loadCriteria();
      if (criteria.isErr()) {
        await failureMessage(runId, threadId, criteria.error);
        return;
      }
      const grouped = new Map<string, ImprovementItemRow[]>();
      for (const item of items)
        grouped.set(item.improvementId, [...(grouped.get(item.improvementId) ?? []), item]);
      const targets: FailureTarget[] = [];
      for (const [improvementId, selected] of grouped) {
        const improvement = repo.get(improvementId);
        if (!improvement) continue;
        const repositoryPath = improvement.repositoryPath;
        const headCommit = improvement.headCommit ?? improvement.baseCommit;
        const branch = improvement.branch;
        if (!repositoryPath || !headCommit || !branch) continue;
        const lessons = improvementLessons(repo, improvement.id);
        const editPaths =
          improvement.source === "criteria"
            ? ["docs/improvement-criteria.md"]
            : [...new Set(selected.map((item) => item.path))];
        const readPaths = [...new Set([...editPaths, ...selected.map((item) => item.path)])];
        const contents = new Map<string, string | null>();
        const read = await workspace.withWorkspace(
          repositoryPath,
          `failure-${improvement.id}-${id()}`,
          headCommit,
          async (ws): Promise<Result<void, string>> => {
            for (const path of readPaths) contents.set(path, await git.readFile(ws, path));
            return ok(undefined);
          },
        );
        if (read.isErr()) {
          await failureMessage(runId, threadId, read.error);
          return;
        }
        const adopted = await Promise.all(
          selected.map(async (item) => {
            const diff = await git.diff(
              repositoryPath,
              improvement.baseCommit ?? headCommit,
              headCommit,
              item.path,
            );
            const content = contents.get(item.path) ?? null;
            return {
              title: improvement.title,
              path: item.path,
              branch,
              why: itemBackground(repo, improvement, item, lessons),
              diff: diff.isOk() ? diff.value : "",
              contents: content === null ? [] : [{ path: item.path, content }],
            };
          }),
        );
        targets.push({
          improvement,
          selected,
          repositoryPath,
          headCommit,
          branch,
          editPaths,
          contents,
          adopted,
        });
      }
      if (targets.length === 0) {
        await failureMessage(runId, threadId, "ブランチがありません。");
        return;
      }
      const first = targets[0]!;
      const thread = repo.failureMessages(threadId);
      const failures = run.failures.map((failure) => ({
        repository: failure.repository,
        path: failure.path,
        range: formatRange(failure.range),
        reason: failure.reason,
      }));
      const outcome = await askLessons(
        ask,
        "improvement_failure_reply",
        failureReplyPrompt({
          criteria: criteria.value.text,
          failures,
          repositories: targets.map((target) => ({
            target: target.improvement.target,
            source: target.improvement.source,
            branch: target.branch,
          })),
          adopted: targets.flatMap((target) => target.adopted),
          gitOutput: redactLessonText(failures.map((failure) => failure.reason).join("\n")),
          thread,
        }),
        async (text, attempt) => {
          let record: Record<string, unknown>;
          try {
            const parsed = JSON.parse(text) as unknown;
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
              return err("返信の形が合いません。");
            record = parsed as Record<string, unknown>;
          } catch {
            return err("JSON で返してください。");
          }
          const rawEdits = record.edits;
          if (rawEdits !== null && !Array.isArray(rawEdits)) {
            const checked = checkFailureReply(text, attempt, {
              target: first.improvement.target,
              source: first.improvement.source,
              paths: first.editPaths,
              read: (path) => first.contents.get(path) ?? null,
            });
            return checked.map((value) => [{ target: first, value }]);
          }
          const edits = Array.isArray(rawEdits) ? rawEdits : null;
          const assigned = new Map<FailureTarget, unknown[]>();
          const unassigned: unknown[] = [];
          for (const edit of edits ?? []) {
            const path =
              typeof (edit as { path?: unknown })?.path === "string"
                ? (edit as { path: string }).path
                : null;
            const owners = path === null ? [] : targets.filter((t) => t.editPaths.includes(path));
            if (owners.length === 0) unassigned.push(edit);
            else
              for (const owner of owners)
                assigned.set(owner, [...(assigned.get(owner) ?? []), edit]);
          }
          if (unassigned.length)
            assigned.set(first, [...(assigned.get(first) ?? []), ...unassigned]);
          const checkedList: { target: FailureTarget; value: CheckedFailureReply }[] = [];
          for (const target of targets) {
            const subset =
              edits === null
                ? text
                : JSON.stringify({ ...record, edits: assigned.get(target) ?? [] });
            const checked = checkFailureReply(subset, attempt, {
              target: target.improvement.target,
              source: target.improvement.source,
              paths: target.editPaths,
              read: (path) => target.contents.get(path) ?? null,
            });
            if (checked.isErr()) return err(checked.error);
            checkedList.push({ target, value: checked.value });
          }
          return ok(checkedList);
        },
      );
      if (outcome.isErr()) {
        await failureMessage(runId, threadId, outcome.error.message);
        return;
      }
      const checkedList = outcome.value;
      const at = deps.now();
      const changed = checkedList.filter(
        ({ value }) => value.changes !== null && value.changes.size > 0,
      );
      const replyText = checkedList[0]!.value.reply;
      if (changed.length === 0) {
        repo.transaction(() => {
          repo.addFailureMessage({
            id: id(),
            threadId,
            author: "ai",
            body: replyText,
            changedDiff: false,
            failed: false,
            createdAt: at,
          });
        });
        replying.delete(threadId);
        for (const improvementId of improvementIds) deps.changed(improvementId);
        return;
      }
      const title = checkedList.find(({ value }) => value.title !== null)?.value.title ?? null;
      const body = checkedList.find(({ value }) => value.body !== null)?.value.body ?? null;
      const loosensVerification = checkedList.some(({ value }) => value.loosensVerification);
      const justification =
        checkedList.find(({ value }) => value.justification !== null)?.value.justification ?? null;
      const committed: {
        target: FailureTarget;
        newHead: string;
        changedPaths: Set<string>;
        error: string;
      }[] = [];
      for (const { target, value } of changed) {
        const committedResult = await workspace.withWorkspace(
          target.repositoryPath,
          `failure-${target.improvement.id}-${id()}`,
          target.headCommit,
          async (ws) => {
            const result = await git.commit(
              ws,
              new Map([...value.changes!].map(([path, change]) => [path, change.after])),
              commitMessage(
                title ?? target.improvement.title,
                body ?? target.improvement.body,
                repo.lessonIds(target.improvement.id),
              ),
            );
            return result.mapErr((error) => error.message);
          },
        );
        if (committedResult.isErr()) {
          await failureMessage(runId, threadId, committedResult.error);
          return;
        }
        committed.push({
          target,
          newHead: committedResult.value,
          changedPaths: new Set(value.changes!.keys()),
          error: value.reply,
        });
      }
      for (const entry of committed) {
        const updated = await git.updateBranch(
          entry.target.repositoryPath,
          entry.target.branch,
          entry.newHead,
        );
        if (updated.isErr()) {
          await failureMessage(runId, threadId, updated.error.message);
          return;
        }
      }
      repo.transaction(() => {
        for (const entry of committed) {
          const { target } = entry;
          repo.update(target.improvement.id, {
            headCommit: entry.newHead,
            title: title ?? target.improvement.title,
            body: body ?? target.improvement.body,
            loosensVerification,
            justification,
            updatedAt: at,
          });
          for (const item of target.selected)
            if (entry.changedPaths.has(item.path))
              repo.updateItem(item.id, {
                state: "open",
                conflictResolved: true,
                error: entry.error,
                updatedAt: at,
              });
          recomputeImprovement(repo, target.improvement.id, at);
        }
        repo.addFailureMessage({
          id: id(),
          threadId,
          author: "ai",
          body: replyText,
          changedDiff: true,
          failed: false,
          createdAt: at,
        });
      });
      replying.delete(threadId);
      for (const improvementId of improvementIds) deps.changed(improvementId);
    } catch {
      await failureMessage(runId, threadId, "処理に失敗しました。");
    }
  }

  return {
    submit(
      runId: string,
      body: string,
    ): Result<{ message: ImprovementComment }, ImprovementOperationError> {
      const run = repo.getRun(runId);
      if (!run) return err(improvementErrors.runNotFound);
      const threadId = run.threadId ?? run.id;
      if (replying.has(threadId)) return err(improvementErrors.replying);
      if (run.state !== "failed") return err(improvementErrors.runNotFailed);
      const at = deps.now();
      const message = {
        id: id(),
        threadId,
        author: "developer" as const,
        body,
        changedDiff: false,
        failed: false,
        createdAt: at,
      };
      repo.transaction(() => {
        if (run.threadId === null) repo.updateRun(run.id, { threadId });
        repo.addFailureMessage(message);
      });
      replying.add(threadId);
      for (const improvementId of runImprovementIds(runId)) deps.changed(improvementId);
      void queue.enqueue(() => reply(runId, threadId));
      const { threadId: _thread, ...view } = message;
      return ok({ message: view });
    },
    recover() {
      replying.clear();
    },
  };
}

export type ImprovementFailureChatService = ReturnType<typeof createImprovementFailureChat>;
