import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type { ImprovementGit } from "../domain/improvement-git-port";
import { criteriaPath, truncateCriteria } from "../domain/improvements";

export type CriteriaRepository = {
  path: string;
  defaultBranch: string;
  tip: string;
  text: string;
};

export function improvementWorkspace(deps: {
  git: ImprovementGit;
  state: string;
  id: () => string;
  appRepository: string;
}) {
  const { git, state, id } = deps;
  async function withWorkspace<T>(
    repositoryPath: string,
    workspaceId: string,
    commit: string,
    work: (workspace: string) => Promise<Result<T, string>>,
  ): Promise<Result<T, string>> {
    const workspace = join(state, "improvements", "worktrees", workspaceId);
    let added = await git.addWorkspace({ repositoryPath, path: workspace, commit });
    if (added.isErr()) {
      await git.removeWorkspace(repositoryPath, workspace);
      added = await git.addWorkspace({ repositoryPath, path: workspace, commit });
    }
    if (added.isErr()) return err(`作業場所を作れませんでした: ${added.error.message}`);
    try {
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
    const fetched = await git.fetchTip(repositoryPath, defaultBranch);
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
  return { withWorkspace, readAtTip, loadCriteria };
}

export type ImprovementWorkspace = ReturnType<typeof improvementWorkspace>;
