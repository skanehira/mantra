import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Result } from "neverthrow";
import { resolveDirectories, resolveRepositoryRoot } from "../shared/env";
import { createLogger } from "../shared/log";
import { commitIdSchema } from "../shared/settings/update-result";
import { createUpdateFiles } from "./modules/settings/adapter/update-files";
import { runUpdate } from "./modules/settings/usecase/run-update";

const log = createLogger({
  now: () => Date.now(),
  write: (line) => console.log(line),
  level: "info",
});

export function resolveUpdateRepository(
  entryPath: string,
  argv: readonly string[],
): Result<string, { message: string }> {
  return resolveRepositoryRoot(entryPath, argv[2]);
}

function main(): void {
  try {
    const from = commitIdSchema.safeParse(process.env.MANTRA_UPDATE_FROM);
    const target = commitIdSchema.safeParse(process.env.MANTRA_UPDATE_TARGET);
    if (!from.success || !target.success) {
      log({
        level: "error",
        component: "update",
        message:
          "MANTRA_UPDATE_FROM と MANTRA_UPDATE_TARGET を 40 桁か 64 桁の 16 進数で指定してください。",
      });
      process.exitCode = 1;
      return;
    }
    const repository = resolveUpdateRepository(fileURLToPath(import.meta.url), process.argv);
    if (repository.isErr()) {
      log({ level: "error", component: "update", message: repository.error.message });
      process.exitCode = 1;
      return;
    }
    const directories = resolveDirectories(process.env, homedir());
    mkdirSync(directories.state, { recursive: true, mode: 0o700 });
    const result = runUpdate({
      files: createUpdateFiles(repository.value, directories),
      from: from.data,
      target: target.data,
      now: Date.now,
    });
    if (!result.ok) {
      log({ level: "error", component: "update", message: result.reason });
      process.exitCode = 1;
    } else {
      log({ level: "info", component: "update", message: "新しい版に入れ替えました。" });
    }
  } catch (error) {
    log({ level: "error", component: "update", message: "更新の切り替えに失敗しました。", error });
    process.exitCode = 1;
  }
}

function isDirectlyInvoked(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isDirectlyInvoked()) main();
