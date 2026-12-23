import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { AgentPort } from "../../../../runner/modules/conversation/domain/agent-port";
import { err, ok } from "neverthrow";
import { conversations, projects, workspaces } from "../../../../shared/db/schema";
import type { ServerMessage } from "../../../../shared/ws";
import { createApp } from "../../../app";
import { createConversationDependencies } from "../../conversation/adapter/dependencies";
import { incomingWith } from "../../identity/test-support";
import { flowFixture } from "../../../../test/fixture/flow-fixture";
import { createProjectDependencies } from "../../workspace/adapter/project-dependencies";
import { createSettingsDependencies } from "./dependencies";
import { directoriesIn } from "../../../../test/directories";

const flow = flowFixture({
  rules: [
    { match: "^実行エラー$", steps: [{ end: "error_during_execution" }] },
    {
      match: "^利用枠切れ$",
      steps: [
        { rate_limit: { status: "rejected", resetsAt: 1020 } },
        { end: "error_during_execution" },
      ],
    },
    { match: "^正常終了$", steps: [{ end: "success" }] },
  ],
  fallback: [{ hold: true }],
});
let app: ReturnType<typeof createApp>;
let cwd: string;
let messages: ServerMessage[];

beforeEach(() => {
  cwd = realpathSync(flow.home);
  flow.git.init(cwd, { message: "base" });
  flow.db.update(projects).set({ path: cwd, model: "opus", permissionMode: "default" }).run();
  messages = [];
  const client = {
    bufferedAmount: 0,
    send: (raw: string) => messages.push(JSON.parse(raw) as ServerMessage),
    close: () => {},
  };
  flow.hub.add(client);
  flow.hub.receive(client, { op: "subscribe", topic: "app" });
  flow.hub.receive(client, { op: "subscribe", topic: "inbox" });
  app = createApp({
    build: "settings-effect",
    settings: createSettingsDependencies(
      () => flow.db,
      directoriesIn(cwd),
      () => flow.hub.settingsChanged(),
      undefined,
      {
        runner: () => flow.link,
        inboxChanged: () => flow.hub.inbox(),
      },
    ),
    projects: createProjectDependencies(() => flow.opened, {
      runner: () => flow.link,
      changed: (project_id) => flow.hub.notice({ kind: "project", project_id }),
      git: flow.git.projectPort(),
    }),
    conversations: createConversationDependencies({
      sqlite: flow.opened.sqlite,
      runner: flow.link,
      now: Date.now,
      id: () => crypto.randomUUID(),
      changed: () => {},
      reopened: () => {},
    }),
  });
});

function request(path: string, method = "GET", body?: unknown) {
  return app.request(
    path,
    {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    },
    incomingWith("127.0.0.1", 5000),
  );
}

function changeProject(patch: object) {
  return request("/api/projects/p", "PATCH", patch);
}

const workspaceId = "01J0000000000000000000000W";

function changeProjectById(id: string, patch: object) {
  return request(`/api/projects/${encodeURIComponent(id)}`, "PATCH", patch);
}

function putDefaultAgent(body: {
  agent: "claude" | "codex";
  apiProvider: "default" | "ollama-cloud" | "fireworks" | null;
  model: string | null;
}) {
  return request("/api/settings/agent", "PUT", body);
}

async function putDefaultAgentResult(body: {
  agent: "claude" | "codex";
  apiProvider: "default" | "ollama-cloud" | "fireworks" | null;
  model: string | null;
}) {
  const response = await putDefaultAgent(body);
  return { status: response.status, body: await response.json() };
}

function storedProject(id: string) {
  return flow.db
    .select({
      agent: projects.agent,
      apiProvider: projects.apiProvider,
      model: projects.model,
    })
    .from(projects)
    .where(eq(projects.id, id))
    .get();
}

async function registerProject(path: string) {
  flow.db.insert(workspaces).values({ id: workspaceId, name: "仕事", createdAt: 0 }).run();
  const registered = await request("/api/projects", "POST", { path, workspaceId });
  expect(registered.status).toBe(201);
  const { project } = z
    .object({ project: z.object({ id: z.string() }) })
    .parse(await registered.json());
  return project.id;
}

async function chatIn(projectId: string, text: string) {
  const response = await request("/api/conversations", "POST", {
    projectId,
    workspace: { kind: "project" },
  });
  expect(response.status).toBe(201);
  const { conversation } = z
    .object({ conversation: z.object({ id: z.string() }) })
    .parse(await response.json());
  await send(conversation.id, text);
  await expect.poll(() => opened(conversation.id)).toHaveLength(1);
  return conversation.id;
}

