import { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Hono } from "hono";
import { expect, it, vi, onTestFinished } from "vite-plus/test";
import { parse } from "yaml";
import { runInNewContext } from "node:vm";
import { runtimeHarness } from "../usecase/run-options";
import { z } from "zod";
import { ManualClock } from "../../../../test/manual-clock";
import { AsyncQueue } from "../../../../shared/async-queue";
import type { AgentOutput, AgentSession, OpenParams } from "../domain/agent-port";
import { collectSubagents } from "../../../../shared/conversation/subagents";
import { AgentRouter } from "./agent-router";
import { DshAcp } from "./dsh-acp";
import { ScriptedAgent } from "./scripted-agent";
import { createTimelineMcp } from "./timeline-mcp";
import { startRunnerApp } from "../../../app";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { testEnvironment } from "../../../../test/directories";
import { projects } from "../../../../shared/db/schema";

const spark = '["spark","1017"]';
const cloud = '["deepseek-official","flash"]';
const ollama = '["ollama-cloud", "beam"]';
const selections = (currentValue: string, level = "low", levels = [level]) => [
  {
    id: "model",
    currentValue,
    options: [
      { group: "spark", options: [{ value: spark, name: "1017 (Spark)" }] },
      { group: "deepseek-official", options: [{ value: cloud, name: "flash" }] },
      { group: "ollama-cloud", options: [{ value: ollama, name: "Beam" }] },
      { group: "other", options: [{ value: '["other","model"]', name: "Other" }] },
    ],
  },
  {
    id: "reasoning_effort",
    currentValue: level,
    options: levels.map((value) => ({ value, name: value || "Provider default" })),
  },
];
const params: OpenParams = {
  agent: "dsh",
  apiProvider: "spark",
  model: null,
  sessionId: "placeholder",
  resume: false,
  cwd: "/workspace",
  permissionMode: "default",
  appendSystemPrompt: "説明 {{{name}}}",
  context: { conversationId: "chat", projectId: "project" },
  appTools: [],
  onPermission: async () => ({ behavior: "deny", message: "拒否" }),
  onQuestion: async () => ({}),
};
const use = (id: string, title: string, rawInput: unknown) => ({
  sessionUpdate: "tool_call",
  toolCallId: id,
  title,
  rawInput,
});
const result = (id: string, status: string, ...text: string[]) => ({
  sessionUpdate: "tool_call_update",
  toolCallId: id,
  status,
  content: text.map((text) => ({ type: "content", content: { type: "text", text } })),
});
const resultWithImage = (id: string, mimeType: string, data: Buffer) => ({
  sessionUpdate: "tool_call_update",
  toolCallId: id,
  status: "completed",
  content: [
    { type: "content", content: { type: "text", text: "<path>shot.png</path>" } },
    { type: "content", content: { type: "image", data: data.toString("base64"), mimeType } },
  ],
});
type Frame = { jsonrpc: string; id: number; method: string; params: Record<string, unknown> };
class Script {
  child = Object.assign(new ChildProcess(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  writes: Frame[] = [];
  lines = new AsyncQueue<Frame>();
  iterator = this.lines[Symbol.asyncIterator]();
  signals: unknown[] = [];
  patch: string;
  cwd: string;
  args: string[];
  mode: string | undefined;
  env: NodeJS.ProcessEnv;
  constructor(
    options: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv },
    probe: boolean,
    session = false,
  ) {
    this.args = [options.command, ...options.args];
    this.cwd = options.cwd;
    this.mode = options.env.DSH_PERMISSION_MODE;
    this.env = options.env;
    this.patch = readFileSync(options.args[options.args.lastIndexOf("--patch") + 1]!, "utf8");
    this.child.kill = (signal) => {
      this.signals.push(signal);
      return true;
    };
    this.child.stdin.on("data", (chunk: Buffer) => {
      const frame: Frame = JSON.parse(chunk.toString());
      this.writes.push(frame);
      if (frame.method === "initialize") this.reply(frame, { protocolVersion: 1 });
      else if (probe && frame.method === "session/new")
        this.reply(frame, { sessionId: "probe", configOptions: selections(cloud) });
      else if (session && frame.method === "session/new")
        this.reply(frame, { sessionId: "real", configOptions: selections(spark) });
      else this.lines.push(frame);
    });
  }
  async next() {
    return (await this.iterator.next()).value as Frame;
  }
  emit(frame: unknown) {
    this.child.stdout.write(JSON.stringify(frame) + "\n");
  }
  reply(frame: Frame, value: unknown) {
    this.emit({ jsonrpc: "2.0", id: frame.id, result: value });
  }
  update(update: unknown) {
    this.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "real", update } });
  }
  permission(id: string) {
    this.emit({
      jsonrpc: "2.0",
      method: "session/request_permission",
      id: "permission",
      params: { sessionId: "real", toolCall: { toolCallId: id } },
    });
  }
}
function fixture(autoProbe = true) {
  const home = mkdtempSync(join(tmpdir(), "sukuna-dsh-"));
  const api = new Hono();
  const relay = createTimelineMcp("socket", "/relay.mjs", "/node", () => "session-token");
  relay.register(api);
  const clock = new ManualClock(20);
  let number = 0;
  const warn = vi.fn();
  const starts = new AsyncQueue<Script>();
  const iterator = starts[Symbol.asyncIterator]();
  const scripts: Script[] = [];
  const sessions: AgentSession[] = [];
  const dsh = new DshAcp({
    clock,
    node: "/node",
    home,
    stateDir: home,
    env: { HOME: home },
    id: () => String(++number),
    dshPath: () => "/clone",
    timelineMcp: relay,
    reminderRelay: "/relay/dsh-reminder-relay.mjs",
    warn,
    previousDuration: () => 90,
    models: () => router.models("dsh"),
    cachedModels: () => router.cachedDshModels(),
    spawn: (options) => {
      const probe = options.cwd === join(home, "dsh/probe");
      const script = new Script(options, probe && autoProbe);
      scripts.push(script);
      if (!probe || !autoProbe) starts.push(script);
      return script.child;
    },
  });
  const other = new ScriptedAgent({ rules: [] });
  const router: AgentRouter = new AgentRouter(other, other, clock, dsh, () => "/clone");
  const started = async () => (await iterator.next()).value as Script;
  const open = async (overrides: Partial<OpenParams> = {}, configOptions = selections(spark)) => {
    const session = router.open({ ...params, ...overrides });
    sessions.push(session);
    const script = await started();
    const frame = await script.next();
    script.reply(frame, { sessionId: "real", configOptions });
    const output = session.output[Symbol.asyncIterator]();
    const next = async () => (await output.next()).value as AgentOutput;
    return { session, script, frame, next };
  };
  onTestFinished(() => {
    sessions.forEach((s) => s.close());
    scripts.forEach((s) => s.child.emit("close", 0, null));
    rmSync(home, { recursive: true, force: true });
  });
  return { home, clock, warn, scripts, api, open, router, started };
}

const full = { sandbox: "danger-full-access", approval: "never", preset: "danger-full-access" };
const readOnly = { sandbox: "read-only", approval: "ask", preset: "read-only" };

