import {
  createWorkspaceStore,
  type WorkspaceDisplay,
} from "../../../../front/lib/workspaces/store";
import { createWorkspaceApi } from "../../../../front/lib/workspaces/api";
import { createProjectSettingsApi } from "../../../../front/lib/project-settings-api";
import { createServer } from "node:http";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { err, ok } from "neverthrow";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { startRunnerApp } from "../../../../runner/app";
import type { AgentPort } from "../../../../shared/agent-port";
import { ScriptedAgent } from "../../../../runner/modules/conversation/adapter/scripted-agent";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { openDatabase } from "../../../../shared/db/open";
import { projectSettingsSchema } from "../../../../shared/api/project";
import { agentModelsPath } from "../../../../shared/ipc";
import { resolveProjectAgent } from "../../../../shared/agent";
import { defaultAgentRead } from "../../../../shared/settings/default-agent";
import type { ServerMessage } from "../../../../shared/ws";
import { notifications, projects, settings } from "../../../../shared/db/schema";
import { createLifecycleDependencies } from "../../conversation/adapter/lifecycle-dependencies";
import { createUsageDependencies } from "../../conversation/adapter/usage-routes";
import { createInboxRepository } from "../../inbox/adapter/inbox-repository";
import { ScriptedGh } from "../../../../shared/gh/scripted-gh";
import { createApp } from "../../../app";
import { RunnerLink, runnerUnavailable } from "../../../runner-link";
import { WsHub } from "../../../ws-hub";
import { incomingWith } from "../../identity/test-support";
import { createSettingsDependencies } from "../../settings/adapter/dependencies";
import { createProjectDependencies } from "./project-dependencies";
import { createWorktreeDependencies } from "./worktree-dependencies";
import { createConversationWorkspacePort } from "./conversation-workspace-port";
import { FakeGit } from "../../../../test/fake-git";
import { WorkspaceClock } from "./worktree-conversation-test-support";
import { directoriesIn, testEnvironment } from "../../../../test/directories";

const initialId = "01J0000000000000000000000W";
const secondId = "00000000000000000000000001";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const defaultSettings = {
  defaultBranch: "main",
  agent: null,
  apiProvider: null,
  model: null,
  modelApiProvider: null,
  resolvedAgent: "claude",
  resolvedApiProvider: "default",
  resolvedModel: null,
  permissionMode: "bypassPermissions",
  settingsRevision: 0,
  stopTargetCount: 0,
};

async function fixture(
  options: {
    ghExit?: number;
    ghStderr?: string;
    beforeHasBranch?: () => Promise<void>;
    beforeOrigin?: () => Promise<void>;
    agentSupportResponse?: () => Promise<Response | undefined>;
    legacyRunner?: boolean;
    codexModelLookupFails?: boolean;
    modelLookupFails?: (agent: string, apiProvider?: string) => boolean;
    modelsResponse?: (agent: string, apiProvider?: string) => Response | undefined;
    ollamaModels?: {
      id: string;
      displayName: string;
      isDefault: boolean;
      apiProvider: "ollama-cloud";
    }[];
    running?: () => { id: string; projectId: string | null; name: string; worktreeId: null }[];
    ollamaAvailable?: boolean;
  } = {},
) {
  const home = realpathSync(createTempHome());
  cleanups.push(() => removeTempHome(home));
  const repository = join(home, "shop-api");
  const fake = new FakeGit();
  fake.init(repository, { files: { "README.md": "fixture\n" } });
  const database = openMigratedDatabase(home);
  cleanups.push(() => database.close());
  database.sqlite.prepare("INSERT INTO workspaces VALUES (?, '仕事', 0)").run(initialId);
  const clock = new WorkspaceClock();
  const environment = testEnvironment(home);
  const agent = new ScriptedAgent({
    ...(options.ollamaAvailable === false ? { ollama_available: false } : {}),
    models: [
      { id: "codex-test", displayName: "Codex Test", isDefault: true },
      ...(options.ollamaModels ?? []),
    ],
    rules: [
      {
        match: "^limit$",
        steps: [{ rate_limit: { status: "rejected", resetsAt: 5 } }, { end: "success" }],
      },
      { match: "^background$", steps: [{ background: "t1" }, { end: "success" }] },
      { match: "^done$", steps: [{ end: "success" }] },
      {
        match: "^background-turn$",
        steps: [{ background: "t1" }, { end: "success" }],
        after_background: [{ text: "結果を見ます" }, { hold: true }],
      },
    ],
    fallback: [{ text: "作業中" }, { hold: true }],
  });
  const modelAgent: AgentPort = agent;
  if (options.codexModelLookupFails || options.modelLookupFails) {
    const models = modelAgent.models.bind(modelAgent);
    modelAgent.models = async (agentName, apiProvider) =>
      options.modelLookupFails?.(agentName, apiProvider) ||
      (options.codexModelLookupFails && agentName === "codex")
        ? err({ message: "モデルの一覧に接続できません" })
        : models(agentName, apiProvider);
  }
  const runner = await startRunnerApp({
    database,
    environment,
    log: () => {},
    clock,
    agent: modelAgent,
  });
  cleanups.push(() => runner.shutdown());
  let socket = environment.socket;
  if (options.legacyRunner) {
    socket = environment.socket.replace(/\.sock$/, "-old.sock");
    const legacy = createServer((_req, res) => res.writeHead(404).end("404 Not Found"));
    await new Promise<void>((resolve) => legacy.listen(socket, resolve));
    cleanups.push(() => new Promise<void>((resolve) => legacy.close(() => resolve())));
  }
  const link = new RunnerLink({
    socket,
    now: clock.now,
    log: () => {},
    notice: () => {},
    connection: () => {},
  });
  const disconnected = new RunnerLink({
    socket: join(home, "missing.sock"),
    now: clock.now,
    log: () => {},
    notice: () => {},
    connection: () => {},
  });
  const calls: { method: string; path: string; input?: unknown }[] = [];
  let unavailable = false;
  let beforeStop: (() => Promise<void>) | undefined;
  let afterStop: (() => Promise<void>) | undefined;
  const { agentSupportResponse } = options;
  const forward: RunnerLink["forward"] = async (method, path, input, callOptions) => {
    calls.push({ method, path, ...(input === undefined ? {} : { input }) });
    if (path === "/flow/notify") return Response.json({});
    if (path === agentModelsPath("claude") && agentSupportResponse) {
      const response = await agentSupportResponse();
      if (response) return response;
    }
    if (path.startsWith("/agents/") && path.includes("/models") && options.modelsResponse) {
      const url = new URL(path, "http://localhost");
      const agentName = path.startsWith("/agents/claude/")
        ? "claude"
        : path.startsWith("/agents/codex/")
          ? "codex"
          : "unknown";
      const response = options.modelsResponse(
        agentName,
        url.searchParams.get("apiProvider") ?? undefined,
      );
      if (response) return response;
    }
    await beforeStop?.();
    if (unavailable) {
      const result = await disconnected.call(method, path, input);
      if (result.isErr()) return Response.json({ error: result.error }, { status: 503 });
      throw new Error("存在しないソケットへ接続しました");
    }
    const response = await link.call(method, path, input, callOptions);
    await afterStop?.();
    return response.isErr()
      ? Response.json({ error: response.error }, { status: 503 })
      : Response.json(response.value.body, { status: response.value.status });
  };
  const gh = new ScriptedGh({
    fallback: { stdout: "", stderr: "unexpected gh command", exit_code: 1 },
    responses: [
      {
        match: "^repo view",
        stdout: "{}",
        stderr: options.ghStderr ?? "",
        exit_code: options.ghExit ?? 0,
      },
    ],
  });
  const hub = new WsHub(database.sqlite, {
    inbox: { repository: createInboxRepository(() => database.db), resetTime: () => "" },
    now: clock.now,
    id: () => "new-notice",
  });
  const messages: ServerMessage[] = [];
  const client = {
    bufferedAmount: 0,
    send: (data: string) => messages.push(JSON.parse(data)),
    close: () => {},
  };
  hub.add(client);
  hub.receive(client, { op: "subscribe", topic: "inbox" });
  let projectNumber = 0;
  const git = fake.projectPort();
  const worktrees = createWorktreeDependencies(() => database, {
    git: fake.worktreePort(),
    now: clock.now,
    inboxChanged: () => {},
  });
  const app = createApp({
    build: "test",
    settings: createSettingsDependencies(
      () => database.db,
      directoriesIn(home),
      () => hub.settingsChanged(),
      undefined,
      { runner: () => ({ forward }), inboxChanged: () => {} },
    ),
    usage: createUsageDependencies(() => database, clock.now),
    lifecycle: createLifecycleDependencies({
      database: () => database,
      runner: { forward },
      workspace: createConversationWorkspacePort(worktrees),
      now: clock.now,
      changed: () => {},
      conversationChanged: () => {},
      withdraw: async () => {},
      log: () => {},
    }),
    inbox: {
      terminals: options.running,
      repository: createInboxRepository(() => database.db),
      resetTime: () => "",
      notifications: {
        list: (limit, scope) => hub.listNotifications(limit, scope),
        dismiss: (ids) => hub.dismissNotifications(ids),
      },
    },
    projects: createProjectDependencies(() => database, {
      runner: () => ({ forward }),
      projectOrderChanged: (ids) => hub.inbox([], ids, false),
      workspacesChanged: (ids) => hub.inbox([], ids),
      terminals: options.running
        ? () => ({ projectId: (id) => options.running?.().find((t) => t.id === id)?.projectId })
        : undefined,
      changed: (id, membershipChanged) =>
        hub.notice({ kind: "project", project_id: id }, membershipChanged),
      notifications: {
        dismissProject: (id, at) => hub.projectRemoved(id, at),
        restoreProject: (id) => hub.projectRestored(id),
      },
      git: options.beforeHasBranch
        ? {
            ...git,
            hasBranch: async (...args) => {
              await options.beforeHasBranch?.();
              return git.hasBranch(...args);
            },
          }
        : git,
      home,
      now: clock.now,
      id: () => `p${++projectNumber}`,
    }),
    worktrees,
  });
  const fetchApi = (path: string, method = "GET", body?: unknown) =>
    app.request(
      path,
      {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      },
      incomingWith("127.0.0.1", 1234),
    );
  async function request(path: string, method = "GET", body?: unknown) {
    if (
      method === "PATCH" &&
      /^\/api\/projects\/[^/]+$/.test(path) &&
      body !== null &&
      typeof body === "object"
    ) {
      const patch = body as Record<string, unknown>;
      if ("agent" in patch || "apiProvider" in patch || "model" in patch) {
        const id = decodeURIComponent(path.split("/").at(-1)!);
        const row = database.sqlite
          .prepare(
            "SELECT agent, api_provider AS apiProvider, model, model_api_provider AS modelApiProvider FROM projects WHERE id=?",
          )
          .get(id) as
          | {
              agent: "claude" | "codex" | null;
              apiProvider: "default" | "ollama-cloud" | null;
              model: string | null;
              modelApiProvider: "default" | "ollama-cloud" | null;
            }
          | undefined;
        if (row) {
          const values = new Map(
            (
              database.sqlite
                .prepare(
                  "SELECT key, value FROM settings WHERE key IN ('default_agent','default_api_provider','default_model')",
                )
                .all() as { key: string; value: string }[]
            ).map((entry) => [entry.key, JSON.parse(entry.value) as unknown]),
          );
          const storedAgents = (
            database.sqlite
              .prepare("SELECT agent FROM projects WHERE removed_at IS NULL")
              .all() as { agent: "claude" | "codex" | null }[]
          ).map((entry) => entry.agent);
          const resolved = resolveProjectAgent(row, defaultAgentRead(values, storedAgents));
          body = {
            expectedAgent: row.agent,
            expectedApiProvider: row.apiProvider,
            expectedResolvedAgent: resolved.agent,
            expectedResolvedApiProvider: resolved.apiProvider,
            ...patch,
          };
        }
      }
    }
    const response = await fetchApi(path, method, body);
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  const register = (path = repository, name?: string) =>
    request("/api/projects", "POST", {
      path,
      workspaceId: initialId,
      ...(name === undefined ? {} : { name }),
    });
  async function start(
    message: string,
    state: "working" | "usage_limited" | "idle",
    projectId = "p1",
    cwd = repository,
  ) {
    const { conversationId } = (
      await runner.runtime.start({
        projectId,
        kind: "chat",
        cwd,
        title: message,
        message,
      })
    )._unsafeUnwrap();
    await vi.waitFor(() => expect(runner.runtime.store.get(conversationId)?.runState).toBe(state));
    return conversationId;
  }
  return {
    agent,
    subscribeSettings: () => hub.receive(client, { op: "subscribe", topic: "app" }),
    calls,
    clock,
    database,
    fake,
    fetchApi,
    gh,
    home,
    ipc: (path: string, input: unknown) =>
      link.call("POST", path, input).then((result) => result._unsafeUnwrap()),
    messages,
    register,
    repository,
    request,
    runner,
    start,
    setUnavailable: () => {
      unavailable = true;
    },
    beforeStop: (callback: () => Promise<void>) => {
      beforeStop = callback;
    },
    afterStop: (callback: () => Promise<void>) => {
      afterStop = callback;
    },
  };
}

it("ファイルのパスはディレクトリではないとして登録しない", async () => {
  const f = await fixture();
  const file = join(f.home, "notes.txt");
  writeFileSync(file, "memo");
  expect(await f.register("~/notes.txt")).toEqual({
    status: 400,
    body: { error: { code: "invalid_input", message: `ディレクトリではありません: ${file}` } },
  });
  expect(f.database.sqlite.prepare("SELECT * FROM projects").all()).toEqual([]);
});

it("別の作業場所を登録せずリポジトリ本体を案内する", async () => {
  const f = await fixture();
  const worktree = join(f.home, "separate");
  f.fake.addWorktree(f.repository, worktree, { branch: "feature", start: "refs/heads/main" });
  expect(await f.register(worktree)).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message: `これは worktree です。リポジトリ本体のパス ${f.repository} を指定してください`,
      },
    },
  });
  expect(f.database.sqlite.prepare("SELECT id FROM projects").all()).toEqual([]);
});

