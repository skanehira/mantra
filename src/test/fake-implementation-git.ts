import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { err, ok } from "neverthrow";
import { createWorktreeGit } from "../server/modules/workspace/adapter/git-cli";
import { worktreeGitDirectory } from "../shared/workspace/git-registration";
import type {
  ImplementationGit,
  ImplementationGitTree,
} from "../runner/modules/conversation/usecase/start-implementation";
import type { FakeGit } from "./fake-git";
import { ScriptedGit } from "./scripted-git";

export type AddHook = (path: string, branch: string, start: string) => void | Promise<void>;

export function fakeImplementationGit(
  fake: FakeGit,
  projectPath: string,
  onAdd?: AddHook,
): ImplementationGit {
  const port = fake.worktreePort();
  const inspection = createWorktreeGit(new ScriptedGit([]));
  return {
    list: (cwd) => port.list(cwd),
    exists: (path) => port.exists(path),
    branchExists: (cwd, branch) => port.branchExists(cwd, branch),
    exclude: (cwd) => port.exclude(cwd),
    fetch: (cwd, branch) => port.fetch(cwd, branch),
    add: async (cwd, path, branch, start, lockReason) => {
      const result = await port.add(cwd, path, branch, start);
      if (result.isOk()) {
        const admin = worktreeGitDirectory(path);
        if (admin) {
          writeFileSync(join(admin, "locked"), `${lockReason}\n`);
          writeFileSync(join(admin, "index"), "");
        }
        await onAdd?.(path, branch, start);
      }
      return result;
    },
    remove: (cwd, path) => port.remove(cwd, path),
    deleteBranch: async (cwd, branch, tip) => {
      const result = await port.deleteBranch(cwd, branch, tip);
      return result.isErr() ? err(result.error) : ok(undefined);
    },
    status: async (project, tree: ImplementationGitTree) => {
      const result = await port.status(project, tree, []);
      return result.isErr()
        ? err(result.error)
        : ok({ uncommittedCount: result.value.uncommittedCount });
    },
    resolveCommit: async (cwd, ref) => {
      let sha: string | null = null;
      if (ref === "HEAD") sha = fake.head(cwd);
      else if (ref.startsWith("refs/heads/")) sha = fake.branchHead(projectPath, ref.slice(11));
      else if (ref.startsWith("refs/remotes/origin/"))
        sha = fake.remoteHeadOf(projectPath, ref.slice(20));
      else if (fake.commits.has(ref)) sha = ref;
      else sha = fake.branchHead(projectPath, ref);
      return ok(sha);
    },
    isAncestor: async (_cwd, ancestor, descendant) => ok(fake.ancestors(descendant).has(ancestor)),
    regularFileAt: async (_cwd, rev, path) => ok(fake.fileAt(projectPath, rev, path) !== null),
    readFileAt: async (_cwd, rev, path) => ok(fake.fileAt(projectPath, rev, path)),
    worktreeCreationComplete: (path, identity, reason) =>
      inspection.worktreeCreationComplete(path, identity, reason),
    releaseCreationLock: (path, identity, reason) =>
      inspection.releaseCreationLock(path, identity, reason),
  };
}