function parsePatch(script: Script) {
  return parse(script.patch, {
    customTags: [
      { tag: "tag:yaml.org,2002:js", resolve: (value: string) => ({ __jsExpr: value }) },
    ],
  }) as {
    id?: string;
    disabled?: boolean;
    insert?: { id: string; config?: { __jsExpr?: string } }[];
  }[];
}

function applyPatch(script: Script, effective = full, config?: object) {
  const events = new Map<string, ((arg: unknown) => void)[]>();
  const services = {
    permissionPresets: {
      set(session: typeof effective, mode: string) {
        session.preset = mode;
        session.sandbox = mode;
        session.approval = mode === "danger-full-access" ? "never" : "ask";
      },
      current: (session: typeof effective) => session.preset,
    },
    sandboxPolicy: {
      resolve: ({ session }: { session: typeof effective }) => ({ mode: session.sandbox }),
    },
    approval: { overrideOf: (session: typeof effective) => session.approval },
  };
  const boot = {
    readProfilePatches: (_: string, profile: { overlays: unknown[] }) => [
      ...(config ? [{ id: "llm-pi-ai", config }] : []),
      ...profile.overlays,
    ],
    composeEntries: ([rows]: unknown[]) => rows,
    interpolate: (_: unknown, value: unknown) => value,
  };
  const rows = parse(script.patch, {
    customTags: [
      { tag: "tag:yaml.org,2002:js", resolve: (value: string) => ({ __jsExpr: value }) },
    ],
  }) as {
    id?: string;
    config?: Record<string, unknown>;
    insert?: { id: string; name?: string; config?: Record<string, unknown> }[];
  }[];
  const ctx = {
    profileContext: { installAnchor: "/bin", overlays: rows },
    on: (event: string, listener: (arg: unknown) => void) => {
      events.set(event, [...(events.get(event) ?? []), listener]);
    },
    get: (name: keyof typeof services) => services[name],
    headlessStartup: { task: script.args.at(-1) },
  };
  const scope = {
    ctx,
    process: {
      env: { ...script.env, DSH_PERMISSION_MODE: script.mode },
      execPath: "/node",
      getBuiltinModule: () => ({ createRequire: () => () => boot, execFileSync: () => "" }),
    },
  };
  const evaluate = (value: unknown) =>
    value && typeof value === "object" && "__jsExpr" in value
      ? runInNewContext(String(value.__jsExpr), scope)
      : value;
  for (const row of rows) {
    if (row.insert) {
      for (const entry of row.insert) {
        if (entry.config && "__jsExpr" in entry.config) entry.config = evaluate(entry.config);
      }
    } else if (row.config !== undefined) {
      if ("__jsExpr" in row.config) row.config = evaluate(row.config);
      else for (const [key, value] of Object.entries(row.config)) row.config[key] = evaluate(value);
    }
  }
  return {
    rows,
    services,
    create: (origin?: string) => {
      const session = { ...effective, header: { origin } };
      for (const listener of events.get("agent/created") ?? []) listener({ agent: { session } });
      return session;
    },
  };
}

it("再開した主の会話に現在の権限を適用し、サブエージェントの権限は保つ", async () => {
  const { open } = fixture();
  const { script } = await open({ resume: true, sessionId: "real" });
  const { create } = applyPatch(script);
  expect(create("subagent")).toEqual({ ...full, header: { origin: "subagent" } });
  expect(create()).toEqual({ ...readOnly, header: { origin: undefined } });
});

it.each(["sandbox", "approval", "preset"] as const)(
  "現在の設定と %s が違うままなら指示を送る前にセッションの作成を断る",
  async (key) => {
    const { open } = fixture();
    const { script } = await open();
    const { create, services } = applyPatch(script);
    services.permissionPresets.set = (session) =>
      Object.assign(session, readOnly, { [key]: full[key] });
    expect(() => create()).toThrow("DeepSeek Harness の許可の設定を適用できませんでした。");
  },
);

const init: AgentOutput = {
  kind: "init",
  sessionId: "real",
  model: "1017",
  modelDisplayName: "1017 (Spark)",
  fast: false,
  thinking: null,
  plugins: [],
  pluginErrors: [],
};
const effort = { kind: "effort", level: "low" };
const start = { kind: "message_start", parentToolUseId: null };
const end = {
  kind: "turn_end",
  subtype: "success",
  durationMs: 0,
  apiDurationMs: 90,
  usage: { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 },
  costUsd: null,
  contextWindows: {},
  fast: false,
  permissionDenials: 0,
  terminalReason: null,
};
const text = { text: "/dev-triage", images: [] };
const reply = (id: string, optionId: string) => ({
  jsonrpc: "2.0",
  id,
  result: { outcome: { outcome: "selected", optionId } },
});
const toolResult = (id: string, content: string, diff: unknown = null, isError = false) => ({
  kind: "tool_result",
  uuid: id + ":result",
  toolUseId: id,
  content,
  isError,
  images: [],
  omittedImages: 0,
  diff,
  parentToolUseId: null,
});

it("一覧は現在値だけの既定の接続先を外し、キーを設定した接続先と Spark を順に返す", async () => {
  const { router, scripts, home } = fixture();
  expect((await router.models("dsh"))._unsafeUnwrap()).toEqual([
    { id: "1017", displayName: "1017 (Spark)", apiProvider: "spark", isDefault: true },
    { id: "beam", displayName: "Beam", apiProvider: "ollama-cloud", isDefault: true },
  ]);
  const probe = scripts[0]!;
  expect(probe.writes.map(({ jsonrpc, method, params }) => ({ jsonrpc, method, params }))).toEqual([
    {
      jsonrpc: "2.0",
      method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: {} },
    },
    {
      jsonrpc: "2.0",
      method: "session/new",
      params: { cwd: join(home, "dsh/probe"), mcpServers: [] },
    },
  ]);
  expect(applyPatch(probe).rows).toEqual([
    {
      id: "llm-pi-ai",
      config: { providers: { "ollama-cloud": { apiKeyEnv: "OLLAMA_CLOUD_API_KEY" } } },
    },
  ]);
  expect(probe.signals).toEqual(["SIGTERM"]);
  expect(readdirSync(join(home, "dsh"))).toEqual(["probe"]);
});