it("ホームからのサブディレクトリとシンボリックリンクを最上位の同じパスへ解決する", async () => {
  const f = await fixture();
  mkdirSync(join(f.repository, "src"));
  symlinkSync(join(f.repository, "src"), join(f.home, "source"));
  expect(await f.register("~/source")).toEqual({
    status: 201,
    body: {
      project: {
        id: "p1",
        name: "shop-api",
        path: f.repository,
        defaultBranch: "main",
      },
      restored: false,
      notes: ["リポジトリの最上位のパスで登録しました"],
    },
  });
  expect(await f.register()).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "このパスはすでに登録されています。" } },
  });
});

it("設定を全項目で検査し、一部が不正な間は書き込みも配信もしない", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  const original = { id: "p1", name: "shop-api", path: f.repository, ...defaultSettings };
  expect(await f.request("/api/projects/p1")).toEqual({ status: 200, body: original });
  const invalid = { name: "new-name", defaultBranch: "missing" };
  expect(await f.request("/api/projects/p1", "PATCH", invalid)).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message: "指定された既定ブランチが手元にも origin にもありません。",
      },
    },
  });
  expect(await f.request("/api/projects/p1")).toEqual({ status: 200, body: original });
  f.fake.branch(f.repository, "release");
  const patch = { defaultBranch: "release", model: "sonnet", permissionMode: "acceptEdits" };
  const updated = {
    ...original,
    ...patch,
    modelApiProvider: "default",
    resolvedModel: "sonnet",
    settingsRevision: 1,
  };
  expect(await f.request("/api/projects/p1", "PATCH", patch)).toEqual({
    status: 200,
    body: updated,
  });
  expect(await f.request("/api/projects/p1")).toEqual({ status: 200, body: updated });
  expect(f.calls).toEqual([]);
  const changed = (seq: number) => ({
    topic: "inbox",
    seq,
    type: "changed",
    payload: { conversation_ids: [], project_ids: ["p1"] },
  });
  expect(f.messages).toEqual([
    changed(1),
    {
      topic: "app",
      seq: 2,
      type: "usage_windows",
      payload: {
        windows: { claude: null, codex: null, "ollama-cloud": null, fireworks: null },
        agents: ["claude"],
        providers: ["claude"],
      },
    },
    { ...changed(3), payload: { ...changed(3).payload, membership_changed: false } },
  ]);
});

it("作業中と利用枠待ちを止めて解除し、同じ記録と設定で戻しても再開しない", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  expect((await f.request("/api/projects/p1", "PATCH", { name: "restored-name" })).status).toBe(
    200,
  );
  const working = await f.start("work", "working");
  const limited = await f.start("limit", "usage_limited");
  const queued = await f.runner.runtime.send(working, {
    text: "あとで",
    images: [],
    origin: "developer",
  });
  expect(queued.isOk()).toBe(true);
  const queuedBefore = f.runner.runtime.store.queue(working);
  expect(queuedBefore.map(({ text }) => text)).toEqual(["あとで"]);
  const restarted = (
    await f.runner.runtime.start({
      projectId: "p1",
      kind: "chat",
      cwd: f.repository,
      title: "再起動",
    })
  )._unsafeUnwrap().conversationId;
  f.runner.runtime.record(restarted, [{ type: "stopped", payload: { reason: "restarted" } }]);
  const stoppedIds = [working, limited, restarted].sort();
  expect(await f.request("/api/projects/p1")).toEqual({
    status: 200,
    body: {
      id: "p1",
      name: "restored-name",
      path: f.repository,
      ...defaultSettings,
      settingsRevision: 1,
      stopTargetCount: 3,
    },
  });
  expect(await f.request("/api/projects/p1", "DELETE")).toEqual({
    status: 200,
    body: { stoppedConversationIds: stoppedIds },
  });
  const removed = await f.fetchApi("/api/projects/p1");
  expect({ status: removed.status, body: await removed.json() }).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "プロジェクトが見つかりません。" } },
  });
  expect(await f.request("/api/projects/p1", "DELETE")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "プロジェクトが見つかりません。" } },
  });
  expect(f.database.sqlite.prepare("SELECT removed_at FROM projects WHERE id='p1'").get()).toEqual({
    removed_at: 1000,
  });
  expect(f.database.sqlite.prepare("SELECT name FROM projects WHERE id='p1'").get()).toEqual({
    name: "restored-name",
  });
  expect(await f.register(f.repository, "new-name")).toEqual({
    status: 200,
    body: {
      project: {
        id: "p1",
        name: "restored-name",
        path: f.repository,
        defaultBranch: "main",
      },
      restored: true,
      notes: [],
    },
  });
  expect(await f.request("/api/projects/p1")).toEqual({
    status: 200,
    body: {
      id: "p1",
      name: "restored-name",
      path: f.repository,
      ...defaultSettings,
      settingsRevision: 3,
    },
  });
  await f.clock.advance(65_000);
  expect(f.agent.sent.map(({ text }) => text)).toEqual(["work", "limit"]);
  expect(f.runner.runtime.store.queue(working)).toEqual(queuedBefore);
  expect(
    f.database.sqlite
      .prepare("SELECT run_state, stop_reason, resets_at FROM conversations ORDER BY id")
      .all(),
  ).toEqual(stoppedIds.map(() => ({ run_state: "stopped", stop_reason: "user", resets_at: null })));
});

it("同じパスを同時に登録しても 1 件だけ作り、登録中の別のパスには名前を重ねない", async () => {
  const f = await fixture();
  const other = join(f.home, "second");
  f.fake.init(other);
  const simultaneous = await Promise.all([f.register(), f.register()]);
  expect(simultaneous.sort((a, b) => a.status - b.status)).toEqual([
    {
      status: 201,
      body: {
        project: {
          id: "p1",
          name: "shop-api",
          path: f.repository,
          defaultBranch: "main",
        },
        restored: false,
        notes: [],
      },
    },
    {
      status: 409,
      body: { error: { code: "conflict", message: "このパスはすでに登録されています。" } },
    },
  ]);
  expect(await f.register(other, "shop-api")).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "この名前のプロジェクトがすでにあります。" } },
  });
  expect(f.database.sqlite.prepare("SELECT id, path FROM projects").all()).toEqual([
    { id: "p1", path: f.repository },
  ]);
});

it("設定入力の失敗理由は項目ごとに異なり、入力値をエラーへ反映しない", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  const before = await f.request("/api/projects/p1");
  expect(await f.request("/api/projects/p1", "PATCH", { model: "typo", name: "変更" })).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message: "モデルは opus、sonnet、haiku、または未指定を表す null から選んでください。",
      },
    },
  });
  expect(await f.request("/api/projects", "POST", { path: 1 })).toEqual({
    status: 400,
    body: { error: { code: "invalid_input", message: "登録するパスは文字列で指定してください。" } },
  });
  expect(await f.request("/api/projects/p1")).toEqual(before);
});

