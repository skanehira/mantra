import { homedir } from "node:os";
import { openDatabase } from "../shared/db/open";
import { applyMigrations, migrations } from "../shared/db/migrate";
import { resolveDirectories } from "../shared/env";
import { createLogger, parseLogLevel } from "../shared/log";
import { backfillDoneWork } from "../shared/progress/done-work";

const log = createLogger({
  now: () => Date.now(),
  write: (line) => console.log(line),
  level: parseLogLevel(process.env.MANTRA_LOG_LEVEL),
});

try {
  const directories = resolveDirectories(process.env, homedir());
  const opened = openDatabase(directories);
  try {
    const migrated = applyMigrations(opened.sqlite, migrations);
    if (migrated.isErr()) throw new Error(migrated.error.message);
    const { saved } = backfillDoneWork(opened.sqlite);
    log({
      level: "info",
      component: "backfill-done-work",
      message: `完了のカードの作業にかかった時間を ${saved} 件保存しました。`,
    });
  } finally {
    opened.close();
  }
} catch (error) {
  log({
    level: "error",
    component: "backfill-done-work",
    message: "完了のカードの作業にかかった時間を保存できませんでした。",
    error,
  });
  process.exitCode = 1;
}
