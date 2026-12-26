import { homedir } from "node:os";
import { resolveDirectories } from "../shared/env";
import { createLogger, parseLogLevel } from "../shared/log";
import { createRestoreFiles } from "./modules/settings/adapter/restore-files";
import { runRestore } from "./modules/settings/usecase/run-restore";

const log = createLogger({
  now: () => Date.now(),
  write: (line) => console.log(line),
  level: parseLogLevel(process.env.MANTRA_LOG_LEVEL),
});
const warnings = {
  receipt: "補助の復元結果ファイルを保存できませんでした。",
  database: "データベースに復元結果を保存できませんでした。",
};

try {
  const directories = resolveDirectories(process.env, homedir());
  const result = await runRestore({
    files: createRestoreFiles(directories, (error) =>
      log({ level: "warn", component: "restore", message: warnings.receipt, error }),
    ),
    now: Date.now,
    warning: (kind, error) =>
      log({ level: "warn", component: "restore", message: warnings[kind], error }),
  });
  if (result.status === "failed") {
    log({
      level: "error",
      component: "restore",
      message: result.message ?? "復元に失敗しました。",
    });
    process.exitCode = 1;
  } else {
    log({
      level: "info",
      component: "restore",
      message: result.status === "idle" ? "復元の依頼はありません。" : "復元しました。",
    });
  }
} catch (error) {
  log({ level: "error", component: "restore", message: "復元できませんでした。", error });
  process.exitCode = 1;
}
