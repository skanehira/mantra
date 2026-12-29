import { err, ok, type Result } from "neverthrow";
import {
  improvementErrors,
  type ImprovementComment,
  type ImprovementEdit,
  type ImprovementFailureSessionRecord,
} from "../../../../shared/api/improvements";
import { redactLessonText } from "../../../../shared/api/lessons";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  checkFailureReply,
  failureReplyPrompt,
  failureReplyResumePrompt,
  latestDeveloperMessage,
  loosensByFullChanges,
  overlappingPaths,
  parsePaths,
  readableRange,
  verificationFile,
  type FileChanges,
  type ImprovementItemRow,
  type ImprovementRepository,
  type ImprovementRow,
  type WorkspacePrompt,
} from "../domain/improvements";
import { diffPaths } from "../../../../shared/improvements/diff-hash";
import {
  diffItemPaths,
  improvementCommitMessage,
  improvementLessons,
  itemBackground,
  otherPendingFiles,
} from "./improvement-context";
import {
  failureWorkspaceId,
  improvementWorkspace,
  workspacePrompt,
  workspaceRoots,
  type WorkspaceScope,
} from "./improvement-workspace";
import type { ImprovementOperationError } from "./improvement-items";
import type { ImprovementQueue } from "./improvement-queue";
import type { ImprovementSessionRunner } from "./improvement-session";

export type FailureChatDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  session: ImprovementSessionRunner;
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
  workspacePath: string;
  adopted: {
    title: string;
    path: string;
    branch: string;
    why: string;
    diff: string;
  }[];
};

type WorkspaceEntry = {
  improvement: ImprovementRow;
  repositoryPath: string;
  headCommit: string;
  branch: string;
  scope: WorkspaceScope;
  workspacePath: string;
};

