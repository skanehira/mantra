import { err, ok, type Result } from "neverthrow";
import {
  improvementErrors,
  type ImprovementComment,
  type ImprovementEdit,
  type ImprovementFailureSessionRecord,
} from "../../../../shared/api/improvements";
import { redactLessonText } from "../../../../shared/api/lessons";
import { diffTextFromItems, type ItemDiff } from "../../../../shared/improvements/diff-content";
import { changedItemPaths, diffHashFromItems } from "../../../../shared/improvements/item-diff";
import {
  checkFailureReply,
  failureReplyPrompt,
  failureReplyResumePrompt,
  latestDeveloperMessage,
  loosensByItems,
  parsePaths,
  readableRange,
  type FileChanges,
  type ImprovementItemRow,
  type ImprovementRepository,
  type ImprovementRow,
  type WorkspacePrompt,
} from "../domain/improvements";
import { improvementLessons, itemBackground } from "./improvement-context";
import type { ImprovementOperationError } from "./improvement-items";
import type { ImprovementQueue } from "./improvement-queue";
import type { ImprovementSessionRunner } from "./improvement-session";
import {
  failureWorkspaceId,
  workspacePrompt,
  workspaceRoots,
  type ImprovementWorkspaceService,
  type WorkspaceScope,
} from "./improvement-workspace";
import type { ImprovementSerializer } from "./improvement-serializer";