it("バックグラウンドのタスクが残る作業の無い会話も、解除の件数に数えてタスクごと止める", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  const waiting = await f.start("background", "idle");
  await f.start("done", "idle");
  expect(f.runner.runtime.store.get(waiting)?.backgroundTasks).toBe(1);
  expect(await f.request("/api/projects/p1")).toEqual({
    status: 200,
    body: {
      id: "p1",
      name: "shop-api",
      path: f.repository,
      ...defaultSettings,
      stopTargetCount: 1,
    },
  });

  expect(await f.request("/api/projects/p1", "DELETE")).toEqual({
    status: 200,
    body: { stoppedConversationIds: [waiting] },
  });

  expect(f.agent.stoppedTasks).toEqual(["t1"]);
  expect(f.runner.runtime.store.get(waiting)).toMatchObject({
    runState: "stopped",
    stopReason: "user",
    backgroundTasks: 0,
  });
  expect(
    f.runner.runtime.store.events(waiting).findLast((event) => event.type === "stopped")?.payload,
  ).toEqual({
    reason: "user",
    background_tasks: 1,
    tasks_stopped: true,
  });
});

it("タスクの終わりで AI が始めた番が動いている会話を解除すると、その番も止めて止まったままにする", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  const waiting = await f.start("background-turn", "idle");
  f.agent.finishBackground("t1");
  await vi.waitFor(() =>
    expect(f.runner.runtime.store.events(waiting).at(-1)?.type).toBe("assistant_text"),
  );

  expect(await f.request("/api/projects/p1", "DELETE")).toEqual({
    status: 200,
    body: { stoppedConversationIds: [waiting] },
  });

  expect(
    f.runner.runtime.store
      .events(waiting)
      .slice(-3)
      .map((event) => (event.type === "turn_end" ? event.payload.subtype : event.type)),
  ).toEqual(["assistant_text", "error_during_execution", "stopped"]);
  expect(f.runner.runtime.store.events(waiting).at(-1)?.payload).toEqual({
    reason: "user",
    tasks_stopped: true,
  });
  expect(f.runner.runtime.store.get(waiting)).toMatchObject({
    runState: "stopped",
    stopReason: "user",
    backgroundTasks: 0,
  });
});

it("ランナー接続が無い解除は 503 を返して登録を残す", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  f.setUnavailable();
  expect(await f.request("/api/projects/p1", "DELETE")).toEqual({
    status: 503,
    body: { error: runnerUnavailable },
  });
  expect(await f.request("/api/projects/p1")).toEqual({
    status: 200,
    body: { id: "p1", name: "shop-api", path: f.repository, ...defaultSettings },
  });
  expect(f.calls).toEqual([{ method: "POST", path: "/flow/projects/p1/stop" }]);
});

it("停止の応答から解除を記録するまで新しい番と新規会話の開始を拒む", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  const id = (
    await f.runner.runtime.start({
      projectId: "p1",
      kind: "chat",
      cwd: f.repository,
      title: "待機",
    })
  )._unsafeUnwrap().conversationId;
  const input = { text: "新しい指示", images: [], origin: "developer" as const };
  const refusals: unknown[] = [];
  const otherResults: unknown[] = [];
  f.afterStop(async () => {
    const started = await f.runner.runtime.start({
      projectId: "p1",
      kind: "chat",
      cwd: f.repository,
      title: "同時に開始",
      message: "同時に開始",
    });
    const sent = await f.runner.runtime.send(id, input);
    refusals.push(started._unsafeUnwrapErr(), sent._unsafeUnwrapErr());
    otherResults.push(await f.request("/api/projects/p1", "DELETE"));
  });
  expect(await f.request("/api/projects/p1", "DELETE")).toEqual({
    status: 200,
    body: { stoppedConversationIds: [] },
  });
  const conflict = {
    code: "conflict",
    message: "プロジェクトの登録を解除しました。または解除中です。登録の状態を確認してください。",
  };
  expect(refusals).toEqual([conflict, conflict]);
  expect(otherResults).toEqual([
    {
      status: 409,
      body: {
        error: {
          code: "conflict",
          message:
            "プロジェクトの会話が動き始めたか、登録を解除しています。状態を確認してください。",
        },
      },
    },
  ]);
  expect((await f.runner.runtime.send(id, input))._unsafeUnwrapErr()).toEqual(conflict);
  expect((await f.register()).status).toBe(200);
  expect((await f.runner.runtime.send(id, input))._unsafeUnwrap().result).toBe("delivered");
  expect(f.agent.sent.map(({ text }) => text)).toEqual(["新しい指示"]);
});

it("解除の停止に接続できなかった場合、解除中に期限を迎えた同じ利用枠待ちを再開する", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  const id = await f.start("limit", "usage_limited");
  f.setUnavailable();
  let duringStop: string[] = [];
  f.beforeStop(async () => {
    await f.clock.advance(65_000);
    duringStop = f.agent.sent.map(({ text }) => text);
  });
  expect(await f.request("/api/projects/p1", "DELETE")).toEqual({
    status: 503,
    body: { error: runnerUnavailable },
  });
  expect(duringStop).toEqual(["limit"]);
  expect((await f.request("/api/projects/p1")).status).toBe(200);
  await f.clock.advance(1000);
  expect(f.agent.sent.map(({ text }) => text)).toEqual([
    "limit",
    "中断したところから続けてください。",
  ]);
  expect(f.runner.runtime.store.get(id)?.runState).toBe("working");
});

it("解除中に競合した割込みは元の番のイベントを変えず、解除失敗後の割込みは続けて受け付ける", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  const id = await f.start("work", "working");
  await vi.waitFor(() =>
    expect(f.runner.runtime.store.events(id).map(({ type }) => type)).toEqual([
      "user_message",
      "assistant_text",
    ]),
  );
  const original = f.runner.runtime.store.events(id);
  let blocked: number | undefined;
  const interrupt = (clientId: string) =>
    f.ipc(`/conversations/${id}/messages`, {
      text: "割込み",
      images: [],
      interrupt: true,
      client_id: clientId,
      origin: "developer",
    });
  f.setUnavailable();
  f.beforeStop(async () => {
    blocked = (await interrupt("first")).status;
  });
  expect((await f.request("/api/projects/p1", "DELETE")).status).toBe(503);
  expect(blocked).toBe(409);
  expect(f.runner.runtime.store.events(id)).toEqual(original);
  expect((await interrupt("second")).status).toBe(200);
  expect(f.agent.sent.map(({ text }) => text)).toEqual(["work", "割込み"]);
});

it("指示つきの開始を受け付けている間は解除を延期し、成立した会話を次の解除で止める", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  let release!: () => void;
  let entered!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const inGuard = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.runner.runtime.runOptions.registerDeliveryGuard(async (_conversation, input) => {
    if (input.text === "初回") {
      entered();
      await wait;
    }
    return ok(undefined);
  });
  const start = f.ipc("/conversations", {
    project_id: "p1",
    kind: "chat",
    cwd: f.repository,
    title: "先行",
    message: "初回",
  });
  let removal: Awaited<ReturnType<typeof f.request>>;
  let other: Awaited<ReturnType<typeof f.ipc>>;
  try {
    await inGuard;
    other = await f.ipc("/conversations", {
      project_id: "p1",
      kind: "chat",
      cwd: f.repository,
      title: "別会話",
      message: "別の指示",
    });
    removal = await f.request("/api/projects/p1", "DELETE");
  } finally {
    release();
  }
  const created = await start;
  expect(removal.status).toBe(409);
  expect(created.status).toBe(200);
  expect(other.status).toBe(200);
  const { conversation_id: id } = created.body as { conversation_id: string };
  const { conversation_id: otherId } = other.body as { conversation_id: string };
  expect(f.agent.sent.map(({ text }) => text)).toEqual(["別の指示", "初回"]);
  expect(await f.request("/api/projects/p1", "DELETE")).toEqual({
    status: 200,
    body: { stoppedConversationIds: [id, otherId].sort() },
  });
});

it.each([
  { label: "停止を記録できなければその会話も自動再開する", locked: true, status: 500 },
  {
    label: "停止を記録した会話は自動再開せず、別プロジェクトは再開する",
    locked: false,
    status: 200,
  },
])("解除の利用枠待ち: $label", async ({ locked, status }) => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  const otherPath = join(f.home, "second");
  f.fake.init(otherPath);
  expect((await f.register(otherPath)).status).toBe(201);
  const limited = await f.start("limit", "usage_limited");
  const other = await f.start("limit", "usage_limited", "p2", otherPath);
  const original = f.runner.runtime.store.get(limited);
  const otherOriginal = f.runner.runtime.store.get(other);
  expect(original?.resetsAt).toBe(5000);
  const writer = openDatabase(directoriesIn(f.home));
  try {
    if (locked) {
      f.database.sqlite.pragma("busy_timeout = 0");
      writer.sqlite.exec("BEGIN IMMEDIATE");
      writer.sqlite.prepare("UPDATE projects SET settings_revision = ? WHERE id = ?").run(1, "p1");
    }
    const removed = await f.request("/api/projects/p1", "DELETE");
    expect(removed).toEqual(
      locked
        ? {
            status,
            body: {
              error: {
                code: "internal",
                message: "プロジェクトの会話を停止できませんでした。もう一度操作してください。",
              },
            },
          }
        : { status, body: { stoppedConversationIds: [limited] } },
    );
  } finally {
    if (writer.sqlite.inTransaction) writer.sqlite.exec("ROLLBACK");
    writer.close();
  }
  expect((await f.request("/api/projects/p1")).status).toBe(locked ? 200 : 404);
  if (locked) expect(f.runner.runtime.store.get(limited)).toEqual(original);
  expect(f.runner.runtime.store.get(other)).toEqual(otherOriginal);
  await f.clock.advance(65000 - f.clock.now() - 1);
  expect(f.agent.sent.map(({ text }) => text)).toEqual(["limit", "limit"]);
  await f.clock.advance(1);
  const resumeInstruction = "中断したところから続けてください。";
  expect(f.agent.sent.map(({ sessionId, text }) => ({ sessionId, text }))).toEqual([
    { sessionId: original?.sessionId, text: "limit" },
    { sessionId: otherOriginal?.sessionId, text: "limit" },
    ...(locked ? [{ sessionId: original?.sessionId, text: resumeInstruction }] : []),
    { sessionId: otherOriginal?.sessionId, text: resumeInstruction },
  ]);
  expect(f.runner.runtime.store.get(limited)?.runState).toBe(locked ? "working" : "stopped");
  expect(f.runner.runtime.store.get(other)?.runState).toBe("working");
});

