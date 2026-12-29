import { basename } from "node:path";
import { err, ok, type Result } from "neverthrow";
import {
  improvementErrors,
  type ImprovementFailure,
  type LineRange,
} from "../../../../shared/api/improvements";
import type { LessonStrength } from "../../../../shared/api/lessons";
import { diffHashFromDiffText, diffTextLines } from "../../../../shared/improvements/diff-hash";
import type { ImprovementGit } from "../domain/improvement-git-port";
import type { ImprovementGitHub, ImprovementPullRequest } from "../domain/improvement-github-port";
import {
  isCommitRuleMessage,
  strengthOf,
  type ImprovementItemRow,
  type ImprovementRepository,
  type ImprovementRow,
} from "../domain/improvements";
import {
  diffItemPaths,
  filterItemPaths,
  improvementCommitMessage,
  improvementCommitParts,
} from "./improvement-context";
import type { ImprovementOperationError } from "./improvement-items";
import { improvementWorkspace } from "./improvement-workspace";
import {
  createLandedChecker,
  fastForwardClone,
  finishLandedImprovement,
  landedCheckFailedReason,
  type ImprovementLandedDependencies,
} from "./improvement-landed";
import type { ImprovementQueue } from "./improvement-queue";
import type { ImprovementRebaseService } from "./improvement-rebase";

export type ApplyDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  github: ImprovementGitHub;
  rebase: ImprovementRebaseService;
  rebasing: ReadonlySet<string>;
  queue: ImprovementQueue;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
  applyChanged: () => void;
  inspect: (diff: string) => Promise<Result<void, string>>;
  log: (message: string, error?: unknown) => void;
  state: string;
  appRepository: string;
  sleep: (milliseconds: number) => Promise<void>;
};

const interruptedReason = "反映の途中でランナーが止まりました。もう一度反映してください";
const unexpectedFailure = "反映の処理が失敗しました。";
const applyRunMoved =
  "既定ブランチが動き続けたので、反映できませんでした。もう一度反映してください";

function lineRangeOfDiff(diff: string): LineRange | null {
  let min = Infinity;
  let max = -Infinity;
  const include = (value: number | null) => {
    if (value === null) return;
    if (value < min) min = value;
    if (value > max) max = value;
  };
  for (const line of diffTextLines(diff)) {
    if (line.kind === "ctx") continue;
    include(line.oldNo);
    include(line.newNo);
  }
  return min === Infinity ? null : { start: min, end: max };
}

function repositoryName(improvement: ImprovementRow, repo: ImprovementRepository): string {
  if (improvement.target === "project")
    return repo.project(improvement.projectId ?? "")?.name ?? "";
  if (improvement.target === "personal") return repo.settings().personalRepository ?? "";
  return improvement.repositoryPath ? basename(improvement.repositoryPath) : "";
}

function byCreatedAt(left: ImprovementRow, right: ImprovementRow) {
  return left.createdAt - right.createdAt || left.id.localeCompare(right.id);
}

type ColumnEntry = {
  improvement: ImprovementRow;
  commit: string;
  changedPaths: string[];
  loosensVerification: boolean;
  justification: string | null;
};

type RepositoryOutcome = {
  applied: number;
  failures: ImprovementFailure[];
  failedByImprovement: Map<string, ImprovementFailure[]>;
  succeeded: Set<string>;
};

