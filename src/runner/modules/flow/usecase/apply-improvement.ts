import { err, ok, type Result } from "neverthrow";
import { improvementErrors } from "../../../../shared/api/improvements";
import type { ImprovementGit } from "../domain/improvement-git-port";
import {
  canOperate,
  isDiffImprovement,
  strengthOf,
  type DiffImprovementRow,
  type ImprovementRepository,
  type ImprovementRow,
} from "../domain/improvements";

export type ImprovementOperationError = {
  code: "not_found" | "conflict";
  message: string;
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
const interrupted =
  "反映できませんでした: 反映の途中でランナーが止まりました。もう一度反映してください";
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

  async function settle(row: DiffImprovementRow) {
    const strength = strengthOf(
      row.kind,
      await git.changedPaths(row.repositoryPath, row.baseCommit, row.headCommit),
    );
    repo.finishApply(row, deps.now(), strength);
    deps.changed(row.id);
    if (row.revertsId) deps.changed(row.revertsId);
    await git.deleteBranch(row.repositoryPath, row.branch);
  }

  async function reflect(
    row: DiffImprovementRow,
  ): Promise<Result<{ commit: string; origin: boolean }, string>> {
    const name = repositoryName(row, repo);
    for (let attempt = 0; attempt < 3; attempt++) {
      const fetched = await git.fetchTip(row.repositoryPath, row.defaultBranch);
      if (fetched.isErr())
        return err(
          fetched.error.fetch
            ? `origin から既定ブランチを取得できませんでした: ${fetched.error.message}。時間をおいて、もう一度反映してください`
            : fetched.error.message,
        );
      const { tip, origin } = fetched.value;
      let commit = row.headCommit;
      if (tip !== row.baseCommit) {
        const merged = await git.merge(row.repositoryPath, {
          tip,
          base: row.baseCommit,
          head: row.headCommit,
          message: `${row.title}\n\n${row.body}\n\nLesson: ${row.lessonId}\n`,
        });
        if (merged.isErr())
          return err(
            merged.error.conflict
              ? "既定ブランチの変更とぶつかりました。直す点を書いて作り直すと、最新の内容で作り直します"
              : merged.error.message,
          );
        commit = merged.value;
      }
      if (row.target === "harness") {
        const diff = await git.diff(row.repositoryPath, tip, commit);
        const inspected = await deps.inspect(diff.unwrapOr(""));
        if (inspected.isErr()) return err(inspected.error);
      }
      repo.update(row.id, { appliedCommit: commit, updatedAt: deps.now() });
      if (origin) {
        const pushed = await git.push(row.repositoryPath, commit, row.defaultBranch);
        if (pushed.isErr())
          return err(
            `push を拒まれました: ${pushed.error.message}。既定ブランチが保護されているなら、却下するか、手元で入れてください`,
          );
        return ok({ commit, origin });
      }
      const advanced = await git.advance(row.repositoryPath, {
        defaultBranch: row.defaultBranch,
        from: tip,
        to: commit,
      });
      if (advanced.isOk()) return ok({ commit, origin });
      if (advanced.error.kind === "dirty")
        return err(
          `${name} の作業ツリーに未コミットの変更があります。片付けてから、もう一度反映してください`,
        );
      if (advanced.error.kind === "failed") return err(advanced.error.message);
    }
    return err("既定ブランチが動き続けたので、反映できませんでした。もう一度反映してください");
  }

  async function run(row: DiffImprovementRow) {
    const reflected = await reflect(row).catch(() =>
      err<{ commit: string; origin: boolean }, string>("反映の処理が失敗しました。"),
    );
    if (reflected.isErr()) {
      write(row.id, { state: "failed", error: applyFailure + reflected.error.split("\n")[0] });
      return;
    }
    await settle(row);
    const configured = repositoryName(row, repo);
    if (
      row.target !== "project" &&
      reflected.value.origin &&
      (configured.startsWith("/") || configured.startsWith("~/")) &&
      !(await git.fastForward(row.repositoryPath, row.defaultBranch))
    )
      write(row.id, { error: staleClone });
    if (row.target === "harness") deps.refreshHarness();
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
      write(id, { state: "applying", error: null, appliedCommit: null });
      void enqueue(() => run({ ...row, state: "applying" }));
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
      for (const row of repo.list(["applying"]).filter(isDiffImprovement)) {
        const landed =
          (await git.contains(row.repositoryPath, row.defaultBranch, row.headCommit)) ||
          (row.appliedCommit !== null &&
            (await git.contains(row.repositoryPath, row.defaultBranch, row.appliedCommit)));
        if (landed) await settle(row);
        else write(row.id, { state: "failed", error: interrupted });
      }
    },
    idle: () => queue,
  };
}
