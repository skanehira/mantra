import { Hono } from "hono";
import { expect, it } from "vite-plus/test";
import { createTimelineMcp, timelineMcpTokenKey } from "./timeline-mcp";
import type { AppTool, OpenParams } from "../../../../shared/agent-port";

it("中継のトークンは実行元の会話の計画にだけ使え、実行を閉じると失効する", async () => {
  const app = new Hono();
  let nextToken = 0;
  const bridge = createTimelineMcp(
    "/tmp/runner.sock",
    "/app/relay.mjs",
    "/path/node",
    () => `test-token-${++nextToken}`,
  );
  bridge.register(app);
  const read: AppTool = {
    name: "timeline_read",
    description: "既存の計画を読む",
    input: {},
    alwaysLoad: true,
    handler: async (_input, context) => ({ text: context.conversationId, isError: false }),
  };
  const params = (id: string): OpenParams => ({
    cwd: "/app",
    apiProvider: null,
    agent: "codex",
    resume: true,
    sessionId: id,
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    context: { conversationId: id, projectId: "project" },
    appTools: [read, { ...read, name: "issue_get" }],
    onQuestion: async () => ({}),
    onPermission: async () => ({ behavior: "allow" }),
  });
  const first = bridge.open(params("first"));
  const second = bridge.open(params("second"));
  const call = async (config: typeof first, name = "timeline_read") => {
    const response = await app.request("/timeline-mcp/tools", {
      method: "POST",
      headers: { "x-mantra-timeline-token": config.env[timelineMcpTokenKey]! },
      body: JSON.stringify({ name, arguments: {} }),
    });
    return { status: response.status, body: await response.json() };
  };
  expect(await call(first)).toEqual({
    status: 200,
    body: {
      isError: false,
      content: [{ type: "text", text: "first" }],
      structuredContent: { mantraAccepted: true },
    },
  });
  expect(await call(first, "issue_get")).toEqual({
    status: 200,
    body: {
      isError: true,
      content: [{ type: "text", text: "このツールは使えません。" }],
      structuredContent: { mantraAccepted: false },
    },
  });
  bridge.close(first);
  expect(await call(first)).toEqual({ status: 401, body: { error: "実行が見つかりません。" } });
  expect(await call(second)).toEqual({
    status: 200,
    body: {
      isError: false,
      content: [{ type: "text", text: "second" }],
      structuredContent: { mantraAccepted: true },
    },
  });
  bridge.close(second);
});

it("中継は入力を検査せず、ツールの処理に渡して理由の文をそのまま返す", async () => {
  const app = new Hono();
  const bridge = createTimelineMcp(
    "/tmp/runner.sock",
    "/app/relay.mjs",
    "/path/node",
    () => "token",
  );
  bridge.register(app);
  const ask: AppTool = {
    name: "ask_developer",
    description: "質問を渡す",
    input: { questions: [] as never },
    alwaysLoad: true,
    handler: async (value) => ({
      text: JSON.stringify(value),
      isError: value === null,
    }),
  };
  const config = bridge.open(
    {
      cwd: "/app",
      apiProvider: null,
      agent: "claude",
      resume: true,
      sessionId: "session",
      model: null,
      permissionMode: "default",
      appendSystemPrompt: "",
      context: { conversationId: "c", projectId: "project" },
      appTools: [ask],
      onQuestion: async () => ({}),
      onPermission: async () => ({ behavior: "allow" }),
    },
    "mantra",
  );
  const call = async (body: unknown) => {
    const response = await app.request("/timeline-mcp/tools", {
      method: "POST",
      headers: { "x-mantra-timeline-token": config.env[timelineMcpTokenKey]! },
      body: JSON.stringify(body),
    });
    return response.json();
  };
  expect(await call({ name: "ask_developer", arguments: { unknown: true } })).toEqual({
    isError: false,
    content: [{ type: "text", text: '{"unknown":true}' }],
    structuredContent: { mantraAccepted: true },
  });
  expect(await call({ name: "ask_developer" })).toEqual({
    isError: false,
    content: [{ type: "text", text: "{}" }],
    structuredContent: { mantraAccepted: true },
  });
  expect(await call({ arguments: "no name" })).toEqual({
    isError: true,
    content: [{ type: "text", text: "このツールは使えません。" }],
    structuredContent: { mantraAccepted: false },
  });
});