async function chat(text: string) {
  const response = await request("/api/conversations", "POST", {
    projectId: "p",
    workspace: { kind: "project" },
  });
  expect(response.status).toBe(201);
  const { conversation } = z
    .object({ conversation: z.object({ id: z.string() }) })
    .parse(await response.json());
  await send(conversation.id, text);
  await expect.poll(() => opened(conversation.id)).toHaveLength(1);
  return conversation.id;
}

async function send(id: string, text: string) {
  const sent = await request(`/api/conversations/${id}/messages`, "POST", {
    text,
    images: [],
    mode: "send",
    clientMessageId: crypto.randomUUID(),
  });
  expect(sent.status).toBe(202);
}

function opened(id: string) {
  return flow.agent.opened
    .filter(({ context }) => context.conversationId === id)
    .map((entry) => entry as unknown as Record<string, unknown> & Record<number, never>);
}

function runState(id: string) {
  return flow.db
    .select({ state: conversations.runState })
    .from(conversations)
    .where(eq(conversations.id, id))
    .get()?.state;
}

it("新しい実行と再開に保存後のモデルと許可を渡し、実行中は設定を保つ", async () => {
  const previous = await chat("設定の変更前");
  const old = opened(previous)[0]!;
  expect(old).toMatchObject({ model: "opus", permissionMode: "default", resume: false });

  expect(
    (
      await changeProject({
        model: "sonnet",
        permissionMode: "acceptEdits",
        expectedAgent: null,
        expectedApiProvider: null,
        expectedResolvedAgent: "claude",
        expectedResolvedApiProvider: "default",
      })
    ).status,
  ).toBe(200);
  const next = await chat("設定の変更後");
  expect(opened(next)).toEqual([
    {
      ...old,
      sessionId: expect.any(String),
      model: "sonnet",
      permissionMode: "acceptEdits",
      context: { conversationId: next, projectId: "p" },
      appendSystemPrompt: String(old.appendSystemPrompt).replace(`${previous}.md`, `${next}.md`),
      onQuestion: expect.any(Function),
      onPermission: expect.any(Function),
    },
  ]);
  expect(opened(previous)).toEqual([old]);
  expect(runState(previous)).toBe("working");
  expect(old).toMatchObject({ model: "opus", permissionMode: "default" });

  expect((await request(`/api/conversations/${previous}/stop`, "POST")).status).toBe(202);
  await expect.poll(() => runState(previous)).toBe("stopped");
  await send(previous, "停止した会話を続ける");
  await expect.poll(() => opened(previous)).toHaveLength(2);
  expect(opened(previous)[1]).toEqual({
    ...old,
    model: "sonnet",
    permissionMode: "acceptEdits",
    resume: true,
    onQuestion: expect.any(Function),
    onPermission: expect.any(Function),
  });
});

it.each([
  { trigger: "実行失敗からの手動再開", text: "実行エラー", state: "failed", timer: false },
  { trigger: "利用枠切れからの手動再開", text: "利用枠切れ", state: "usage_limited", timer: false },
  {
    trigger: "利用枠が戻った時刻の自動再開",
    text: "利用枠切れ",
    state: "usage_limited",
    timer: true,
  },
])("$trigger は同じセッションに最新の設定を渡す", async ({ text, state, timer }) => {
  const id = await chat(text);
  await expect.poll(() => runState(id)).toBe(state);
  const first = opened(id)[0]!;
  expect(first).toMatchObject({ model: "opus", permissionMode: "default", resume: false });

  expect(
    (
      await changeProject({
        model: "sonnet",
        permissionMode: "acceptEdits",
        expectedAgent: null,
        expectedApiProvider: null,
        expectedResolvedAgent: "claude",
        expectedResolvedApiProvider: "default",
      })
    ).status,
  ).toBe(200);
  if (timer) {
    await flow.advanceTo(1_079_999);
    expect(runState(id)).toBe("usage_limited");
    expect(opened(id)).toEqual([first]);
    await flow.advanceTo(1_080_000);
  } else {
    expect((await request(`/api/conversations/${id}/resume`, "POST")).status).toBe(202);
  }

  await expect
    .poll(() => flow.agent.sent)
    .toEqual([
      { sessionId: first.sessionId, text },
      { sessionId: first.sessionId, text: "中断したところから続けてください。" },
    ]);
  expect(opened(id)).toEqual([
    first,
    {
      ...first,
      model: "sonnet",
      permissionMode: "acceptEdits",
      resume: true,
      onQuestion: expect.any(Function),
      onPermission: expect.any(Function),
    },
  ]);
  expect(runState(id)).toBe("working");
});