export type FailureChatDependencies = {
  repo: ImprovementRepository;
  session: ImprovementSessionRunner;
  queue: ImprovementQueue;
  workspace: ImprovementWorkspaceService;
  serializer: ImprovementSerializer;
  appRepository: string;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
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

function diffsOf(items: readonly ImprovementItemRow[]): ItemDiff[] {
  return items
    .filter((item) => !(item.before === null && item.after === null))
    .filter((item) => item.before !== item.after)
    .map((item) => ({ path: item.path, before: item.before, after: item.after }));
}

function itemDiff(item: ImprovementItemRow): ItemDiff {
  return { path: item.path, before: item.before, after: item.after };
}

type FailureTarget = {
  improvement: ImprovementRow;
  selected: ImprovementItemRow[];
  repositoryPath: string;
  defaultBranch: string;
  editPaths: string[];
  contents: Map<string, string | null>;
  workspacePath: string;
  adopted: {
    title: string;
    path: string;
    why: string;
    diff: string;
  }[];
};

type WorkspaceEntry = {
  improvement: ImprovementRow;
  repositoryPath: string;
  defaultBranch: string;
  scope: WorkspaceScope;
  workspacePath: string;
};

export function createImprovementFailureChat(deps: FailureChatDependencies) {
  const { repo, session, queue, workspace, id } = deps;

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
      const criteria = await deps.serializer.run(deps.appRepository, () =>
        workspace.loadCriteria(),
      );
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
        const defaultBranch = improvement.defaultBranch;
        if (!repositoryPath || !defaultBranch) continue;
        const lessons = improvementLessons(repo, improvement.id);
        const editPaths =
          improvement.source === "criteria"
            ? ["docs/improvement-criteria.md"]
            : [...new Set(selected.map((item) => item.path))];
        const adopted = selected.map((item) => ({
          title: improvement.title,
          path: item.path,
          why: itemBackground(repo, improvement, lessons),
          diff: diffTextFromItems([itemDiff(item)]),
        }));
        targets.push({
          improvement,
          selected,
          repositoryPath,
          defaultBranch,
          editPaths,
          contents: new Map(),
          workspacePath: "",
          adopted,
        });
      }
      if (targets.length === 0) {
        await failureMessage(runId, threadId, "リポジトリがありません。");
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
        const defaultBranch = improvement.defaultBranch;
        if (!repositoryPath || !defaultBranch) return;
        seen.add(improvement.id);
        entries.push({
          improvement,
          repositoryPath,
          defaultBranch,
          scope: { target: improvement.target, personalPaths },
          workspacePath: "",
        });
      };
      addEntry(cwdImprovement);
      for (const target of targets) addEntry(target.improvement);
      if (entries.length === 0) {
        await failureMessage(runId, threadId, "リポジトリがありません。");
        return;
      }
      const entryByImprovement = new Map(entries.map((entry) => [entry.improvement.id, entry]));
      for (const target of targets) target.workspacePath = "";
      const threadRun = repo.getRun(threadId);
      const saved = threadRun?.session ?? null;
      const currentDiffHashes = entries.map((entry) => ({
        improvementId: entry.improvement.id,
        diffHash: diffHashFromItems(diffsOf(repo.items(entry.improvement.id))),
      }));
      const currentHashMap = new Map(
        currentDiffHashes.map((item) => [item.improvementId, item.diffHash]),
      );
      const diffChanged =
        saved !== null &&
        (saved.diffHashes.length !== currentHashMap.size ||
          saved.diffHashes.some(
            (item) => currentHashMap.get(item.improvementId) !== item.diffHash,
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
          diffHashes: entries.map((entry) => ({
            improvementId: entry.improvement.id,
            diffHash: diffHashFromItems(diffsOf(repo.items(entry.improvement.id))),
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
            target.contents.set(path, await workspace.readFile(target.workspacePath, path));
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
          resumePrompt: failureReplyResumePrompt(context, { diffChanged, criteriaChanged }),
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
            const checkOne = (target: FailureTarget, sourceText: string) =>
              checkFailureReply(sourceText, attempt, {
                target: target.improvement.target,
                source: target.improvement.source,
                paths: target.editPaths,
                read: (path) => target.contents.get(path) ?? null,
                appLoosens: (changes) => {
                  const merged = new Map(
                    diffsOf(repo.items(target.improvement.id)).map((entry) => [
                      entry.path,
                      { before: entry.before, after: entry.after },
                    ]),
                  );
                  for (const [path, change] of changes ?? [])
                    merged.set(path, { before: change.before, after: change.after });
                  return loosensByItems(
                    target.improvement.target,
                    [...merged].map(([path, change]) => ({ path, ...change })),
                  );
                },
              });
            if (rawEdits !== null && !Array.isArray(rawEdits)) {
              const checked = checkOne(first, text);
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
              const checked = checkOne(target, subset);
              if (checked.isErr()) return err(checked.error);
              checkedList.push({ target, value: checked.value });
            }
            return ok(checkedList);
          },
        });
        if (outcome.isErr()) return err(outcome.error.message);
        const checkedList = outcome.value;
        const at = deps.now();
        const nextByTarget = new Map<
          FailureTarget,
          { items: ItemDiff[]; changedPaths: string[]; error: string }
        >();
        const changed: { target: FailureTarget; value: CheckedFailureReply }[] = [];
        for (const entry of checkedList) {
          const { target, value } = entry;
          if (value.changes === null || value.changes.size === 0) continue;
          const oldDiffs = diffsOf(repo.items(target.improvement.id));
          const next = new Map<string, ItemDiff>(oldDiffs.map((item) => [item.path, item]));
          for (const [path, change] of value.changes) {
            if (change.before === change.after) next.delete(path);
            else next.set(path, { path, before: change.before, after: change.after });
          }
          const changedPaths = changedItemPaths(oldDiffs, [...next.values()]);
          if (changedPaths.length === 0) continue;
          changed.push(entry);
          nextByTarget.set(target, {
            items: [...next.values()],
            changedPaths,
            error: value.reply,
          });
        }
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
        if (sessionRecord !== null) {
          const record: ImprovementFailureSessionRecord = sessionRecord;
          sessionRecord = {
            ...record,
            diffHashes: entries.map((entry) => {
              const target = targets.find((t) => t.improvement.id === entry.improvement.id);
              const next = target ? nextByTarget.get(target) : undefined;
              return {
                improvementId: entry.improvement.id,
                diffHash: diffHashFromItems(
                  next ? next.items : diffsOf(repo.items(entry.improvement.id)),
                ),
              };
            }),
          };
        }
        repo.transaction(() => {
          for (const { target, value } of changed) {
            const latest = repo.get(target.improvement.id) ?? target.improvement;
            const wasOpen = latest.state === "open";
            const next = nextByTarget.get(target)!;
            repo.update(target.improvement.id, {
              title: value.title ?? latest.title,
              body: value.body ?? latest.body,
              appliedCommit: null,
              loosensVerification: value.loosensVerification,
              justification: value.justification,
              state: "open",
              updatedAt: at,
            });
            repo.syncItems(target.improvement.id, next.items, at, id);
            for (const path of next.changedPaths) {
              const item = repo.items(target.improvement.id).find((entry) => entry.path === path);
              if (item)
                repo.updateItem(item.id, {
                  conflictResolved: false,
                  error: next.error,
                  updatedAt: at,
                });
              repo.addEvent({
                improvementId: target.improvement.id,
                at,
                kind: "diff_fixed",
                path,
              });
            }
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
      const tipCache = new Map<string, string | null>();
      const tipOf = async (repositoryPath: string, defaultBranch: string) => {
        const key = `${repositoryPath}\0${defaultBranch}`;
        if (tipCache.has(key)) return tipCache.get(key)!;
        const fetched = await workspace.fetchTip(repositoryPath, defaultBranch);
        if (fetched.isErr()) return null;
        workspace.noteTip(repositoryPath, defaultBranch, fetched.value.tip);
        tipCache.set(key, fetched.value.tip);
        return fetched.value.tip;
      };
      const nested = async (index: number): Promise<Result<void, string>> => {
        if (index >= entries.length) return runWork();
        const entry = entries[index]!;
        const tip = await tipOf(entry.repositoryPath, entry.defaultBranch);
        if (tip === null) return err("既定ブランチの先端を取得できませんでした。");
        return workspace.withPreparedWorkspace(
          {
            repositoryPath: entry.repositoryPath,
            defaultBranch: entry.defaultBranch,
            workspaceId: failureWorkspaceId(entry.improvement.id),
            tip,
            scope: entry.scope,
            upTo: { createdAt: entry.improvement.createdAt, id: entry.improvement.id },
            criteria: criteria.value.text,
          },
          async (workspacePath) => {
            entry.workspacePath = workspacePath;
            return nested(index + 1);
          },
        );
      };
      const result = await deps.serializer.runMany(
        entries.map((entry) => entry.repositoryPath),
        () => nested(0),
      );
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
