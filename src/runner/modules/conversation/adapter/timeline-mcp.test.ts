import { Hono } from "hono";
import { expect, it } from "vite-plus/test";
import { createTimelineMcp, remindersTokenKey, timelineMcpTokenKey } from "./timeline-mcp";
import type { AppTool, OpenParams } from "../domain/agent-port";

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
    context: { conversationId: id, projectId: "project", issueId: null },
    appTools: [read, { ...read, name: "issue_get" }],
    onQuestion: async () => ({}),
    onPermission: async () => ({ behavior: "allow" }),
  });
  const first = bridge.open(params("first"));
  const second = bridge.open(params("second"));
  const call = async (config: typeof first, name = "timeline_read") => {
    const response = await app.request("/timeline-mcp/tools", {
      method: "POST",
      headers: { "x-sukuna-timeline-token": config.env[timelineMcpTokenKey]! },
      body: JSON.stringify({ name, arguments: {} }),
    });
    return { status: response.status, body: await response.json() };
  };
  expect(await call(first)).toEqual({
    status: 200,
    body: {
      isError: false,
      content: [{ type: "text", text: "first" }],
      structuredContent: { sukunaAccepted: true },
    },
  });
  expect(await call(first, "issue_get")).toEqual({
    status: 200,
    body: {
      isError: true,
      content: [{ type: "text", text: "このツールは使えません。" }],
      structuredContent: { sukunaAccepted: false },
    },
  });
  bridge.close(first);
  expect(await call(first)).toEqual({ status: 401, body: { error: "実行が見つかりません。" } });
  expect(await call(second)).toEqual({
    status: 200,
    body: {
      isError: false,
      content: [{ type: "text", text: "second" }],
      structuredContent: { sukunaAccepted: true },
    },
  });
  bridge.close(second);
});

it("催促の入口はトークンの実行のセッションにだけ答え、実行を閉じると拒否する", async () => {
  const app = new Hono();
  let nextToken = 0;
  const bridge = createTimelineMcp(
    "/tmp/runner.sock",
    "/app/relay.mjs",
    "/path/node",
    () => `test-token-${++nextToken}`,
  );
  bridge.register(app);
  const finished: { name: string; callId: string; succeeded: boolean }[] = [];
  let requests = 0;
  const params: OpenParams = {
    cwd: "/app",
    apiProvider: null,
    agent: "dsh",
    resume: false,
    sessionId: "placeholder",
    model: null,
    permissionMode: "default",
    appendSystemPrompt: "",
    context: { conversationId: "chat", projectId: "project", issueId: null },
    appTools: [],
    timeline: {
      requestStarted: () => requests++,
      toolFinished: (tool) => {
        finished.push(tool);
        return tool.name === "mcp__sukuna__timeline_tasks" ? undefined : "催促の文";
      },
    },
    onQuestion: async () => ({}),
    onPermission: async () => ({ behavior: "allow" }),
  };
  const run = bridge.openReminders(params, "/app/dsh-reminder-relay.mjs");
  const token = run.relay.env[remindersTokenKey]!;
  const post = async (body: unknown, value = token) => {
    const response = await app.request("/dsh/reminders", {
      method: "POST",
      headers: { "x-sukuna-timeline-token": value },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  expect(run.relay.env).toEqual({
    SUKUNA_REMINDERS_SOCKET: "/tmp/runner.sock",
    SUKUNA_REMINDERS_TOKEN: token,
    SUKUNA_REMINDERS_ENTRY: "/app/dsh-reminder-relay.mjs",
  });
  expect(await post({ sessionId: "real", event: "request" })).toEqual({
    status: 200,
    body: { text: null },
  });
  expect([requests, finished]).toEqual([0, []]);
  run.bind("real");
  expect(await post({ sessionId: "real", event: "request" })).toEqual({
    status: 200,
    body: { text: null },
  });
  expect(await post({ sessionId: "other", event: "request" })).toEqual({
    status: 200,
    body: { text: null },
  });
  expect(
    await post({ sessionId: "real", event: "tool", name: "bash", callId: "c", succeeded: true }),
  ).toEqual({ status: 200, body: { text: "催促の文" } });
  expect(
    await post({
      sessionId: "real",
      event: "tool",
      name: "mcp__sukuna__timeline_tasks",
      callId: "t",
      succeeded: true,
    }),
  ).toEqual({ status: 200, body: { text: null } });
  expect([requests, finished]).toEqual([
    1,
    [
      { name: "Bash", callId: "c", succeeded: true },
      { name: "mcp__sukuna__timeline_tasks", callId: "t", succeeded: true },
    ],
  ]);
  expect((await post({ sessionId: "real", event: "request" }, "wrong")).status).toBe(401);
  bridge.closeReminders(run);
  expect((await post({ sessionId: "real", event: "request" })).status).toBe(401);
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
      agent: "dsh",
      resume: true,
      sessionId: "session",
      model: null,
      permissionMode: "default",
      appendSystemPrompt: "",
      context: { conversationId: "c", projectId: "project", issueId: null },
      appTools: [ask],
      onQuestion: async () => ({}),
      onPermission: async () => ({ behavior: "allow" }),
    },
    "sukuna",
  );
  const call = async (body: unknown) => {
    const response = await app.request("/timeline-mcp/tools", {
      method: "POST",
      headers: { "x-sukuna-timeline-token": config.env[timelineMcpTokenKey]! },
      body: JSON.stringify(body),
    });
    return response.json();
  };
  expect(await call({ name: "ask_developer", arguments: { unknown: true } })).toEqual({
    isError: false,
    content: [{ type: "text", text: '{"unknown":true}' }],
    structuredContent: { sukunaAccepted: true },
  });
  expect(await call({ name: "ask_developer" })).toEqual({
    isError: false,
    content: [{ type: "text", text: "{}" }],
    structuredContent: { sukunaAccepted: true },
  });
  expect(await call({ arguments: "no name" })).toEqual({
    isError: true,
    content: [{ type: "text", text: "このツールは使えません。" }],
    structuredContent: { sukunaAccepted: false },
  });
});