it("コマンド、書き換えの差分、確定した発言と使用量を通知順に記録する", async () => {
  const { clock, open } = fixture();
  const { session, script, frame, next } = await open({ permissionMode: "acceptEdits" });
  expect(applyPatch(script).create()).toEqual({
    sandbox: "workspace-write",
    approval: "ask",
    preset: "workspace-write",
    header: { origin: undefined },
  });
  expect([script.mode, frame.method]).toEqual(["workspace-write", "session/new"]);
  session.send({ ...text, images: [{ data: Buffer.from("image"), mediaType: "image/png" }] });
  const prompt = await script.next();
  expect([prompt.method, prompt.params]).toEqual([
    "session/prompt",
    {
      sessionId: "real",
      prompt: [
        { type: "text", text: "/dev-triage" },
        { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
      ],
    },
  ]);
  script.update(use("a", "bash", { command: "ls", timeout: 4 }));
  script.update(result("a", "completed", "one", "two"));
  script.update(use("b", "write", { file_path: "memo", content: "abc" }));
  script.update(result("b", "completed", "ok"));
  script.update(use("c", "edit", { file_path: "memo", old_string: "abc", new_string: "def" }));
  script.update(result("c", "completed", "ok"));
  for (const [kind, body] of [
    ["thought", "思考"],
    ["message", "完"],
    ["message", "了"],
  ])
    script.update({
      sessionUpdate: `agent_${kind}_chunk`,
      messageId: "m",
      content: { type: "text", text: body },
    });
  script.update({ sessionUpdate: "usage_update", size: 1000, used: 52 });
  await clock.advance(25);
  script.reply(prompt, { stopReason: "end_turn" });
  const expected = [
    init,
    effort,
    start,
    {
      kind: "tool_use",
      uuid: "a:tool",
      toolUseId: "a",
      name: "Bash",
      input: { command: "ls" },
      parentToolUseId: null,
    },
    toolResult("a", "onetwo"),
    {
      kind: "tool_use",
      uuid: "b:tool",
      toolUseId: "b",
      name: "Write",
      input: { file_path: "memo", content: "abc" },
      parentToolUseId: null,
    },
    toolResult("b", "ok", { path: "memo", change: "create", content: "abc", hunks: [] }),
    {
      kind: "tool_use",
      uuid: "c:tool",
      toolUseId: "c",
      name: "Edit",
      input: { file_path: "memo", old_string: "abc", new_string: "def" },
      parentToolUseId: null,
    },
    toolResult("c", "ok", {
      path: "memo",
      change: "update",
      hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-abc", "+def"] }],
    }),
    { kind: "assistant_text", uuid: "m:text:0", parentToolUseId: null, text: "完" },
    { kind: "assistant_text", uuid: "m:text:1", parentToolUseId: null, text: "了" },
    { kind: "context_usage", model: "1017", tokens: 52 },
    { ...end, durationMs: 25, apiDurationMs: 115, contextWindows: { "1017": 1000 } },
  ];
  expect(await Promise.all(expected.map(next))).toEqual(expected);
});

it("画像を返す tool_call_update は画像を画像のブロックに写し、表示できるようにする", async () => {
  const { open } = fixture();
  const { session, script, next } = await open();
  session.send(text);
  const prompt = await script.next();
  const png = Buffer.from("png-data");
  script.update(use("img", "read_image", { file_path: "/tmp/shot.png" }));
  script.update(resultWithImage("img", "image/png", png));
  script.reply(prompt, { stopReason: "end_turn" });
  const outputs: AgentOutput[] = [];
  for (let i = 0; i < 10; i++) {
    const output = await next();
    outputs.push(output);
    if (output?.kind === "turn_end") break;
  }
  expect(outputs[3]).toMatchObject({
    kind: "tool_use",
    name: "read_image",
    input: { file_path: "/tmp/shot.png" },
  });
  expect(outputs[4]).toEqual({
    ...toolResult("img", "<path>shot.png</path>"),
    images: [{ mediaType: "image/png", data: png }],
  });
});

it("毎回確認する設定では開発者の判断を待ち、書き込みを拒否すると差分を記録しない", async () => {
  const { open } = fixture();
  let decide = () => {};
  const onPermission = vi.fn<OpenParams["onPermission"]>(
    () =>
      new Promise((resolve) => {
        decide = () => resolve({ behavior: "deny", message: "不可" });
      }),
  );
  const { session, script, next } = await open({ onPermission });
  session.send(text);
  const prompt = await script.next();
  const input = { file_path: "memo", content: "abc" };
  script.update(use("w", "write", { ...input, justification: "メモの保存" }));
  script.permission("w");
  await new Promise((resolve) => setImmediate(resolve));
  expect([script.mode, onPermission.mock.calls, script.writes.at(-1)]).toEqual([
    "read-only",
    [[{ requestId: "w", toolName: "Write", input, reason: "メモの保存", fromSubagent: false }]],
    prompt,
  ]);
  decide();
  expect(await script.next()).toEqual(reply("permission", "reject-once"));
  script.update(result("w", "failed", "denied"));
  script.reply(prompt, { stopReason: "end_turn" });
  expect((await Promise.all(Array.from({ length: 6 }, next))).slice(-2)).toEqual([
    toolResult("w", "denied", null, true),
    { ...end, permissionDenials: 1 },
  ]);
});

it.each([
  { resume: false, level: "" },
  { resume: true, level: "low" },
])(
  "指示の前に推論の強度を max にして、応答の値を知らせる (再開=$resume)",
  async ({ resume, level }) => {
    const { open } = fixture();
    const { session, script, next } = await open(
      { resume, sessionId: "real" },
      selections(spark, level, ["", "low", "max"]),
    );
    session.send(text);
    const change = await script.next();
    expect([change.method, change.params]).toEqual([
      "session/set_config_option",
      { sessionId: "real", configId: "reasoning_effort", value: "max" },
    ]);
    script.reply(change, { configOptions: selections(spark, "max") });
    expect(await next()).toEqual(init);
    expect(await next()).toEqual({ kind: "effort", level: "max" });
    expect((await script.next()).method).toBe("session/prompt");
  },
);

it.each([
  { level: "max", options: selections(spark, "max") },
  { level: "low", options: selections(spark, "low") },
  { level: null, options: selections(spark).filter(({ id }) => id !== "reasoning_effort") },
])("すでに max か max を選べないときは $level のまま指示を送る", async ({ level, options }) => {
  const { open } = fixture();
  const { session, script, next } = await open({}, options);
  session.send(text);
  expect((await script.next()).method).toBe("session/prompt");
  expect(await next()).toEqual(init);
  expect(await next()).toEqual({ kind: "effort", level });
});

it("停止は許可の保留を取り消し、開き直した同じ会話にモデルを切り替えて続きを送る", async () => {
  const { open, clock } = fixture();
  const first = await open({ onPermission: () => new Promise(() => {}) });
  first.session.send(text);
  const prompt = await first.script.next();
  first.script.update(use("b", "bash", { command: "ls" }));
  first.script.permission("b");
  await clock.advance(8);
  await first.session.interrupt();
  const cancel = await Promise.all([first.script.next(), first.script.next()]);
  expect(cancel).toEqual(
    expect.arrayContaining([
      { jsonrpc: "2.0", id: "permission", result: { outcome: { outcome: "cancelled" } } },
      { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "real" } },
    ]),
  );
  first.script.reply(prompt, { stopReason: "cancelled" });
  expect((await Promise.all(Array.from({ length: 5 }, first.next))).at(-1)).toEqual({
    ...end,
    durationMs: 8,
    apiDurationMs: 98,
    subtype: "error_during_execution",
  });
  first.session.close();
  const resumed = await open({ resume: true, sessionId: "real", apiProvider: "ollama-cloud" });
  resumed.session.send({ text: "続き", images: [] });
  const change = await resumed.script.next();
  expect([resumed.frame.method, resumed.frame.params, change.method, change.params]).toEqual([
    "session/resume",
    { sessionId: "real", cwd: params.cwd, mcpServers: [relay] },
    "session/set_config_option",
    { sessionId: "real", configId: "model", value: ollama },
  ]);
  resumed.script.reply(change, { configOptions: selections(ollama, "", ["", "max"]) });
  const setEffort = await resumed.script.next();
  expect([setEffort.method, setEffort.params]).toEqual([
    "session/set_config_option",
    { sessionId: "real", configId: "reasoning_effort", value: "max" },
  ]);
  resumed.script.reply(setEffort, { configOptions: selections(ollama, "max") });
  expect(await resumed.next()).toEqual({ ...init, model: "beam", modelDisplayName: "Beam" });
  const nextPrompt = await resumed.script.next();
  expect(nextPrompt.params).toEqual({
    sessionId: "real",
    prompt: [{ type: "text", text: "続き" }],
  });
  resumed.script.reply(nextPrompt, { stopReason: "end_turn" });
  await Promise.all(Array.from({ length: 3 }, resumed.next));
  const switched = resumed.session.setApiProvider!("spark", null);
  const switchedFrame = await resumed.script.next();
  expect(switchedFrame.params).toEqual({ sessionId: "real", configId: "model", value: spark });
  resumed.script.reply(switchedFrame, { configOptions: selections(spark) });
  expect((await switched).isOk()).toBe(true);
  expect(await resumed.next()).toEqual(init);
});

