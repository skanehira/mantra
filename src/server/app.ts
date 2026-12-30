import { createLessonRoutes } from "./modules/flow/adapter/lesson-routes";
import {
  createImprovementRoutes,
  type ImprovementServerDependencies,
} from "./modules/flow/adapter/improvement-routes";
import { createUsageRoutes } from "./modules/conversation/adapter/usage-routes";
import { createStatsRoutes } from "./modules/conversation/adapter/stats-routes";
import {
  createScheduleRoutes,
  type ScheduleServerDependencies,
} from "./modules/schedule/adapter/http";
import type { StatsDependencies } from "./modules/conversation/usecase/get-stats";
import type { UsageDependencies } from "./modules/conversation/usecase/get-usage";
import { workspaceIdSchema, workspaceNotFound } from "../shared/api/workspaces";
import { createProjectRoutes } from "./modules/workspace/adapter/project-routes";
import type { ProjectDependencies } from "./modules/workspace/domain/project-settings";
import { createLifecycleRoutes } from "./modules/conversation/adapter/lifecycle-http";
import type { LifecycleDependencies } from "./modules/conversation/domain/lifecycle";
import { createInboxRoutes } from "./modules/inbox/adapter/routes";
import type { InboxDependencies } from "./modules/inbox/domain/ports";
import {
  createConversationWorktrees,
  type ConversationPreparationRunner,
} from "./modules/conversation/adapter/worktrees";
import { createConversationRoutes } from "./modules/conversation/adapter/http";
import type { ConversationDependencies } from "./modules/conversation/domain/ports";
import { createConversationProgressHandler } from "./modules/conversation/adapter/progress-routes";
import type { ProgressDependencies } from "./modules/conversation/domain/progress-port";
import { treeProgress } from "./modules/conversation/usecase/conversation-progress";
import type { MessageDependencies } from "./modules/conversation/domain/message-port";
import { createMessageHandler } from "./modules/conversation/adapter/message-routes";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { z } from "zod";
import { compress } from "hono/compress";
import { allowsRequestAuthority } from "./network-access";
import { isReadOnlyHttpMethod, type HealthResponse } from "../shared/api";
import {
  initialRestoreGeneration,
  restoreGenerationCheckHeader,
  restoreGenerationHeader,
  restoreRequestHeader,
  type RestoreGeneration,
} from "../shared/settings/restore-schema";
import { createMeHandler } from "./modules/settings/adapter/server-state";
import {
  createLocalImageRoutes,
  createProjectFileRoutes,
  createWorkspaceRoutes,
} from "./modules/workspace/adapter/http";
import type { WorkspaceDependencies } from "./modules/workspace/domain/ports";

import { createStockRoutes } from "./modules/stock/adapter/http";
import type { StockDependencies } from "./modules/stock/domain/ports";

import { createWorktreeRoutes } from "./modules/workspace/adapter/worktree-routes";
import type { WorktreeDependencies } from "./modules/workspace/domain/worktree-ports";
import { createConversationWorkspacePort } from "./modules/workspace/adapter/conversation-workspace-port";
import type { ConversationWorkspacePort } from "./modules/conversation/domain/workspace-port";
import { createShellRoutes } from "./modules/workspace/adapter/shell-routes";
import type { ShellCandidatesDependencies } from "./modules/workspace/usecase/shell-candidates";
import { createRecapRoutes } from "./modules/recap/adapter/http";
import type { RecapDependencies } from "./modules/recap/domain/ports";
import { createSettingsRoutes } from "./modules/settings/adapter/routes";
import { createImeRoutes, type ImeDependencies } from "./modules/ime/adapter/routes";
import type { SettingsDependencies } from "./modules/settings/domain/ports";

export type AppOptions = {
  projects?: ProjectDependencies;
  usage?: UsageDependencies;
  stats?: StatsDependencies;
  schedule?: ScheduleServerDependencies;
  testClock?: boolean;
  lessons?: Parameters<typeof createLessonRoutes>[0];
  improvements?: ImprovementServerDependencies;
  clientDir?: string;
  hostnames?: ReadonlySet<string>;
  build: string;
  restoreGeneration?: RestoreGeneration;
  settings?: SettingsDependencies;
  workspace?: WorkspaceDependencies;
  progress?: ProgressDependencies;
  messages?: MessageDependencies;
  conversations?: ConversationDependencies;
  lifecycle?: LifecycleDependencies;
  stock?: StockDependencies;

  inbox?: InboxDependencies;
  worktrees?: WorktreeDependencies;
  conversationWorkspace?: ConversationWorkspacePort;
  worktreePreparation?: ConversationPreparationRunner;
  recap?: RecapDependencies;
  ime?: ImeDependencies;
  shell?: ShellCandidatesDependencies;
};

