import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { resolveDirectories } from "../shared/env";
import { createLogger } from "../shared/log";
import { commitIdSchema } from "../shared/settings/update-result";
import { createUpdateFiles } from "./modules/settings/adapter/update-files";
import { runUpdate } from "./modules/settings/usecase/run-update";

const log = createLogger({
  now: () => Date.now(),
  write: (line) => console.log(line),
  level: "info",
});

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
  } else {
    const directories = resolveDirectories(process.env, homedir());
    mkdirSync(directories.state, { recursive: true, mode: 0o700 });
    const repository = fileURLToPath(new URL("../..", import.meta.url));
    const result = runUpdate({
      files: createUpdateFiles(repository, directories),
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
  }
} catch (error) {
  log({ level: "error", component: "update", message: "更新の切り替えに失敗しました。", error });
  process.exitCode = 1;
}