it("HTTPで解除したプロジェクトの通知だけを取り下げ、再登録時には同じ通知を残す", async () => {
  const f = await fixture();
  const registered = await f.register();
  expect(registered.status).toBe(201);
  const id = await f.start("作業中", "working");
  const notice = {
    id: "existing",
    targetKind: "conversation",
    targetId: id,
    title: "作業中",
    body: "以前の判断待ち",
    reason: "question",
    createdAt: 20,
    dismissedAt: null,
  };
  const other = { ...notice, id: "other", targetId: "other-c" };
  f.database.db.insert(notifications).values([notice, other]).run();

  const removed = await f.request("/api/projects/p1", "DELETE");
  const restored = await f.register();
  expect([removed, restored.status, f.database.db.select().from(notifications).all()]).toEqual([
    { status: 200, body: { stoppedConversationIds: [id] } },
    200,
    [{ ...notice, dismissedAt: f.clock.now() }, other],
  ]);
});

it("旧ランナーでは Codex への変更を断り、Claude Code のモデルだけは保存できる", async () => {
  const f = await fixture({ legacyRunner: true });
  await f.register();
  const path = "/api/projects/p1";
  const saved = await f.request(path, "PATCH", { model: "sonnet" });
  expect(saved.status).toBe(200);

  expect(await f.request(path, "PATCH", { agent: "codex" })).toEqual({
    status: 503,
    body: {
      error: {
        code: "runner_unavailable",
        message: "ランナーを更新してから、エージェントを Codex に変更してください。",
      },
    },
  });

  expect(f.calls.filter(({ path }) => path === agentModelsPath("claude"))).toEqual([
    { method: "GET", path: agentModelsPath("claude") },
  ]);
  expect(await f.request(path)).toEqual(saved);
});

it("Codex のモデル一覧を取得できなくても、エージェントだけなら Codex に変更できる", async () => {
  const f = await fixture({ codexModelLookupFails: true });
  await f.register();
  const path = "/api/projects/p1";
  expect((await f.request("/api/agents/codex/models")).status).toBe(502);

  const saved = await f.request(path, "PATCH", { agent: "codex" });

  const { agent, model } = projectSettingsSchema.parse(saved.body);
  expect({ status: saved.status, agent, model }).toEqual({
    status: 200,
    agent: "codex",
    model: null,
  });
  expect(await f.request(path)).toEqual(saved);
});

it("エージェントだけを替えると、以前のモデルを保存した設定から外す", async () => {
  const f = await fixture();
  await f.register();
  const before = await f.request("/api/projects/p1", "PATCH", { model: "sonnet" });

  const changed = await f.request("/api/projects/p1", "PATCH", { agent: "codex" });

  const expected = {
    status: 200,
    body: {
      ...(before.body as Record<string, unknown>),
      agent: "codex",
      model: null,
      modelApiProvider: null,
      resolvedAgent: "codex",
      resolvedApiProvider: null,
      resolvedModel: null,
      settingsRevision: 2,
    },
  };
  expect(changed).toEqual(expected);
  expect(await f.request("/api/projects/p1")).toEqual(expected);
});

it("利用中のエージェントに Codex が加わるときと外れるときに利用枠を配信する", async () => {
  const f = await fixture();
  f.database.sqlite.exec("UPDATE settings SET value='\"claude\"' WHERE key='default_agent'");
  await f.register();
  const second = join(f.home, "second");
  f.fake.init(second, { files: { "README.md": "fixture\n" } });
  await f.register(second);
  const from = f.messages.length;
  const path = "/api/projects/p2";

  expect((await f.request(path, "PATCH", { agent: "codex" })).status).toBe(200);
  expect((await f.request(path, "PATCH", { agent: "claude" })).status).toBe(200);

  expect(
    f.messages
      .slice(from)
      .filter(({ topic }) => topic === "app")
      .map((message) => ({
        type: message.type,
        payload: message.payload,
      })),
  ).toEqual([
    {
      type: "usage_windows",
      payload: {
        agents: ["claude", "codex"],
        providers: ["claude", "codex"],
        windows: { claude: null, codex: null, "ollama-cloud": null, fireworks: null },
      },
    },
    {
      type: "usage_windows",
      payload: {
        agents: ["claude"],
        providers: ["claude"],
        windows: { claude: null, codex: null, "ollama-cloud": null, fireworks: null },
      },
    },
  ]);
});

it("モデルの保存前の確認中にエージェントが変わると、保存を断って現在の値を保つ", async () => {
  let startChecking!: () => void;
  let finishChecking!: () => void;
  const checking = new Promise<void>((resolve) => (startChecking = resolve));
  const checked = new Promise<void>((resolve) => (finishChecking = resolve));
  const f = await fixture({
    beforeHasBranch: async () => {
      startChecking();
      await checked;
    },
  });
  await f.register();
  const path = "/api/projects/p1";
  const pending = f.request(path, "PATCH", {
    defaultBranch: "main",
    model: "opus",
    expectedAgent: null,
  });
  await checking;

  const changed = await f.request(path, "PATCH", { agent: "codex", model: "codex-test" });
  finishChecking();
  const stale = await pending;

  expect(stale).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "設定が変更されました。読み直してから選び直してください。",
      },
    },
  });
  expect(await f.request(path)).toEqual(changed);
});

it("無効な名前を含むモデル保存でも、選んだエージェントが変わっていれば競合を返す", async () => {
  const f = await fixture();
  await f.register();
  const path = "/api/projects/p1";
  const request = { name: "invalid name", model: "opus", expectedAgent: null };

  expect(await f.request(path, "PATCH", request)).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message: "名前は空白と / を含まない 1〜40 字で指定してください。",
      },
    },
  });
  const changed = await f.request(path, "PATCH", { agent: "codex" });

  expect(await f.request(path, "PATCH", request)).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "設定が変更されました。読み直してから選び直してください。",
      },
    },
  });
  expect(await f.request(path)).toEqual(changed);
});

it("ランナーの対応確認に失敗しても、その間にエージェントが変われば競合を返す", async () => {
  let startChecking!: () => void;
  let finishChecking!: () => void;
  const checking = new Promise<void>((resolve) => (startChecking = resolve));
  const checked = new Promise<void>((resolve) => (finishChecking = resolve));
  let firstCheck = true;
  const f = await fixture({
    agentSupportResponse: async () => {
      if (!firstCheck) return undefined;
      firstCheck = false;
      startChecking();
      await checked;
      return Response.json({ error: runnerUnavailable }, { status: 503 });
    },
  });
  await f.register();
  const path = "/api/projects/p1";
  const pending = f.request(path, "PATCH", {
    agent: "codex",
    model: "codex-test",
    expectedAgent: null,
  });
  let changed;
  try {
    expect(await Promise.race([checking, pending])).toBeUndefined();
    expect(f.database.sqlite.inTransaction).toBe(false);
    changed = await f.request(path, "PATCH", { agent: "codex", model: "codex-test" });
    expect(changed.status).toBe(200);
  } finally {
    finishChecking();
  }

  expect(await pending).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "設定が変更されました。読み直してから選び直してください。",
      },
    },
  });
  expect(await f.request(path)).toEqual(changed);
});

it("無効な Codex のモデル ID で PATCH すると、保存済みのエージェントとモデルを保つ", async () => {
  const f = await fixture();
  await f.register();
  const path = "/api/projects/p1";
  const before = await f.request(path, "PATCH", { model: "sonnet" });

  const rejected = await f.request(path, "PATCH", { agent: "codex", model: "invalid model" });

  expect(rejected).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message:
          "モデルの ID は英数字、ピリオド、アンダースコア、コロン、ハイフンで 1〜100 字か、未指定を表す null で指定してください。",
      },
    },
  });
  expect(await f.request(path)).toEqual(before);
});

it("プロジェクトの切り替え後も、以前の会話は元のエージェントの既定で開く", async () => {
  const f = await fixture();
  await f.register();
  const { conversationId } = (
    await f.runner.runtime.start({
      projectId: "p1",
      kind: "chat",
      cwd: f.repository,
      title: "以前",
    })
  )._unsafeUnwrap();
  await f.request("/api/projects/p1", "PATCH", { agent: "codex", model: "codex-test" });

  const newId = await f.start("done", "idle");
  (
    await f.runner.runtime.send(conversationId, { text: "done", images: [], origin: "developer" })
  )._unsafeUnwrap();

  expect(f.agent.opened.map(({ agent, model }) => ({ agent, model }))).toEqual([
    { agent: "codex", model: "codex-test" },
    { agent: "claude", model: null },
  ]);
  expect(f.runner.runtime.store.get(newId)?.agent).toBe("codex");
  expect(f.runner.runtime.store.get(conversationId)?.agent).toBe("claude");
});

it("エージェントのモデルの一覧をランナーから読み、未知のエージェントは 404 を返す", async () => {
  const f = await fixture();

  expect(await f.request("/api/agents/codex/models")).toEqual({
    status: 200,
    body: {
      models: [{ id: "codex-test", displayName: "Codex Test", isDefault: true, apiProvider: null }],
      apiProviders: [],
    },
  });
  expect(await f.request("/api/agents/unknown/models")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "エージェントが見つかりません。" } },
  });
});

it("名前をコードポイントで数え、空・改行・制御文字・41 文字・重複を断り、空の所属先も作成順で返す", async () => {
  const { request, messages } = await fixture();
  const create = (name: string) => request("/api/workspaces", "POST", { name });
  const max = "🎨".repeat(40);
  for (const invalid of ["   ", "a\nb", "a\u007fb", "\ud800", "\udfff", max + "x"])
    expect((await create(invalid)).status).toBe(400);
  const first = await create("  A  ");
  expect(first).toEqual({
    status: 201,
    body: { id: expect.any(String), name: "A", projectIds: [] },
  });
  expect(messages).toEqual([
    {
      topic: "inbox",
      seq: expect.any(Number),
      type: "changed",
      payload: { conversation_ids: [], project_ids: [] },
    },
  ]);
  expect(await create("A")).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "この名前は使用中です。" } },
  });
  const next = await create(max);
  expect(next).toEqual({
    status: 201,
    body: { id: expect.any(String), name: max, projectIds: [] },
  });
  expect(await request("/api/workspaces")).toEqual({
    status: 200,
    body: {
      workspaces: [{ id: initialId, name: "仕事", projectIds: [] }, first.body, next.body],
    },
  });
});

it("前後の空白を除いた名前が「すべてのワークスペース」なら、作成せずに使用中として断る", async () => {
  const { request, messages } = await fixture();
  expect(await request("/api/workspaces", "POST", { name: " すべてのワークスペース " })).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "この名前は使用中です。" } },
  });
  expect([messages, (await request("/api/workspaces")).body]).toEqual([
    [],
    { workspaces: [{ id: initialId, name: "仕事", projectIds: [] }] },
  ]);
});

