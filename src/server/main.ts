import { createLessonReader } from "../shared/lessons/lesson-read-repository";
import { createImprovementDependencies } from "./modules/flow/adapter/improvement-routes";
import { createUsageDependencies } from "./modules/conversation/adapter/usage-routes";
import { createStatsDependencies } from "./modules/conversation/adapter/stats-repository";
import { createScheduleReadRepository } from "./modules/schedule/adapter/repository";
import { createSettingsDependencies } from "./modules/settings/adapter/dependencies";
import { createInboxRepository, formatResetTime } from "./modules/inbox/adapter/inbox-repository";
import { createRecapDependencies } from "./modules/recap/adapter/dependencies";
import { serve } from "@hono/node-server";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { readRestoreGeneration } from "../shared/db/restore-state";
import { createRestoreSupervisor } from "./modules/settings/adapter/restore-supervisor";
import { ensureVapidKey } from "./modules/settings/adapter/vapid-key";
import { fileURLToPath } from "node:url";
import { readEnvironment } from "../shared/env";
import { createLogger } from "../shared/log";
import { createApp } from "./app";
import { restrictNetworkAccess, serverHostnames } from "./network-access";
import { buildId } from "./build-id";
import {
  attachUpgradeHandler,
  getDatabase,
  getProgressDependencies,
  getConversationDependencies,
  getLifecycleDependencies,
  getWorktreePreparationRunner,
  shutdownWorktreePreparation,
  getRunnerLink,
  getWsHub,
  initializeRuntime,
  getPtySessions,
  getShellCompletionWorker,
  closeShellCompletion,
  getImeDependencies,
} from "./runtime";
import { ulid } from "ulid";
import { createStockDependencies } from "./modules/stock/adapter/dependencies";

import { createProjectDependencies } from "./modules/workspace/adapter/project-dependencies";
import { createWorktreeDependencies } from "./modules/workspace/adapter/worktree-dependencies";
import { createConversationWorkspacePort } from "./modules/workspace/adapter/conversation-workspace-port";
import { createWorkspaceDependencies } from "./modules/workspace/adapter/dependencies";
import { createShellCandidatesDependencies } from "./modules/workspace/adapter/shell-candidates";

const environment = readEnvironment("server", process.env, homedir(), (path) => {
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
  log({ level: "error", component: "server", message: environment.error.message });
  process.exit(1);
}
const env = environment.value;
const clientDir = fileURLToPath(new URL("../client", import.meta.url));
const restoreReceiptWarning = (error: unknown) =>
  log({
    level: "warn",
    component: "server.restore",
    message: "補助の復元結果ファイルを処理できませんでした。",
    error,
  });
const initialized = await initializeRuntime(
  { directories: env.directories, restoreReceiptWarning },
  { socket: env.socket, log },
);
if (initialized.isErr()) {
  log({ level: "error", component: "db.migrate", message: initialized.error.message });
  process.exit(1);
}
try {
  ensureVapidKey(getDatabase().sqlite);
} catch (error) {
  log({ level: "error", component: "server", message: "通知の鍵を用意できませんでした。", error });
  process.exit(1);
}
const hostnames = await serverHostnames();
const refreshHostnames = setInterval(() => {
  void serverHostnames().then((latest) => {
    hostnames.clear();
    for (const name of latest) hostnames.add(name);
  });
}, 30_000);
refreshHostnames.unref();
const workspace = createWorkspaceDependencies(() => getDatabase().db);
const worktrees = createWorktreeDependencies(getDatabase, {
  terminals: getPtySessions(),
  inboxChanged: (projectIds) => getWsHub().inbox([], projectIds, false),
});
const server = serve(
  {
    fetch: createApp({
      clientDir,
      hostnames,
      build: buildId,
      restoreGeneration: readRestoreGeneration(getDatabase().sqlite),
      settings: createSettingsDependencies(
        () => getDatabase().db,
        env.directories,
        () => getWsHub().settingsChanged(),
        {
          supervisor: createRestoreSupervisor(process),
          now: Date.now,
          receiptWarning: restoreReceiptWarning,
        },
        {
          runner: getRunnerLink,
          inboxChanged: (projectIds) => getWsHub().inbox([], projectIds ?? [], false),
        },
        (entry) => log(entry),
      ),
      workspace,
      inbox: {
        repository: createInboxRepository(() => getDatabase().db),
        resetTime: formatResetTime,
        notifications: {
          list: (limit, workspaceId) => getWsHub().listNotifications(limit, workspaceId),
          dismiss: (ids) => getWsHub().dismissNotifications(ids),
        },
      },
      progress: getProgressDependencies(),
      conversations: getConversationDependencies(),
      lifecycle: getLifecycleDependencies(),
      stock: createStockDependencies({
        database: getDatabase,
        workspace,
        runner: getRunnerLink,
        changed: (id, parts) =>
          getWsHub().notice({ kind: "conversation_parts", conversation_id: id, parts }),
        id: ulid,
        now: () => Date.now(),
      }),

      usage: createUsageDependencies(getDatabase),
      stats: createStatsDependencies(getDatabase, getRunnerLink),
      schedule: {
        repository: createScheduleReadRepository(getDatabase().sqlite),
        runner: getRunnerLink,
      },
      testClock: env.fakeClock,
      lessons: createLessonReader(getDatabase),
      improvements: createImprovementDependencies(getDatabase, getRunnerLink),
      projects: createProjectDependencies(getDatabase, {
        runner: getRunnerLink,
        changed: (id, membershipChanged) =>
          getWsHub().notice({ kind: "project", project_id: id }, membershipChanged),
        projectOrderChanged: (ids) => getWsHub().inbox([], ids, false),
        workspacesChanged: (ids) => getWsHub().inbox([], ids),
        terminals: getPtySessions,
        notifications: {
          dismissProject: (id, at) => getWsHub().projectRemoved(id, at),
          restoreProject: (id) => getWsHub().projectRestored(id),
        },
        worktreePreparations: {
          abortProject: (projectId) => getWorktreePreparationRunner().abortProject(projectId),
        },
      }),
      worktrees,
      conversationWorkspace: createConversationWorkspacePort(worktrees),
      worktreePreparation: getWorktreePreparationRunner(),
      recap: createRecapDependencies(
        () => getDatabase().db,
        (id) => getWsHub().conversationRead(id),
        (parentId) =>
          getWsHub().notice({
            kind: "conversation_parts",
            conversation_id: parentId,
            parts: ["threads"],
          }),
      ),
      ime: getImeDependencies(env.anthyDictionary),
      shell: createShellCandidatesDependencies(getDatabase, {
        completion: getShellCompletionWorker(),
      }),
    }).fetch,
    port: env.port,
    hostname: "0.0.0.0",
  },
  (info) => {
    log({
      level: "info",
      component: "server",
      message: `listening on http://${info.address}:${info.port}`,
    });
    if (env.production && process.connected && typeof process.send === "function")
      process.send({ type: "ready" }, () => {});
  },
);
server.on("error", (error) => {
  log({ level: "error", component: "server", message: "サーバーを起動できませんでした。", error });
  process.exit(1);
});
restrictNetworkAccess(server);
attachUpgradeHandler(server, { hostnames });

function shutdownTerminals() {
  void Promise.allSettled([
    shutdownWorktreePreparation(),
    getPtySessions().close(),
    closeShellCompletion(),
  ]).finally(() => process.exit(0));
}
process.once("SIGINT", shutdownTerminals);
process.once("SIGTERM", shutdownTerminals);