export function createImprovementApply(deps: ApplyDependencies) {
  const { repo, git, github, queue, id } = deps;
  const workspace = improvementWorkspace({
    git,
    state: deps.state,
    id,
    appRepository: deps.appRepository,
  });
  let activeRun: string | null = null;
  const landedDeps: ImprovementLandedDependencies = {
    repo,
    git,
    github,
    appRepository: deps.appRepository,
    now: deps.now,
    changed: deps.changed,
  };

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
    applied: {
      appliedCommit: string;
      strength: LessonStrength;
      loosensVerification: boolean;
      justification: string | null;
    },
  ) {
    const at = deps.now();
    repo.transaction(() => {
      repo.update(improvement.id, {
        appliedCommit: applied.appliedCommit,
        loosensVerification: applied.loosensVerification,
        justification: applied.justification,
        state: "applied",
        appliedAt: at,
        updatedAt: at,
      });
      for (const item of repo.items(improvement.id))
        repo.updateItem(item.id, { error: null, updatedAt: at });
      if (improvement.source === "lessons")
        repo.applyLessons(repo.lessonIds(improvement.id), applied.strength, at);
      repo.addEvent({
        improvementId: improvement.id,
        at,
        kind: "apply_succeeded",
        count: repo.items(improvement.id).length,
      });
    });
    deps.changed(improvement.id);
  }

  async function failImprovement(
    improvement: ImprovementRow,
    reason: string,
  ): Promise<ImprovementFailure> {
    const items = repo.items(improvement.id);
    const failure = await failureEntry(improvement, items, reason);
    const at = deps.now();
    repo.update(improvement.id, { state: "adopted", updatedAt: at });
    deps.changed(improvement.id);
    return failure;
  }

  function writeRebaseChanged(
    improvement: ImprovementRow,
    value: {
      newHead: string;
      aiFixed: boolean;
      comment: string | null;
      loosensVerification: boolean;
      justification: string | null;
      changedPaths: string[];
    },
    onto: string,
    itemPaths: readonly string[] | null,
  ): boolean {
    const at = deps.now();
    let written = false;
    repo.transaction(() => {
      const latest = repo.get(improvement.id);
      if (
        !latest ||
        latest.state !== "applying" ||
        latest.headCommit !== improvement.headCommit ||
        repo.items(improvement.id).some((item) => item.replyingSince !== null)
      )
        return;
      written = true;
      const changedSet = new Set(value.changedPaths);
      repo.update(improvement.id, {
        baseCommit: onto,
        headCommit: value.newHead,
        state: "open",
        appliedCommit: null,
        loosensVerification: value.loosensVerification,
        justification: value.justification,
        updatedAt: at,
      });
      if (itemPaths !== null) repo.syncItemPaths(improvement.id, itemPaths, at, id);
      if (value.aiFixed) {
        for (const item of repo.items(improvement.id)) {
          if (!changedSet.has(item.path)) continue;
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
            improvementId: improvement.id,
            at,
            kind: "conflict_resolved",
            path: item.path,
          });
        }
      }
      repo.addEvent({ improvementId: improvement.id, at, kind: "unadopted" });
    });
    if (written) deps.changed(improvement.id);
    return written;
  }

  function pendingFiles(repositoryPath: string, excludeId: string): string[] {
    return repo
      .existing()
      .filter((row) => row.repositoryPath === repositoryPath && row.id !== excludeId)
      .flatMap((row) => row.files);
  }

  async function recreateCommitWithMessage(
    improvement: ImprovementRow,
    parent: string,
    oldHead: string,
  ): Promise<Result<string, string>> {
    const repositoryPath = improvement.repositoryPath;
    if (!repositoryPath) return err("改善案のブランチがありません。");
    const changed = await git.changedPaths(repositoryPath, parent, oldHead);
    if (changed.isErr()) return err(changed.error.message);
    const message = improvementCommitMessage(repo, improvement);
    return workspace.withWorkspace<string, string>(
      repositoryPath,
      `recreate-${id()}`,
      parent,
      async (ws) => {
        const changes = new Map<string, string | null>();
        for (const path of changed.value)
          changes.set(path, await git.readFileAt(ws, oldHead, path));
        const committed = await git.commit(ws, changes, message);
        return committed.isErr() ? err(committed.error.message) : ok(committed.value);
      },
    );
  }

  type CriteriaOutcome =
    | { kind: "applied" }
    | { kind: "excluded" }
    | { kind: "failed"; failures: ImprovementFailure[] };

  async function applyCriteria(improvement: ImprovementRow): Promise<CriteriaOutcome> {
    const repositoryPath = improvement.repositoryPath;
    const defaultBranch = improvement.defaultBranch;
    const branch = improvement.branch;
    if (
      !repositoryPath ||
      !defaultBranch ||
      !branch ||
      !improvement.baseCommit ||
      !improvement.headCommit
    )
      return {
        kind: "failed",
        failures: [await failImprovement(improvement, "改善案のブランチがありません。")],
      };
    if (!(await git.hasOrigin(repositoryPath)))
      return {
        kind: "failed",
        failures: [
          await failImprovement(improvement, "アプリのリポジトリに origin がありません。"),
        ],
      };
    const fetched = await git.fetchTip(repositoryPath, defaultBranch);
    if (fetched.isErr()) {
      const reason = fetched.error.fetch
        ? `origin から既定ブランチを取得できませんでした: ${fetched.error.message}。時間をおいて、もう一度反映してください`
        : fetched.error.message;
      return { kind: "failed", failures: [await failImprovement(improvement, reason)] };
    }
    const tip = fetched.value.tip;
    const checker = createLandedChecker({ git, github });
    const checked = await checker.check(improvement);
    if (checked.isErr())
      return {
        kind: "failed",
        failures: [await failImprovement(improvement, landedCheckFailedReason(checked.error))],
      };
    if (checked.value.landed) {
      await finishLandedImprovement(landedDeps, improvement, checked.value.appliedCommit!);
      return { kind: "applied" };
    }
    let newHead = improvement.headCommit;
    let loosensVerification = improvement.loosensVerification;
    let justification = improvement.justification;
    let rebaseComment: string | null = null;
    if (tip !== improvement.baseCommit) {
      const rebased = await deps.rebase.rebaseOnto(improvement, {
        onto: tip,
        purpose: "improvement_reapply_edits",
        otherFiles: pendingFiles(repositoryPath, improvement.id),
      });
      if (rebased.isErr())
        return {
          kind: "failed",
          failures: [await failImprovement(improvement, rebased.error.reason)],
        };
      const value = rebased.value;
      newHead = value.newHead;
      loosensVerification = value.loosensVerification;
      justification = value.justification;
      rebaseComment = value.comment;
      const updatedBranch = await git.updateBranch(repositoryPath, branch, newHead);
      if (updatedBranch.isErr())
        return {
          kind: "failed",
          failures: [await failImprovement(improvement, updatedBranch.error.message)],
        };
      const itemPaths = await diffItemPaths(git, improvement, tip, newHead);
      if (!value.same) {
        writeRebaseChanged(improvement, value, tip, itemPaths);
        return { kind: "excluded" };
      }
      const at = deps.now();
      repo.transaction(() => {
        repo.update(improvement.id, {
          baseCommit: tip,
          headCommit: newHead,
          loosensVerification,
          justification,
          updatedAt: at,
        });
        if (itemPaths !== null) repo.syncItemPaths(improvement.id, itemPaths, at, id);
      });
    }
    const forceWithLease = await git.hasRemoteBranch(repositoryPath, branch);
    const pushed = await git.pushBranch(repositoryPath, branch, newHead, forceWithLease);
    if (pushed.isErr())
      return {
        kind: "failed",
        failures: [
          await failImprovement(
            improvement,
            `アプリのリポジトリへ push できませんでした: ${pushed.error.message}`,
          ),
        ],
      };
    const parts = improvementCommitParts(
      repo,
      improvement,
      rebaseComment === null ? [] : [rebaseComment],
    );
    const prResult = await applyApp(improvement, {
      repositoryPath,
      defaultBranch,
      branch,
      newHead,
      subject: parts.subject,
      body: parts.body,
    });
    if (prResult.isErr())
      return {
        kind: "failed",
        failures: [await failImprovement(improvement, prResult.error)],
      };
    const mergeCommit = prResult.value;
    const paths = (
      await git.changedPaths(repositoryPath, improvement.baseCommit, newHead)
    ).unwrapOr([]);
    finishImprovementSuccess(improvement, {
      appliedCommit: mergeCommit,
      strength: strengthOf(paths),
      loosensVerification,
      justification,
    });
    await git.deleteRemoteBranch(repositoryPath, branch);
    await git.removeBranch(repositoryPath, branch);
    await fastForwardClone(landedDeps, improvement);
    return { kind: "applied" };
  }

  async function applyApp(
    improvement: ImprovementRow,
    input: {
      repositoryPath: string;
      defaultBranch: string;
      branch: string;
      newHead: string;
      subject: string;
      body: string;
    },
  ): Promise<Result<string, string>> {
    const { repositoryPath, defaultBranch, branch, newHead, subject, body } = input;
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
    const merged = await github.mergePullRequest(repositoryPath, {
      pr,
      head: newHead,
      subject,
      body,
    });
    if (merged.isErr())
      return err(`アプリの PR を merge できませんでした: ${merged.error.message}`);
    const verified = await github.viewPullRequest(repositoryPath, pr);
    if (verified.isErr())
      return err(`アプリの PR を merge できませんでした: ${verified.error.message}`);
    if (verified.value.state !== "merged" || !verified.value.mergeCommit)
      return err("アプリの PR を merge できませんでした: PR が merge されませんでした");
    return ok(verified.value.mergeCommit);
  }

  async function applyRepositoryColumn(
    repositoryPath: string,
    improvements: ImprovementRow[],
  ): Promise<RepositoryOutcome> {
    let applied = 0;
    const failures: ImprovementFailure[] = [];
    const failedByImprovement = new Map<string, ImprovementFailure[]>();
    const succeeded = new Set<string>();
    const checker = createLandedChecker({ git, github });
    let candidates = [...improvements].sort(byCreatedAt);
    let attempts = 0;

    const failOne = async (improvement: ImprovementRow, reason: string) => {
      const failure = await failImprovement(improvement, reason);
      failures.push(failure);
      failedByImprovement.set(improvement.id, [
        ...(failedByImprovement.get(improvement.id) ?? []),
        failure,
      ]);
    };
    const revertRepository = async (rows: ImprovementRow[], reason: string) => {
      const name = rows[0] ? repositoryName(rows[0], repo) : "";
      const failure: ImprovementFailure = {
        repository: name,
        path: null,
        range: null,
        itemId: null,
        reason,
      };
      const at = deps.now();
      repo.transaction(() => {
        for (const row of rows) repo.update(row.id, { state: "adopted", updatedAt: at });
      });
      failures.push(failure);
      for (const row of rows) {
        failedByImprovement.set(row.id, [...(failedByImprovement.get(row.id) ?? []), failure]);
        deps.changed(row.id);
      }
    };

    while (candidates.length > 0) {
      if (attempts >= 3) {
        await revertRepository(candidates, applyRunMoved);
        break;
      }
      candidates = candidates
        .map((row) => repo.get(row.id))
        .filter((row): row is ImprovementRow => row !== null && row.state === "applying");
      if (candidates.length === 0) break;
      const first = candidates[0]!;
      const defaultBranch = first.defaultBranch;
      if (!defaultBranch) {
        for (const row of candidates) await failOne(row, "改善案のブランチがありません。");
        break;
      }
      const fetched = await git.fetchTip(repositoryPath, defaultBranch);
      if (fetched.isErr()) {
        const reason = fetched.error.fetch
          ? `origin から既定ブランチを取得できませんでした: ${fetched.error.message}。時間をおいて、もう一度反映してください`
          : fetched.error.message;
        await revertRepository(candidates, reason);
        break;
      }
      const tip = fetched.value.tip;
      const origin = fetched.value.origin;
      checker.useTip(repositoryPath, defaultBranch, tip);
      let head = tip;
      const column: ColumnEntry[] = [];
      const kept: ImprovementRow[] = [];
      for (const improvement of candidates) {
        if (
          !improvement.repositoryPath ||
          !improvement.branch ||
          !improvement.baseCommit ||
          !improvement.headCommit
        ) {
          await failOne(improvement, "改善案のブランチがありません。");
          continue;
        }
        const checked = await checker.check(improvement);
        if (checked.isErr()) {
          await failOne(improvement, landedCheckFailedReason(checked.error));
          continue;
        }
        if (checked.value.landed) {
          await finishLandedImprovement(landedDeps, improvement, checked.value.appliedCommit!);
          applied++;
          succeeded.add(improvement.id);
          continue;
        }
        let newHead = improvement.headCommit;
        let same = true;
        let aiFixed = false;
        let comment: string | null = null;
        let loosensVerification = improvement.loosensVerification;
        let justification = improvement.justification;
        let changedPaths: string[] = [];
        if (head !== improvement.baseCommit) {
          const rebased = await deps.rebase.rebaseOnto(improvement, {
            onto: head,
            purpose: "improvement_reapply_edits",
            otherFiles: pendingFiles(repositoryPath, improvement.id),
          });
          if (rebased.isErr()) {
            await failOne(improvement, rebased.error.reason);
            continue;
          }
          const value = rebased.value;
          newHead = value.newHead;
          same = value.same;
          aiFixed = value.aiFixed;
          comment = value.comment;
          loosensVerification = value.loosensVerification;
          justification = value.justification;
          changedPaths = value.changedPaths;
        } else {
          const message = await git.commitMessage(repositoryPath, improvement.headCommit);
          if (message === null || !isCommitRuleMessage(message)) {
            const recreated = await recreateCommitWithMessage(
              improvement,
              head,
              improvement.headCommit,
            );
            if (recreated.isErr()) {
              await failOne(improvement, recreated.error);
              continue;
            }
            newHead = recreated.value;
          }
        }
        if (improvement.target === "harness") {
          if (head === improvement.baseCommit) {
            const built = await deps.rebase.buildHarness(repositoryPath, newHead);
            if (built.isErr()) {
              await failOne(improvement, built.error);
              continue;
            }
            newHead = built.value;
          }
          const diff = await git.diff(repositoryPath, head, newHead);
          const inspected = await deps.inspect(diff.unwrapOr(""));
          if (inspected.isErr()) {
            await failOne(improvement, inspected.error);
            continue;
          }
        }
        const updatedBranch = await git.updateBranch(repositoryPath, improvement.branch, newHead);
        if (updatedBranch.isErr()) {
          await failOne(improvement, updatedBranch.error.message);
          continue;
        }
        if (!same) {
          const itemPaths = await diffItemPaths(git, improvement, head, newHead);
          writeRebaseChanged(
            improvement,
            { newHead, aiFixed, comment, loosensVerification, justification, changedPaths },
            head,
            itemPaths,
          );
          continue;
        }
        const pathsResult = await git.changedPaths(repositoryPath, head, newHead);
        const paths = pathsResult.isOk() ? pathsResult.value : [];
        const itemPaths = pathsResult.isOk()
          ? filterItemPaths(improvement, pathsResult.value)
          : null;
        const at = deps.now();
        repo.transaction(() => {
          repo.update(improvement.id, {
            baseCommit: head,
            headCommit: newHead,
            loosensVerification,
            justification,
            updatedAt: at,
          });
          if (itemPaths !== null) repo.syncItemPaths(improvement.id, itemPaths, at, id);
        });
        column.push({
          improvement,
          commit: newHead,
          changedPaths: paths,
          loosensVerification,
          justification,
        });
        kept.push(improvement);
        head = newHead;
      }
      if (column.length === 0) break;
      const finalHead = column.at(-1)!.commit;
      if (origin) {
        const pushed = await git.push(repositoryPath, finalHead, defaultBranch);
        if (pushed.isErr()) {
          const again = await git.fetchTip(repositoryPath, defaultBranch);
          if (again.isOk() && again.value.tip !== tip) {
            attempts++;
            candidates = kept;
            continue;
          }
          const reason = again.isOk()
            ? `push を拒まれました: ${pushed.error.message}。既定ブランチが保護されているなら、却下するか、手元で入れてください`
            : `origin から既定ブランチを取得できませんでした: ${again.error.message}。時間をおいて、もう一度反映してください`;
          await revertRepository(kept, reason);
          break;
        }
      } else {
        const name = repositoryName(first, repo);
        const advanced = await git.advance(repositoryPath, {
          defaultBranch,
          from: tip,
          to: finalHead,
        });
        if (advanced.isErr()) {
          if (advanced.error.kind === "moved") {
            attempts++;
            candidates = kept;
            continue;
          }
          const reason =
            advanced.error.kind === "dirty"
              ? `${name} の作業ツリーに未コミットの変更があります。片付けてから、もう一度反映してください`
              : advanced.error.message;
          await revertRepository(kept, reason);
          break;
        }
      }
      for (const entry of column) {
        const at = deps.now();
        repo.update(entry.improvement.id, { appliedCommit: entry.commit, updatedAt: at });
        finishImprovementSuccess(entry.improvement, {
          appliedCommit: entry.commit,
          strength: strengthOf(entry.changedPaths),
          loosensVerification: entry.loosensVerification,
          justification: entry.justification,
        });
        applied++;
        succeeded.add(entry.improvement.id);
        if (entry.improvement.branch)
          await git.removeBranch(repositoryPath, entry.improvement.branch);
        await fastForwardClone(landedDeps, entry.improvement);
      }
      break;
    }
    return { applied, failures, failedByImprovement, succeeded };
  }

  async function improvementIdsOfRun(runId: string): Promise<string[]> {
    const run = repo.getRun(runId);
    if (!run) return [];
    const ids = new Set<string>();
    for (const itemId of run.itemIds) {
      const item = repo.getItem(itemId);
      if (item) ids.add(item.improvementId);
    }
    return [...ids];
  }

  async function processRun(runId: string) {
    try {
      const run = repo.getRun(runId);
      if (!run) return;
      const failures: ImprovementFailure[] = [];
      const failedByImprovement = new Map<string, ImprovementFailure[]>();
      const succeeded = new Set<string>();
      const touched = new Set<string>();
      let appliedCount = 0;
      let groups = new Map<string, ImprovementRow[]>();
      try {
        const improvementIds = await improvementIdsOfRun(runId);
        const improvements = improvementIds
          .map((improvementId) => repo.get(improvementId))
          .filter((row): row is ImprovementRow => row !== null);
        for (const improvement of improvements) touched.add(improvement.id);
        for (const improvement of improvements) {
          const key = improvement.repositoryPath ?? "";
          groups.set(key, [...(groups.get(key) ?? []), improvement]);
        }
        for (const [repositoryPath, group] of groups) {
          const criteria = group.filter((row) => row.source === "criteria").sort(byCreatedAt);
          const normal = group.filter((row) => row.source !== "criteria").sort(byCreatedAt);
          for (const improvement of criteria) {
            const outcome = await applyCriteria(improvement);
            if (outcome.kind === "applied") {
              appliedCount++;
              succeeded.add(improvement.id);
            } else if (outcome.kind === "failed") {
              failures.push(...outcome.failures);
              failedByImprovement.set(improvement.id, [
                ...(failedByImprovement.get(improvement.id) ?? []),
                ...outcome.failures,
              ]);
            }
          }
          if (normal.length > 0 && repositoryPath) {
            const outcome = await applyRepositoryColumn(repositoryPath, normal);
            appliedCount += outcome.applied;
            failures.push(...outcome.failures);
            for (const [improvementId, list] of outcome.failedByImprovement)
              failedByImprovement.set(improvementId, [
                ...(failedByImprovement.get(improvementId) ?? []),
                ...list,
              ]);
            for (const improvementId of outcome.succeeded) succeeded.add(improvementId);
          } else if (normal.length > 0) {
            for (const improvement of normal) {
              const failure = await failImprovement(improvement, "改善案のブランチがありません。");
              failures.push(failure);
              failedByImprovement.set(improvement.id, [failure]);
            }
          }
          if (repositoryPath) deps.rebase.scheduleRepository(repositoryPath);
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
        const settled = await settleApplyingRun(runId);
        appliedCount += settled.applied;
        for (const improvementId of settled.appliedIds) succeeded.add(improvementId);
        for (const improvementId of settled.failedIds) {
          if (succeeded.has(improvementId)) continue;
          failedByImprovement.set(improvementId, [
            ...(failedByImprovement.get(improvementId) ?? []),
            failure,
          ]);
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
    }
  }

  async function settleApplyingRun(runId: string): Promise<{
    applied: number;
    appliedIds: string[];
    failedIds: string[];
  }> {
    const run = repo.getRun(runId);
    if (!run) return { applied: 0, appliedIds: [], failedIds: [] };
    const improvementIds = await improvementIdsOfRun(runId);
    const checker = createLandedChecker({ git, github });
    const appliedIds: string[] = [];
    const failedIds: string[] = [];
    for (const improvementId of improvementIds) {
      const improvement = repo.get(improvementId);
      if (!improvement || improvement.state !== "applying") continue;
      const checked = await checker.check(improvement);
      if (checked.isOk() && checked.value.landed) {
        await finishLandedImprovement(landedDeps, improvement, checked.value.appliedCommit!);
        appliedIds.push(improvement.id);
      } else {
        const at = deps.now();
        repo.update(improvement.id, { state: "adopted", updatedAt: at });
        deps.changed(improvement.id);
        failedIds.push(improvement.id);
      }
    }
    return { applied: appliedIds.length, appliedIds, failedIds };
  }

  return {
    async apply(input: {
      improvements: readonly { improvementId: string; diffHash: string }[];
      retryRunId?: string;
    }): Promise<Result<{ runId: string; state: "applying" }, ImprovementOperationError>> {
      if (activeRun !== null || repo.applyingRuns().length > 0)
        return err(improvementErrors.applyRunning);
      const found = input.improvements.map((entry) => ({
        entry,
        improvement: repo.get(entry.improvementId),
      }));
      if (found.some(({ improvement }) => improvement === null))
        return err(improvementErrors.notFound);
      let retry: { threadId: string | null } | undefined;
      if (input.retryRunId !== undefined) {
        const previous = repo.getRun(input.retryRunId);
        if (!previous) return err(improvementErrors.runNotFound);
        if (previous.state !== "failed") return err(improvementErrors.runNotFailed);
        retry = { threadId: previous.threadId ?? previous.id };
      }
      for (const { entry, improvement } of found) {
        const row = improvement!;
        if (deps.rebasing.has(row.id)) return err(improvementErrors.rebasing);
        if (row.state === "applying") return err(improvementErrors.applying);
        if (row.state !== "adopted") return err(improvementErrors.itemUnavailable);
        if (repo.items(row.id).some((item) => item.replyingSince !== null))
          return err(improvementErrors.replying);
        if (row.target === "project" && repo.project(row.projectId ?? "")?.removedAt !== null)
          return err(improvementErrors.removedProject);
        const repositoryPath = row.repositoryPath;
        if (!repositoryPath || !row.baseCommit || !row.headCommit)
          return err(improvementErrors.changed);
        const diff = await git.diff(repositoryPath, row.baseCommit, row.headCommit);
        const current = diff.isOk() ? diffHashFromDiffText(diff.value) : "";
        if (current !== entry.diffHash) return err(improvementErrors.changed);
      }
      const at = deps.now();
      const runId = id();
      const improvementIds = [...new Set(found.map(({ entry }) => entry.improvementId))];
      const itemIds = improvementIds.flatMap((improvementId) =>
        repo.items(improvementId).map((item) => item.id),
      );
      const startedCounts = new Map(
        improvementIds.map((improvementId) => [improvementId, repo.items(improvementId).length]),
      );
      repo.transaction(() => {
        repo.insertRun({
          id: runId,
          threadId: retry?.threadId ?? null,
          state: "applying",
          itemIds,
          failures: [],
          appliedCount: 0,
          session: null,
          replyingSince: null,
          createdAt: at,
          finishedAt: null,
          closedAt: null,
        });
        for (const improvementId of improvementIds) {
          repo.update(improvementId, { state: "applying", updatedAt: at });
          for (const item of repo.items(improvementId))
            if (item.conflictResolved)
              repo.updateItem(item.id, { conflictResolved: false, updatedAt: at });
        }
        for (const [improvementId, count] of startedCounts)
          repo.addEvent({ improvementId, at, kind: "apply_started", count });
      });
      activeRun = runId;
      for (const improvementId of improvementIds) deps.changed(improvementId);
      void queue.enqueue(() => processRun(runId));
      return ok({ runId, state: "applying" });
    },
    closeRun(runId: string): Result<{ closedAt: number }, ImprovementOperationError> {
      const run = repo.getRun(runId);
      if (!run) return err(improvementErrors.runNotFound);
      if (run.state === "applying") return err(improvementErrors.applyRunning);
      if (run.closedAt !== null) return ok({ closedAt: run.closedAt });
      const at = deps.now();
      const closed = repo.transaction(() => {
        const changed = repo.closeRun(runId, at);
        return {
          changed,
          closedAt: changed ? at : (repo.getRun(runId)?.closedAt ?? at),
        };
      });
      if (closed.changed) deps.applyChanged();
      return ok({ closedAt: closed.closedAt });
    },
    async recover() {
      for (const run of repo.allRuns().filter((run) => run.replyingSince !== null))
        repo.updateRun(run.id, { replyingSince: null });
      for (const item of repo.allItems().filter((item) => item.replyingSince !== null)) {
        repo.updateItem(item.id, { replyingSince: null, updatedAt: deps.now() });
        deps.changed(item.improvementId);
      }
      for (const improvement of repo.list(["open", "adopted", "applying", "applied", "rejected"])) {
        if (!improvement.repositoryPath) continue;
        const applied = improvement.state === "applied" && improvement.appliedCommit;
        const base = applied ? `${improvement.appliedCommit}^` : improvement.baseCommit;
        const head = applied ? improvement.appliedCommit : improvement.headCommit;
        if (!base || !head) continue;
        const paths = await diffItemPaths(git, improvement, base, head);
        if (paths === null) continue;
        const current = repo
          .items(improvement.id)
          .map((item) => item.path)
          .sort();
        if (
          current.length === paths.length &&
          current.every((path, index) => path === paths[index])
        )
          continue;
        const at = deps.now();
        repo.transaction(() => {
          repo.syncItemPaths(improvement.id, paths, at, id);
        });
        deps.changed(improvement.id);
      }
      const checker = createLandedChecker({ git, github });
      for (const run of repo.applyingRuns()) {
        const failures: ImprovementFailure[] = [];
        const failedByImprovement = new Map<string, ImprovementFailure[]>();
        const improvementIds = await improvementIdsOfRun(run.id);
        for (const improvementId of improvementIds) {
          const improvement = repo.get(improvementId);
          if (!improvement || improvement.state === "applied") continue;
          if (improvement.state !== "applying") {
            const failure = await failureEntry(
              improvement,
              repo.items(improvementId),
              interruptedReason,
            );
            failures.push(failure);
            failedByImprovement.set(improvementId, [failure]);
            continue;
          }
          const checked = await checker.check(improvement);
          if (checked.isOk() && checked.value.landed) {
            await finishLandedImprovement(landedDeps, improvement, checked.value.appliedCommit!);
          } else {
            const reason = checked.isErr()
              ? landedCheckFailedReason(checked.error)
              : interruptedReason;
            const failure = await failImprovement(improvement, reason);
            failures.push(failure);
            failedByImprovement.set(improvementId, [failure]);
          }
        }
        const appliedCount = improvementIds.filter(
          (improvementId) => repo.get(improvementId)?.state === "applied",
        ).length;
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
        for (const improvementId of improvementIds) deps.changed(improvementId);
      }
      for (const improvement of repo.list(["applying"])) {
        const checked = await checker.check(improvement);
        if (checked.isOk() && checked.value.landed) {
          await finishLandedImprovement(landedDeps, improvement, checked.value.appliedCommit!);
          continue;
        }
        if (checked.isErr())
          deps.log(
            `改善案 ${improvement.id} の変更が既定ブランチに入っているかを確かめられませんでした。`,
            checked.error,
          );
        const at = deps.now();
        repo.update(improvement.id, { state: "adopted", updatedAt: at });
        deps.changed(improvement.id);
      }
      for (const improvement of repo.list(["open", "adopted"])) {
        const checked = await checker.check(improvement);
        if (checked.isErr()) {
          deps.log(
            `改善案 ${improvement.id} の変更が既定ブランチに入っているかを確かめられませんでした。`,
            checked.error,
          );
          continue;
        }
        if (!checked.value.landed) continue;
        await finishLandedImprovement(landedDeps, improvement, checked.value.appliedCommit!);
      }
    },
    idle: () => queue.idle(),
  };
}

export type ImprovementOperations = ReturnType<typeof createImprovementApply>;
