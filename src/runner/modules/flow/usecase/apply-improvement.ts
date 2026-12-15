import { err, ok, type Result } from "neverthrow";
import { improvementErrors } from "../../../../shared/api/improvements";
import type {
  RunnerApplyImprovementsInput,
  RunnerApplyImprovementsOutput,
} from "../../../../shared/ipc";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  applyGroups,
  canOperate,
  commitMessage,
  failedOnApply,
  isDiffImprovement,
  strengthOf,
  type DiffImprovementRow,
  type ImprovementRepository,
  type ImprovementRow,
} from "../domain/improvements";

export type ImprovementOperationError = {
  code: "not_found" | "conflict";
  message: string;
  details?: { ids: string[] };
};
type Dependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  now: () => number;
  changed: (id: string) => void;
  inspect: (diff: string) => Promise<Result<void, string>>;
  refreshHarness: () => void;
  regenerate: (row: ImprovementRow, note: string) => Promise<Result<string, string>>;
  createIssue: (
    projectId: string,
    row: ImprovementRow,
    within: (issueId: string) => void,
  ) => Result<{ number: number }, string>;
  log: (message: string, error?: unknown) => void;
};

const applyFailure = "反映できませんでした: ";
const regenerateFailure = "作り直せませんでした: ";
const staleClone =
  "手元の clone が古いので、新しい版はまだ取り込めません。手元で pull してください";
const interruptedReason = "反映の途中でランナーが止まりました。もう一度反映してください";
const conflicted =
  "既定ブランチの変更とぶつかりました。直す点を書いて作り直すと、最新の内容で作り直します";
const removedProject = {
  code: "conflict",
  message: "直す先のプロジェクトの登録を解除しています。",
} as const;
const noSukunaProject = {
  code: "conflict",
  message: "sukuna のプロジェクトが選ばれていないか、登録を解除しています。",
} as const;

export function repositoryName(
  row: Pick<ImprovementRow, "target" | "projectId">,
  repo: Pick<ImprovementRepository, "settings" | "project">,
) {
  if (row.target === "project") return repo.project(row.projectId ?? "")?.name ?? "";
  if (row.target === "sukuna") return repo.settings().sukunaProject?.name ?? "";
  const settings = repo.settings();
  return (
    (row.target === "harness" ? settings.harnessRepository : settings.personalRepository) ?? ""
  );
}

