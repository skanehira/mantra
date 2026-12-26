import { fileURLToPath } from "node:url";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { createBackupFiles } from "./modules/settings/adapter/backup-files";
import { startBackup } from "./modules/settings/usecase/backup";
import { systemClock } from "./modules/conversation/adapter/system-clock";
import { startDatabase } from "../shared/db/startup";
import { readEnvironment } from "../shared/env";
import { createLogger } from "../shared/log";
import { startRunnerApp } from "./app";
import {
  copyTimelineEntries,
  backfillConversationWork,
} from "./modules/conversation/adapter/sqlite-conversation-store";
import { compactConversationEvents } from "./modules/conversation/adapter/compact-conversation-events";
import { runConversationCleanup } from "./modules/conversation/adapter/cleanup-conversations";
import { startConversationCleanup } from "./modules/conversation/usecase/cleanup-schedule";

const startedAt = systemClock.now();
const environment = readEnvironment("runner", process.env, homedir(), (path) => {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
});
const log = createLogger({
  now: () => Date.now(),
  write: (line) => console.log(line),
  level: environment.isOk() ? environment.value.logLevel : "info",
});
if (environment.isErr()) {
  log({ level: "error", component: "runner", message: environment.error.message });
  process.exit(1);
}
const database = await startDatabase({
  directories: environment.value.directories,
  restoreReceiptWarning: (error) =>
    log({
      level: "warn",
      component: "runner.restore",
      message: "補助の復元結果ファイルを処理できませんでした。",
      error,
    }),
});
if (database.isErr()) {
  log({ level: "error", component: "db.migrate", message: database.error.message });
  process.exit(1);
}

const openedDatabase = database.value;
try {
  copyTimelineEntries(openedDatabase.sqlite);
} catch (error) {
  log({ level: "error", component: "runner", message: "計画の操作を写せませんでした。", error });
  openedDatabase.close();
  process.exit(1);
}
try {
  backfillConversationWork(openedDatabase.sqlite);
} catch (error) {
  log({ level: "error", component: "runner", message: "作業時間を作れませんでした。", error });
  openedDatabase.close();
  process.exit(1);
}
try {
  const compaction = compactConversationEvents(openedDatabase.sqlite);
  if (compaction.toolResults > 0 || compaction.toolUses > 0)
    log({
      level: "info",
      component: "runner",
      message: `会話の記録を縮めました (ツールの結果 ${compaction.toolResults} 件、ツールの実行 ${compaction.toolUses} 件)。`,
    });
} catch (error) {
  log({
    level: "error",
    component: "runner",
    message: "会話の記録を縮められませんでした。",
    error,
  });
  openedDatabase.close();
  process.exit(1);
}
export const runnerApp = await startRunnerApp({
  database: database.value,
  timelineRelay: fileURLToPath(new URL("./timeline-mcp-relay.mjs", import.meta.url)),
  appBin: fileURLToPath(new URL("../../node_modules/.bin", import.meta.url)),
  appRepository:
    environment.value.appRepository ?? fileURLToPath(new URL("../..", import.meta.url)),
  environment: environment.value,
  log,
}).catch((error: unknown) => {
  log({ level: "error", component: "runner", message: "ランナーを起動できませんでした。", error });
  openedDatabase.close();
  process.exit(1);
});
runnerApp.lessons.start();
runnerApp.taskCategories.start();
runnerApp.statsAggregate.start();
void runnerApp.improvements.recover();
const backup = startBackup(
  createBackupFiles(environment.value.directories.data, openedDatabase.sqlite),
  systemClock,
  {
    startedAt,
    failure: (error) =>
      log({
        level: "warn",
        component: "runner.backup",
        message: "バックアップを保存できませんでした。",
        error,
      }),
  },
);
const cleanup = startConversationCleanup(
  () => runConversationCleanup(openedDatabase.sqlite),
  systemClock,
  {
    failure: (error) =>
      log({
        level: "warn",
        component: "runner.cleanup",
        message: "古い会話を削除できませんでした。",
        error,
      }),
    onResult: (result) => {
      if (result.conversations > 0)
        log({
          level: "info",
          component: "runner.cleanup",
          message: `使い終わった会話を削除しました (${result.conversations} 件、画像 ${result.images} 件)。`,
        });
    },
  },
);
const keepAlive = setInterval(() => {}, 60_000);
let stopping = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  clearInterval(keepAlive);
  const deadline = setTimeout(() => process.exit(1), 19_000);
  try {
    await Promise.all([runnerApp.shutdown(), backup.stop(), cleanup.stop()]);
    openedDatabase.close();
    log({ level: "info", component: "runner", message: `received ${signal}` });
    clearTimeout(deadline);
    process.exit(0);
  } catch (error) {
    log({ level: "error", component: "runner", message: "ランナーの終了に失敗しました。", error });
    process.exit(1);
  }
}
process.once("SIGTERM", (signal) => void shutdown(signal));
process.once("SIGINT", (signal) => void shutdown(signal));
log({
  level: "info",
  component: "runner",
  message: "started",
});
