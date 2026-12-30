import type { ImprovementGit } from "../domain/improvement-git-port";
import type { ImprovementRepository, ImprovementRow } from "../domain/improvements";
import type { ImprovementSerializer } from "./improvement-serializer";

const allStates: ImprovementRow["state"][] = ["open", "adopted", "applying", "applied", "rejected"];

export type ImprovementMigrationDependencies = {
  repo: ImprovementRepository;
  git: ImprovementGit;
  serializer: ImprovementSerializer;
  id: () => string;
  now: () => number;
  changed: (id: string) => void;
  log: (message: string, error?: unknown) => void;
};

export function createImprovementMigration(deps: ImprovementMigrationDependencies) {
  const inProgress = new Set<string>();
  const pendingStates: ImprovementRow["state"][] = ["open", "adopted", "applying"];

  function needsMigration(repositoryPath: string) {
    return deps.repo
      .list(pendingStates)
      .some(
        (row) =>
          row.repositoryPath === repositoryPath &&
          row.branch !== null &&
          row.branch !== "" &&
          row.baseCommit !== null &&
          row.baseCommit !== "",
      );
  }

  function isMigrating(repositoryPath: string | null) {
    if (!repositoryPath) return false;
    return inProgress.has(repositoryPath) || needsMigration(repositoryPath);
  }

  async function migrateRepository(repositoryPath: string): Promise<void> {
    if (inProgress.has(repositoryPath)) return;
    inProgress.add(repositoryPath);
    try {
      await deps.serializer.runMany([repositoryPath], async () => {
        const pending = deps.repo
          .list(pendingStates)
          .filter(
            (row) =>
              row.repositoryPath === repositoryPath &&
              row.branch !== null &&
              row.branch !== "" &&
              row.baseCommit !== null &&
              row.baseCommit !== "",
          );
        if (pending.length > 0) {
          const read: {
            row: ImprovementRow;
            items: { path: string; before: string | null; after: string | null }[];
          }[] = [];
          for (const row of pending) {
            const base = row.baseCommit!;
            const head = row.headCommit;
            if (!head) throw new Error("head_commit がありません。");
            const changed = await deps.git.changedPaths(repositoryPath, base, head);
            if (changed.isErr()) throw new Error(changed.error.message);
            const items: { path: string; before: string | null; after: string | null }[] = [];
            for (const path of changed.value) {
              const before = await deps.git.readFileAt(repositoryPath, base, path);
              const after = await deps.git.readFileAt(repositoryPath, head, path);
              if ((before ?? "").includes("\0") || (after ?? "").includes("\0"))
                throw new Error(`${path} はバイナリのファイルです。`);
              items.push({ path, before, after });
            }
            read.push({ row, items });
          }
          const at = deps.now();
          deps.repo.transaction(() => {
            for (const entry of read) {
              const existing = deps.repo.items(entry.row.id);
              const byPath = new Map(existing.map((item) => [item.path, item]));
              for (const diff of entry.items) {
                const current = byPath.get(diff.path);
                if (current)
                  deps.repo.updateItem(current.id, {
                    before: diff.before,
                    after: diff.after,
                    updatedAt: at,
                  });
                else
                  deps.repo.insertItems([
                    {
                      id: deps.id(),
                      improvementId: entry.row.id,
                      path: diff.path,
                      before: diff.before,
                      after: diff.after,
                      replyingSince: null,
                      conflictResolved: false,
                      error: null,
                      session: null,
                      createdAt: at,
                      updatedAt: at,
                    },
                  ]);
              }
            }
            for (const row of deps.repo.list(allStates)) {
              if (row.repositoryPath !== repositoryPath) continue;
              if (row.baseCommit !== null || row.headCommit !== null)
                deps.repo.update(row.id, { baseCommit: null, headCommit: null });
            }
          });
          for (const entry of read) deps.changed(entry.row.id);
        }
        for (const row of deps.repo.list(allStates)) {
          if (row.repositoryPath !== repositoryPath) continue;
          if (!row.branch) continue;
          const removed = await deps.git.removeBranch(repositoryPath, row.branch);
          if (removed.isOk()) deps.repo.update(row.id, { branch: null });
          else
            deps.log(
              `改善案 ${row.id} の旧いブランチ ${row.branch} を消せませんでした。`,
              removed.error.message,
            );
        }
      });
    } catch (error) {
      deps.log(
        `改善案 ${repositoryPath} の差分への移行に失敗しました。`,
        error instanceof Error ? error.message : error,
      );
    } finally {
      inProgress.delete(repositoryPath);
    }
  }

  async function migrateAll(): Promise<void> {
    const repositories = new Set<string>();
    for (const row of deps.repo.list(allStates)) {
      if (!row.repositoryPath) continue;
      if (row.branch || row.baseCommit || row.headCommit) repositories.add(row.repositoryPath);
    }
    for (const repositoryPath of [...repositories].sort()) await migrateRepository(repositoryPath);
  }

  return { migrateRepository, migrateAll, isMigrating };
}

export type ImprovementMigrationService = ReturnType<typeof createImprovementMigration>;
