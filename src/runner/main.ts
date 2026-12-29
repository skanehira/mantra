import { fileURLToPath } from "node:url";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { createBackupFiles } from "./modules/settings/adapter/backup-files";
import { startBackup } from "./modules/settings/usecase/backup";
import { systemClock } from "./modules/conversation/adapter/system-clock";
import { createFakeClock } from "./fake-clock";
import { startDatabase } from "../shared/db/startup";
import { readEnvironment, resolveRunnerRoots } from "../shared/env";
import { createLogger } from "../shared/log";
import { startRunnerApp } from "./app";
import { buildCommit } from "./build-commit";
import { createSelfUpdateGit } from "./modules/settings/adapter/self-update-git";
import { createSelfUpdateWorktree } from "./modules/settings/adapter/self-update-worktree";
import { createSelfUpdateSupervisor } from "./modules/settings/adapter/self-update-supervisor";
import { createUpdateResultStore } from "./modules/settings/adapter/self-update-result";
import {
  copyTimelineEntries,
  backfillConversationWork,
} from "./modules/conversation/adapter/sqlite-conversation-store";
import { compactConversationEvents } from "./modules/conversation/adapter/compact-conversation-events";
import { cleanupConsumedConversations } from "./modules/conversation/adapter/cleanup-conversations";
import { startCleanupSchedule } from "./modules/conversation/usecase/cleanup-schedule";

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
delete process.env.MANTRA_BUILD_OUT_DIR;
const roots = resolveRunnerRoots(
  fileURLToPath(import.meta.url),
  process.argv,
  environment.value.appRepository,
);
if (roots.isErr()) {
  log({ level: "error", component: "runner", message: roots.error.message });
  process.exit(1);
}
export const runnerRoots = roots.value;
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
  compactConversationEvents(openedDatabase.sqlite);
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
const { appBin, repository } = runnerRoots;
const backup = startBackup(
  createBackupFiles(environment.value.directories, openedDatabase.sqlite),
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
    cleanupFailure: (error) =>
      log({
        level: "warn",
        component: "runner.backup",
        message: "古いバックアップを片付けられませんでした。",
        error,
      }),
  },
);
const selfUpdate =
  environment.value.production && process.connected
    ? {
        repository,
        runningCommit: buildCommit,
        git: createSelfUpdateGit(),
        worktree: createSelfUpdateWorktree({ appBin }),
        supervisor: createSelfUpdateSupervisor(process),
        result: createUpdateResultStore(environment.value.directories.state, (error) =>
          log({
            level: "warn",
            component: "runner.self_update",
            message: "失敗の記録を読み書きできませんでした。",
            error,
          }),
        ),
      }
    : undefined;
const fakeClock = environment.value.fakeClock ? createFakeClock() : undefined;
const clock = fakeClock ?? systemClock;
export const runnerApp = await startRunnerApp({
  clock,
  ...(fakeClock
    ? {
        ipc: {
          clockAdvance: (ms: number) => fakeClock.advance(ms),
          deadlineNow: () => Date.now(),
        },
      }
    : {}),
  database: database.value,
  timelineRelay: fileURLToPath(new URL("./timeline-mcp-relay.mjs", import.meta.url)),
  appBin,
  appRepository: repository,
  environment: environment.value,
  log,
  backup,
  ...(selfUpdate ? { selfUpdate } : {}),
}).catch((error: unknown) => {
  log({ level: "error", component: "runner", message: "ランナーを起動できませんでした。", error });
  openedDatabase.close();
  process.exit(1);
});
runnerApp.lessons.start();
runnerApp.taskCategories.start();
runnerApp.statsAggregate.start();
void runnerApp.improvements.recover();
runnerApp.improvements.rebase.start();
runnerApp.selfUpdate?.start();
const cleanup = startCleanupSchedule(
  () => {
    cleanupConsumedConversations({
      sqlite: openedDatabase.sqlite,
      notice: (notice) => runnerApp.changes.publish(notice),
      detach: (conversationIds) => runnerApp.schedule.detachConversations(conversationIds),
      log: (message, error) => log({ level: "warn", component: "runner.cleanup", message, error }),
    });
  },
  systemClock,
  {
    failure: (error) =>
      log({
        level: "warn",
        component: "runner.cleanup",
        message: "会話を削除できませんでした。",
        error,
      }),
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
if (environment.value.production && process.connected && typeof process.send === "function")
  process.send({ type: "ready" }, () => {});