it("所属だけを移し、元の所属を前提にした更新と重複登録を拒み、実行中の会話を保つ", async () => {
  const { request, repository, database, start, runner } = await fixture();
  database.sqlite.prepare("INSERT INTO workspaces VALUES (?, '個人', 10)").run(secondId);
  const path = repository;
  expect((await request("/api/projects", "POST", { path, workspaceId: secondId })).status).toBe(
    201,
  );
  const conversation = await start("作業", "working");
  const contains = (id: string) =>
    request("/api/workspaces/" + id + "/contains?kind=conversation&target=" + conversation);
  expect(await contains(secondId)).toEqual({ status: 200, body: { included: true } });
  expect((await request("/api/projects", "POST", { path, workspaceId: initialId })).status).toBe(
    409,
  );
  const move = { workspaceId: initialId, expectedWorkspaceId: secondId };
  const previous = await request("/api/projects/p1");
  expect(await request("/api/projects/p1", "PATCH", move)).toEqual({
    status: 200,
    body: { ...previous.body, settingsRevision: 1 },
  });
  expect((await request("/api/projects/p1", "PATCH", move)).status).toBe(409);
  expect(await contains(secondId)).toEqual({ status: 200, body: { included: false } });
  expect(await contains(initialId)).toEqual({ status: 200, body: { included: true } });
  expect(runner.runtime.store.get(conversation)?.runState).toBe("working");
  expect(await request("/api/workspaces")).toEqual({
    status: 200,
    body: {
      workspaces: [
        { id: initialId, name: "仕事", projectIds: ["p1"] },
        { id: secondId, name: "個人", projectIds: [] },
      ],
    },
  });
});
it("移動は両方の所属先のみ指定でき、存在しない所属先での登録や移動を断る", async () => {
  const { request, repository, register } = await fixture();
  expect(
    (await request("/api/projects", "POST", { path: repository, workspaceId: secondId })).status,
  ).toBe(404);
  await register();
  const move = { workspaceId: secondId, expectedWorkspaceId: initialId };
  for (const [body, status] of [
    [move, 404],
    [{ ...move, name: "a" }, 400],
    [{ workspaceId: secondId }, 400],
    [{ ...move, workspaceId: "?" }, 400],
  ] as const)
    expect((await request("/api/projects/p1", "PATCH", body)).status).toBe(status);
});
it("解除後に指定した所属先に同じプロジェクトと会話を戻し、所属先を省略した復元は断って解除のまま残す", async () => {
  const { request, repository, register, database, start } = await fixture();
  database.sqlite.prepare("INSERT INTO workspaces VALUES (?, '個人', 10)").run(secondId);
  await register();
  const conversation = await start("done", "idle");
  const contains = () =>
    request("/api/workspaces/" + secondId + "/contains?kind=conversation&target=" + conversation);
  await request("/api/projects/p1", "DELETE");
  expect(await contains()).toEqual({ status: 200, body: { included: false } });
  expect((await request("/api/projects", "POST", { path: repository })).status).toBe(400);
  expect(await request("/api/workspaces")).toEqual({
    status: 200,
    body: {
      workspaces: [
        { id: initialId, name: "仕事", projectIds: [] },
        { id: secondId, name: "個人", projectIds: [] },
      ],
    },
  });
  expect(
    (await request("/api/projects", "POST", { path: repository, workspaceId: secondId })).status,
  ).toBe(200);
  expect(await contains()).toEqual({ status: 200, body: { included: true } });
});

it("ツリー、未読の要対応、検索、通知、利用量は所属が一致するものを集計し、指定なしなら両方を返す", async () => {
  const { request, database, clock } = await fixture();
  const db = database.sqlite;
  db.prepare("INSERT INTO workspaces VALUES (?, '個人', 10)").run(secondId);
  for (const [id, scope] of [
    ["work", initialId],
    ["private", secondId],
  ] as const) {
    db.prepare(
      "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES(?,?,?,'main',?)",
    ).run(id, id, "/" + id, scope);
    db.prepare(
      "INSERT INTO conversations(id,project_id,title,cwd,kind,last_seq) VALUES(?,?,?,'/','chat',1)",
    ).run(id, id, "test " + id);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,created_at,payload) VALUES(?,1,'turn_end',?,?)",
    ).run(
      id,
      clock.now(),
      JSON.stringify({
        subtype: "success",
        usage: {
          input_tokens: 1,
          output_tokens: 2,
          cache_read_input_tokens: 3,
          cache_creation_input_tokens: 4,
        },
        cost_usd: 1,
        duration_ms: 10,
        permission_denials: 0,
      }),
    );
    db.prepare(
      "INSERT INTO notifications(id,target_kind,target_id,reason,title,body,created_at) VALUES(?,'conversation',?,'alert_info','title','body',1)",
    ).run(id, id);
  }
  for (const [query, ids] of [
    ["workspaceId=" + secondId, ["private"]],
    ["", ["private", "work"]],
  ] as const) {
    const tree = (await request("/api/projects?" + query)).body;
    expect(tree.projects.map((p: { id: string }) => p.id).sort()).toEqual(ids);
    expect(
      tree.urgent.map((row: { id: string; unread: boolean }) => [row.id, row.unread]).sort(),
    ).toEqual(ids.map((id) => [id, true]));
    const board = (await request("/api/inbox?" + query)).body;
    expect(
      board.columns
        .flatMap((column: { cards: { id: string }[] }) => column.cards.map((card) => card.id))
        .sort(),
    ).toEqual(ids);
    const search = (await request("/api/search?q=test&" + query)).body;
    expect(search.results.map((p: { id: string }) => p.id).sort()).toEqual(ids);
    const notices = (await request("/api/notifications?" + query)).body;
    expect(notices.notifications.map((p: { id: string }) => p.id).sort()).toEqual(ids);
    const usage = (await request("/api/usage?" + query)).body;
    expect(usage.projects.map((p: { projectId: string }) => p.projectId).sort()).toEqual(ids);
  }
  expect((await request("/api/inbox?project=work&workspaceId=" + secondId)).status).toBe(404);
});
it("表示先の形式違反と見つからない表示先を区別する", async () => {
  const { request } = await fixture();
  expect((await request("/api/projects?workspaceId=invalid")).status).toBe(400);
  expect((await request("/api/inbox?workspaceId=" + secondId)).status).toBe(404);
});

it("登録先が無ければ存在しないパスの解決より先に登録先のエラーを返す", async () => {
  const { request } = await fixture();
  expect(
    await request("/api/projects", "POST", {
      workspaceId: secondId,
      path: "/missing/subdirectory",
    }),
  ).toEqual({
    status: 404,
    body: {
      error: { code: "not_found", message: "ワークスペースが見つかりません。選び直してください。" },
    },
  });
});
it("所属確認は対象の形式違反を未登録の識別子と区別する", async () => {
  const { request } = await fixture();
  const check = (target: string) =>
    request("/api/workspaces/" + initialId + "/contains?kind=conversation&target=" + target);
  expect(await check(secondId)).toEqual({ status: 200, body: { included: false } });
  expect(await check("c1")).toEqual({
    status: 400,
    body: {
      error: { code: "invalid_input", message: "確認するワークスペースと対象を指定してください。" },
    },
  });
});
it("所属先の検査で読み取りが失敗したら、共通のエラーと再試行の案内を返す", async () => {
  const { request, database } = await fixture();
  database.sqlite.exec("ALTER TABLE workspaces RENAME TO unavailable");
  for (const path of ["projects", "inbox", "notifications", "usage", "search"]) {
    expect(await request("/api/" + path + "?workspaceId=" + initialId)).toEqual({
      status: 500,
      body: {
        error: {
          code: "internal",
          message: "ワークスペースを確認できませんでした。もう一度試してください。",
        },
      },
    });
  }
});

it.each([
  { operation: "登録", view: "プロジェクトの画面" },
  { operation: "移動", view: "設定のタブ" },
])(
  "$operation の配信を成功応答の前に受けたとき、操作したタブだけが最新の所属で$viewを開く",
  async ({ operation }) => {
    const { repository, database, register, fetchApi, messages } = await fixture();
    database.sqlite.prepare("INSERT INTO workspaces VALUES (?, '個人', 10)").run(secondId);
    if (operation === "移動") await register();
    messages.length = 0;
    const request: typeof fetch = async (path, init) => {
      if (typeof path !== "string") throw new Error("URL が必要です");
      return fetchApi(
        path,
        init?.method,
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      );
    };
    const openTab = async () => {
      const screens: (WorkspaceDisplay | null)[] = [];
      const storage = new Map([["mantra:workspace", initialId]]);
      const tab = createWorkspaceStore({
        api: createWorkspaceApi(request),
        storage: {
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => {
            storage.set(key, value);
          },
        },
        display: (next) => screens.push(next),
      });
      await tab.open(operation === "移動" ? "/projects/p1" : "/");
      return { tab, screen: () => screens.at(-1) };
    };
    const first = await openTab();
    const second = await openTab();
    const settings = createProjectSettingsApi(async (path, init) => {
      const response = await request(path, init);
      const message = messages.find((m) => m.topic === "inbox" && m.type === "changed");
      if (!message) throw new Error("所属変更の配信がありません");
      await Promise.all([first.tab.receive(message), second.tab.receive(message)]);
      expect([first.screen()?.url, second.screen()?.url]).toEqual(["/", "/"]);
      return response;
    });
    let savedId = "p1";
    const write = async () => {
      if (operation === "登録") {
        savedId = (await settings.register(repository, secondId)).project.id;
        return savedId;
      }
      return (
        await settings.update("p1", { workspaceId: secondId, expectedWorkspaceId: initialId })
      ).id;
    };
    if (operation === "登録") await first.tab.save(secondId, write);
    else await first.tab.move(secondId, write, first.tab.operation(), initialId);
    expect([first, second].map(({ screen }) => [screen()?.space.id, screen()?.url])).toEqual([
      [secondId, operation === "登録" ? `/projects/${savedId}` : "/settings?project=p1"],
      [initialId, "/"],
    ]);
  },
);

it("所属の確認後に利用量の読み取りが失敗すると再試行の案内を返す", async () => {
  const { request, database } = await fixture();
  database.sqlite.exec("ALTER TABLE projects RENAME TO unavailable");
  for (const path of ["/api/usage?workspaceId=" + initialId, "/api/usage/windows"]) {
    expect(await request(path)).toEqual({
      status: 500,
      body: {
        error: {
          code: "internal",
          message: "利用量を読み込めませんでした。もう一度試してください。",
        },
      },
    });
  }
});

const workspacePath = "/api/workspaces/" + secondId;
async function workspaceFixture() {
  const f = await fixture();
  const db = f.database.sqlite;
  db.prepare("INSERT INTO workspaces VALUES (?, '個人', 10)").run(secondId);
  db.prepare(
    "INSERT INTO projects(id,name,path,default_branch,workspace_id,removed_at) VALUES ('z','zeta','/z','main',?,NULL),('old','old','/old','main',?,5),('a','alpha','/a','main',?,NULL)",
  ).run(secondId, secondId, secondId);
  return { ...f, db };
}

