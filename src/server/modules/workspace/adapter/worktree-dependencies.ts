import { createWorktreeActivity } from "../../../../shared/workspace/sqlite-worktree-activity";
import { err, Result } from "neverthrow";
import { homedir } from "node:os";
import { ulid } from "ulid";
import type { OpenedDatabase } from "../../../../shared/db/open";
import type {
  WorktreeDependencies,
  WorktreeError,
  WorktreeGitPort,
} from "../domain/worktree-ports";
import type { TerminalSessionsPort } from "../domain/terminal-ports";
import { createGitCli, createWorktreeGit } from "../../../../shared/workspace/git-cli";
import { createWorktreeRemovalStorage } from "./worktree-removal-storage";
import { createWorktreeRepository } from "./worktree-repository";
import { createWorktreePreparationRepository } from "./worktree-preparation-repository";
import { createTerminalLocation } from "./terminal-location";

export function createTerminalDependencies(
  database: () => OpenedDatabase,
  sessions: TerminalSessionsPort,
  home = homedir(),
) {
  return {
    sessions,
    location: createTerminalLocation(() => database().db, home),
    activity: worktreeActivity(database),
  };
}

function worktreeActivity(database: () => OpenedDatabase): WorktreeDependencies["activity"] {
  return { acquire: (ids) => createWorktreeActivity(database().directories.state).acquire(ids) };
}

export function createWorktreeDependencies(
  database: () => OpenedDatabase,
  options: {
    git?: WorktreeGitPort;
    now?: () => number;
    id?: () => string;
    terminals?: TerminalSessionsPort;
    home?: string;
    inboxChanged: (projectIds: string[]) => void;
    log?: (message: string, error?: unknown) => void;
  },
): WorktreeDependencies {
  const git = options.git ?? createWorktreeGit(createGitCli());
  const activity = worktreeActivity(database);
  return {
    activity,
    unitOfWork: {
      run(operation) {
        let failure: WorktreeError | undefined;
        const result = Result.fromThrowable(
          () =>
            database().db.transaction((tx) => {
              const result = operation(createWorktreeRepository(() => tx));
              if (result.isErr()) {
                failure = result.error;
                tx.rollback();
              }
              return result;
            }),
          (): WorktreeError =>
            failure ?? { code: "internal", message: "worktree の記録を読み書きできませんでした" },
        )();
        return result.isErr() ? err(result.error) : result.value;
      },
    },
    removals: createWorktreeRemovalStorage(git),
    repository: createWorktreeRepository(() => database().db),
    preparations: createWorktreePreparationRepository(() => database().db),
    git,
    now: options.now ?? (() => Date.now()),
    id: options.id ?? ulid,
    inboxChanged: options.inboxChanged,
    ...(options.log && { log: options.log }),
    ...(options.terminals && {
      terminals: createTerminalDependencies(database, options.terminals, options.home),
    }),
  };
}