it("正常に番が終わった会話は既存の実行で次の指示を受け取る", async () => {
  const id = await chat("正常終了");
  await expect.poll(() => runState(id)).toBe("idle");
  const first = opened(id)[0]!;
  expect(
    (
      await changeProject({
        model: "sonnet",
        permissionMode: "acceptEdits",
        expectedAgent: null,
        expectedApiProvider: null,
        expectedResolvedAgent: "claude",
        expectedResolvedApiProvider: "default",
      })
    ).status,
  ).toBe(200);

  await send(id, "同じ実行への次の指示");
  await expect
    .poll(() => flow.agent.sent.at(-1))
    .toEqual({
      sessionId: first.sessionId,
      text: "同じ実行への次の指示",
    });
  expect(opened(id)).toEqual([first]);
  expect(first).toMatchObject({ model: "opus", permissionMode: "default" });
});

it("（US-096）設定の全体でエージェントを Codex にすると、あとで登録したプロジェクトのタブのエージェントが Codex で始まり、行の選択肢が全体の設定と同じのまま表示される", async () => {
  expect((await putDefaultAgent({ agent: "codex", apiProvider: null, model: null })).status).toBe(
    200,
  );
  const path = join(cwd, "later");
  mkdirSync(path);
  flow.git.init(path, { message: "base" });
  const id = await registerProject(path);

  expect(await (await request(`/api/projects/${id}`)).json()).toMatchObject({
    agent: null,
    apiProvider: null,
    model: null,
    modelApiProvider: null,
    resolvedAgent: "codex",
    resolvedApiProvider: null,
    resolvedModel: null,
  });
  expect(storedProject(id)).toEqual({ agent: null, apiProvider: null, model: null });

  const conversation = await chatIn(id, "こんにちは");
  expect(opened(conversation)[0]).toMatchObject({ agent: "codex", apiProvider: null });
});

it("（US-096）始まった会話のあるプロジェクトで、全体のエージェントを Codex から Claude Code に変えると、新しい会話は Claude Code で動き、始まった会話は Codex のまま続く", async () => {
  expect((await putDefaultAgent({ agent: "codex", apiProvider: null, model: null })).status).toBe(
    200,
  );
  const before = await chat("変更前の指示");
  expect(opened(before)[0]).toMatchObject({ agent: "codex", apiProvider: null });
  const row = () =>
    flow.db
      .select({ agent: conversations.agent, apiProvider: conversations.apiProvider })
      .from(conversations)
      .where(eq(conversations.id, before))
      .get();
  expect(row()).toEqual({ agent: "codex", apiProvider: null });

  expect(
    (await putDefaultAgent({ agent: "claude", apiProvider: "default", model: null })).status,
  ).toBe(200);
  expect(row()).toEqual({ agent: "codex", apiProvider: null });
  expect(opened(before)).toHaveLength(1);

  const after = await chat("変更後の指示");
  expect(opened(after)[0]).toMatchObject({ agent: "claude", apiProvider: "default" });
  expect(
    flow.db
      .select({ agent: conversations.agent })
      .from(conversations)
      .where(eq(conversations.id, after))
      .get(),
  ).toEqual({ agent: "claude" });
});

it("（US-096）全体でエージェントを Codex にしたあと、プロジェクトで Claude Code にしたプロジェクトで会話を始めると、その会話は Claude Code で動く", async () => {
  expect((await putDefaultAgent({ agent: "codex", apiProvider: null, model: null })).status).toBe(
    200,
  );
  expect(
    (
      await changeProject({
        agent: "claude",
        expectedAgent: null,
        expectedApiProvider: null,
        expectedResolvedAgent: "codex",
        expectedResolvedApiProvider: null,
      })
    ).status,
  ).toBe(200);

  const id = await chat("個別のエージェントの指示");
  expect(opened(id)[0]).toMatchObject({ agent: "claude", apiProvider: "default" });
  expect(storedProject("p")).toEqual({ agent: "claude", apiProvider: null, model: null });
});

it("（US-096）全体のエージェントを変えると、全体の設定と同じにしたプロジェクトのタブのエージェントの行も新しい名前で表示される", async () => {
  expect((await putDefaultAgent({ agent: "codex", apiProvider: null, model: null })).status).toBe(
    200,
  );
  expect(await (await request("/api/projects/p")).json()).toMatchObject({
    agent: null,
    resolvedAgent: "codex",
  });
  expect(storedProject("p")?.agent).toBeNull();

  expect(
    (await putDefaultAgent({ agent: "claude", apiProvider: "default", model: null })).status,
  ).toBe(200);
  expect(await (await request("/api/projects/p")).json()).toMatchObject({
    agent: null,
    resolvedAgent: "claude",
  });
  expect(storedProject("p")?.agent).toBeNull();
});