it("移動元で登録中の ID と名前だけを登録順に返し、空と消えた移動元を区別する", async () => {
  const { request, register } = await workspaceFixture();
  expect(await request("/api/workspaces/" + initialId + "/projects")).toEqual({
    status: 200,
    body: { projects: [] },
  });
  await register();
  expect(await request(workspacePath + "/projects")).toEqual({
    status: 200,
    body: {
      projects: [
        { id: "z", name: "zeta", colorIndex: 0 },
        { id: "a", name: "alpha", colorIndex: 1 },
      ],
    },
  });
  expect((await request("/api/workspaces/invalid/projects")).status).toBe(400);
  expect((await request("/api/workspaces/00000000000000000000000002/projects")).status).toBe(404);
});

it("登録中のプロジェクトがあるワークスペースの削除を件数を添えて断り、何も変えずに配信もしない", async () => {
  const { request, db, messages, calls } = await workspaceFixture();
  const before = db.prepare("SELECT * FROM projects").all();
  expect(await request(workspacePath, "DELETE")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message:
          "「個人」には登録中のプロジェクトが 2 件あります。ほかのワークスペースへ移すか、登録を解除してから削除してください。",
      },
    },
  });
  expect(db.prepare("SELECT * FROM projects").all()).toEqual(before);
  expect((await request(workspacePath + "/projects")).status).toBe(200);
  expect([messages, calls]).toEqual([[], []]);
});

async function removedOnlyFixture() {
  const f = await fixture();
  const db = f.database.sqlite;
  db.prepare("INSERT INTO workspaces VALUES (?, '個人', 10)").run(secondId);
  expect(
    (await f.request("/api/projects", "POST", { path: f.repository, workspaceId: secondId }))
      .status,
  ).toBe(201);
  const conversation = await f.start("done", "idle");
  expect((await f.request("/api/projects/p1", "DELETE")).status).toBe(200);
  f.messages.length = f.calls.length = 0;
  return { ...f, db, conversation };
}

it("プロジェクトの並びを保存すると登録中の全プロジェクトを配信し、ツリーと移動候補の応答を保存した並びと登録順の色の位置で返す", async () => {
  const { request, database, messages } = await fixture();
  const db = database.sqlite;
  db.prepare("INSERT INTO workspaces VALUES (?, '個人', 10)").run(secondId);
  db.prepare(
    "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('a','a','/a','main',?),('b','b','/b','main',?),('c','c','/c','main',?),('d','d','/d','main',?)",
  ).run(initialId, secondId, initialId, secondId);
  messages.length = 0;
  const order = (projectIds: string[]) => request("/api/projects/order", "PUT", { projectIds });
  const projectsOf = async (path: string) => {
    const body = (await request(path)).body as {
      projects: { id: string; colorIndex: number }[];
    };
    return body.projects.map(({ id, colorIndex }) => [id, colorIndex]);
  };
  expect(await projectsOf("/api/projects")).toEqual([
    ["a", 0],
    ["b", 1],
    ["c", 2],
    ["d", 3],
  ]);
  expect(await projectsOf("/api/workspaces/" + initialId + "/projects")).toEqual([
    ["a", 0],
    ["c", 1],
  ]);
  expect(await order(["d", "c", "b", "a"])).toEqual({
    status: 200,
    body: { projectIds: ["d", "c", "b", "a"] },
  });
  expect(messages.map(({ topic, type, payload }) => ({ topic, type, payload }))).toEqual([
    {
      topic: "inbox",
      type: "changed",
      payload: {
        conversation_ids: [],
        project_ids: ["d", "c", "b", "a"],
        membership_changed: false,
      },
    },
  ]);
  expect(await projectsOf("/api/projects")).toEqual([
    ["d", 3],
    ["c", 2],
    ["b", 1],
    ["a", 0],
  ]);
  expect(await projectsOf("/api/workspaces/" + initialId + "/projects")).toEqual([
    ["c", 1],
    ["a", 0],
  ]);
  expect(await projectsOf("/api/workspaces/" + secondId + "/projects")).toEqual([
    ["d", 1],
    ["b", 0],
  ]);
  const workspaces = (await request("/api/workspaces")).body as {
    workspaces: { id: string; projectIds: string[] }[];
  };
  expect(workspaces.workspaces.map(({ id, projectIds }) => [id, projectIds])).toEqual([
    [initialId, ["a", "c"]],
    [secondId, ["b", "d"]],
  ]);
  messages.length = 0;
  expect(await order(["a", "c"])).toEqual({
    status: 200,
    body: { projectIds: ["d", "a", "b", "c"] },
  });
  expect(await projectsOf("/api/projects")).toEqual([
    ["d", 3],
    ["a", 0],
    ["b", 1],
    ["c", 2],
  ]);
  messages.length = 0;
  expect(await order([])).toEqual({
    status: 200,
    body: { projectIds: ["d", "a", "b", "c"] },
  });
  expect(messages).toEqual([]);
  for (const body of [
    { projectIds: ["unknown"] },
    { projectIds: ["a", "a"] },
    { projectIds: ["a", 1] },
    { projectIds: "a" },
    { projectIds: [], extra: true },
    null,
  ]) {
    expect(await request("/api/projects/order", "PUT", body)).toEqual({
      status: 400,
      body: {
        error: {
          code: "invalid_input",
          message: "プロジェクトの並び順が正しくありません。読み直してください。",
        },
      },
    });
  }
  expect(await projectsOf("/api/projects")).toEqual([
    ["d", 3],
    ["a", 0],
    ["b", 1],
    ["c", 2],
  ]);
  db.exec(
    "CREATE TRIGGER reject_order BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'fail'); END",
  );
  expect(await order(["c", "b", "a", "d"])).toEqual({
    status: 500,
    body: {
      error: {
        code: "internal",
        message: "プロジェクトの並び順を保存できませんでした。もう一度お試しください。",
      },
    },
  });
  expect(await projectsOf("/api/projects")).toEqual([
    ["d", 3],
    ["a", 0],
    ["b", 1],
    ["c", 2],
  ]);
  expect(messages).toEqual([]);
});

it("新しいプロジェクトは解除済みも含む全行の最大値の次に並び、復元しても移動しても位置を変えない", async () => {
  const f = await fixture();
  f.database.sqlite.prepare("INSERT INTO workspaces VALUES (?, '個人', 10)").run(secondId);
  expect((await f.register()).status).toBe(201);
  expect(
    f.database.sqlite.prepare("SELECT id, sort_order FROM projects ORDER BY rowid").all(),
  ).toEqual([{ id: "p1", sort_order: 1 }]);
  expect((await f.request("/api/projects/p1", "DELETE")).status).toBe(200);
  const other = join(f.home, "second");
  f.fake.init(other);
  expect((await f.register(other, "second")).status).toBe(201);
  const third = join(f.home, "third");
  f.fake.init(third);
  expect((await f.register(third, "third")).status).toBe(201);
  expect(
    f.database.sqlite.prepare("SELECT id, sort_order FROM projects ORDER BY rowid").all(),
  ).toEqual([
    { id: "p1", sort_order: 1 },
    { id: "p2", sort_order: 2 },
    { id: "p3", sort_order: 3 },
  ]);
  expect((await f.register()).status).toBe(200);
  expect(
    (
      await f.request("/api/projects/p1", "PATCH", {
        workspaceId: secondId,
        expectedWorkspaceId: initialId,
      })
    ).status,
  ).toBe(200);
  expect(
    f.database.sqlite.prepare("SELECT id, sort_order FROM projects ORDER BY rowid").all(),
  ).toEqual([
    { id: "p1", sort_order: 1 },
    { id: "p2", sort_order: 2 },
    { id: "p3", sort_order: 3 },
  ]);
  expect(
    (
      (await f.request("/api/projects")).body as {
        projects: { id: string; colorIndex: number }[];
      }
    ).projects.map(({ id, colorIndex }) => [id, colorIndex]),
  ).toEqual([
    ["p1", 0],
    ["p2", 1],
    ["p3", 2],
  ]);
});

it("削除の保存が途中で失敗したら所属の変更も取り消し、配信しない", async () => {
  const { request, messages, db, calls } = await removedOnlyFixture();
  db.exec(
    "CREATE TRIGGER reject BEFORE DELETE ON workspaces BEGIN SELECT RAISE(ABORT, 'fail'); END",
  );
  const before = db.prepare("SELECT * FROM projects").all();
  expect((await request(workspacePath, "DELETE")).status).toBe(500);
  expect(db.prepare("SELECT * FROM projects").all()).toEqual(before);
  expect((await request(workspacePath + "/projects")).status).toBe(200);
  expect([messages, calls]).toEqual([[], []]);
});

it.each(["配信が先", "応答が先", "応答断"])(
  "削除で%sのとき、操作したタブもほかのタブも別の所属先を自動で開かず、再読み込み後も表示先の名前を選び直す",
  async (order) => {
    const { fetchApi, messages } = await removedOnlyFixture();
    const api = createWorkspaceApi(async (path, init) => {
      if (typeof path !== "string") throw new Error("URL が必要です");
      return fetchApi(
        path,
        init?.method,
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      );
    });
    async function openTab() {
      const storage = new Map([["mantra:workspace", secondId]]);
      const screens: (WorkspaceDisplay | null)[] = [];
      const tab = createWorkspaceStore({
        api,
        storage: {
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => {
            storage.set(key, value);
          },
        },
        display: (screen) => screens.push(screen),
      });
      await tab.open("/");
      return {
        tab,
        screen: () => screens.at(-1),
        selection: () => storage.get("mantra:workspace"),
      };
    }
    const first = await openTab();
    const other = await openTab();
    const broadcast = async () => {
      const event = messages[0];
      if (!event) throw new Error("削除の配信がありません");
      await Promise.all([first.tab.receive(event), other.tab.receive(event)]);
    };
    const target = first.tab.snapshot().selected!;
    let pendingScreens: unknown;
    await first.tab.remove(target, async () => {
      await api.remove(target);
      if (order !== "応答が先") {
        await broadcast();
        pendingScreens = [first.screen(), other.screen()];
      }
      if (order === "応答断") throw new Error("応答なし");
    });
    if (order === "応答が先") await broadcast();
    else expect(pendingScreens).toEqual([null, null]);
    await other.tab.open("/");
    await other.tab.reconnect();
    await other.tab.navigate("/", () => {}, { workspaceId: secondId });
    const remaining = [{ id: initialId, name: "仕事", projectIds: [] }];
    for (const tab of [first, other])
      expect([tab.selection(), tab.screen(), tab.tab.snapshot()]).toEqual([
        secondId,
        null,
        { spaces: remaining, selected: null, failed: false, deleted: true },
      ]);
  },
);

