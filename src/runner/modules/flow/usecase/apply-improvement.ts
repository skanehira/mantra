import { basename } from "node:path";
import { err, ok, type Result } from "neverthrow";
import {
  improvementErrors,
  type ImprovementFailure,
  type ImprovementItemState,
  type LineRange,
} from "../../../../shared/api/improvements";
import type { LessonStrength } from "../../../../shared/api/lessons";
import type { ImprovementGit } from "../domain/improvement-git-port";
import type { ImprovementGitHub, ImprovementPullRequest } from "../domain/improvement-github-port";
import type { HarnessBuild } from "../domain/harness-build-port";
import {
  checkReapply,
  commitMessage,
  editablePath,
  editableRange,
  parsePaths,
  readableRange,
  reapplyPrompt,
  strengthOf,
  type ImprovementItemRow,
  type ImprovementRepository,
  type ImprovementRow,
  type ReapplyContext,
} from "../domain/improvements";
import { improvementLessons, itemBackground, itemEditPaths } from "./improvement-context";
import { improvementWorkspace, workspacePrompt, workspaceRoots } from "./improvement-workspace";
import type { ImprovementSessionRunner } from "./improvement-session";
import { improvementStateOf, recomputeImprovement } from "./improvement-items";
import type { ImprovementOperationError } from "./improvement-items";
import type { ImprovementQueue } from "./improvement-queue";

export type ApplyDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  github: ImprovementGitHub;
  session: ImprovementSessionRunner;
  queue: ImprovementQueue;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
  inspect: (diff: string) => Promise<Result<void, string>>;
  harnessBuild: HarnessBuild;
  log: (message: string, error?: unknown) => void;
  state: string;
  appRepository: string;
  sleep: (milliseconds: number) => Promise<void>;
};

const staleClone =
  "手元の clone が古いので、新しい版はまだ取り込めません。手元で pull してください";
const staleHarnessClone =
  "手元の clone が古いので、新しいハーネスはまだ会話に使えません。手元で pull してください";
const interruptedReason = "反映の途中でランナーが止まりました。もう一度反映してください";
const cannotReapply =
  "最新の内容に変更を当て直せませんでした。もう一度反映するか、AI と話して直してください";
const reapplyAiFailed = "最新の内容に変更を当て直す AI の呼び出しに失敗しました。";
const unexpectedFailure = "反映の処理が失敗しました。";
const applyRunMoved =
  "既定ブランチが動き続けたので、反映できませんでした。もう一度反映してください";

function lineRangeOfDiff(diff: string): LineRange | null {
  let oldNo = 0;
  let newNo = 0;
  let min = Infinity;
  let max = -Infinity;
  const include = (value: number) => {
    if (value < min) min = value;
    if (value > max) max = value;
  };
  for (const line of diff.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[3]);
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      newNo++;
      include(newNo);
      continue;
    }
    if (line.startsWith("-") && !line.startsWith("---")) {
      oldNo++;
      include(oldNo);
      continue;
    }
    if (line.startsWith(" ")) {
      oldNo++;
      newNo++;
    }
  }
  return min === Infinity ? null : { start: min, end: max };
}