it("（US-096）すべてのプロジェクトで全体の設定を使うと、解除していないプロジェクトだけが全体の設定と同じになる", async () => {
  const path = join(cwd, "other");
  mkdirSync(path);
  flow.git.init(path, { message: "base" });
  const id = await registerProject(path);
  flow.db
    .insert(projects)
    .values({
      id: "removed",
      name: "解除済み",
      path: join(cwd, "removed"),
      defaultBranch: "main",
      agent: "codex",
      apiProvider: null,
      model: "gpt",
      removedAt: 1,
      workspaceId: "w",
    })
    .run();
  for (const projectId of ["p", id])
    expect(
      (
        await changeProjectById(projectId, {
          agent: "codex",
          expectedAgent: null,
          expectedApiProvider: null,
          expectedResolvedAgent: "claude",
          expectedResolvedApiProvider: "default",
        })
      ).status,
    ).toBe(200);

  for (const projectId of ["p", id]) {
    const current = await (await request(`/api/projects/${projectId}`)).json();
    expect(
      (
        await changeProjectById(projectId, {
          agent: null,
          expectedAgent: current.agent,
          expectedApiProvider: current.apiProvider,
          expectedResolvedAgent: current.resolvedAgent,
          expectedResolvedApiProvider: current.resolvedApiProvider,
        })
      ).status,
    ).toBe(200);
  }
  for (const projectId of ["p", id])
    expect(storedProject(projectId)).toEqual({ agent: null, apiProvider: null, model: null });
  expect(storedProject("removed")).toEqual({ agent: "codex", apiProvider: null, model: "gpt" });
});

it("（US-097）全体の API プロバイダーを Ollama Cloud に変えると全体のモデルが既定になり、キーが無いときは保存を断る", async () => {
  const agent: AgentPort = flow.agent;
  const cloud = {
    models: [
      {
        id: "deepseek-v4.1-flash:1214",
        displayName: "deepseek-v4.1-flash:1214 (既定)",
        isDefault: true,
        apiProvider: "ollama-cloud" as const,
      },
    ],
    apiProviders: [
      { id: "default" as const, available: true },
      { id: "ollama-cloud" as const, available: true },
    ],
  };
  agent.models = async () => ok(cloud);
  const saved = await putDefaultAgent({
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "deepseek-v4.1-flash:1214",
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "deepseek-v4.1-flash:1214",
  });
  expect(await (await request("/api/settings")).json()).toMatchObject({
    defaultAgent: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    },
  });
  expect(await (await request("/api/projects/p")).json()).toMatchObject({
    agent: null,
    apiProvider: null,
    model: "opus",
    resolvedAgent: "claude",
    resolvedApiProvider: "ollama-cloud",
    resolvedModel: "deepseek-v4.1-flash:1214",
  });
  flow.db.update(projects).set({ model: null }).where(eq(projects.id, "p")).run();
  expect(await (await request("/api/projects/p")).json()).toMatchObject({
    agent: null,
    apiProvider: null,
    model: null,
    resolvedAgent: "claude",
    resolvedApiProvider: "ollama-cloud",
    resolvedModel: "deepseek-v4.1-flash:1214",
  });

  agent.models = async () =>
    ok({
      models: [],
      apiProviders: [
        { id: "default" as const, available: true },
        { id: "ollama-cloud" as const, available: false },
      ],
    });
  const refused = await putDefaultAgent({
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "deepseek-v4.1-flash:1214",
  });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({
    error: {
      code: "invalid_input",
      message: "Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY を設定して再起動してください。",
    },
  });
});