it("従来のモデル一覧に接続先を補い、Codex への変更を許可する", async () => {
  const model = { id: "sonnet", displayName: "Sonnet", isDefault: false };
  const f = await fixture({ agentSupportResponse: async () => Response.json({ models: [model] }) });
  await f.register();
  expect(await f.request("/api/agents/claude/models")).toEqual({
    status: 200,
    body: { models: [{ ...model, apiProvider: null }], apiProviders: [] },
  });
  expect((await f.request("/api/projects/p1", "PATCH", { agent: "codex" })).status).toBe(200);
});

it("壊れたモデル一覧を返すランナーには Codex への変更を要求できない", async () => {
  const f = await fixture({
    agentSupportResponse: async () => Response.json({ models: [{ id: "sonnet" }] }),
  });
  await f.register();
  expect((await f.request("/api/projects/p1", "PATCH", { agent: "codex" })).status).toBe(503);
});

it("登録したばかりのプロジェクトは全体の設定と同じで、全体の値を変えると求めた値だけが変わる", async () => {
  const f = await fixture();
  expect((await f.register()).status).toBe(201);
  expect(await f.request("/api/projects/p1")).toEqual({
    status: 200,
    body: {
      ...defaultSettings,
      id: "p1",
      name: "shop-api",
      path: f.repository,
    },
  });

  f.database.db
    .insert(settings)
    .values([
      { key: "default_agent", value: "claude" },
      { key: "default_api_provider", value: "ollama-cloud" },
      { key: "default_model", value: "deepseek-v4.1-flash:1214" },
    ])
    .onConflictDoNothing()
    .run();
  f.database.sqlite.exec(
    "UPDATE settings SET value='\"claude\"' WHERE key='default_agent'; UPDATE settings SET value='\"ollama-cloud\"' WHERE key='default_api_provider'; UPDATE settings SET value='\"deepseek-v4.1-flash:1214\"' WHERE key='default_model';",
  );
  expect(await f.request("/api/projects/p1")).toEqual({
    status: 200,
    body: {
      ...defaultSettings,
      id: "p1",
      name: "shop-api",
      path: f.repository,
      resolvedAgent: "claude",
      resolvedApiProvider: "ollama-cloud",
      resolvedModel: "deepseek-v4.1-flash:1214",
    },
  });
  expect(
    f.database.sqlite
      .prepare("SELECT agent, api_provider, model FROM projects WHERE id='p1'")
      .get(),
  ).toEqual({ agent: null, api_provider: null, model: null });

  const individual = await f.request("/api/projects/p1", "PATCH", { agent: "codex" });
  expect(individual).toEqual({
    status: 200,
    body: {
      ...defaultSettings,
      id: "p1",
      name: "shop-api",
      path: f.repository,
      agent: "codex",
      resolvedAgent: "codex",
      resolvedApiProvider: null,
      resolvedModel: null,
      settingsRevision: 1,
    },
  });
  f.database.sqlite.exec("UPDATE settings SET value='\"gpt-7\"' WHERE key='default_model'");
  expect(
    ((await f.request("/api/projects/p1")).body as Record<string, unknown>).resolvedModel,
  ).toBe(null);
});

it("PATCH で agent に null を送ると、API プロバイダーとモデルも null にし、一緒に送ると 400 を返す", async () => {
  const f = await fixture();
  await f.register();
  expect(
    (
      await f.request("/api/projects/p1", "PATCH", {
        agent: "claude",
        expectedAgent: null,
        expectedApiProvider: null,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await f.request("/api/projects/p1", "PATCH", {
        agent: "codex",
        expectedAgent: "claude",
        expectedApiProvider: null,
      })
    ).status,
  ).toBe(200);
  const before = await f.request("/api/projects/p1");

  const withProvider = await f.request("/api/projects/p1", "PATCH", {
    agent: null,
    apiProvider: null,
  });
  expect(withProvider).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message:
          "エージェントを「全体の設定と同じ」にするときは、API プロバイダーとモデルを一緒に指定できません。",
      },
    },
  });
  expect((await f.request("/api/projects/p1", "PATCH", { agent: null, model: null })).status).toBe(
    400,
  );
  expect(await f.request("/api/projects/p1")).toEqual(before);

  const saved = await f.request("/api/projects/p1", "PATCH", { agent: null, model: undefined });
  expect(saved).toEqual({
    status: 200,
    body: {
      ...(before.body as object),
      agent: null,
      apiProvider: null,
      model: null,
      resolvedAgent: "claude",
      resolvedApiProvider: "default",
      resolvedModel: null,
      settingsRevision: 3,
    },
  });
});

it("PATCH の expectedAgent は保存済みの agent と照合し、null でも一致と不一致を判定する", async () => {
  const f = await fixture();
  await f.register();
  expect(
    (
      await f.request("/api/projects/p1", "PATCH", {
        model: "opus",
        expectedAgent: "claude",
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await f.request("/api/projects/p1", "PATCH", {
        model: "opus",
        expectedAgent: null,
        expectedApiProvider: null,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await f.request("/api/projects/p1", "PATCH", {
        model: "sonnet",
        expectedAgent: null,
      })
    ).status,
  ).toBe(200);
});

it("default_agent のキーが無ければ、解除していないプロジェクトのいちばん多い保存したエージェントで、全体の設定と同じプロジェクトのエージェントを決める", async () => {
  const f = await fixture();
  await f.register();
  f.database.sqlite.exec(
    "DELETE FROM settings WHERE key IN ('default_agent','default_api_provider','default_model')",
  );
  f.database.db
    .insert(projects)
    .values([
      {
        workspaceId: "w",
        id: "codex",
        name: "codex",
        path: f.repository + "/codex",
        defaultBranch: "main",
        agent: "codex",
      },
      {
        workspaceId: "w",
        id: "removed-claude",
        name: "removed-claude",
        path: f.repository + "/removed-claude",
        defaultBranch: "main",
        agent: "claude",
        removedAt: 1,
      },
      {
        workspaceId: "w",
        id: "removed-claude2",
        name: "removed-claude2",
        path: f.repository + "/removed-claude2",
        defaultBranch: "main",
        agent: "claude",
        removedAt: 1,
      },
    ])
    .run();

  expect(await f.request("/api/projects/p1")).toEqual({
    status: 200,
    body: {
      ...defaultSettings,
      id: "p1",
      name: "shop-api",
      path: f.repository,
      resolvedAgent: "codex",
      resolvedApiProvider: null,
    },
  });
});

it("プロジェクトが全体の設定を継承している間に全体の接続先が変わったら、古い前提のモデル保存を 409 で断る", async () => {
  const f = await fixture();
  await f.register();
  const before = await f.request("/api/projects/p1");
  expect(before.body).toMatchObject({
    agent: null,
    apiProvider: null,
    resolvedAgent: "claude",
    resolvedApiProvider: "default",
  });
  f.database.sqlite.exec(
    "UPDATE settings SET value='\"ollama-cloud\"' WHERE key='default_api_provider'; UPDATE settings SET value='\"deepseek-v4.1-flash:1214\"' WHERE key='default_model';",
  );
  const stale = await f.request("/api/projects/p1", "PATCH", {
    model: "opus",
    expectedAgent: null,
    expectedApiProvider: null,
    expectedResolvedAgent: "claude",
    expectedResolvedApiProvider: "default",
  });
  expect(stale).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "設定が変更されました。読み直してから選び直してください。",
      },
    },
  });
  expect(await f.request("/api/projects/p1")).toEqual({
    status: 200,
    body: {
      ...(before.body as object),
      resolvedApiProvider: "ollama-cloud",
      resolvedModel: "deepseek-v4.1-flash:1214",
    },
  });
});

const ollamaModels = [
  {
    id: "deepseek-v4.1-flash:1214",
    displayName: "deepseek-v4.1-flash:1214 (既定)",
    isDefault: true,
    apiProvider: "ollama-cloud" as const,
  },
  {
    id: "qwen3:cloud",
    displayName: "qwen3:cloud",
    isDefault: false,
    apiProvider: "ollama-cloud" as const,
  },
];

it("AI 以外の設定を変える PATCH は、Ollama Cloud のモデル一覧を取得できなくても保存できる", async () => {
  let failure: "runner" | "key" | null = null;
  const f = await fixture({
    ollamaModels,
    modelsResponse: (agent, apiProvider) => {
      if (agent !== "claude" || apiProvider !== "ollama-cloud" || failure === null)
        return undefined;
      if (failure === "runner")
        return Response.json(
          { error: { code: "runner_unavailable", message: "つながりません" } },
          { status: 503 },
        );
      return Response.json({
        apiProviders: [
          { id: "default", available: true },
          { id: "ollama-cloud", available: false },
        ],
        models: [],
      });
    },
  });
  await f.register();
  const path = "/api/projects/p1";
  expect(
    (await f.request(path, "PATCH", { apiProvider: "ollama-cloud", model: "qwen3:cloud" })).status,
  ).toBe(200);

  failure = "runner";
  expect(await f.request(path, "PATCH", { name: "renamed" })).toMatchObject({
    status: 200,
    body: { name: "renamed", apiProvider: "ollama-cloud", model: "qwen3:cloud" },
  });
  expect((await f.request(path, "PATCH", { permissionMode: "default" })).status).toBe(200);
  expect((await f.request(path, "PATCH", { defaultBranch: "main" })).status).toBe(200);
  expect((await f.request(path, "PATCH", { model: "qwen3:cloud" })).status).toBe(503);

  failure = "key";
  expect((await f.request(path, "PATCH", { permissionMode: "acceptEdits" })).status).toBe(200);
  expect(await f.request(path, "PATCH", { model: "qwen3:cloud" })).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message:
          "Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY を設定して再起動してください。",
      },
    },
  });
});

it("個別のモデルを保存したプロジェクトをエージェント全体の設定と同じにすると、modelApiProvider も null になる", async () => {
  const f = await fixture({ ollamaModels });
  await f.register();
  const path = "/api/projects/p1";
  const saved = await f.request(path, "PATCH", {
    apiProvider: "ollama-cloud",
    model: "qwen3:cloud",
  });
  expect(saved.body).toMatchObject({
    apiProvider: "ollama-cloud",
    model: "qwen3:cloud",
    modelApiProvider: "ollama-cloud",
  });
  expect(await f.request(path, "PATCH", { agent: null })).toMatchObject({
    status: 200,
    body: {
      agent: null,
      apiProvider: null,
      model: null,
      modelApiProvider: null,
      resolvedAgent: "claude",
      resolvedApiProvider: "default",
      resolvedModel: null,
    },
  });
});

