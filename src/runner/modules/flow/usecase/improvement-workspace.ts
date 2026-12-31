import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { ImprovementTarget } from "../../../../shared/api/improvements";
import {
  diffTextFromItems,
  proposedContent,
  type ItemDiff,
} from "../../../../shared/improvements/diff-content";
import { diffHashFromItems } from "../../../../shared/improvements/item-diff";
import type { ImprovementGit, ImprovementGitError } from "../domain/improvement-git-port";
import type { ImprovementGitHub } from "../domain/improvement-github-port";
import {
  checkReapply,
  criteriaPath,
  editableRange,
  loosensByItems,
  missingJustification,
  parsePaths,
  readableRange,
  rebasePrompt,
  truncateCriteria,
  type ImprovementItemRow,
  type ImprovementRepository,
  type ImprovementRow,
  type ReapplyContext,
  type WorkspacePrompt,
} from "../domain/improvements";
import { improvementLessons, itemBackground, itemEditPaths } from "./improvement-context";
import { finishLandedImprovement, type ImprovementLandedDependencies } from "./improvement-landed";
import type { ImprovementSessionRunner } from "./improvement-session";

export type CriteriaRepository = {
  path: string;
  defaultBranch: string;
  tip: string;
  text: string;
};

export type WorkspaceScope = {
  target: ImprovementTarget;
  personalPaths: readonly string[];
};

export function commentWorkspaceId(itemId: string) {
  return `comment-${itemId}`;
}

export function failureWorkspaceId(improvementId: string) {
  return `failure-${improvementId}`;
}

export function workspacePrompt(
  workspace: string,
  scope: WorkspaceScope,
  options: {
    additionalPaths?: readonly string[];
    editable?: string;
    readable?: string;
  } = {},
): WorkspacePrompt {
  return {
    path: workspace,
    ...(options.additionalPaths?.length ? { additionalPaths: options.additionalPaths } : {}),
    editable: options.editable ?? editableRange(scope.target, "lessons", scope.personalPaths),
    readable: options.readable ?? readableRange(scope.target, scope.personalPaths),
  };
}

export function workspaceRoots(workspace: string, scope: WorkspaceScope): string[] {
  return scope.target === "personal" && scope.personalPaths.length > 0
    ? scope.personalPaths.map((path) => join(workspace, path))
    : [workspace];
}

const cannotRebase =
  "最新の内容に変更を当て直せませんでした。もう一度反映するか、AI と話して直してください";
const rebaseAiFailed = "最新の内容に変更を当て直す AI の呼び出しに失敗しました。";

export type AppliedDiff = {
  items: ItemDiff[];
  changed: boolean;
  aiFixed: boolean;
  comment: string | null;
  loosensVerification: boolean;
  justification: string | null;
  changedPaths: string[];
};

export type ImprovementWorkspaceDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  github: ImprovementGitHub;
  session: ImprovementSessionRunner;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
  log: (message: string, error?: unknown) => void;
  state: string;
  appRepository: string;
};

function byCreatedAt(
  left: { createdAt: number; id: string },
  right: { createdAt: number; id: string },
) {
  return left.createdAt - right.createdAt || left.id.localeCompare(right.id);
}

function olderThan(
  row: { createdAt: number; id: string },
  target: { createdAt: number; id: string },
) {
  return (
    row.createdAt < target.createdAt || (row.createdAt === target.createdAt && row.id < target.id)
  );
}

