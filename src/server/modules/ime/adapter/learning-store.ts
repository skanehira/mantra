import type Database from "better-sqlite3";
import { learningFileNames, type LearningFileName } from "../../../../shared/ime/learning";

export { learningFileNames };
export type LearningFile = { name: LearningFileName; content: Buffer };
export type LearningStore = {
  read(): Promise<LearningFile[]>;
  write(files: readonly LearningFile[]): Promise<void>;
};

export function createLearningStore(sqlite: Database.Database): LearningStore {
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(run: () => T): Promise<T> => {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  };
  return {
    read: () =>
      exclusive((): LearningFile[] => {
        const rows = sqlite.prepare("SELECT name, content FROM ime_learning").all() as {
          name: string;
          content: Buffer;
        }[];
        const byName = new Map(rows.map((row) => [row.name, row.content]));
        return learningFileNames.flatMap((name) => {
          const content = byName.get(name);
          return content === undefined ? [] : [{ name, content }];
        });
      }),
    write: (files) =>
      exclusive((): void => {
        sqlite.transaction(() => {
          sqlite.prepare("DELETE FROM ime_learning").run();
          const insert = sqlite.prepare("INSERT INTO ime_learning (name, content) VALUES (?, ?)");
          for (const file of files) insert.run(file.name, file.content);
        })();
      }),
  };
}