it("Codex の計画の中継は設計の完了と新しい会話を作るツールも公開し、通常の会話のほかのアプリのツールは公開しない", async () => {
  const app = new Hono();
  const bridge = createTimelineMcp(
    "/tmp/runner.sock",
    "/app/relay.mjs",
    "/path/node",
    () => "token",
  );
  bridge.register(app);
  const complete: AppTool = {
    name: "complete_design",
    description: "設計の完了を知らせる",
    input: {},
    alwaysLoad: true,
    handler: async () => ({ text: "{}", isError: false }),
  };
  const create: AppTool = {
    name: "create_conversation",
    description: "新しい会話を作る",
    input: {},
    alwaysLoad: true,
    handler: async () => ({ text: "{}", isError: false }),
  };
  const listCreated: AppTool = {
    name: "list_created_conversations",
    description: "作った会話の状態を読む",
    input: {},
    alwaysLoad: true,
    handler: async () => ({ text: "{}", isError: false }),
  };
  const ask: AppTool = {
    name: "ask_developer",
    description: "質問を渡す",
    input: {},
    alwaysLoad: true,
    handler: async () => ({ text: "{}", isError: false }),
  };
  const improvement: AppTool = {
    name: "improvement_list",
    description: "改善案の一覧を返す",
    input: {},
    alwaysLoad: true,
    handler: async () => ({ text: "{}", isError: false }),
  };
  const config = bridge.open({
    cwd: "/app",
    apiProvider: null,
    agent: "codex",
    resume: true,
    sessionId: "session",
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    context: { conversationId: "c", projectId: "project" },
    appTools: [complete, create, listCreated, ask, improvement],
    onQuestion: async () => ({}),
    onPermission: async () => ({ behavior: "allow" }),
  });
  const response = await app.request("/timeline-mcp/tools", {
    headers: { "x-mantra-timeline-token": config.env[timelineMcpTokenKey]! },
  });
  const body = (await response.json()) as { tools: { name: string; inputSchema: unknown }[] };
  expect(body.tools.map((entry) => entry.name)).toEqual([
    "complete_design",
    "create_conversation",
    "list_created_conversations",
    "improvement_list",
  ]);
  expect(body.tools[0]?.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
  bridge.close(config);
});

it("ツールの結果の内容ブロックを文字と画像のまま中継する", async () => {
  const app = new Hono();
  const bridge = createTimelineMcp(
    "/tmp/runner.sock",
    "/app/relay.mjs",
    "/path/node",
    () => "token",
  );
  bridge.register(app);
  const image = Buffer.from("image-bytes");
  const read: AppTool = {
    name: "timeline_read",
    description: "既存の計画を読む",
    input: {},
    alwaysLoad: true,
    handler: async () => ({
      text: "文字の結果",
      isError: false,
      content: [
        { type: "text", text: "文字の結果" },
        { type: "image", mediaType: "image/png", data: image },
      ],
    }),
  };
  const config = bridge.open({
    cwd: "/app",
    apiProvider: null,
    agent: "codex",
    resume: true,
    sessionId: "session",
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    context: { conversationId: "c", projectId: "project" },
    appTools: [read],
    onQuestion: async () => ({}),
    onPermission: async () => ({ behavior: "allow" }),
  });
  const response = await app.request("/timeline-mcp/tools", {
    method: "POST",
    headers: { "x-mantra-timeline-token": config.env[timelineMcpTokenKey]! },
    body: JSON.stringify({ name: "timeline_read", arguments: {} }),
  });
  expect(await response.json()).toEqual({
    isError: false,
    content: [
      { type: "text", text: "文字の結果" },
      { type: "image", data: image.toString("base64"), mimeType: "image/png" },
    ],
    structuredContent: { mantraAccepted: true },
  });
  bridge.close(config);
});