const relay = {
  name: "sukuna",
  command: "/node",
  args: ["/relay.mjs"],
  env: [
    { name: "SUKUNA_TIMELINE_SOCKET", value: "socket" },
    { name: "SUKUNA_TIMELINE_TOKEN", value: "session-token" },
  ],
};
it("質問・issue・計画を同じ中継で実行元の会話に渡し、アプリのツールだけ許可を省く", async () => {
  const { open, api } = fixture();
  const handler = vi.fn(async () => ({ text: "応答", isError: false }));
  const appTools = ["ask_developer", "report_conversation_stage", "timeline_tasks"].map((name) => ({
    name,
    input: { value: z.string() },
    description: name,
    alwaysLoad: true,
    handler,
  }));
  const onPermission = vi.fn<OpenParams["onPermission"]>(async () => ({ behavior: "allow" }));
  const { session, script, frame } = await open({ appTools, onPermission });
  expect(frame.params).toEqual({ cwd: params.cwd, mcpServers: [relay] });
  const call = async (name: string) =>
    api.request("/timeline-mcp/tools", {
      method: "POST",
      headers: { "x-sukuna-timeline-token": "session-token" },
      body: JSON.stringify({ name, arguments: { value: name } }),
    });
  session.send(text);
  await script.next();
  for (const { name } of appTools) {
    script.update(use(name, "mcp__sukuna__" + name, { value: name }));
    script.permission(name);
    expect(await script.next()).toEqual(reply("permission", "allow-once"));
    expect(await (await call(name)).json()).toEqual({
      isError: false,
      content: [{ type: "text", text: "応答" }],
      structuredContent: { sukunaAccepted: true },
    });
  }
  expect(handler.mock.calls).toEqual(appTools.map(({ name }) => [{ value: name }, params.context]));
  script.update(use("foreign", "mcp__other__test", {}));
  script.permission("foreign");
  expect(await script.next()).toEqual(reply("permission", "allow-once"));
  expect(onPermission.mock.calls).toEqual([
    [{ requestId: "foreign", toolName: "mcp__other__test", input: {}, fromSubagent: false }],
  ]);
  session.close();
  expect((await call("report_conversation_stage")).status).toBe(401);
});