export function createImprovementFailureChat(deps: FailureChatDependencies) {
  const { repo, git, session, queue, id } = deps;
  const workspace = improvementWorkspace({
    git,
    state: deps.state,
    id,
    appRepository: deps.appRepository,
  });

  async function failureMessage(runId: string | null, threadId: string, reason: string) {
    const at = deps.now();
    const improvements = runId ? runImprovementIds(runId) : [];
    repo.transaction(() => {
      repo.updateRun(threadId, { replyingSince: null });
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
      repo.updateRun(threadId, { replyingSince: null });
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
      const settings = repo.settings();
      const personalPaths = parsePaths(settings.personalPaths);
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
        const adopted = await Promise.all(
          selected.map(async (item) => {
            const diff = await git.diff(
              repositoryPath,
              improvement.baseCommit ?? headCommit,
              headCommit,
              item.path,
            );
            return {
              title: improvement.title,
              path: item.path,
              branch,
              why: itemBackground(repo, improvement, lessons),
              diff: diff.isOk() ? diff.value : "",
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
          contents: new Map(),
          workspacePath: "",
          adopted,
        });
      }
      if (targets.length === 0) {
        await failureMessage(runId, threadId, "ブランチがありません。");
        return;
      }
      const firstRun = repo.getRun(threadId);
      const firstRunItem = firstRun?.itemIds
        .map((itemId) => repo.getItem(itemId))
        .find((item): item is ImprovementItemRow => item !== null);
      const firstRunImprovement = firstRunItem ? repo.get(firstRunItem.improvementId) : null;
      const cwdImprovement = firstRunImprovement ?? targets[0]!.improvement;
      const entries: WorkspaceEntry[] = [];
      const seen = new Set<string>();
      const addEntry = (improvement: ImprovementRow) => {
        if (seen.has(improvement.id)) return;
        const repositoryPath = improvement.repositoryPath;
        const headCommit = improvement.headCommit ?? improvement.baseCommit;
        const branch = improvement.branch;
        if (!repositoryPath || !headCommit || !branch) return;
        seen.add(improvement.id);
        entries.push({
          improvement,
          repositoryPath,
          headCommit,
          branch,
          scope: { target: improvement.target, personalPaths },
          workspacePath: "",
        });
      };
      addEntry(cwdImprovement);
      for (const target of targets) addEntry(target.improvement);
      if (entries.length === 0) {
        await failureMessage(runId, threadId, "ブランチがありません。");
        return;
      }
      const entryByImprovement = new Map(entries.map((entry) => [entry.improvement.id, entry]));
      for (const target of targets) target.workspacePath = "";
      const threadRun = repo.getRun(threadId);
      const saved = threadRun?.session ?? null;
      const currentHeads = entries.map((entry) => ({
        improvementId: entry.improvement.id,
        headCommit: entry.headCommit,
      }));
      const currentHeadMap = new Map(
        currentHeads.map((item) => [item.improvementId, item.headCommit]),
      );
      const headChanged =
        saved !== null &&
        (saved.headCommits.length !== currentHeadMap.size ||
          saved.headCommits.some(
            (item) => currentHeadMap.get(item.improvementId) !== item.headCommit,
          ));
      const criteriaChanged = saved !== null && saved.criteriaTip !== criteria.value.tip;
      let sessionRecord: ImprovementFailureSessionRecord | null = null;
      const saveSession = (opened: {
        id: string;
        model: string;
        agent: ImprovementFailureSessionRecord["agent"];
        apiProvider: ImprovementFailureSessionRecord["apiProvider"];
      }) => {
        sessionRecord = {
          id: opened.id,
          agent: opened.agent,
          apiProvider: opened.apiProvider,
          model: opened.model,
          criteriaTip: criteria.value.tip,
          headCommits: entries.map((entry) => ({
            improvementId: entry.improvement.id,
            headCommit: entry.headCommit,
          })),
        };
        repo.updateRun(threadId, { session: sessionRecord });
      };
      const failures = run.failures.map((failure) => ({
        repository: failure.repository,
        path: failure.path,
        range: formatRange(failure.range),
        reason: failure.reason,
      }));
      const gitOutput = redactLessonText(failures.map((failure) => failure.reason).join("\n"));
      const editable =
        [...new Set(targets.flatMap((target) => target.editPaths))].join(", ") || "リポジトリ全体";
      const runWork = async (): Promise<Result<void, string>> => {
        for (const target of targets) {
          const entry = entryByImprovement.get(target.improvement.id)!;
          target.workspacePath = entry.workspacePath;
          for (const path of target.editPaths)
            target.contents.set(path, await git.readFile(target.workspacePath, path));
        }
        const fullBase = new Map<string, Map<string, string | null>>();
        const fullCurrent = new Map<string, Map<string, string | null>>();
        for (const target of targets) {
          const baseContents = new Map<string, string | null>();
          const currentContents = new Map<string, string | null>();
          if (target.improvement.target === "harness") {
            const baseCommit = target.improvement.baseCommit ?? target.headCommit;
            const fullDiff = await git.diff(target.repositoryPath, baseCommit, target.headCommit);
            const paths = new Set(
              [...(fullDiff.isOk() ? diffPaths(fullDiff.value) : []), ...target.editPaths].filter(
                verificationFile,
              ),
            );
            for (const path of paths) {
              baseContents.set(path, await git.readFileAt(target.workspacePath, baseCommit, path));
              currentContents.set(path, await git.readFile(target.workspacePath, path));
            }
          }
          fullBase.set(target.improvement.id, baseContents);
          fullCurrent.set(target.improvement.id, currentContents);
        }
        const cwd = entries[0]!.workspacePath;
        const additionalPaths = entries.slice(1).map((entry) => entry.workspacePath);
        const roots = entries.flatMap((entry) => workspaceRoots(entry.workspacePath, entry.scope));
        const readable =
          entries.length === 1
            ? readableRange(entries[0]!.scope.target, personalPaths)
            : entries
                .map(
                  (entry) =>
                    `${entry.workspacePath}: ${readableRange(entry.scope.target, personalPaths)}`,
                )
                .join("、");
        const info: WorkspacePrompt = workspacePrompt(cwd, entries[0]!.scope, {
          additionalPaths,
          editable,
          readable,
        });
        const thread = repo.failureMessages(threadId);
        const { comment, thread: history } = latestDeveloperMessage(thread);
        const context = {
          criteria: criteria.value.text,
          failures,
          repositories: targets.map((target) => ({
            target: target.improvement.target,
            source: target.improvement.source,
            branch: target.branch,
          })),
          adopted: targets.flatMap((target) => target.adopted),
          gitOutput,
          thread: history,
          comment,
          workspace: info,
        };
        const first = targets[0]!;
        const outcome = await session.run({
          purpose: "improvement_failure_reply",
          cwd,
          roots,
          additionalDirectories: additionalPaths,
          context: {
            improvementId: cwdImprovement.id,
            projectId: cwdImprovement.projectId ?? "",
          },
          saved: saved
            ? {
                id: saved.id,
                agent: saved.agent,
                apiProvider: saved.apiProvider,
                model: saved.model,
              }
            : null,
          freshPrompt: failureReplyPrompt(context),
          resumePrompt: failureReplyResumePrompt(context, { headChanged, criteriaChanged }),
          requireEnabled: false,
          onSession: saveSession,
          validate: async (text, attempt) => {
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
                appLoosens: (changes) =>
                  loosensByFullChanges(
                    first.improvement.target,
                    fullBase.get(first.improvement.id)!,
                    fullCurrent.get(first.improvement.id)!,
                    changes,
                  ),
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
                appLoosens: (changes) =>
                  loosensByFullChanges(
                    target.improvement.target,
                    fullBase.get(target.improvement.id)!,
                    fullCurrent.get(target.improvement.id)!,
                    changes,
                  ),
              });
              if (checked.isErr()) return err(checked.error);
              if (checked.value.changes) {
                const otherFiles = otherPendingFiles(
                  repo,
                  target.repositoryPath,
                  target.improvement.id,
                );
                const overlap = overlappingPaths([...checked.value.changes.keys()], otherFiles);
                if (overlap.length > 0)
                  return err(
                    `変えるファイルが同じリポジトリのほかの未反映の案と重なります: ${overlap.join(", ")}`,
                  );
              }
              checkedList.push({ target, value: checked.value });
            }
            return ok(checkedList);
          },
        });
        if (outcome.isErr()) return err(outcome.error.message);
        const checkedList = outcome.value;
        const at = deps.now();
        const changed = checkedList.filter(
          ({ value }) => value.changes !== null && value.changes.size > 0,
        );
        const replyText = checkedList[0]!.value.reply;
        if (changed.length === 0) {
          repo.transaction(() => {
            repo.updateRun(threadId, {
              replyingSince: null,
              ...(sessionRecord ? { session: sessionRecord } : {}),
            });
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
          for (const improvementId of improvementIds) deps.changed(improvementId);
          return ok(undefined);
        }
        const title = checkedList.find(({ value }) => value.title !== null)?.value.title ?? null;
        const body = checkedList.find(({ value }) => value.body !== null)?.value.body ?? null;
        const loosensVerification = checkedList.some(({ value }) => value.loosensVerification);
        const justification =
          checkedList.find(({ value }) => value.justification !== null)?.value.justification ??
          null;
        const committed: {
          target: FailureTarget;
          newHead: string;
          changedPaths: Set<string>;
          error: string;
        }[] = [];
        for (const { target, value } of changed) {
          const result = await git.commit(
            target.workspacePath,
            new Map([...value.changes!].map(([path, change]) => [path, change.after])),
            improvementCommitMessage(repo, target.improvement, [value.reply], {
              ...(title !== null ? { title } : {}),
              ...(body !== null ? { body } : {}),
            }),
          );
          if (result.isErr()) {
            await failureMessage(runId, threadId, result.error.message);
            return ok(undefined);
          }
          committed.push({
            target,
            newHead: result.value,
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
            return ok(undefined);
          }
        }
        for (const entry of committed) {
          const workspaceEntry = entryByImprovement.get(entry.target.improvement.id);
          if (workspaceEntry) workspaceEntry.headCommit = entry.newHead;
        }
        const itemPathsByImprovement = new Map<string, string[]>();
        for (const entry of committed) {
          const row = repo.get(entry.target.improvement.id) ?? entry.target.improvement;
          if (!row.repositoryPath || !row.baseCommit) continue;
          const itemPaths = await diffItemPaths(git, row, row.baseCommit, entry.newHead);
          if (itemPaths !== null) itemPathsByImprovement.set(row.id, itemPaths);
        }
        if (sessionRecord !== null)
          sessionRecord = {
            ...sessionRecord,
            headCommits: entries.map((entry) => ({
              improvementId: entry.improvement.id,
              headCommit: entry.headCommit,
            })),
          };
        repo.transaction(() => {
          for (const entry of committed) {
            const { target } = entry;
            const latest = repo.get(target.improvement.id) ?? target.improvement;
            const wasOpen = latest.state === "open";
            repo.update(target.improvement.id, {
              headCommit: entry.newHead,
              title: title ?? target.improvement.title,
              body: body ?? target.improvement.body,
              appliedCommit: null,
              loosensVerification,
              justification,
              state: "open",
              updatedAt: at,
            });
            const itemPaths = itemPathsByImprovement.get(target.improvement.id);
            if (itemPaths) repo.syncItemPaths(target.improvement.id, itemPaths, at, id);
            for (const item of repo.items(target.improvement.id))
              if (entry.changedPaths.has(item.path))
                repo.updateItem(item.id, {
                  conflictResolved: false,
                  error: entry.error,
                  updatedAt: at,
                });
            for (const path of entry.changedPaths)
              repo.addEvent({
                improvementId: target.improvement.id,
                at,
                kind: "diff_fixed",
                path,
              });
            if (!wasOpen)
              repo.addEvent({
                improvementId: target.improvement.id,
                at,
                kind: "unadopted",
              });
          }
          repo.updateRun(threadId, {
            replyingSince: null,
            ...(sessionRecord ? { session: sessionRecord } : {}),
          });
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
        for (const improvementId of improvementIds) deps.changed(improvementId);
        return ok(undefined);
      };
      const nested = async (index: number): Promise<Result<void, string>> => {
        if (index >= entries.length) return runWork();
        const entry = entries[index]!;
        return workspace.withWorkspace(
          entry.repositoryPath,
          failureWorkspaceId(entry.improvement.id),
          entry.headCommit,
          async (workspacePath) => {
            entry.workspacePath = workspacePath;
            return nested(index + 1);
          },
          entry.scope,
        );
      };
      const result = await nested(0);
      if (result.isErr()) await failureMessage(runId, threadId, result.error);
    } catch {
      await failureMessage(runId, threadId, "処理に失敗しました。");
    }
  }

  return {
    submit(
      runId: string,
      body: string,
    ): Result<{ message: Omit<ImprovementComment, "quote"> }, ImprovementOperationError> {
      const run = repo.getRun(runId);
      if (!run) return err(improvementErrors.runNotFound);
      const threadId = run.threadId ?? run.id;
      const threadRun = repo.getRun(threadId) ?? run;
      if (threadRun.replyingSince !== null) return err(improvementErrors.replying);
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
        repo.updateRun(threadId, { replyingSince: at });
        repo.addFailureMessage(message);
      });
      for (const improvementId of runImprovementIds(runId)) deps.changed(improvementId);
      void queue.enqueue(() => reply(runId, threadId));
      const { threadId: _thread, ...view } = message;
      return ok({ message: view });
    },
    recover() {
      for (const run of repo.allRuns())
        if (run.replyingSince !== null) repo.updateRun(run.id, { replyingSince: null });
    },
  };
}

export type ImprovementFailureChatService = ReturnType<typeof createImprovementFailureChat>;
