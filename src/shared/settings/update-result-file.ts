import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { updateResultFileName, updateResultSchema, type UpdateResult } from "./update-result";

export type UpdateResultStore = {
  read(): UpdateResult | undefined;
  write(result: UpdateResult): void;
  clear(): void;
};

export function createUpdateResultFile(
  stateDirectory: string,
  warning: (error: unknown) => void = () => {},
): UpdateResultStore {
  const path = join(stateDirectory, updateResultFileName);
  return {
    read() {
      try {
        const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
        return updateResultSchema.safeParse(raw).data;
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
        warning(error);
        return undefined;
      }
    },
    write(result) {
      const temporary = `${path}.${randomUUID()}.tmp`;
      writeFileSync(temporary, JSON.stringify(result), { mode: 0o600, flag: "wx" });
      try {
        renameSync(temporary, path);
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    clear() {
      rmSync(path, { force: true });
    },
  };
}