export function createApp(options: AppOptions): Hono {
  const app = new Hono();

  const { hostnames } = options;
  if (hostnames)
    app.use("*", async (c, next) =>
      allowsRequestAuthority(c.req.header("host"), hostnames)
        ? next()
        : c.json({ error: { code: "forbidden", message: "このホスト名では開けません。" } }, 403),
    );
  const restoreGeneration = options.restoreGeneration;
  const currentGeneration = restoreGeneration?.id ?? initialRestoreGeneration;
  app.use("/api/*", async (c, next) => {
    if (isReadOnlyHttpMethod(c.req.method)) return next();
    const origin = c.req.header("origin");
    if (origin !== undefined && origin !== new URL(c.req.url).origin)
      return c.json(
        { error: { code: "unauthorized", message: "アプリを開いた画面から接続してください。" } },
        401,
      );
    const expected = c.req.header(restoreGenerationCheckHeader);
    if (expected === undefined || expected === currentGeneration) return next();
    c.header("Cache-Control", "no-store");
    c.header(restoreGenerationHeader, currentGeneration);
    if (restoreGeneration?.requestId) c.header(restoreRequestHeader, restoreGeneration.requestId);
    return c.json(
      {
        error: {
          code: "conflict",
          message: "データベースが復元されました。画面を開き直してください。",
        },
      },
      409,
    );
  });
  for (const path of ["projects", "inbox", "search", "usage", "notifications"]) {
    app.get("/api/" + path, async (c, next) => {
      const id = c.req.query("workspaceId");
      if (id !== undefined) {
        if (!workspaceIdSchema.safeParse(id).success)
          return c.json(
            { error: { code: "invalid_input", message: "ワークスペースを選び直してください。" } },
            400,
          );
        try {
          if (!options.projects?.workspaces.exists(id))
            return c.json({ error: workspaceNotFound }, 404);
        } catch {
          return c.json(
            {
              error: {
                code: "internal",
                message: "ワークスペースを確認できませんでした。もう一度試してください。",
              },
            },
            500,
          );
        }
      }
      await next();
    });
  }
  const compressJson = compress({ contentTypeFilter: /^application\/json\b/i });
  app.use("/api/conversations/:id/events", compressJson);
  app.use("/api/inbox", compressJson);
  app.use("/api/projects", compressJson);
  const conversationWorkspace =
    options.conversationWorkspace ??
    (options.worktrees ? createConversationWorkspacePort(options.worktrees) : undefined);
  if (options.conversations)
    app.route(
      "/api",
      createConversationRoutes(
        options.conversations,
        conversationWorkspace &&
          createConversationWorktrees(conversationWorkspace, options.worktreePreparation),
        options.lifecycle,
      ),
    );
  if (options.messages)
    app.post("/api/conversations/:id/messages", createMessageHandler(options.messages));

  if (options.progress)
    app.get("/api/conversations/:id/progress", createConversationProgressHandler(options.progress));

  app.get("/api/me", createMeHandler(options.build, restoreGeneration));

  app.get("/api/health", (c) => {
    const body: HealthResponse = { status: "ok" };
    return c.json(body);
  });

  if (options.settings) app.route("/api", createSettingsRoutes(options.settings));
  if (options.inbox) {
    const progress = options.progress;
    const sessions = options.worktrees?.terminals?.sessions;
    app.route(
      "/api",
      createInboxRoutes({
        ...options.inbox,
        ...(progress && {
          progress: (ids: readonly string[]) => treeProgress(ids, progress),
        }),
        ...(sessions && { terminals: () => sessions.running() }),
      }),
    );
  }
  if (options.projects) app.route("/api", createProjectRoutes(options.projects));

  if (options.lessons) app.route("/api", createLessonRoutes(options.lessons));
  if (options.improvements) app.route("/api", createImprovementRoutes(options.improvements));
  if (options.usage) app.route("/api", createUsageRoutes(options.usage));
  if (options.stats) app.route("/api", createStatsRoutes(options.stats));
  if (options.schedule) app.route("/api", createScheduleRoutes(options.schedule));
  if (options.testClock)
    app.post("/api/test/clock/advance", async (c) => {
      const body = await c.req.json().catch(() => null);
      const parsed = z.strictObject({ ms: z.number().int().min(0) }).safeParse(body);
      if (!parsed.success)
        return c.json(
          { error: { code: "invalid_input", message: "ms を指定してください。" } },
          400,
        );
      if (!options.schedule)
        return c.json(
          { error: { code: "runner_unavailable", message: "ランナーにつながりません。" } },
          503,
        );
      return options.schedule.runner().forward("POST", "/test/clock/advance", parsed.data);
    });
  if (options.recap) app.route("/api/conversations", createRecapRoutes(options.recap));

  if (options.workspace) {
    app.route("/api/conversations", createWorkspaceRoutes(options.workspace));
    app.route("/api", createLocalImageRoutes(options.workspace));
    app.route("/api/projects", createProjectFileRoutes(options.workspace));
  }

  if (options.lifecycle) app.route("/api", createLifecycleRoutes(options.lifecycle));
  if (options.stock) app.route("/api", createStockRoutes(options.stock));
  if (options.worktrees) app.route("/api", createWorktreeRoutes(options.worktrees));
  if (options.ime) app.route("/api", createImeRoutes(options.ime));
  if (options.shell) app.route("/api", createShellRoutes(options.shell));

  if (options.clientDir !== undefined) {
    const serveClient = serveStatic({ root: options.clientDir });
    const serveIndex = serveStatic({ root: options.clientDir, path: "index.html" });
    app.use("*", async (c, next) => {
      await next();
      if (!c.res.ok) return;
      if (c.res.headers.get("Content-Type")?.startsWith("text/html")) {
        c.header("Cache-Control", "no-cache");
      } else if (/^\/assets\/[^/]+-[\w-]{8}\.[\w.]+$/.test(c.req.path)) {
        c.header("Cache-Control", "public, max-age=31536000, immutable");
      }
    });
    app.use("/assets/*", compress());
    app.use("/assets/*", async (c, next) => {
      await next();
      // Hono の圧縮は本文がある応答で配信形式を選ぶ。HEAD ではファイルを開かず、空の本文で判定する。
      if (c.req.method === "HEAD" && c.res.status === 200 && c.res.body === null)
        c.res = new Response("", c.res);
    });
    app.use("*", serveClient);
    app.get("*", async (c, next) => {
      const path = c.req.path;
      if (path === "/api" || path.startsWith("/api/")) return next();
      return serveIndex(c, next);
    });
  }

  return app;
}