function itemDiffsOf(items: readonly ImprovementItemRow[]): ItemDiff[] {
  return items
    .filter((item) => !(item.before === null && item.after === null))
    .filter((item) => item.before !== item.after)
    .map((item) => ({ path: item.path, before: item.before, after: item.after }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function createImprovementWorkspace(deps: ImprovementWorkspaceDependencies) {
  const { repo, git, session, id } = deps;
  const landedDeps: ImprovementLandedDependencies = {
    repo,
    git,
    github: deps.github,
    appRepository: deps.appRepository,
    now: deps.now,
    changed: deps.changed,
  };
  const tips = new Map<string, string>();
  const tipKey = (repositoryPath: string, defaultBranch: string) =>
    `${repositoryPath}\0${defaultBranch}`;

  function noteTip(repositoryPath: string, defaultBranch: string, tip: string) {
    tips.set(tipKey(repositoryPath, defaultBranch), tip);
  }
  function lastTip(repositoryPath: string, defaultBranch: string) {
    return tips.get(tipKey(repositoryPath, defaultBranch));
  }
  async function fetchTip(repositoryPath: string, defaultBranch: string) {
    return git.fetchTip(repositoryPath, defaultBranch);
  }

  async function withWorkspace<T, E = string>(
    repositoryPath: string,
    workspaceId: string,
    commit: string,
    work: (workspace: string) => Promise<Result<T, E>>,
    scope?: WorkspaceScope,
  ): Promise<Result<T, E | string>> {
    const workspace = join(deps.state, "improvements", "worktrees", workspaceId);
    let added = await git.addWorkspace({ repositoryPath, path: workspace, commit });
    if (added.isErr()) {
      await git.removeWorkspace(repositoryPath, workspace);
      added = await git.addWorkspace({ repositoryPath, path: workspace, commit });
    }
    if (added.isErr()) return err(`作業場所を作れませんでした: ${added.error.message}`);
    try {
      if (scope?.target === "personal" && scope.personalPaths.length > 0) {
        const sparse = await git.sparseCheckout(workspace, scope.personalPaths);
        if (sparse.isErr()) return err(`作業場所を作れませんでした: ${sparse.error.message}`);
      }
      return await work(workspace);
    } finally {
      await git.removeWorkspace(repositoryPath, workspace);
    }
  }

  async function readAtTip(
    repositoryPath: string,
    defaultBranch: string,
    path: string,
  ): Promise<Result<{ tip: string; content: string }, string>> {
    const fetched = await fetchTip(repositoryPath, defaultBranch);
    if (fetched.isErr()) return err(fetched.error.message);
    const result = await withWorkspace(
      repositoryPath,
      `read-${id()}`,
      fetched.value.tip,
      async (workspace): Promise<Result<string, string>> => {
        const content = await git.readFile(workspace, path);
        return content === null ? err(`${path} を読めませんでした。`) : ok(content);
      },
    );
    return result.map((content) => ({ tip: fetched.value.tip, content }));
  }

  async function loadCriteria(): Promise<Result<CriteriaRepository, string>> {
    const branch = await git.defaultBranch(deps.appRepository);
    if (branch.isErr()) return err("改善案を作る基準のファイルを読めませんでした。");
    const read = await readAtTip(deps.appRepository, branch.value, criteriaPath);
    if (read.isErr()) return err("改善案を作る基準のファイルを読めませんでした。");
    return ok({
      path: deps.appRepository,
      defaultBranch: branch.value,
      tip: read.value.tip,
      text: truncateCriteria(read.value.content),
    });
  }

  async function applyDiffToWorkspace(input: {
    improvement: ImprovementRow;
    items: readonly ImprovementItemRow[];
    workspace: string;
    scope: WorkspaceScope;
    purpose: "improvement_rebase" | "improvement_reapply_edits";
    criteria?: string;
  }): Promise<Result<AppliedDiff, string>> {
    const { improvement, workspace, scope } = input;
    const itemDiffs = itemDiffsOf(input.items);
    const beforeMap = new Map<string, string | null>();
    for (const item of itemDiffs)
      beforeMap.set(item.path, await git.readFile(workspace, item.path));
    const applied = await git.applyDiff(workspace, itemDiffs);
    if (applied.isErr()) return err(applied.error.message);
    const conflicts = applied.value.conflicts;
    const conflictMap = new Map(conflicts.map((conflict) => [conflict.path, conflict.content]));
    const afterMap = new Map<string, string | null>();
    for (const item of itemDiffs) afterMap.set(item.path, await git.readFile(workspace, item.path));
    let aiFixed = false;
    let comment: string | null = null;
    let loosensVerification = improvement.loosensVerification;
    let justification = improvement.justification;
    if (conflicts.length > 0) {
      if (input.items.some((item) => item.replyingSince !== null))
        return err("返信中の改善案の差分が衝突しました。");
      let criteria: string;
      if (input.criteria !== undefined) criteria = input.criteria;
      else {
        const loaded = await loadCriteria();
        if (loaded.isErr()) return err(loaded.error);
        criteria = loaded.value.text;
      }
      const lessons = improvementLessons(repo, improvement.id);
      const settings = repo.settings();
      const personalPaths = parsePaths(settings.personalPaths);
      const targetPaths = itemEditPaths(improvement, settings, parsePaths);
      const editable = editableRange(
        improvement.target,
        improvement.source,
        personalPaths,
        targetPaths,
      );
      const readable = readableRange(improvement.target, personalPaths);
      const context: ReapplyContext = {
        criteria,
        lessons,
        target: improvement.target,
        projectName: improvement.projectId
          ? (repo.project(improvement.projectId)?.name ?? null)
          : null,
        personalPaths: targetPaths,
        source: improvement.source,
        existingFiles: [],
        judgments: (improvement.judgments ?? []).map((judgment) => ({
          title: judgment.title,
          reason: judgment.reason,
        })),
        revision: {
          title: improvement.title,
          body: improvement.body,
          diff: diffTextFromItems(itemDiffs),
          note: "",
        },
        background: itemBackground(repo, improvement, lessons),
      };
      const checked = await session.run({
        purpose: input.purpose,
        cwd: workspace,
        roots: workspaceRoots(workspace, scope),
        context: {
          improvementId: improvement.id,
          projectId: improvement.projectId ?? "",
        },
        saved: null,
        freshPrompt: rebasePrompt(
          context,
          workspacePrompt(workspace, scope, { editable, readable }),
          conflicts,
          input.purpose,
        ),
        resumePrompt: "",
        requireEnabled: false,
        validate: async (text, attempt) => {
          const read = new Map<string, string | null>();
          const editedPaths: string[] = [];
          try {
            const value = JSON.parse(text) as { edits?: { path?: unknown }[] };
            for (const edit of Array.isArray(value.edits) ? value.edits : []) {
              if (typeof edit?.path === "string") {
                editedPaths.push(edit.path);
                read.set(edit.path, await git.readFile(workspace, edit.path));
              }
            }
          } catch {
            read.clear();
          }
          const outside = editedPaths.filter((path) => !conflictMap.has(path));
          if (outside.length > 0)
            return err(`衝突したファイルだけを変えてください: ${[...new Set(outside)].join(", ")}`);
          const result = checkReapply(text, attempt, {
            target: improvement.target,
            source: improvement.source,
            paths: targetPaths,
            read: (path) => read.get(path) ?? null,
            readBefore: (path) => beforeMap.get(path) ?? null,
            appLoosens: (changes) => {
              const merged = new Map(
                itemDiffs.map((item) => [item.path, { before: item.before, after: item.after }]),
              );
              for (const [path, change] of changes ?? [])
                merged.set(path, { before: beforeMap.get(path) ?? null, after: change.after });
              return loosensByItems(
                improvement.target,
                [...merged].map(([path, change]) => ({ path, ...change })),
              );
            },
          });
          if (result.isErr()) return result;
          const unresolved = [...conflictMap.keys()].filter((path) => {
            const change = result.value.changes.get(path);
            const content = change ? change.after : conflictMap.get(path)!;
            return content !== null && /^(?:<<<<<<<|=======|>>>>>>>)/m.test(content);
          });
          if (unresolved.length > 0)
            return err(`衝突の目印が残っています: ${unresolved.join(", ")}`);
          return result;
        },
      });
      if (checked.isErr())
        return err(
          checked.error.message.includes("2 回とも反映できませんでした")
            ? cannotRebase
            : rebaseAiFailed,
        );
      const outcome = checked.value;
      const writes = new Map<string, string | null>();
      for (const [path, change] of outcome.changes) {
        writes.set(path, change.after);
        afterMap.set(path, change.after);
      }
      const written = await git.writeFiles(workspace, writes);
      if (written.isErr()) return err(written.error.message);
      aiFixed = true;
      comment = outcome.comment;
      loosensVerification = outcome.loosensVerification;
      justification = outcome.justification;
    }
    const newItems: ItemDiff[] = [];
    const changedPaths: string[] = [];
    for (const item of itemDiffs) {
      const before = beforeMap.get(item.path) ?? null;
      const after = afterMap.get(item.path) ?? null;
      if (after !== proposedContent(item, before)) changedPaths.push(item.path);
      if (before === after) continue;
      newItems.push({ path: item.path, before, after });
    }
    newItems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    changedPaths.sort();
    if (loosensByItems(improvement.target, newItems) && !loosensVerification) {
      loosensVerification = true;
      justification = justification ?? missingJustification;
    }
    return ok({
      items: newItems,
      changed: changedPaths.length > 0,
      aiFixed,
      comment,
      loosensVerification,
      justification,
      changedPaths,
    });
  }

  async function withPreparedWorkspace<T, E>(
    input: {
      repositoryPath: string;
      defaultBranch: string;
      workspaceId: string;
      tip: string;
      scope: WorkspaceScope;
      upTo?: { createdAt: number; id: string };
      criteria?: string;
    },
    work: (workspace: string) => Promise<Result<T, E>>,
  ): Promise<Result<T, E | string>> {
    return withWorkspace(
      input.repositoryPath,
      input.workspaceId,
      input.tip,
      async (workspace): Promise<Result<T, E | string>> => {
        const pending = repo
          .list(["open", "adopted"])
          .filter((row) => row.repositoryPath === input.repositoryPath)
          .filter((row) => !input.upTo || olderThan(row, input.upTo))
          .sort(byCreatedAt);
        for (const row of pending) {
          const items = repo.items(row.id);
          const itemDiffs = itemDiffsOf(items);
          if (itemDiffs.length === 0) continue;
          const snapshotHash = diffHashFromItems(itemDiffs);
          const applied = await applyDiffToWorkspace({
            improvement: row,
            items,
            workspace,
            scope: input.scope,
            purpose: "improvement_rebase",
            criteria: input.criteria,
          });
          if (applied.isErr()) return err(applied.error);
          const value = applied.value;
          const latest = repo.get(row.id);
          const latestItems = latest ? repo.items(row.id) : [];
          const replying = latestItems.some((item) => item.replyingSince !== null);
          const stale =
            !latest ||
            (latest.state !== "open" && latest.state !== "adopted") ||
            diffHashFromItems(latestItems) !== snapshotHash ||
            replying;
          if (stale && (value.changed || replying)) return err("改善案の差分が変わりました。");
          if (value.changed) {
            const at = deps.now();
            repo.transaction(() => {
              repo.syncItems(row.id, value.items, at, id);
              repo.update(row.id, {
                state: "open",
                appliedCommit: null,
                loosensVerification: value.loosensVerification,
                justification: value.justification,
                updatedAt: at,
              });
              if (value.aiFixed) {
                for (const path of value.changedPaths) {
                  const item = repo.items(row.id).find((entry) => entry.path === path);
                  if (!item) continue;
                  repo.updateItem(item.id, {
                    conflictResolved: true,
                    error: value.comment,
                    updatedAt: at,
                  });
                  if (value.comment !== null)
                    repo.addComment({
                      id: id(),
                      itemId: item.id,
                      author: "ai",
                      body: value.comment,
                      quote: null,
                      changedDiff: true,
                      failed: false,
                      createdAt: at,
                    });
                  repo.addEvent({
                    improvementId: row.id,
                    at,
                    kind: "conflict_resolved",
                    path: item.path,
                  });
                }
              }
              if (row.state !== "open")
                repo.addEvent({ improvementId: row.id, at, kind: "unadopted" });
            });
            deps.changed(row.id);
          } else if (!replying) {
            if (value.items.length === 0) {
              if (!stale && latest)
                await finishLandedImprovement(landedDeps, latest, input.tip, {
                  strengthPaths: itemDiffs.map((item) => item.path),
                  clearItems: true,
                });
            } else {
              const newHash = diffHashFromItems(value.items);
              const at = deps.now();
              const loosensChanged =
                latest !== null &&
                (latest.loosensVerification !== value.loosensVerification ||
                  latest.justification !== value.justification);
              repo.transaction(() => {
                repo.syncItems(row.id, value.items, at, id);
                if (loosensChanged)
                  repo.update(row.id, {
                    loosensVerification: value.loosensVerification,
                    justification: value.justification,
                    updatedAt: at,
                  });
              });
              if (newHash !== snapshotHash) deps.changed(row.id);
            }
          }
        }
        return await work(workspace);
      },
      input.scope,
    );
  }

  return {
    noteTip,
    lastTip,
    fetchTip,
    readFile: (workspace: string, path: string) => git.readFile(workspace, path),
    writeFiles: (workspace: string, changes: ReadonlyMap<string, string | null>) =>
      git.writeFiles(workspace, changes),
    withWorkspace,
    readAtTip,
    loadCriteria,
    applyDiffToWorkspace,
    withPreparedWorkspace,
  };
}

export type ImprovementWorkspaceService = ReturnType<typeof createImprovementWorkspace>;
export type { ImprovementGitError };