export function createImprovementOperations(deps: Dependencies) {
  const { repo, git } = deps;
  const regenerating = new Set<string>();
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (job: () => Promise<void>) => {
    const next = queue.then(job).catch((error) => deps.log("改善案の操作に失敗しました。", error));
    queue = next;
    return next;
  };
  const write = (id: string, fields: Partial<ImprovementRow>) => {
    repo.update(id, { ...fields, updatedAt: deps.now() });
    deps.changed(id);
  };

  function operable(id: string): Result<ImprovementRow, ImprovementOperationError> {
    const row = repo.get(id);
    if (!row) return err(improvementErrors.notFound);
    if (regenerating.has(id)) return err(improvementErrors.regenerating);
    if (!canOperate(row.state)) return err(improvementErrors.changed);
    return ok(row);
  }

  const failRows = (ids: readonly string[], reason: string) => {
    for (const id of ids)
      write(id, { state: "failed", error: applyFailure + reason.split("\n")[0] });
  };

  async function settle(rows: readonly DiffImprovementRow[], origin: boolean) {
    const [first] = rows;
    if (!first) return;
    const entries = await Promise.all(
      rows.map(async (row) => ({
        row,
        strength: strengthOf(
          row.kind,
          await git.changedPaths(row.repositoryPath, row.baseCommit, row.headCommit),
        ),
      })),
    );
    repo.finishApply(entries, deps.now());
    for (const row of rows) {
      deps.changed(row.id);
      if (row.revertsId) deps.changed(row.revertsId);
    }
    for (const row of rows) await git.deleteBranch(row.repositoryPath, row.branch);
    const local = rows.some((row) => {
      const configured = repositoryName(row, repo);
      return (
        row.target !== "project" && (configured.startsWith("/") || configured.startsWith("~/"))
      );
    });
    if (local && origin && !(await git.fastForward(first.repositoryPath, first.defaultBranch)))
      for (const row of rows) write(row.id, { error: staleClone });
  }

  const touchesHarness = (rows: readonly DiffImprovementRow[]) =>
    rows.some((row) => row.target === "harness");

  async function applyGroup(group: readonly DiffImprovementRow[]): Promise<DiffImprovementRow[]> {
    const [first] = group;
    if (!first) return [];
    const { repositoryPath, defaultBranch } = first;
    const name = repositoryName(first, repo);
    let candidates = group;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ids = candidates.map((row) => row.id);
      const fetched = await git.fetchTip(repositoryPath, defaultBranch);
      if (fetched.isErr()) {
        failRows(
          failedOnApply("fetch", { item: "", group: ids, stacked: [] }),
          fetched.error.fetch
            ? `origin から既定ブランチを取得できませんでした: ${fetched.error.message}。時間をおいて、もう一度反映してください`
            : fetched.error.message,
        );
        return [];
      }
      const { tip, origin } = fetched.value;
      const stacked: DiffImprovementRow[] = [];
      const scope = (item: string) => ({ item, group: ids, stacked: stacked.map((row) => row.id) });
      let top = tip;
      for (const row of candidates) {
        let commit = row.headCommit;
        if (top !== row.baseCommit) {
          const merged = await git.merge(repositoryPath, {
            tip: top,
            base: row.baseCommit,
            head: row.headCommit,
            message: commitMessage(row.title, row.body, row.lessonId),
          });
          if (merged.isErr()) {
            failRows(
              failedOnApply(merged.error.conflict ? "conflict" : "merge", scope(row.id)),
              merged.error.conflict ? conflicted : merged.error.message,
            );
            continue;
          }
          commit = merged.value;
        }
        if (row.target === "harness") {
          const diff = await git.diff(repositoryPath, top, commit);
          const inspected = await deps.inspect(diff.unwrapOr(""));
          if (inspected.isErr()) {
            failRows(failedOnApply("inspection", scope(row.id)), inspected.error);
            continue;
          }
        }
        repo.update(row.id, { appliedCommit: commit, updatedAt: deps.now() });
        stacked.push(row);
        top = commit;
      }
      if (stacked.length === 0) return [];
      if (origin) {
        const pushed = await git.push(repositoryPath, top, defaultBranch);
        if (pushed.isErr()) {
          failRows(
            failedOnApply("push", scope("")),
            `push を拒まれました: ${pushed.error.message}。既定ブランチが保護されているなら、却下するか、手元で入れてください`,
          );
          return [];
        }
        await settle(stacked, true);
        return stacked;
      }
      const advanced = await git.advance(repositoryPath, { defaultBranch, from: tip, to: top });
      if (advanced.isOk()) {
        await settle(stacked, false);
        return stacked;
      }
      if (advanced.error.kind === "dirty") {
        failRows(
          failedOnApply("dirty", scope("")),
          `${name} の作業ツリーに未コミットの変更があります。片付けてから、もう一度反映してください`,
        );
        return [];
      }
      if (advanced.error.kind === "failed") {
        failRows(failedOnApply("advance", scope("")), advanced.error.message);
        return [];
      }
      candidates = stacked;
    }
    failRows(
      failedOnApply("moved", { item: "", group: [], stacked: candidates.map((row) => row.id) }),
      "既定ブランチが動き続けたので、反映できませんでした。もう一度反映してください",
    );
    return [];
  }

  async function settleLanded(ids: readonly string[], reason: string): Promise<boolean> {
    const applying = ids
      .map((id) => repo.get(id))
      .filter(
        (row): row is DiffImprovementRow => row?.state === "applying" && isDiffImprovement(row),
      );
    let harness = false;
    for (const group of applyGroups(applying)) {
      const landed: DiffImprovementRow[] = [];
      for (const row of group) {
        const inside =
          (await git.contains(row.repositoryPath, row.defaultBranch, row.headCommit)) ||
          (row.appliedCommit !== null &&
            (await git.contains(row.repositoryPath, row.defaultBranch, row.appliedCommit)));
        if (inside) landed.push(row);
        else failRows([row.id], reason);
      }
      const [first] = landed;
      if (!first) continue;
      const fetched = await git.fetchTip(first.repositoryPath, first.defaultBranch);
      await settle(landed, fetched.isOk() && fetched.value.origin);
      if (touchesHarness(landed)) harness = true;
    }
    return harness;
  }

  async function applyAll(rows: readonly DiffImprovementRow[]) {
    let harness = false;
    try {
      for (const group of applyGroups(rows))
        if (touchesHarness(await applyGroup(group))) harness = true;
    } catch (error) {
      deps.log("改善案の反映に失敗しました。", error);
      if (
        await settleLanded(
          rows.map((row) => row.id),
          "反映の処理が失敗しました。",
        )
      )
        harness = true;
    }
    if (harness) deps.refreshHarness();
  }

  function start(rows: readonly DiffImprovementRow[]) {
    for (const row of rows) write(row.id, { state: "applying", error: null, appliedCommit: null });
    void enqueue(() =>
      applyAll(
        rows.map((row) => ({ ...row, state: "applying", error: null, appliedCommit: null })),
      ),
    );
  }

  function applyIssue(
    row: ImprovementRow,
  ): Result<{ state: "applied" | "failed" }, ImprovementOperationError> {
    const project = repo.settings().sukunaProject;
    if (!project) return err(noSukunaProject);
    const at = deps.now();
    const created = deps.createIssue(project.id, row, (issueId) =>
      repo.update(row.id, {
        state: "applied",
        appliedAt: at,
        issueId,
        error: null,
        updatedAt: at,
      }),
    );
    if (created.isErr()) {
      write(row.id, {
        state: "failed",
        error: `${applyFailure}issue を作れませんでした: ${created.error.split("\n")[0]}`,
      });
      return ok({ state: "failed" });
    }
    deps.changed(row.id);
    return ok({ state: "applied" });
  }

  return {
    regenerating: (id: string) => regenerating.has(id),
    apply(
      id: string,
      headCommit: string | null,
    ): Result<{ state: "applying" | "applied" | "failed" }, ImprovementOperationError> {
      const checked = operable(id);
      if (checked.isErr()) return err(checked.error);
      const row = checked.value;
      if (row.headCommit !== headCommit) return err(improvementErrors.changed);
      if (!isDiffImprovement(row)) return applyIssue(row);
      if (row.target === "project" && repo.project(row.projectId ?? "")?.removedAt !== null)
        return err(removedProject);
      start([row]);
      return ok({ state: "applying" });
    },
    applyMany(
      items: RunnerApplyImprovementsInput["items"],
    ): Result<RunnerApplyImprovementsOutput, ImprovementOperationError> {
      const found = items.map((item) => ({ item, row: repo.get(item.id) }));
      const missing = found.filter(({ row }) => !row).map(({ item }) => item.id);
      if (missing.length > 0)
        return err({ ...improvementErrors.notFound, details: { ids: missing } });
      const blocked = {
        changed: [] as string[],
        regenerating: [] as string[],
        removed: [] as string[],
      };
      for (const { item, row } of found) {
        if (regenerating.has(item.id)) blocked.regenerating.push(item.id);
        else if (
          !canOperate(row!.state) ||
          row!.headCommit !== item.headCommit ||
          !isDiffImprovement(row!)
        )
          blocked.changed.push(item.id);
        else if (
          row!.target === "project" &&
          repo.project(row!.projectId ?? "")?.removedAt !== null
        )
          blocked.removed.push(item.id);
      }
      const conflicting = new Set(Object.values(blocked).flat());
      if (conflicting.size > 0)
        return err({
          code: "conflict",
          message: [
            blocked.changed.length
              ? `${blocked.changed.length} 件は、ほかの操作で変わりました。`
              : "",
            blocked.regenerating.length
              ? `${blocked.regenerating.length} 件は作り直しています。できるまで待ってください。`
              : "",
            blocked.removed.length
              ? `${blocked.removed.length} 件は、直す先のプロジェクトの登録を解除しています。`
              : "",
            "チェックを外したので、確かめてもう一度反映してください",
          ].join(""),
          details: { ids: items.map((item) => item.id).filter((id) => conflicting.has(id)) },
        });
      start(found.map(({ row }) => row!).filter(isDiffImprovement));
      return ok({ state: "applying" });
    },
    reject(
      id: string,
      reason: string | null,
    ): Result<{ state: "rejected" }, ImprovementOperationError> {
      const checked = operable(id);
      if (checked.isErr()) return err(checked.error);
      repo.reject(checked.value, reason, deps.now());
      deps.changed(id);
      return ok({ state: "rejected" });
    },
    regenerate(id: string, note: string): Result<void, ImprovementOperationError> {
      const checked = operable(id);
      if (checked.isErr()) return err(checked.error);
      if (checked.value.kind === "revert") return err(improvementErrors.changed);
      write(id, { regeneratingSince: deps.now() });
      regenerating.add(id);
      void enqueue(async () => {
        try {
          const current = repo.get(id);
          if (!current || !canOperate(current.state)) return;
          const result = await deps.regenerate(current, note);
          if (result.isErr()) write(id, { error: regenerateFailure + result.error.split("\n")[0] });
        } finally {
          regenerating.delete(id);
          write(id, { regeneratingSince: null });
        }
      });
      return ok(undefined);
    },
    async recover() {
      for (const id of repo.clearRegenerating()) deps.changed(id);
      const applying = repo.list(["applying"]).map((row) => row.id);
      if (await settleLanded(applying, interruptedReason)) deps.refreshHarness();
    },
    idle: () => queue,
  };
}