it("（US-097）全体の API プロバイダーを Fireworks に変えると固定のモデルだけを保存でき、キーが無いときは Fireworks の案内で保存を断る", async () => {
  const agent: AgentPort = flow.agent;
  const fireworksModel = "deepseek-v4p1-flash-1214-ultrafast";
  const available = (fireworks: boolean, apiProvider?: string) => ({
    models:
      apiProvider !== "fireworks"
        ? [
            {
              id: "deepseek-v4.1-flash:1214",
              displayName: "deepseek-v4.1-flash:1214 (既定)",
              isDefault: true,
              apiProvider: "ollama-cloud" as const,
            },
          ]
        : fireworks
          ? [
              {
                id: fireworksModel,
                displayName: `${fireworksModel} (既定)`,
                isDefault: true,
                apiProvider: "fireworks" as const,
              },
            ]
          : [],
    apiProviders: [
      { id: "default" as const, available: true },
      { id: "ollama-cloud" as const, available: true },
      { id: "fireworks" as const, available: fireworks },
    ],
  });
  agent.models = async (_agent, apiProvider) => ok(available(true, apiProvider));
  const other = await putDefaultAgent({
    agent: "claude",
    apiProvider: "fireworks",
    model: "deepseek-v4.1-flash:1214",
  });
  expect(other.status).toBe(400);
  const saved = await putDefaultAgent({
    agent: "claude",
    apiProvider: "fireworks",
    model: fireworksModel,
  });
  expect(saved.status).toBe(200);
  expect(await (await request("/api/projects/p")).json()).toMatchObject({
    resolvedAgent: "claude",
    resolvedApiProvider: "fireworks",
    resolvedModel: fireworksModel,
  });

  agent.models = async (_agent, apiProvider) => ok(available(false, apiProvider));
  const refused = await putDefaultAgent({
    agent: "claude",
    apiProvider: "fireworks",
    model: fireworksModel,
  });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({
    error: {
      code: "invalid_input",
      message: "Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。",
    },
  });
  expect(await (await request("/api/settings")).json()).toMatchObject({
    defaultAgent: { agent: "claude", apiProvider: "fireworks", model: fireworksModel },
  });
});

it("（US-097）全体の Ollama Cloud のモデルは一覧と照合し、既定が無いときは別モデルと接続先の同時保存だけを受け付ける", async () => {
  const agent: AgentPort = flow.agent;
  const cloud = (models: { id: string; displayName: string; isDefault: boolean }[]) =>
    ok({
      models: models.map((model) => ({ ...model, apiProvider: "ollama-cloud" as const })),
      apiProviders: [
        { id: "default" as const, available: true },
        { id: "ollama-cloud" as const, available: true },
      ],
    });
  agent.models = async (_agent, apiProvider) =>
    apiProvider === "ollama-cloud"
      ? cloud([{ id: "qwen3:cloud", displayName: "qwen3:cloud", isDefault: false }])
      : ok({ models: [], apiProviders: [] });

  expect(
    await putDefaultAgentResult({
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    }),
  ).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message: "既定のモデルを利用できません。別のモデルを選んでください。",
      },
    },
  });
  expect(
    await putDefaultAgentResult({
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "unknown:model",
    }),
  ).toEqual({
    status: 400,
    body: {
      error: { code: "invalid_input", message: "選んだ接続先のモデルを指定してください。" },
    },
  });
  expect(await (await request("/api/settings")).json()).toMatchObject({
    defaultAgent: { agent: "claude", apiProvider: "default", model: null },
  });
  const saved = await putDefaultAgent({
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "qwen3:cloud",
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "qwen3:cloud",
  });
});

it("Codex のモデル一覧を取得できないとき、全体のモデルは既定と保存済みだけを受け付ける", async () => {
  const agent: AgentPort = flow.agent;
  const codex = (ids: string[]) =>
    ok({
      models: ids.map((id) => ({
        id,
        displayName: id,
        isDefault: id === "gpt-x",
        apiProvider: null,
      })),
      apiProviders: [],
    });
  agent.models = async (selected) =>
    selected === "codex" ? codex(["gpt-x", "gpt-y"]) : ok({ models: [], apiProviders: [] });
  expect(
    (await putDefaultAgent({ agent: "codex", apiProvider: null, model: "gpt-x" })).status,
  ).toBe(200);
  agent.models = async (selected) =>
    selected === "codex"
      ? err({ message: "モデルの一覧を取得できませんでした。" })
      : ok({ models: [], apiProviders: [] });
  expect(
    (await putDefaultAgent({ agent: "codex", apiProvider: null, model: "gpt-x" })).status,
  ).toBe(200);
  expect((await putDefaultAgent({ agent: "codex", apiProvider: null, model: null })).status).toBe(
    200,
  );
  expect(
    await putDefaultAgentResult({ agent: "codex", apiProvider: null, model: "gpt-new" }),
  ).toEqual({
    status: 400,
    body: {
      error: { code: "invalid_input", message: "Codex のモデルの一覧から選んでください。" },
    },
  });
  expect(await (await request("/api/settings")).json()).toMatchObject({
    defaultAgent: { agent: "codex", apiProvider: null, model: null },
  });
});
