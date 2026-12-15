import { createLessonReader } from "./modules/flow/adapter/lesson-read-repository";
import { createImprovementDependencies } from "./modules/flow/adapter/improvement-routes";
import { createGithubImportDependencies } from "./modules/issue/adapter/github-import-routes";
import { createUsageDependencies } from "./modules/conversation/adapter/usage-routes";
import { createStatsDependencies } from "./modules/conversation/adapter/stats-repository";
import { createGhRunner } from "../shared/gh/gh-runner";
import { createSettingsDependencies } from "./modules/settings/adapter/dependencies";
import { createDesignDependencies } from "./modules/flow/adapter/design-dependencies";
import { createFlowMetricsDependencies } from "./modules/flow/adapter/flow-metrics-repository";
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
  getPrDependencies,
  getDatabase,
  getProgressDependencies,
  getConversationDependencies,
  getLifecycleDependencies,
  getRunnerLink,
  getWsHub,
  initializeRuntime,
  getPtySessions,
  getImeDependencies,
} from "./runtime";
import { ulid } from "ulid";
import { createStockDependencies } from "./modules/stock/adapter/dependencies";

import { createIssueDependencies } from "./modules/issue/adapter/dependencies";
import { createProjectDependencies } from "./modules/workspace/adapter/project-dependencies";
import { createWorktreeDependencies } from "./modules/workspace/adapter/worktree-dependencies";
import { createWorkspaceDependencies } from "./modules/workspace/adapter/dependencies";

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
  ensureVapidKey(env.directories.data);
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
        { runner: getRunnerLink, inboxChanged: () => getWsHub().inbox([], [], [], false) },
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
      pr: getPrDependencies(),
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

      design: createDesignDependencies(() => getDatabase().db, getRunnerLink, log),
      usage: createUsageDependencies(getDatabase),
      stats: createStatsDependencies(getDatabase),
      lessons: createLessonReader(getDatabase),
      improvements: createImprovementDependencies(getDatabase, getRunnerLink),
      flowMetrics: createFlowMetricsDependencies(() => getDatabase().db),
      githubImport: createGithubImportDependencies(
        () => getDatabase().db,
        createGhRunner(process.env.SUKUNA_GH ?? null),
        {
          log: log,
          changed: (issueId, projectId) =>
            getWsHub().notice({ kind: "issue", issue_id: issueId, project_id: projectId, seq: 0 }),
        },
      ),
      issues: createIssueDependencies(
        () => getDatabase().db,
        getRunnerLink,
        log,
        undefined,
        (issueId, projectId) =>
          getWsHub().notice({ kind: "issue", issue_id: issueId, project_id: projectId, seq: 0 }),
      ),
      projects: createProjectDependencies(getDatabase, {
        runner: getRunnerLink,
        changed: (id, membershipChanged) =>
          getWsHub().notice({ kind: "project", project_id: id }, membershipChanged),
        workspacesChanged: (ids) => getWsHub().inbox([], [], ids),
        terminals: getPtySessions,
        notifications: {
          dismissProject: (id, at) => getWsHub().projectRemoved(id, at),
          restoreProject: (id) => getWsHub().projectRestored(id),
        },
      }),
      worktrees: createWorktreeDependencies(getDatabase, {
        terminals: getPtySessions(),
        inboxChanged: (projectIds) => getWsHub().inbox([], [], projectIds, false),
      }),
      recap: createRecapDependencies(
        () => getDatabase().db,
        (id) =>
          getWsHub().notice({ kind: "conversation_parts", conversation_id: id, parts: ["recap"] }),
        (parentId) =>
          getWsHub().notice({
            kind: "conversation_parts",
            conversation_id: parentId,
            parts: ["threads"],
          }),
      ),
      ime: getImeDependencies(env.anthyDictionary),
    }).fetch,
    port: env.port,
    hostname: "0.0.0.0",
  },
  (info) =>
    log({
      level: "info",
      component: "server",
      message: `listening on http://${info.address}:${info.port}`,
    }),
);
server.on("error", (error) => {
  log({ level: "error", component: "server", message: "サーバーを起動できませんでした。", error });
  process.exit(1);
});
restrictNetworkAccess(server);
attachUpgradeHandler(server, { hostnames });

function shutdownTerminals() {
  void getPtySessions()
    .close()
    .finally(() => process.exit(0));
}
process.once("SIGINT", shutdownTerminals);
process.once("SIGTERM", shutdownTerminals);