it("Codex のモデル一覧を取得できない間、保存済みのモデルは保存でき、新しい任意の ID は断る", async () => {
  let failing = false;
  const f = await fixture({ modelLookupFails: (agent) => failing && agent === "codex" });
  await f.register();
  const path = "/api/projects/p1";
  expect((await f.request(path, "PATCH", { agent: "codex", model: "codex-test" })).status).toBe(
    200,
  );
  failing = true;
  expect((await f.request("/api/agents/codex/models")).status).toBe(502);
  expect(await f.request(path, "PATCH", { agent: "codex", model: "codex-test" })).toMatchObject({
    status: 200,
    body: { agent: "codex", model: "codex-test" },
  });
  expect(await f.request(path, "PATCH", { model: "other-model" })).toEqual({
    status: 400,
    body: {
      error: { code: "invalid_input", message: "Codex のモデルの一覧から選んでください。" },
    },
  });
});

it("PATCH で Ollama Cloud の既定のモデルが一覧に無ければ、選んだモデルと一緒でも保存せず 400 を返す", async () => {
  const f = await fixture({
    ollamaModels: [
      {
        id: "qwen3:cloud",
        displayName: "qwen3:cloud",
        isDefault: false,
        apiProvider: "ollama-cloud",
      },
    ],
  });
  await f.register();
  const path = "/api/projects/p1";
  const before = await f.request(path);
  for (const body of [
    { apiProvider: "ollama-cloud", model: "deepseek-v4.1-flash:1214" },
    { apiProvider: "ollama-cloud" },
  ])
    expect(await f.request(path, "PATCH", body)).toEqual({
      status: 400,
      body: {
        error: {
          code: "invalid_input",
          message: "既定のモデルを利用できません。別のモデルを選んでください。",
        },
      },
    });
  expect(
    await f.request(path, "PATCH", { apiProvider: "ollama-cloud", model: "unknown:model" }),
  ).toEqual({
    status: 400,
    body: {
      error: { code: "invalid_input", message: "選んだ接続先のモデルを指定してください。" },
    },
  });
  expect(await f.request(path)).toEqual(before);
  expect(
    await f.request(path, "PATCH", { apiProvider: "ollama-cloud", model: "qwen3:cloud" }),
  ).toMatchObject({
    status: 200,
    body: {
      apiProvider: "ollama-cloud",
      model: "qwen3:cloud",
      modelApiProvider: "ollama-cloud",
      resolvedApiProvider: "ollama-cloud",
      resolvedModel: "qwen3:cloud",
    },
  });
});

it("PATCH で Ollama Cloud のキーが無ければ保存せず 400 を返す", async () => {
  const f = await fixture({
    ollamaModels,
    modelsResponse: (agent, apiProvider) =>
      agent === "claude" && apiProvider === "ollama-cloud"
        ? Response.json({
            apiProviders: [
              { id: "default", available: true },
              { id: "ollama-cloud", available: false },
            ],
            models: [],
          })
        : undefined,
  });
  await f.register();
  const path = "/api/projects/p1";
  const before = await f.request(path);
  expect(
    await f.request(path, "PATCH", {
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    }),
  ).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message:
          "Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY を設定して再起動してください。",
      },
    },
  });
  expect(await f.request(path)).toEqual(before);
});

it("AI の設定を変える PATCH で変更前の設定が欠けていると 400 を返し、AI 以外は照合を要さず保存する", async () => {
  const f = await fixture();
  await f.register();
  const path = "/api/projects/p1";
  const raw = async (body: unknown) => {
    const response = await f.fetchApi(path, "PATCH", body);
    return { status: response.status, body: await response.json() };
  };
  const missing = {
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message: "AI の設定を変更するときは、変更前の設定を確認してください。",
      },
    },
  };
  expect(await raw({ model: "sonnet" })).toEqual(missing);
  expect(
    await raw({
      model: "sonnet",
      expectedAgent: null,
      expectedApiProvider: null,
      expectedResolvedAgent: "claude",
    }),
  ).toEqual(missing);
  expect(await raw({ name: "renamed" })).toMatchObject({ status: 200, body: { name: "renamed" } });
});

it("エージェントのモデル一覧で Ollama Cloud を指定でき、未知の接続先や Codex への指定は 400 を返す", async () => {
  const f = await fixture({ ollamaModels });
  expect(await f.request("/api/agents/claude/models?apiProvider=ollama-cloud")).toEqual({
    status: 200,
    body: {
      models: ollamaModels,
      apiProviders: [
        { id: "default", available: true },
        { id: "ollama-cloud", available: true },
        { id: "fireworks", available: true },
      ],
    },
  });
  expect(await f.request("/api/agents/claude/models?apiProvider=fireworks")).toEqual({
    status: 200,
    body: {
      models: [
        {
          id: "deepseek-v4p1-flash-1214-ultrafast",
          displayName: "deepseek-v4p1-flash-1214-ultrafast (既定)",
          isDefault: true,
          apiProvider: "fireworks",
        },
      ],
      apiProviders: [
        { id: "default", available: true },
        { id: "ollama-cloud", available: true },
        { id: "fireworks", available: true },
      ],
    },
  });
  expect(await f.request("/api/agents/claude/models?apiProvider=spark")).toEqual({
    status: 400,
    body: { error: { code: "invalid_input", message: "API プロバイダーを確認してください。" } },
  });
  expect(await f.request("/api/agents/codex/models?apiProvider=ollama-cloud")).toEqual({
    status: 400,
    body: { error: { code: "invalid_input", message: "API プロバイダーを確認してください。" } },
  });
});

it("（US-097）プロジェクトで Fireworks を選ぶとモデルを省いても固定のモデルを保存し、ほかのモデルは 400 で断る", async () => {
  const f = await fixture({ ollamaModels, ollamaAvailable: false });
  await f.register();
  const path = "/api/projects/p1";
  expect(await f.request(path, "PATCH", { apiProvider: "fireworks" })).toMatchObject({
    status: 200,
    body: {
      apiProvider: "fireworks",
      model: "deepseek-v4p1-flash-1214-ultrafast",
      modelApiProvider: "fireworks",
      resolvedApiProvider: "fireworks",
      resolvedModel: "deepseek-v4p1-flash-1214-ultrafast",
    },
  });
  expect(await f.request(path, "PATCH", { model: "qwen3:cloud" })).toMatchObject({
    status: 400,
    body: { error: { code: "invalid_input" } },
  });
});

it("同じ API プロバイダーを指定し直しても、モデルを省けば保存済みのモデルを保つ", async () => {
  const f = await fixture({ ollamaModels });
  await f.register();
  const path = "/api/projects/p1";
  expect(
    (await f.request(path, "PATCH", { apiProvider: "ollama-cloud", model: "qwen3:cloud" })).status,
  ).toBe(200);
  expect(await f.request(path, "PATCH", { apiProvider: "ollama-cloud" })).toMatchObject({
    status: 200,
    body: { apiProvider: "ollama-cloud", model: "qwen3:cloud" },
  });
  expect(await f.request(path, "PATCH", { apiProvider: "default" })).toMatchObject({
    status: 200,
    body: { apiProvider: "default", model: null, modelApiProvider: null },
  });
  expect((await f.request(path, "PATCH", { model: "sonnet" })).status).toBe(200);
  expect(await f.request(path, "PATCH", { apiProvider: "default" })).toMatchObject({
    status: 200,
    body: { apiProvider: "default", model: "sonnet", modelApiProvider: "default" },
  });
  expect((await f.request(path, "PATCH", { agent: "codex" })).status).toBe(200);
  expect(
    await f.request(path, "PATCH", { agent: "claude", apiProvider: "ollama-cloud" }),
  ).toMatchObject({
    status: 200,
    body: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
      modelApiProvider: "ollama-cloud",
    },
  });
});

it("プロジェクトで Ollama Cloud のモデルを選んでも、全体の設定と他のプロジェクトは変わらない", async () => {
  const f = await fixture({ ollamaModels });
  await f.register();
  const second = join(f.home, "second");
  f.fake.init(second, { files: { "README.md": "fixture\n" } });
  await f.register(second);
  expect(
    (
      await f.request("/api/projects/p1", "PATCH", {
        apiProvider: "ollama-cloud",
        model: "qwen3:cloud",
      })
    ).status,
  ).toBe(200);
  expect(
    f.database.sqlite
      .prepare(
        "SELECT key, value FROM settings WHERE key IN ('default_agent','default_api_provider','default_model') ORDER BY key",
      )
      .all(),
  ).toEqual([
    { key: "default_agent", value: '"claude"' },
    { key: "default_api_provider", value: '"default"' },
  ]);
  expect(await f.request("/api/projects/p2")).toMatchObject({
    status: 200,
    body: {
      agent: null,
      apiProvider: null,
      model: null,
      resolvedApiProvider: "default",
      resolvedModel: null,
    },
  });
  expect(await f.request("/api/projects/p1")).toMatchObject({
    status: 200,
    body: {
      apiProvider: "ollama-cloud",
      model: "qwen3:cloud",
      resolvedModel: "qwen3:cloud",
    },
  });
});

it("接続先だけを替えても、同じ接続先が一つにまとまったときだけ一覧の枠を配信する", async () => {
  const f = await fixture({ ollamaModels });
  await f.register();
  const second = join(f.home, "second");
  f.fake.init(second, { files: { "README.md": "fixture" } });
  await f.register(second);
  const from = f.messages.length;
  for (const path of ["/api/projects/p1", "/api/projects/p2"]) {
    expect((await f.request(path, "PATCH", { apiProvider: "ollama-cloud" })).status).toBe(200);
  }
  const windows = { claude: null, codex: null, "ollama-cloud": null, fireworks: null };
  expect(
    f.messages
      .slice(from)
      .filter((m) => m.type === "usage_windows")
      .map((m) => m.payload),
  ).toEqual([
    { windows, agents: ["claude"], providers: ["claude", "ollama-cloud"] },
    { windows, agents: [], providers: ["ollama-cloud"] },
  ]);
});

it("登録中のプロジェクトの接続先を Fireworks に替えると、一覧の利用枠の対象に fireworks を加えて配信する", async () => {
  const f = await fixture();
  await f.register();
  const second = join(f.home, "second");
  f.fake.init(second, { files: { "README.md": "fixture" } });
  await f.register(second);
  const from = f.messages.length;
  expect((await f.request("/api/projects/p2", "PATCH", { apiProvider: "fireworks" })).status).toBe(
    200,
  );
  const windows = { claude: null, codex: null, "ollama-cloud": null, fireworks: null };
  expect(
    f.messages
      .slice(from)
      .filter((m) => m.type === "usage_windows")
      .map((m) => m.payload),
  ).toEqual([{ windows, agents: ["claude"], providers: ["claude", "fireworks"] }]);
});