function diffLineSets(diff: string) {
  const files = new Map<string, { add: Map<string, number>; del: Map<string, number> }>();
  let current: string | null = null;
  const ensure = (path: string) => {
    let entry = files.get(path);
    if (!entry) {
      entry = { add: new Map(), del: new Map() };
      files.set(path, entry);
    }
    return entry;
  };
  const bump = (map: Map<string, number>, line: string) => map.set(line, (map.get(line) ?? 0) + 1);
  for (const line of diff.split("\n")) {
    const gitHeader = /^diff --git a\/.+ b\/(.+)$/.exec(line);
    if (gitHeader) {
      current = gitHeader[1]!;
      ensure(current);
      continue;
    }
    if (line.startsWith("+++ ")) {
      const path = line.slice(4).trim();
      if (path !== "/dev/null") {
        current = path.replace(/^b\//, "");
        ensure(current);
      }
      continue;
    }
    if (line.startsWith("--- ")) {
      const path = line.slice(4).trim();
      if (current === null && path !== "/dev/null") {
        current = path.replace(/^a\//, "");
        ensure(current);
      }
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      bump(ensure(current).add, line.slice(1));
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      bump(ensure(current).del, line.slice(1));
    }
  }
  return files;
}

function sameLineMap(left: Map<string, number>, right: Map<string, number>) {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) if (right.get(key) !== value) return false;
  return true;
}

function sameDiff(
  oldDiff: string,
  newDiff: string,
  oldPaths: readonly string[],
  newPaths: readonly string[],
) {
  const oldSet = [...oldPaths].sort();
  const newSet = [...newPaths].sort();
  if (oldSet.length !== newSet.length || oldSet.some((path, index) => path !== newSet[index]))
    return false;
  const oldMap = diffLineSets(oldDiff);
  const newMap = diffLineSets(newDiff);
  const paths = new Set([...oldMap.keys(), ...newMap.keys()]);
  for (const path of paths) {
    const a = oldMap.get(path) ?? { add: new Map(), del: new Map() };
    const b = newMap.get(path) ?? { add: new Map(), del: new Map() };
    if (!sameLineMap(a.add, b.add) || !sameLineMap(a.del, b.del)) return false;
  }
  return true;
}

function repositoryName(improvement: ImprovementRow, repo: ImprovementRepository): string {
  if (improvement.target === "project")
    return repo.project(improvement.projectId ?? "")?.name ?? "";
  if (improvement.target === "personal") return repo.settings().personalRepository ?? "";
  return improvement.repositoryPath ? basename(improvement.repositoryPath) : "";
}

function isAbsoluteClone(value: string) {
  return value.startsWith("/") || value.startsWith("~/");
}

export function createImprovementApply(deps: ApplyDependencies) {
  const { repo, git, github, session, queue, id } = deps;
  const workspace = improvementWorkspace({
    git,
    state: deps.state,
    id,
    appRepository: deps.appRepository,
  });
  let activeRun: string | null = null;
  const runForcePush = new Map<string, boolean>();

  async function fastForwardClone(
    improvement: ImprovementRow,
    selected: readonly ImprovementItemRow[],
  ) {
    const settings = repo.settings();
    const configured =
      improvement.target === "harness"
        ? deps.appRepository
        : improvement.target === "personal"
          ? settings.personalRepository
          : null;
    if (
      !configured ||
      (improvement.target === "personal" && !isAbsoluteClone(configured)) ||
      !improvement.repositoryPath ||
      !improvement.defaultBranch
    )
      return;
    if (!(await git.hasOrigin(improvement.repositoryPath))) return;
    if (await git.fastForward(improvement.repositoryPath, improvement.defaultBranch)) return;
    const at = deps.now();
    const message = improvement.target === "harness" ? staleHarnessClone : staleClone;
    for (const item of selected) repo.updateItem(item.id, { error: message, updatedAt: at });
    deps.changed(improvement.id);
  }

  function failItems(
    items: readonly ImprovementItemRow[],
    state: ImprovementItemState,
    conflictResolved: boolean,
    error: string | null = null,
  ) {
    const at = deps.now();
    const affected = new Set(items.map((item) => item.improvementId));
    repo.transaction(() => {
      for (const item of items)
        repo.updateItem(item.id, {
          state,
          conflictResolved,
          error,
          updatedAt: at,
        });
      for (const improvementId of affected) recomputeImprovement(repo, improvementId, at);
    });
    for (const improvementId of affected) deps.changed(improvementId);
  }

  async function failureEntry(
    improvement: ImprovementRow,
    items: readonly ImprovementItemRow[],
    reason: string,
  ): Promise<ImprovementFailure> {
    const item = items[0] ?? null;
    let range: LineRange | null = null;
    if (item && improvement.repositoryPath && improvement.baseCommit && improvement.headCommit) {
      const diff = await git.diff(
        improvement.repositoryPath,
        improvement.baseCommit,
        improvement.headCommit,
        item.path,
      );
      if (diff.isOk()) range = lineRangeOfDiff(diff.value);
    }
    return {
      repository: repositoryName(improvement, repo),
      path: item?.path ?? null,
      range,
      itemId: item?.id ?? null,
      reason,
    };
  }

  function finishImprovementSuccess(
    improvement: ImprovementRow,
    items: readonly ImprovementItemRow[],
    applied: {
      baseCommit: string;
      headCommit: string;
      appliedCommit: string;
      strength: LessonStrength;
      loosensVerification: boolean;
      justification: string | null;
      advance: boolean;
    },
  ) {
    const at = deps.now();
    let fullyApplied = false;
    repo.transaction(() => {
      repo.update(improvement.id, {
        ...(applied.advance
          ? { baseCommit: applied.baseCommit, headCommit: applied.headCommit }
          : {}),
        appliedCommit: applied.appliedCommit,
        loosensVerification: applied.loosensVerification,
        justification: applied.justification,
        updatedAt: at,
      });
      for (const item of items)
        repo.updateItem(item.id, { state: "applied", error: null, updatedAt: at });
      const state = improvementStateOf(repo.items(improvement.id));
      if (state === "applied") {
        fullyApplied = true;
        repo.update(improvement.id, { state: "applied", appliedAt: at, updatedAt: at });
        if (improvement.source === "lessons")
          repo.applyLessons(repo.lessonIds(improvement.id), applied.strength, at);
      } else repo.update(improvement.id, { state, updatedAt: at });
      repo.addEvent({
        improvementId: improvement.id,
        at,
        kind: "apply_succeeded",
        count: items.length,
      });
    });
    deps.changed(improvement.id);
    return fullyApplied;
  }

  async function fetchCriteria(): Promise<Result<string, string>> {
    const criteria = await workspace.loadCriteria();
    return criteria.isErr() ? err(criteria.error) : ok(criteria.value.text);
  }

  type Outcome =
    | { kind: "applied"; count: number }
    | { kind: "conflictResolved" }
    | { kind: "failed"; failures: ImprovementFailure[] };

  async function applyImprovement(
    improvement: ImprovementRow,
    selected: ImprovementItemRow[],
    runId: string,
  ): Promise<Outcome> {
    const repositoryPath = improvement.repositoryPath;
    const defaultBranch = improvement.defaultBranch;
    const branch = improvement.branch;
    const baseCommit = improvement.baseCommit;
    const headCommit = improvement.headCommit;
    if (!repositoryPath || !defaultBranch || !branch || !baseCommit || !headCommit) {
      const failure = await failureEntry(improvement, selected, "改善案のブランチがありません。");
      failItems(selected, "adopted", false);
      return { kind: "failed", failures: [failure] };
    }
    const lessonIds = repo.lessonIds(improvement.id);
    const lessons = improvementLessons(repo, improvement.id);
    const targetPaths = itemEditPaths(improvement, repo.settings(), parsePaths);
    const headContents = await workspace.withWorkspace(
      repositoryPath,
      `head-${id()}`,
      headCommit,
      async (ws) => {
        const contents = new Map<string, string | null>();
        for (const item of selected) contents.set(item.path, await git.readFile(ws, item.path));
        return ok(contents);
      },
    );
    if (headContents.isErr()) {
      const failure = await failureEntry(improvement, selected, unexpectedFailure);
      failItems(selected, "adopted", false);
      return { kind: "failed", failures: [failure] };
    }
    const selectedHead = await workspace.withWorkspace(
      repositoryPath,
      `selected-${id()}`,
      baseCommit,
      async (ws) => {
        const committed = await git.commit(
          ws,
          headContents.value as Map<string, string | null>,
          commitMessage(improvement.title, improvement.body, lessonIds),
        );
        return committed.mapErr((error) => error.message);
      },
    );
    if (selectedHead.isErr()) {
      const failure = await failureEntry(improvement, selected, unexpectedFailure);
      failItems(selected, "adopted", false);
      return { kind: "failed", failures: [failure] };
    }
    const adoptedDiff = (await git.diff(repositoryPath, baseCommit, selectedHead.value)).unwrapOr(
      "",
    );
    const adoptedPaths = await git.changedPaths(repositoryPath, baseCommit, selectedHead.value);
    const selectedIds = new Set(selected.map((item) => item.id));
    const partial = repo
      .items(improvement.id)
      .some(
        (item) => !selectedIds.has(item.id) && (item.state === "open" || item.state === "adopted"),
      );

    const revertWith = async (
      reason: string,
      options: { conflict?: boolean; repositoryLevel?: boolean } = {},
    ): Promise<Outcome> => {
      failItems(selected, options.conflict ? "open" : "adopted", options.conflict === true);
      if (options.repositoryLevel) {
        return {
          kind: "failed",
          failures: [
            {
              repository: repositoryName(improvement, repo),
              path: null,
              range: null,
              itemId: null,
              reason,
            },
          ],
        };
      }
      return {
        kind: "failed",
        failures: [await failureEntry(improvement, selected, reason)],
      };
    };

    let attempts = 0;
    for (;;) {
      if (attempts >= 3) return revertWith(applyRunMoved, { repositoryLevel: true });
      const fetched = await git.fetchTip(repositoryPath, defaultBranch);
      if (fetched.isErr()) {
        const reason = fetched.error.fetch
          ? `origin から既定ブランチを取得できませんでした: ${fetched.error.message}。時間をおいて、もう一度反映してください`
          : fetched.error.message;
        return revertWith(reason, { repositoryLevel: true });
      }
      const tip = fetched.value.tip;
      const origin = fetched.value.origin;
      let newHead = selectedHead.value;
      let loosensVerification = improvement.loosensVerification;
      let justification = improvement.justification;
      if (tip !== baseCommit) {
        const criteria = await fetchCriteria();
        if (criteria.isErr()) return revertWith(reapplyAiFailed, { conflict: true });
        const context: ReapplyContext = {
          criteria: criteria.value,
          lessons,
          target: improvement.target,
          projectName: improvement.projectId
            ? (repo.project(improvement.projectId)?.name ?? null)
            : null,
          personalPaths: parsePaths(repo.settings().personalPaths),
          source: improvement.source,
          existingFiles: [],
          judgments: (improvement.judgments ?? []).map((judgment) => ({
            title: judgment.title,
            reason: judgment.reason,
          })),
          revision: {
            title: improvement.title,
            body: improvement.body,
            diff: adoptedDiff,
            note: "",
          },
          background: itemBackground(repo, improvement, selected[0]!, lessons),
        };
        const personalPaths = parsePaths(repo.settings().personalPaths);
        const scope = { target: improvement.target, personalPaths };
        const editable = editableRange(
          improvement.target,
          improvement.source,
          personalPaths,
          targetPaths,
        );
        const readable = readableRange(improvement.target, personalPaths);
        const reapply = await workspace.withWorkspace(
          repositoryPath,
          `reapply-${id()}`,
          tip,
          async (
            ws,
          ): Promise<
            Result<
              | {
                  kind: "outcome";
                  newHead: string;
                  comment: string;
                  loosensVerification: boolean;
                  justification: string | null;
                }
              | { kind: "failed"; reason: string; conflict: boolean },
              never
            >
          > => {
            const outcome = await session.run({
              purpose: "improvement_reapply_edits",
              cwd: ws,
              roots: workspaceRoots(ws, scope),
              context: {
                improvementId: improvement.id,
                projectId: improvement.projectId ?? "",
              },
              saved: null,
              freshPrompt: reapplyPrompt(
                context,
                workspacePrompt(ws, scope, { editable, readable }),
              ),
              resumePrompt: "",
              requireEnabled: false,
              validate: async (text, attempt) => {
                const read = new Map<string, string | null>();
                try {
                  const value = JSON.parse(text) as { edits?: { path?: unknown }[] };
                  for (const edit of Array.isArray(value.edits) ? value.edits : [])
                    if (typeof edit?.path === "string")
                      read.set(edit.path, await git.readFile(ws, edit.path));
                } catch {
                  read.clear();
                }
                return checkReapply(text, attempt, {
                  target: improvement.target,
                  source: improvement.source,
                  paths: targetPaths,
                  read: (path) => read.get(path) ?? null,
                });
              },
            });
            if (outcome.isErr())
              return ok({
                kind: "failed" as const,
                reason: outcome.error.message.includes("2 回とも反映できませんでした")
                  ? cannotReapply
                  : reapplyAiFailed,
                conflict: true,
              });
            const committed = await git.commit(
              ws,
              new Map([...outcome.value.changes].map(([path, change]) => [path, change.after])),
              commitMessage(improvement.title, improvement.body, lessonIds),
            );
            if (committed.isErr())
              return ok({ kind: "failed" as const, reason: cannotReapply, conflict: true });
            return ok({
              kind: "outcome" as const,
              newHead: committed.value,
              comment: outcome.value.comment,
              loosensVerification: outcome.value.loosensVerification,
              justification: outcome.value.justification,
            });
          },
          scope,
        );
        if (reapply.isErr()) return revertWith(reapply.error, { conflict: true });
        if (reapply.value.kind === "failed")
          return revertWith(reapply.value.reason, { conflict: reapply.value.conflict });
        newHead = reapply.value.newHead;
        loosensVerification = reapply.value.loosensVerification;
        justification = reapply.value.justification;
        const updatedBranch = await git.updateBranch(repositoryPath, branch, newHead);
        if (updatedBranch.isErr())
          return revertWith(updatedBranch.error.message, { conflict: true });
        const newPaths = await git.changedPaths(repositoryPath, tip, newHead);
        const newDiff = (await git.diff(repositoryPath, tip, newHead)).unwrapOr("");
        const same = sameDiff(adoptedDiff, newDiff, adoptedPaths, newPaths);
        if (!same) {
          const at = deps.now();
          repo.transaction(() => {
            repo.update(improvement.id, {
              baseCommit: tip,
              headCommit: newHead,
              loosensVerification,
              justification,
              state: "open",
              updatedAt: at,
            });
            for (const item of selected) {
              repo.updateItem(item.id, {
                state: "open",
                conflictResolved: true,
                error: reapply.value.kind === "outcome" ? reapply.value.comment : null,
                updatedAt: at,
              });
              repo.addComment({
                id: id(),
                itemId: item.id,
                author: "ai",
                body: reapply.value.kind === "outcome" ? reapply.value.comment : "",
                quote: null,
                changedDiff: true,
                failed: false,
                createdAt: at,
              });
            }
            for (const item of selected)
              repo.addEvent({
                improvementId: improvement.id,
                at,
                kind: "conflict_resolved",
                path: item.path,
              });
            recomputeImprovement(repo, improvement.id, at);
          });
          deps.changed(improvement.id);
          return { kind: "conflictResolved" };
        }
      }

      if (improvement.target === "harness") {
        const built = await workspace.withWorkspace(
          repositoryPath,
          `harness-build-${id()}`,
          newHead,
          async (ws) => {
            const result = await deps.harnessBuild.build(ws);
            if (result.isErr()) return err(result.error.message);
            const amended = await git.amend(ws);
            return amended.mapErr((error) => error.message);
          },
        );
        if (built.isErr()) {
          return revertWith(
            `ハーネスの Codex 用のサブエージェントの定義を作り直せませんでした: ${built.error}`,
          );
        }
        if (built.value.changed) {
          newHead = built.value.commit;
          if (tip !== baseCommit) {
            const updated = await git.updateBranch(repositoryPath, branch, newHead);
            if (updated.isErr()) return revertWith(updated.error.message, { conflict: true });
          }
        }
        const diff = await git.diff(repositoryPath, tip, newHead);
        const inspected = await deps.inspect(diff.unwrapOr(""));
        if (inspected.isErr()) {
          return revertWith(inspected.error);
        }
      }

      let appliedCommit = newHead;
      if (improvement.target === "app") {
        const prResult = await applyApp(improvement, {
          repositoryPath,
          defaultBranch,
          branch,
          newHead,
          forceWithLease: runForcePush.get(runId) === true,
        });
        if (prResult.isErr()) {
          return revertWith(prResult.error);
        }
        appliedCommit = prResult.value;
      } else {
        const at = deps.now();
        repo.update(improvement.id, {
          ...(partial ? {} : { baseCommit: tip, headCommit: newHead }),
          appliedCommit,
          loosensVerification,
          justification,
          updatedAt: at,
        });
        const name = repositoryName(improvement, repo);
        if (origin) {
          const pushed = await git.push(repositoryPath, newHead, defaultBranch);
          if (pushed.isErr()) {
            const again = await git.fetchTip(repositoryPath, defaultBranch);
            if (again.isOk() && again.value.tip !== tip) {
              attempts++;
              continue;
            }
            if (again.isOk()) {
              return revertWith(
                `push を拒まれました: ${pushed.error.message}。既定ブランチが保護されているなら、却下するか、手元で入れてください`,
                { repositoryLevel: true },
              );
            }
            return revertWith(
              `origin から既定ブランチを取得できませんでした: ${again.error.message}。時間をおいて、もう一度反映してください`,
              { repositoryLevel: true },
            );
          }
        } else {
          const advanced = await git.advance(repositoryPath, {
            defaultBranch,
            from: tip,
            to: newHead,
          });
          if (advanced.isErr()) {
            if (advanced.error.kind === "dirty")
              return revertWith(
                `${name} の作業ツリーに未コミットの変更があります。片付けてから、もう一度反映してください`,
                { repositoryLevel: true },
              );
            if (advanced.error.kind === "failed")
              return revertWith(advanced.error.message, { repositoryLevel: true });
            attempts++;
            continue;
          }
        }
      }
      const strength = strengthOf(await git.changedPaths(repositoryPath, tip, newHead));
      const fullyApplied = finishImprovementSuccess(improvement, selected, {
        baseCommit: tip,
        headCommit: newHead,
        appliedCommit,
        strength,
        loosensVerification,
        justification,
        advance: !partial,
      });
      if (!partial) {
        if (improvement.target === "app") {
          await git.deleteRemoteBranch(repositoryPath, branch);
          await git.removeBranch(repositoryPath, branch);
        } else {
          await git.removeBranch(repositoryPath, branch);
        }
      }
      if (!partial && fullyApplied) await fastForwardClone(improvement, selected);
      return {
        kind: "applied",
        count: selected.length,
      };
    }
  }

  async function applyApp(
    improvement: ImprovementRow,
    input: {
      repositoryPath: string;
      defaultBranch: string;
      branch: string;
      newHead: string;
      forceWithLease: boolean;
    },
  ): Promise<Result<string, string>> {
    const { repositoryPath, defaultBranch, branch, newHead } = input;
    if (!(await git.hasOrigin(repositoryPath)))
      return err("アプリのリポジトリに origin がありません。");
    const pushed = await git.pushBranch(repositoryPath, branch, newHead, input.forceWithLease);
    if (pushed.isErr())
      return err(`アプリのリポジトリへ push できませんでした: ${pushed.error.message}`);
    let pr: ImprovementPullRequest | null;
    const existing = await github.openPullRequest(repositoryPath, branch);
    if (existing.isErr()) return err(`アプリの PR を作れませんでした: ${existing.error.message}`);
    if (existing.value) pr = existing.value;
    else {
      const created = await github.createPullRequest(repositoryPath, {
        base: defaultBranch,
        head: branch,
        title: improvement.title,
        body: improvement.body,
      });
      if (created.isErr()) return err(`アプリの PR を作れませんでした: ${created.error.message}`);
      pr = created.value;
    }
    let view = await github.viewPullRequest(repositoryPath, pr);
    if (view.isErr()) return err(`アプリの PR を merge できませんでした: ${view.error.message}`);
    for (let i = 0; i < 12 && view.value.headRefOid !== newHead; i++) {
      await deps.sleep(10_000);
      view = await github.viewPullRequest(repositoryPath, pr);
      if (view.isErr()) return err(`アプリの PR を merge できませんでした: ${view.error.message}`);
    }
    if (view.value.headRefOid !== newHead)
      return err("push したコミットが PR の先頭になりませんでした。もう一度反映してください");
    let checks = view.value;
    if (checks.checks === "none") {
      for (let i = 0; i < 12 && checks.checks === "none"; i++) {
        await deps.sleep(10_000);
        const next = await github.viewPullRequest(repositoryPath, pr);
        if (next.isErr())
          return err(`アプリの PR を merge できませんでした: ${next.error.message}`);
        checks = next.value;
      }
      if (checks.checks === "none") checks = { ...checks, checks: "passed" };
    }
    for (let waited = 0; ; waited++) {
      if (checks.checks === "failed") {
        const names = checks.failedChecks
          .map((check) => (check.link ? `${check.name} ${check.link}` : check.name))
          .join("、");
        return err(`アプリの CI が失敗しました: ${names}`);
      }
      if (checks.checks === "passed" || checks.checks === "none") break;
      if (waited >= 30)
        return err("アプリの CI が終わるのを待ちましたが、15 分たっても終わりませんでした");
      await deps.sleep(30_000);
      const next = await github.viewPullRequest(repositoryPath, pr);
      if (next.isErr()) return err(`アプリの PR を merge できませんでした: ${next.error.message}`);
      checks = next.value;
    }
    const merged = await github.mergePullRequest(repositoryPath, { pr, head: newHead });
    if (merged.isErr())
      return err(`アプリの PR を merge できませんでした: ${merged.error.message}`);
    const verified = await github.viewPullRequest(repositoryPath, pr);
    if (verified.isErr())
      return err(`アプリの PR を merge できませんでした: ${verified.error.message}`);
    if (verified.value.state !== "merged" || !verified.value.mergeCommit)
      return err("アプリの PR を merge できませんでした: PR が merge されませんでした");
    return ok(verified.value.mergeCommit);
  }

  async function processRun(runId: string) {
    try {
      const run = repo.getRun(runId);
      if (!run) return;
      const failures: ImprovementFailure[] = [];
      const failedByImprovement = new Map<string, ImprovementFailure[]>();
      const succeeded = new Set<string>();
      let appliedCount = 0;
      const touched = new Set<string>();
      const groups = new Map<string, ImprovementItemRow[]>();
      try {
        const items = run.itemIds
          .map((itemId) => repo.getItem(itemId))
          .filter((item): item is ImprovementItemRow => item !== null);
        for (const item of items) {
          groups.set(item.improvementId, [...(groups.get(item.improvementId) ?? []), item]);
          touched.add(item.improvementId);
        }
        for (const [improvementId, selected] of groups) {
          const improvement = repo.get(improvementId);
          if (!improvement) continue;
          const outcome = await applyImprovement(improvement, selected, runId);
          if (outcome.kind === "applied") {
            appliedCount += outcome.count;
            succeeded.add(improvementId);
          } else if (outcome.kind === "failed") {
            failures.push(...outcome.failures);
            failedByImprovement.set(improvementId, [
              ...(failedByImprovement.get(improvementId) ?? []),
              ...outcome.failures,
            ]);
          }
        }
      } catch (error) {
        deps.log("改善案の反映に失敗しました。", error);
        const failure: ImprovementFailure = {
          repository: "",
          path: null,
          range: null,
          itemId: null,
          reason: unexpectedFailure,
        };
        failures.push(failure);
        for (const improvementId of groups.keys()) {
          if (succeeded.has(improvementId)) continue;
          failedByImprovement.set(improvementId, [
            ...(failedByImprovement.get(improvementId) ?? []),
            failure,
          ]);
        }
        try {
          await settleUnexpected(runId);
        } catch (settleError) {
          deps.log("改善案の反映の後始末に失敗しました。", settleError);
        }
      }
      const at = deps.now();
      const state = failures.length > 0 ? "failed" : "done";
      const threadId = state === "failed" && !run.threadId ? run.id : run.threadId;
      try {
        repo.transaction(() => {
          repo.updateRun(runId, {
            state,
            failures,
            appliedCount,
            finishedAt: at,
            threadId,
          });
          if (state === "failed")
            for (const [improvementId, list] of failedByImprovement)
              repo.addEvent({ improvementId, at, kind: "apply_failed", failures: list });
        });
      } catch (error) {
        deps.log("改善案の反映の記録に失敗しました。", error);
        try {
          repo.transaction(() => {
            repo.updateRun(runId, {
              state,
              failures,
              appliedCount,
              finishedAt: at,
              threadId,
            });
          });
        } catch {
          throw error;
        }
      }
      for (const improvementId of touched) deps.changed(improvementId);
    } finally {
      activeRun = null;
      runForcePush.delete(runId);
    }
  }

  async function settleUnexpected(runId: string) {
    const run = repo.getRun(runId);
    if (!run) return;
    for (const itemId of run.itemIds) {
      const item = repo.getItem(itemId);
      if (!item || item.state !== "applying") continue;
      failItems([item], "adopted", false);
    }
  }

  return {
    apply(input: {
      items: readonly { itemId: string; headCommit: string }[];
      retryRunId?: string;
    }): Result<{ runId: string; state: "applying" }, ImprovementOperationError> {
      if (activeRun !== null || repo.applyingRuns().length > 0)
        return err(improvementErrors.applyRunning);
      const found = input.items.map((entry) => ({ entry, item: repo.getItem(entry.itemId) }));
      const missing = found.filter(({ item }) => item === null).map(({ entry }) => entry.itemId);
      if (missing.length > 0) return err(improvementErrors.itemNotFound);
      let retry:
        | {
            threadId: string | null;
          }
        | undefined;
      if (input.retryRunId !== undefined) {
        const previous = repo.getRun(input.retryRunId);
        if (!previous) return err(improvementErrors.runNotFound);
        if (previous.state !== "failed") return err(improvementErrors.runNotFailed);
        retry = { threadId: previous.threadId ?? previous.id };
      }
      for (const { entry, item } of found) {
        const improvement = repo.get(item!.improvementId);
        if (!improvement) return err(improvementErrors.notFound);
        if (item!.replyingSince !== null) return err(improvementErrors.replying);
        if (item!.state === "applying") return err(improvementErrors.applying);
        if (item!.state !== "adopted") return err(improvementErrors.itemUnavailable);
        if (improvement.headCommit !== entry.headCommit) return err(improvementErrors.changed);
        if (
          improvement.target === "project" &&
          repo.project(improvement.projectId ?? "")?.removedAt !== null
        )
          return err(improvementErrors.removedProject);
      }
      const at = deps.now();
      const runId = id();
      const improvementIds = new Set(found.map(({ item }) => item!.improvementId));
      const startedCounts = new Map<string, number>();
      for (const { item } of found)
        startedCounts.set(item!.improvementId, (startedCounts.get(item!.improvementId) ?? 0) + 1);
      repo.transaction(() => {
        repo.insertRun({
          id: runId,
          threadId: retry?.threadId ?? null,
          state: "applying",
          itemIds: found.map(({ entry }) => entry.itemId),
          failures: [],
          appliedCount: 0,
          session: null,
          replyingSince: null,
          createdAt: at,
          finishedAt: null,
        });
        for (const { item } of found)
          repo.updateItem(item!.id, { state: "applying", error: null, updatedAt: at });
        for (const improvementId of improvementIds) {
          repo.update(improvementId, { state: "applying", updatedAt: at });
        }
        for (const [improvementId, count] of startedCounts)
          repo.addEvent({ improvementId, at, kind: "apply_started", count });
      });
      activeRun = runId;
      runForcePush.set(runId, input.retryRunId !== undefined);
      for (const improvementId of improvementIds) deps.changed(improvementId);
      void queue.enqueue(() => processRun(runId));
      void runId;
      return ok({ runId, state: "applying" });
    },
    async recover() {
      for (const run of repo.allRuns().filter((run) => run.replyingSince !== null))
        repo.updateRun(run.id, { replyingSince: null });
      for (const item of repo.allItems().filter((item) => item.replyingSince !== null)) {
        repo.updateItem(item.id, { replyingSince: null, updatedAt: deps.now() });
        deps.changed(item.improvementId);
      }
      for (const improvement of repo.list(["open", "applying", "applied", "rejected"])) {
        if (repo.items(improvement.id).length > 0) continue;
        if (!improvement.repositoryPath || !improvement.baseCommit || !improvement.headCommit)
          continue;
        const paths = (
          await git.changedPaths(
            improvement.repositoryPath,
            improvement.baseCommit,
            improvement.headCommit,
          )
        ).filter((path) =>
          editablePath(
            improvement.target,
            path,
            itemEditPaths(improvement, repo.settings(), parsePaths),
          ),
        );
        if (paths.length === 0) continue;
        const at = deps.now();
        const state: ImprovementItemState =
          improvement.state === "applied"
            ? "applied"
            : improvement.state === "rejected"
              ? "rejected"
              : "open";
        repo.transaction(() => {
          repo.insertItems(
            paths.map((path) => ({
              id: id(),
              improvementId: improvement.id,
              path,
              state,
              rejectReason: null,
              replyingSince: null,
              conflictResolved: false,
              error: null,
              session: null,
              createdAt: at,
              updatedAt: at,
            })),
          );
        });
        deps.changed(improvement.id);
      }
      for (const run of repo.applyingRuns()) {
        const failures: ImprovementFailure[] = [];
        const failedByImprovement = new Map<string, ImprovementFailure[]>();
        let appliedCount = 0;
        const items = run.itemIds
          .map((itemId) => repo.getItem(itemId))
          .filter((item): item is ImprovementItemRow => item !== null && item.state === "applying");
        const groups = new Map<string, ImprovementItemRow[]>();
        for (const item of items)
          groups.set(item.improvementId, [...(groups.get(item.improvementId) ?? []), item]);
        for (const [improvementId, selected] of groups) {
          const improvement = repo.get(improvementId);
          if (!improvement) continue;
          let landed = false;
          let mergeCommit: string | null = null;
          if (improvement.target === "app" && improvement.branch) {
            const merged = await github.mergedPullRequest(
              improvement.repositoryPath ?? "",
              improvement.branch,
            );
            mergeCommit = merged.isOk() ? merged.value : null;
            landed = mergeCommit !== null;
          } else if (
            improvement.repositoryPath &&
            improvement.defaultBranch &&
            (improvement.headCommit || improvement.appliedCommit)
          ) {
            const commit = improvement.headCommit ?? improvement.appliedCommit!;
            landed = await git.contains(
              improvement.repositoryPath,
              improvement.defaultBranch,
              commit,
            );
            if (improvement.appliedCommit)
              landed =
                landed ||
                (await git.contains(
                  improvement.repositoryPath,
                  improvement.defaultBranch,
                  improvement.appliedCommit,
                ));
          }
          if (landed) {
            const strength = strengthOf(
              improvement.repositoryPath && improvement.baseCommit && improvement.headCommit
                ? await git.changedPaths(
                    improvement.repositoryPath,
                    improvement.baseCommit,
                    improvement.headCommit,
                  )
                : [],
            );
            const fully = finishImprovementSuccess(improvement, selected, {
              baseCommit: improvement.baseCommit ?? "",
              headCommit: improvement.headCommit ?? "",
              appliedCommit:
                mergeCommit ?? improvement.appliedCommit ?? improvement.headCommit ?? "",
              strength,
              loosensVerification: improvement.loosensVerification,
              justification: improvement.justification,
              advance: true,
            });
            appliedCount += selected.length;
            if (improvement.repositoryPath && improvement.branch) {
              if (improvement.target === "app") {
                await git.deleteRemoteBranch(improvement.repositoryPath, improvement.branch);
                await git.removeBranch(improvement.repositoryPath, improvement.branch);
              } else await git.removeBranch(improvement.repositoryPath, improvement.branch);
            }
            if (fully) await fastForwardClone(improvement, selected);
          } else {
            failItems(selected, "adopted", false);
            const failure = await failureEntry(improvement, selected, interruptedReason);
            failures.push(failure);
            failedByImprovement.set(improvementId, [
              ...(failedByImprovement.get(improvementId) ?? []),
              failure,
            ]);
          }
        }
        const at = deps.now();
        const state = failures.length > 0 ? "failed" : "done";
        repo.transaction(() => {
          repo.updateRun(run.id, {
            state,
            failures,
            appliedCount,
            finishedAt: at,
            threadId: state === "failed" && !run.threadId ? run.id : run.threadId,
          });
          if (state === "failed")
            for (const [improvementId, list] of failedByImprovement)
              repo.addEvent({ improvementId, at, kind: "apply_failed", failures: list });
        });
        for (const item of items) deps.changed(item.improvementId);
      }
      const stray = repo.allItems().filter((item) => item.state === "applying");
      if (stray.length > 0) failItems(stray, "adopted", false);
    },
    idle: () => queue.idle(),
  };
}

export type ImprovementOperations = ReturnType<typeof createImprovementApply>;
