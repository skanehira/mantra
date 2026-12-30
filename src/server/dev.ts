import { createLessonReader } from "../shared/lessons/lesson-read-repository";
import { createImprovementDependencies } from "./modules/flow/adapter/improvement-routes";
import { createUsageDependencies } from "./modules/conversation/adapter/usage-routes";
import { createStatsDependencies } from "./modules/conversation/adapter/stats-repository";
import { createScheduleReadRepository } from "./modules/schedule/adapter/repository";
import { readRestoreGeneration } from "../shared/db/restore-state";
import { createSettingsDependencies } from "./modules/settings/adapter/dependencies";
import { fakeClockEnabled, inboxClosedShown } from "../shared/env";
import { createInboxRepository, formatResetTime } from "./modules/inbox/adapter/inbox-repository";
import { createRecapDependencies } from "./modules/recap/adapter/dependencies";
import { createApp } from "./app";
import { buildId } from "./build-id";
import { createProjectDependencies } from "./modules/workspace/adapter/project-dependencies";
import { createWorktreeDependencies } from "./modules/workspace/adapter/worktree-dependencies";
import { createConversationWorkspacePort } from "./modules/workspace/adapter/conversation-workspace-port";
import { createWorkspaceDependencies } from "./modules/workspace/adapter/dependencies";
import { createShellCandidatesDependencies } from "./modules/workspace/adapter/shell-candidates";
import { ulid } from "ulid";
import { createStockDependencies } from "./modules/stock/adapter/dependencies";

type Runtime = typeof import("./runtime");
const apps = new WeakMap<Runtime, ReturnType<typeof createApp>>();

export default function getDevApp(runtime: Runtime) {
  let app = apps.get(runtime);
  if (!app) {
    app = createDevApp(runtime);
    apps.set(runtime, app);
  }
  return app;
}

function createDevApp({
  getDatabase,
  getRunnerLink,
  getWsHub,
  getProgressDependencies,
  getConversationDependencies,
  getPtySessions,
  getLifecycleDependencies,
  getWorktreePreparationRunner,
  getImeDependencies,
  getShellCompletionWorker,
  writeRuntimeLog,
}: Runtime) {
  const workspace = createWorkspaceDependencies(() => getDatabase().db);
  const worktrees = createWorktreeDependencies(getDatabase, {
    terminals: getPtySessions(),
    inboxChanged: (projectIds) => getWsHub().inbox([], projectIds, false),
  });

  return createApp({
    build: buildId,
    restoreGeneration: readRestoreGeneration(getDatabase().sqlite),
    settings: createSettingsDependencies(
      () => getDatabase().db,
      getDatabase().directories,
      () => getWsHub().settingsChanged(),
      undefined,
      {
        runner: getRunnerLink,
        inboxChanged: (projectIds) => getWsHub().inbox([], projectIds ?? [], false),
      },
      (entry) => writeRuntimeLog(entry),
    ),
    workspace,
    inbox: {
      repository: createInboxRepository(() => getDatabase().db),
      closedShown: inboxClosedShown(process.env),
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
    testClock: fakeClockEnabled(process.env),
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
    ime: getImeDependencies(process.env.MANTRA_ANTHY_DIC || null),
    shell: createShellCandidatesDependencies(getDatabase, {
      completion: getShellCompletionWorker(),
    }),
  });
}