const completion = {
  agent: "dsh",
  apiProvider: "spark",
  model: "small",
  system: "題名を作る",
  prompt: "READMEを直す",
  title: "題名",
  purpose: "title",
} as const;
it("題名は同じ接続先のヘッドレスで作り、最後のステップのトークン数を返す", async () => {
  const { router, home, started } = fixture();
  const result = router.complete(completion);
  const script = await started();
  const profile = { providers: { spark: { models: ["1017"] } }, retries: 4 };
  const { rows, create } = applyPatch(script, full, profile);
  expect(create()).toEqual({ ...readOnly, header: { origin: undefined } });
  expect([script.mode, script.cwd, script.args, rows]).toEqual([
    "read-only",
    join(home, "dsh/once"),
    [
      "/node",
      "/clone/apps/cli/lib/bin.js",
      "--profile",
      "headless",
      "--patch",
      join(home, "dsh/patch-2.yml"),
      "--json",
      "題名を作る\n\nREADMEを直す",
    ],
    [
      {
        id: "llm-pi-ai",
        config: {
          ...profile,
          providers: {
            ...profile.providers,
            "ollama-cloud": { apiKeyEnv: "OLLAMA_CLOUD_API_KEY" },
          },
        },
      },
      {
        id: "agent-default-model",
        config: { provider: "spark", model: "1017", reasoningEffort: "low" },
      },
      {
        id: "headless-runner",
        config: { task: "題名を作る\n\nREADMEを直す", json: true, permissionMode: "read-only" },
      },
    ],
  ]);
  for (const count of [10, 20])
    script.emit({
      type: "status",
      phase: "step_end",
      usage: { inputTokens: count, outputTokens: 3 },
    });
  script.emit({ type: "final", text: "READMEの修正" });
  script.child.emit("close", 0, null);
  expect((await result)._unsafeUnwrap()).toEqual({
    text: "READMEの修正",
    model: "1017",
    usage: {
      inputTokens: 20,
      outputTokens: 3,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
    costUsd: null,
  });
  expect(readdirSync(join(home, "dsh")).sort()).toEqual(["once", "probe"]);
});
it.each(["中断", "期限切れ"])(
  "ヘッドレスの%sでプロセスを止め、5 秒後に残っていれば強制終了する",
  async (kind) => {
    const { router, clock, started } = fixture();
    const controller = new AbortController();
    const result = router.complete({ ...completion, signal: controller.signal });
    const script = await started();
    if (kind === "中断") controller.abort();
    else await clock.advance(60000);
    expect([(await result).isErr(), script.signals]).toEqual([true, ["SIGTERM"]]);
    await clock.advance(4999);
    expect(script.signals).toEqual(["SIGTERM"]);
    await clock.advance(1);
    expect(script.signals).toEqual(["SIGTERM", "SIGKILL"]);
  },
);

it("一覧取得が 8 秒で終わらなければプロセスを止める", async () => {
  const { router, clock, started } = fixture(false);
  const result = router.models("dsh");
  const probe = await started();
  await clock.advance(8000);
  expect([(await result)._unsafeUnwrapErr(), probe.signals]).toEqual([
    { message: "8 秒たっても届きませんでした" },
    ["SIGTERM"],
  ]);
});

it.each([true, false])(
  "ランタイムのディレクトリの有無 (%s) でプリセットとスキルの置き場所を決める",
  async (current) => {
    const { open, home } = fixture();
    const root = join(home, "version");
    const path = current ? join(root, "dsh") : root;
    const harness = runtimeHarness(
      { name: "test", path: root, version: "1", commit: "a".repeat(40), preparedAt: 0 },
      "dsh",
      (dir) => current && dir === path,
    );
    const preset = join(path, "presets.patch.yml");
    mkdirSync(join(path, "skills/one"), { recursive: true });
    writeFileSync(join(path, "skills/one/SKILL.md"), "---\nname: one\ndescription: 実装\n---\n");
    writeFileSync(preset, "[]");
    const config = { providers: { "ollama-cloud": { apiKeyEnv: "CUSTOM" } } };
    const { session, script, next } = await open({ harness, permissionMode: "bypassPermissions" });
    const { rows, create } = applyPatch(script, readOnly, config);
    expect(create()).toEqual({ ...full, header: { origin: undefined } });
    expect([script.mode, script.args, rows]).toEqual([
      "danger-full-access",
      [
        "/node",
        "/clone/apps/cli/lib/bin.js",
        "--profile",
        "acp",
        ...(current ? ["--patch", preset] : []),
        "--patch",
        join(home, "dsh/patch-2.yml"),
      ],
      [
        { id: "llm-pi-ai", config },
        { id: "acp", config: { provider: "spark", model: "1017" } },
        { id: "skill-filesystem", config: { customSkillDirs: [join(path, "skills")] } },
        {
          id: "system-prompt",
          config: {
            personaPrefix: "You are a coding agent powered by the {{model}} model.",
            personaSuffix: "説明 { { {name}}}",
          },
        },
        { id: "tool-todo", disabled: true },
        {
          insert: [
            { id: "dsh-reminders", name: "@deepseek-ai/dsh-cordis-client-runner", config: {} },
          ],
        },
      ],
    ]);
    expect(await next()).toEqual({ ...init, plugins: [harness] });
    expect(await session.commands()).toEqual([{ name: "one", description: "実装" }]);
  },
);
it("スキルの候補は最寄りのプロジェクト、ハーネス、ホームの順で同名をまとめ、起動しない", async () => {
  const { router, home, scripts } = fixture();
  const root = join(home, "project");
  mkdirSync(join(root, ".git"), { recursive: true });
  const paths = ["project/.dsh", "project/.agents", "version/dsh", ".dsh", ".agents"];
  for (const [i, dir] of paths.entries()) {
    for (const name of [String(i), String(i + 1)]) {
      const path = join(home, dir, "skills", name);
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, "SKILL.md"),
        `---\nname: skill-${name}\ndescription: >-\n  ${dir}\n---\n`,
      );
    }
  }
  const result = await router.commands({
    agent: "dsh",
    cwd: join(root, "src"),
    harness: { name: "x", path: join(home, "version/dsh"), version: null },
  });
  expect([scripts, result._unsafeUnwrap()]).toEqual([
    [],
    [paths[0], ...paths].map((description, i) => ({ name: "skill-" + i, description })),
  ]);
});
const skill = (root: string, name: string, description: string) => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(
    join(root, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n`,
  );
};
const plugin = (root: string, market: string, name: string, version: string) => {
  const path = join(root, ".claude/plugins/cache", market, name, version);
  return { path, skills: join(path, "skills") };
};

it("Claude Code のプラグインのスキルを、一覧と実行の両方の置き場所に足す", async () => {
  const { router, home, open } = fixture();
  const installed = plugin(home, "market", "frontend-design", "1.1.1");
  skill(installed.skills, "frontend-design", "作り込み");
  mkdirSync(join(home, ".agents/skills/ux-heuristics"), { recursive: true });
  writeFileSync(
    join(home, ".agents/skills/ux-heuristics/SKILL.md"),
    "---\nname: ux-heuristics\ndescription: 評価\n---\n",
  );
  const commands = await router.commands({ agent: "dsh", cwd: home });
  const { script, next } = await open();
  const { rows } = applyPatch(script, readOnly);
  const row = rows.find(({ id }) => id === "skill-filesystem");
  expect({ commands: commands._unsafeUnwrap(), dirs: row?.config?.customSkillDirs }).toEqual({
    commands: [
      { name: "ux-heuristics", description: "評価" },
      { name: "frontend-design", description: "作り込み" },
    ],
    dirs: [installed.skills],
  });
  expect(await next()).toEqual({ ...init, plugins: [] });
});

it("キャッシュにある版のうち、古い印の付いた版は読まず、スキルの無い版も置き場所にしない", async () => {
  const { router, home } = fixture();
  const current = plugin(home, "market", "skill-creator", "1.0.0");
  const older = plugin(home, "market", "skill-creator", "0.9.0");
  const empty = plugin(home, "market", "lsp", "1.0.0");
  for (const { skills, description } of [
    { skills: current.skills, description: "新しい" },
    { skills: older.skills, description: "古い" },
  ]) {
    skill(skills, "skill-creator", description);
  }
  writeFileSync(join(older.path, ".orphaned_at"), "1796451481517");
  mkdirSync(empty.path, { recursive: true });
  const commands = await router.commands({ agent: "dsh", cwd: home });
  expect(commands._unsafeUnwrap()).toEqual([{ name: "skill-creator", description: "新しい" }]);
});
it("プロバイダーが候補に無ければ会話を開かず理由を伝える", async () => {
  const { router, scripts } = fixture();
  await router.models("dsh");
  const session = router.open({ ...params, apiProvider: "deepseek-cloud", model: "flash" });
  await expect(session.output[Symbol.asyncIterator]().next()).rejects.toThrow(
    "DeepSeek Harness で DeepSeek Cloud を使えません。キーが未設定か、DeepSeek Harness の設定にありません。",
  );
  expect(scripts.map((s) => s.writes.map((w) => w.method))).toEqual([
    ["initialize", "session/new"],
  ]);
});
it("指示の JSON-RPC エラーは理由を出して番を失敗にし、同じ実行に次の指示を送れる", async () => {
  const { open } = fixture();
  const { session, script, next } = await open();
  session.send(text);
  const prompt = await script.next();
  script.emit({
    id: prompt.id,
    jsonrpc: "2.0",
    error: { code: -32000, message: "画像を読めません" },
  });
  expect(await Promise.all(Array.from({ length: 5 }, next))).toEqual([
    init,
    effort,
    start,
    { kind: "assistant_error", error: "画像を読めません" },
    { ...end, subtype: "error_during_execution", terminalReason: "api_error" },
  ]);
  session.send(text);
  expect((await script.next()).method).toBe("session/prompt");
});
it.each(["stdout", "stderr"] as const)(
  "%s の読み取りに失敗したら、終了通知が重なっても番の失敗と停止を一度だけ伝える",
  async (stream) => {
    const { open } = fixture();
    const { session, script, next } = await open();
    session.send(text);
    await script.next();
    script.child[stream].emit("error", new Error("read ECONNRESET"));
    script.child.emit("close", 1, null);
    script.child[stream].emit("error", new Error("late error"));
    expect(script.signals).toEqual(["SIGTERM"]);
    expect(await Promise.all(Array.from({ length: 5 }, next))).toEqual([
      init,
      effort,
      start,
      { ...end, subtype: "error_during_execution" },
      undefined,
    ]);
  },
);

it("壊れた行は読み飛ばし、番の途中の切断で失敗と末尾の標準エラーを残して実行を閉じる", async () => {
  const { open, warn } = fixture();
  const { session, script, next } = await open();
  session.send(text);
  await script.next();
  script.child.stdout.write("{bad\n");
  script.child.stderr.write("first\nlast: session-token Authorization: Bearer private-value\n");
  script.child.emit("close", 1, null);
  expect(await Promise.all(Array.from({ length: 5 }, next))).toEqual([
    init,
    effort,
    start,
    { ...end, subtype: "error_during_execution" },
    undefined,
  ]);
  expect(warn.mock.calls).toEqual([
    ["DeepSeek Harness の行を読めませんでした。", params.context],
    ["last: [REDACTED] Authorization: Bearer [REDACTED]", params.context],
  ]);
});

it("プロファイルだけにある Spark の定義を一時ファイルに転記せず、一覧に Ollama Cloud のキー名を足す", async () => {
  const { home, router, scripts } = fixture();
  mkdirSync(join(home, ".dsh/profiles/acp"), { recursive: true });
  writeFileSync(
    join(home, ".dsh/profiles/acp/cordis.patch.yml"),
    "- id: llm-pi-ai\n  config:\n    providers:\n      spark: {baseURL: private-url, headers: {Authorization: private-value}}\n",
  );
  await router.models("dsh");
  const script = scripts[0]!;
  const spark = { baseURL: "private-url", headers: { Authorization: "private-value" } };
  const { rows } = applyPatch(script, full, { providers: { spark } });
  expect([rows, /private-url|private-value/.test(script.patch)]).toEqual([
    [
      {
        id: "llm-pi-ai",
        config: { providers: { spark, "ollama-cloud": { apiKeyEnv: "OLLAMA_CLOUD_API_KEY" } } },
      },
    ],
    false,
  ]);
});

it("認証情報を含む起動エラーは中継トークンと API キーを隠し、失効した中継を拒否する", async () => {
  const { router, api, started } = fixture();
  const session = router.open(params);
  const script = await started();
  const frame = await script.next();
  script.emit({
    jsonrpc: "2.0",
    id: frame.id,
    error: { message: "失敗 session-token apiKey=test-key", code: -32000 },
  });
  await expect(session.output[Symbol.asyncIterator]().next()).rejects.toThrow(
    "失敗 [REDACTED] apiKey=[REDACTED]",
  );
  expect(
    (
      await api.request("/timeline-mcp/tools", {
        headers: { "x-sukuna-timeline-token": "session-token" },
      })
    ).status,
  ).toBe(401);
});

it("モデルを指定済みの会話は一覧取得用の空のセッションを作らない", async () => {
  const { open, scripts } = fixture();
  const { next } = await open({ model: "1017" });
  expect([await next(), scripts.map((s) => s.cwd)]).toEqual([init, [params.cwd]]);
});

it("一覧を共有している間に題名の生成を中断したら、一覧を待たずに終了しほかの取得は続く", async () => {
  const { router, started, scripts } = fixture(false);
  const controller = new AbortController();
  const result = router.complete({ ...completion, signal: controller.signal });
  const probe = await started();
  const frame = await probe.next();
  const other = router.models("dsh");
  controller.abort(new Error("中断しました"));
  const finished = await Promise.race([
    result,
    new Promise<null>((resolve) => setImmediate(() => resolve(null))),
  ]);
  probe.reply(frame, { sessionId: "probe", configOptions: selections(cloud) });
  expect([finished?._unsafeUnwrapErr(), (await other).isOk(), scripts.length]).toEqual([
    { message: "中断しました" },
    true,
    1,
  ]);
});

it("会話の設定の層で組み込みの計画ツールを無効にし、催促の処理の行と環境変数を渡す", async () => {
  const { open } = fixture();
  const { script } = await open();
  const rows = parsePatch(script);
  expect(rows).toContainEqual({ id: "tool-todo", disabled: true });
  expect(rows.flatMap((row) => row.insert ?? []).map(({ id }) => id)).toEqual(["dsh-reminders"]);
  expect([
    script.env.SUKUNA_REMINDERS_SOCKET,
    script.env.SUKUNA_REMINDERS_TOKEN,
    script.env.SUKUNA_REMINDERS_ENTRY,
  ]).toEqual(["socket", "session-token", "/relay/dsh-reminder-relay.mjs"]);
});

it.each(["probe", "headless"] as const)(
  "%s の起動の層には催促の処理の行を書かず、催促の環境変数も渡さない",
  async (kind) => {
    const { router, scripts } = fixture();
    if (kind === "probe") await router.models("dsh");
    else {
      const result = router.complete(completion);
      const script = scripts[0]!;
      script.emit({ type: "final", text: "x" });
      script.child.emit("close", 0, null);
      await result;
    }
    const [script] = scripts;
    const rows = parsePatch(script!);
    expect(rows.flatMap((row) => row.insert ?? []).map(({ id }) => id)).toEqual([]);
    expect([
      script!.env.SUKUNA_REMINDERS_SOCKET,
      script!.env.SUKUNA_REMINDERS_TOKEN,
      script!.env.SUKUNA_REMINDERS_ENTRY,
    ]).toEqual([undefined, undefined, undefined]);
  },
);

function loadReminders(script: Script, answer: (args: string[]) => string) {
  const expression = parsePatch(script)
    .flatMap((row) => row.insert ?? [])
    .find(({ id }) => id === "dsh-reminders")?.config?.__jsExpr;
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const calls: {
    entry: string;
    args: string[];
    session: string | undefined;
    timeout: number | undefined;
  }[] = [];
  const ctx = {
    profileContext: { installAnchor: "/bin" },
    on: (event: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(event, handler);
    },
  };
  const process = {
    env: {
      SUKUNA_REMINDERS_SOCKET: script.env.SUKUNA_REMINDERS_SOCKET,
      SUKUNA_REMINDERS_TOKEN: script.env.SUKUNA_REMINDERS_TOKEN,
      SUKUNA_REMINDERS_ENTRY: script.env.SUKUNA_REMINDERS_ENTRY,
    },
    execPath: "/node",
    getBuiltinModule: (name: string) =>
      name === "node:child_process"
        ? {
            execFileSync: (
              _command: string,
              args: string[],
              options: { env: Record<string, string>; timeout?: number },
            ) => {
              calls.push({
                entry: args[0]!,
                args: args.slice(1),
                session: options.env.SUKUNA_REMINDERS_SESSION,
                timeout: options.timeout,
              });
              return answer(args.slice(1));
            },
          }
        : { createRequire: () => () => ({ createUserMessage: (input: object) => input }) },
  };
  runInNewContext(expression!, { ctx, process });
  return { handlers, calls };
}

it("催促の処理は主の AI のステップの始まりとツールの終わりを尋ね、返った文を補足に付ける", async () => {
  const { open } = fixture();
  const { script } = await open();
  const { handlers, calls } = loadReminders(script, (args) =>
    args[0] === "tool" ? "計画を書いてください" : "",
  );
  const main = { id: "main", header: {} };
  const sub = { id: "sub", header: { origin: "subagent" } };
  const created = handlers.get("agent/created")!;
  created({ agent: { session: main } });
  created({ agent: { session: sub } });
  const event = handlers.get("session/event")!;
  event(main, { type: "step/start" });
  event(sub, { type: "step/start" });
  event(main, { type: "step/end" });
  const post = handlers.get("tools/post-execute")! as (
    exec: object,
    result: object,
    next: () => Promise<object>,
  ) => Promise<object>;
  const downstream = { kind: "accept" };
  expect(
    await post(
      { name: "bash", callId: "call-1", agent: { session: main } },
      { isError: false },
      async () => downstream,
    ),
  ).toEqual({
    kind: "accept",
    additionalContexts: [
      {
        content: [{ type: "text", text: "計画を書いてください" }],
        source: { kind: "dsh-reminders", form: "notice", summary: "計画を書いてください" },
      },
    ],
  });
  expect(
    await post(
      { name: "mcp__sukuna__timeline_tasks", callId: "call-2", agent: { session: main } },
      { isError: true },
      async () => downstream,
    ),
  ).toMatchObject({ additionalContexts: [{ content: [{ text: "計画を書いてください" }] }] });
  expect(
    await post(
      { name: "bash", callId: "call-3", agent: { session: main } },
      { isError: false },
      async () => ({ kind: "block" }),
    ),
  ).toMatchObject({ kind: "block" });
  expect(
    await post(
      { name: "bash", callId: "call-4", agent: { session: sub } },
      { isError: false },
      async () => downstream,
    ),
  ).toEqual(downstream);
  const entry = "/relay/dsh-reminder-relay.mjs";
  expect(calls).toEqual([
    { entry, args: ["request"], session: "main", timeout: 6000 },
    { entry, args: ["tool", "bash", "call-1", "ok"], session: "main", timeout: 6000 },
    {
      entry,
      args: ["tool", "mcp__sukuna__timeline_tasks", "call-2", "error"],
      session: "main",
      timeout: 6000,
    },
    { entry, args: ["tool", "bash", "call-3", "error"], session: "main", timeout: 6000 },
  ]);
});

it("催促の答えが無いときはツールの結果をそのまま返す", async () => {
  const { open } = fixture();
  const { script } = await open();
  const { handlers } = loadReminders(script, () => "");
  const main = { id: "main", header: {} };
  handlers.get("agent/created")!({ agent: { session: main } });
  const post = handlers.get("tools/post-execute")! as (
    exec: object,
    result: object,
    next: () => Promise<object>,
  ) => Promise<object>;
  const downstream = { kind: "accept" };
  expect(
    await post(
      { name: "bash", callId: "call-1", agent: { session: main } },
      { isError: false },
      async () => downstream,
    ),
  ).toEqual(downstream);
});

async function dshRunner() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const app = new Hono();
  let token = 0;
  const bridge = createTimelineMcp(
    join(home, "runner.sock"),
    "/relay.mjs",
    "/node",
    () => `token-${++token}`,
  );
  bridge.register(app);
  const clock = new ManualClock(1000);
  const scripts: Script[] = [];
  const dsh = new DshAcp({
    clock,
    node: "/node",
    home,
    stateDir: home,
    env: { HOME: home },
    id: () => String(scripts.length + 1),
    dshPath: () => "/clone",
    timelineMcp: bridge,
    reminderRelay: "/relay/dsh-reminder-relay.mjs",
    warn: () => {},
    previousDuration: () => 0,
    models: () => router.models("dsh"),
    cachedModels: () => router.cachedDshModels(),
    spawn: (options) => {
      const script = new Script(options, false, true);
      scripts.push(script);
      return script.child;
    },
  });
  const other = new ScriptedAgent({ rules: [] });
  const router: AgentRouter = new AgentRouter(other, other, clock, dsh, () => "/clone");
  database.db
    .insert(projects)
    .values({
      workspaceId: "w",
      id: "p",
      name: "project",
      path: home,
      defaultBranch: "main",
      agent: "dsh",
      apiProvider: "spark",
      model: "1017",
    })
    .run();
  const runner = await startRunnerApp({
    database,
    clock,
    agent: router,
    environment: testEnvironment(home),
    log: () => {},
  });
  const remind = async (token: string, body: object) => {
    const response = await app.request("/dsh/reminders", {
      method: "POST",
      headers: { "x-sukuna-timeline-token": token },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const start = async () => {
    const { conversationId: id } = (
      await runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "計画の催促",
        cwd: home,
        message: "作業を始める",
      })
    )._unsafeUnwrap();
    const conversation = () =>
      scripts.find((s) => parsePatch(s).some((row) => row.id === "tool-todo"));
    await expect.poll(() => conversation()).toBeDefined();
    const script = conversation()!;
    await expect.poll(() => runner.runtime.store.get(id)?.sessionId).toBe("real");
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("working");
    await script.next();
    return { id, script, token: script.env.SUKUNA_REMINDERS_TOKEN! };
  };
  const close = async () => {
    for (const script of scripts) {
      for (const frame of script.writes)
        if (frame.method === "session/prompt") script.reply(frame, { stopReason: "cancelled" });
    }
    await runner.shutdown();
    scripts.forEach((s) => s.child.emit("close", 0, null));
    database.close();
    removeTempHome(home);
  };
  return { home, database, runner, scripts, remind, start, close, bridge };
}

const noPlanReminder =
  "この会話には sukuna の計画がまだありません。複数の手順がある作業では計画を書いてください。";
const stalePlanReminder =
  "sukuna の計画がしばらく更新されていません。作業の進み具合を計画に反映してください。";

it("working の会話で計画が無ければ催促の文が返り、次のツールでは返さない", async () => {
  const f = await dshRunner();
  try {
    const { token } = await f.start();
    const ask = (body: object) => f.remind(token, { sessionId: "real", ...body });
    expect(await ask({ event: "request" })).toEqual({ status: 200, body: { text: null } });
    expect(await ask({ event: "tool", name: "bash", callId: "c1", succeeded: true })).toEqual({
      status: 200,
      body: { text: noPlanReminder },
    });
    expect(await ask({ event: "tool", name: "bash", callId: "c2", succeeded: true })).toEqual({
      status: 200,
      body: { text: null },
    });
  } finally {
    await f.close();
  }
});

it("会話を閉じたら催促の一時トークンを失効させ、同じトークンの催促を拒否する", async () => {
  const f = await dshRunner();
  try {
    const { id, script, token } = await f.start();
    expect(await f.remind(token, { sessionId: "real", event: "request" })).toEqual({
      status: 200,
      body: { text: null },
    });
    const closed = script.writes.find((frame) => frame.method === "session/prompt");
    expect(closed?.method).toBe("session/prompt");
    script.reply(closed!, { stopReason: "end_turn" });
    await expect.poll(() => f.runner.runtime.store.get(id)?.runState).toBe("idle");
    await f.runner.runtime.release(id);
    expect(await f.remind(token, { sessionId: "real", event: "request" })).toEqual({
      status: 401,
      body: { error: "実行が見つかりません。" },
    });
  } finally {
    await f.close();
  }
});

it("計画のある会話では直後に計画ツールの成功が無い限り 8 回の要求まで催促が返らない", async () => {
  const f = await dshRunner();
  try {
    const { id, script, token } = await f.start();
    script.update(
      use("plan", "mcp__sukuna__timeline_tasks", { ops: [{ op: "add", id: "t1", title: "手順" }] }),
    );
    script.update(result("plan", "completed", "ok"));
    await expect
      .poll(() => f.runner.runtime.store.readTimelineSnapshot((r) => r.timelinePlan(id)).length)
      .toBeGreaterThan(0);
    const ask = (body: object) => f.remind(token, { sessionId: "real", ...body });
    for (let i = 1; i <= 7; i++) {
      await ask({ event: "request" });
      expect(
        await ask({ event: "tool", name: "bash", callId: `b${i}`, succeeded: true }),
        `${i}`,
      ).toEqual({ status: 200, body: { text: null } });
    }
    await ask({ event: "request" });
    expect(await ask({ event: "tool", name: "bash", callId: "b8", succeeded: true })).toEqual({
      status: 200,
      body: { text: stalePlanReminder },
    });
    expect(await ask({ event: "tool", name: "bash", callId: "b9", succeeded: true })).toEqual({
      status: 200,
      body: { text: null },
    });
  } finally {
    await f.close();
  }
});

const subagentMeta = (meta: Record<string, unknown>) => ({ _meta: { acpSubagent: meta } });
const subagentStart = (meta: Record<string, unknown> = {}) => ({
  ...use("subagent:s1", "subagent", {
    description: "issue #151 の実装",
    agent_preset: "dev-impl-implementer",
  }),
  ...subagentMeta({
    id: "s1",
    runId: "r1",
    callId: "subagent:s1",
    parentToolUseId: "subagent:s1",
    description: "issue #151 の実装",
    subagentType: "dev-impl-implementer",
    prompt: "issue #151 を実装して",
    started: { prompt: null, prompt_truncated: false },
    ...meta,
  }),
});
const subagentEnd = (meta: Record<string, unknown> = {}) => ({
  sessionUpdate: "tool_call_update",
  toolCallId: "subagent:s1",
  status: "completed",
  ...subagentMeta({
    id: "s1",
    runId: "r1",
    callId: "subagent:s1",
    parentToolUseId: "subagent:s1",
    ended: {
      status: "completed",
      summary: "実装しました",
      usage: { durationMs: 1500, toolUses: 2 },
    },
    ...meta,
  }),
});

it("_meta.acpSubagent 付きの知らせを流すと、サブエージェントの一覧に並び、頼まれたこと・発言とツールの実行・報告が記録される", async () => {
  const f = await dshRunner();
  try {
    const { id, script } = await f.start();
    script.update(use("subagent:s1", "subagent", { description: "issue #151 の実装" }));
    script.update(result("subagent:s1", "completed", "started subagent dev-impl-implementer"));
    script.update(subagentStart());
    script.update({
      sessionUpdate: "agent_message_chunk",
      messageId: "m1",
      content: { type: "text", text: "調べます" },
      ...subagentMeta({ id: "s1", runId: "r1", parentToolUseId: "subagent:s1" }),
    });
    script.update({
      ...use("subagent:s1:c1", "bash", { command: "ls" }),
      ...subagentMeta({ id: "s1", runId: "r1", parentToolUseId: "subagent:s1" }),
    });
    script.update({
      ...result("subagent:s1:c1", "completed", "a.ts"),
      ...subagentMeta({ id: "s1", runId: "r1", parentToolUseId: "subagent:s1" }),
    });
    script.update(subagentEnd());
    await expect.poll(() => f.runner.runtime.store.events(id).at(-1)?.type).toBe("subagent_ended");
    const events = f.runner.runtime.store
      .events(id)
      .map((e, i) => ({ ...e, seq: i + 1, createdAt: 1000 + i }));
    const [subagent] = collectSubagents(events);
    expect(subagent).toMatchObject({
      description: "issue #151 の実装",
      subagentType: "dev-impl-implementer",
      status: "completed",
      toolUses: 1,
      runs: [
        {
          started: {
            payload: {
              prompt: "issue #151 を実装して",
              prompt_truncated: false,
              tool_use_id: "subagent:s1",
              background: true,
              run_id: "r1",
            },
          },
          end: {
            payload: {
              status: "completed",
              summary: "実装しました",
              usage: { total_tokens: 0, tool_uses: 2, duration_ms: 1500 },
            },
          },
        },
      ],
    });
    expect(subagent!.runs[0]!.records.map((e) => e.type)).toEqual([
      "assistant_text",
      "tool_use",
      "tool_result",
    ]);
  } finally {
    await f.close();
  }
});

it("_meta.acpSubagent 付きの終わりの知らせの ended.usage が所要時間とツールの回数になる", async () => {
  const { open } = fixture();
  const { session, script, next } = await open();
  session.send(text);
  const prompt = await script.next();
  script.update(use("subagent:s1", "subagent", { description: "issue #151 の実装" }));
  script.update(result("subagent:s1", "completed", "started subagent dev-impl-implementer"));
  script.update(subagentStart());
  script.update(subagentEnd());
  script.reply(prompt, { stopReason: "end_turn" });
  const outputs: AgentOutput[] = [];
  for (let i = 0; i < 20; i++) {
    const output = await next();
    outputs.push(output);
    if (output?.kind === "turn_end") break;
  }
  expect(
    outputs.filter((o) => o.kind === "subagent_started" || o.kind === "subagent_ended"),
  ).toEqual([
    {
      kind: "subagent_started",
      uuid: "s1:subagent_started:r1",
      taskId: "s1",
      runId: "r1",
      toolUseId: "subagent:s1",
      background: true,
      description: "issue #151 の実装",
      subagentType: "dev-impl-implementer",
      prompt: "issue #151 を実装して",
    },
    {
      kind: "subagent_ended",
      uuid: "s1:subagent_ended:r1",
      taskId: "s1",
      runId: "r1",
      status: "completed",
      summary: "実装しました",
      usage: { totalTokens: 0, toolUses: 2, durationMs: 1500 },
    },
  ]);
});

it("_meta.acpSubagent を送らない dsh ではサブエージェントは一覧に並ばず、会話の本文に起動の行だけが残る", async () => {
  const f = await dshRunner();
  try {
    const { id, script } = await f.start();
    script.update(use("subagent:s1", "subagent", { description: "issue #151 の実装" }));
    script.update(result("subagent:s1", "completed", "started subagent dev-impl-implementer"));
    await expect
      .poll(() => f.runner.runtime.store.events(id).some((e) => e.type === "tool_result"))
      .toBe(true);
    const events = f.runner.runtime.store
      .events(id)
      .map((e, i) => ({ ...e, seq: i + 1, createdAt: 1000 + i }));
    expect(
      events.filter((e) => e.type === "tool_use" || e.type === "tool_result").map((e) => e.payload),
    ).toEqual([
      {
        tool_use_id: "subagent:s1",
        name: "Agent",
        input: { description: "issue #151 の実装" },
        parent_tool_use_id: null,
      },
      {
        tool_use_id: "subagent:s1",
        is_error: false,
        content: "started subagent dev-impl-implementer",
        truncated: false,
        bytes: 37,
      },
    ]);
    expect(collectSubagents(events)).toEqual([]);
  } finally {
    await f.close();
  }
});
