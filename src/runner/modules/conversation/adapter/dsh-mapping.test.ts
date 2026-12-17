import { expect, it } from "vite-plus/test";
import { DshMapping, mapTool } from "./dsh-mapping";

it.each([
  ["read", { file_path: "README", offset: 4 }, { name: "Read", input: { file_path: "README" } }],
  [
    "grep",
    { pattern: "TODO", path: "src", glob: "*.ts" },
    { name: "Grep", input: { pattern: "TODO", path: "src" } },
  ],
  ["glob", { pattern: "*.ts", path: "." }, { name: "Glob", input: { pattern: "*.ts" } }],
  ["read_image", { file_path: "a.png" }, { name: "read_image", input: { file_path: "a.png" } }],
  ["apply_patch", { patch: "diff" }, { name: "apply_patch", input: { patch: "diff" } }],
] as const)("dsh の %s を会話に記録する名前と引数に写す", (name, input, expected) => {
  expect(mapTool(name, input)).toEqual(expected);
});

it("tool_call_update の画像のブロックを tool_result の images に写し、読めない画像は omittedImages に数える", () => {
  const mapping = new DshMapping("model");
  mapping.update({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "read_image",
    rawInput: {},
  });
  const png = Buffer.from("png");
  const result = mapping.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "completed",
    content: [
      { type: "content", content: { type: "text", text: "<path>a.png</path>" } },
      {
        type: "content",
        content: { type: "image", data: png.toString("base64"), mimeType: "image/png" },
      },
      { type: "content", content: { type: "image", data: "not-base64!!", mimeType: "image/png" } },
      {
        type: "content",
        content: { type: "image", data: png.toString("base64"), mimeType: "image/svg+xml" },
      },
      { type: "content", content: { type: "image", data: "", mimeType: "image/png" } },
      { type: "content", content: { type: "text", text: "done" } },
    ],
  });
  expect(result).toEqual({
    kind: "tool_result",
    uuid: "c1:result",
    toolUseId: "c1",
    parentToolUseId: null,
    isError: false,
    content: "<path>a.png</path>done",
    images: [{ mediaType: "image/png", data: png }],
    omittedImages: 3,
    diff: null,
  });
});

it("画像を含まない tool_call_update は従来どおり content だけを写す", () => {
  const mapping = new DshMapping("model");
  mapping.update({
    sessionUpdate: "tool_call",
    toolCallId: "b1",
    title: "bash",
    rawInput: { command: "ls" },
  });
  expect(
    mapping.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "b1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "ok" } }],
    }),
  ).toEqual({
    kind: "tool_result",
    uuid: "b1:result",
    toolUseId: "b1",
    parentToolUseId: null,
    isError: false,
    content: "ok",
    images: [],
    omittedImages: 0,
    diff: null,
  });
});

it("dsh の subagent ツールを Agent に写し、引数をそのまま入れる", () => {
  expect(
    mapTool("subagent", { description: "issue #151 の実装", agent_preset: "dev-impl-implementer" }),
  ).toEqual({
    name: "Agent",
    input: { description: "issue #151 の実装", agent_preset: "dev-impl-implementer" },
  });
});

const subagentMeta = (meta: Record<string, unknown>) => ({ _meta: { acpSubagent: meta } });
const subagentStartedUpdate = (meta: Record<string, unknown> = {}) => ({
  sessionUpdate: "tool_call",
  toolCallId: "subagent:s1",
  title: "subagent",
  kind: "other",
  status: "in_progress",
  ...subagentMeta({
    id: "s1",
    runId: "r1",
    callId: "launch-1",
    parentToolUseId: "launch-1",
    description: "issue #151 の実装",
    subagentType: "dev-impl-implementer",
    prompt: "issue #151 を実装して",
    started: { prompt: null, prompt_truncated: false },
    ...meta,
  }),
});
const subagentEndedUpdate = (meta: Record<string, unknown> = {}) => ({
  sessionUpdate: "tool_call_update",
  toolCallId: "subagent:s1",
  status: "completed",
  ...subagentMeta({
    id: "s1",
    runId: "r1",
    callId: "launch-1",
    parentToolUseId: "launch-1",
    ended: {
      status: "completed",
      summary: "実装しました",
      usage: { durationMs: 1500, toolUses: 3 },
    },
    ...meta,
  }),
});

it("_meta.acpSubagent 付きの始まりの tool_call は background_task と subagent_started に写す", () => {
  const mapping = new DshMapping("model");
  mapping.update({
    sessionUpdate: "tool_call",
    toolCallId: "launch-1",
    title: "subagent",
    rawInput: { description: "issue #151 の実装" },
  });
  expect(mapping.update(subagentStartedUpdate())).toEqual([
    {
      kind: "background_task",
      taskId: "s1",
      running: true,
      toolUseId: "launch-1",
      parentTaskId: null,
    },
    {
      kind: "subagent_started",
      uuid: "s1:subagent_started:r1",
      taskId: "s1",
      runId: "r1",
      toolUseId: "launch-1",
      background: true,
      description: "issue #151 の実装",
      subagentType: "dev-impl-implementer",
      prompt: "issue #151 を実装して",
    },
  ]);
});

it("始まりの知らせの依頼の文は _meta.acpSubagent 直下の prompt から写す", () => {
  const mapping = new DshMapping("model");
  const started = subagentStartedUpdate({ prompt: "issue #151 を実装して" });
  (started._meta.acpSubagent as Record<string, unknown>).started = {
    prompt: "別の文",
    prompt_truncated: false,
  };
  expect(mapping.update(started)).toContainEqual(
    expect.objectContaining({ kind: "subagent_started", prompt: "issue #151 を実装して" }),
  );
});

it("始まりの知らせの依頼の文は直下の prompt が無ければ null にする", () => {
  const mapping = new DshMapping("model");
  const started = subagentStartedUpdate({ prompt: undefined });
  (started._meta.acpSubagent as Record<string, unknown>).started = {
    prompt: "issue #151 を実装して",
    prompt_truncated: false,
  };
  expect(mapping.update(started)).toContainEqual(
    expect.objectContaining({ kind: "subagent_started", prompt: null }),
  );
});

it("始まりの parentToolUseId が主の会話の subagent の起動でなければ background は偽にする", () => {
  const mapping = new DshMapping("model");
  mapping.update({
    sessionUpdate: "tool_call",
    toolCallId: "subagent:outer:call-1",
    title: "subagent",
    rawInput: { prompt: "孫を作る" },
    ...subagentMeta({ id: "outer", runId: "ro", parentToolUseId: "launch-0" }),
  });
  expect(
    mapping.update(
      subagentStartedUpdate({
        callId: "subagent:outer:call-1",
        parentToolUseId: "subagent:outer:call-1",
      }),
    ),
  ).toEqual([
    {
      kind: "background_task",
      taskId: "s1",
      running: true,
      toolUseId: "subagent:outer:call-1",
      parentTaskId: null,
    },
    {
      kind: "subagent_started",
      uuid: "s1:subagent_started:r1",
      taskId: "s1",
      runId: "r1",
      toolUseId: "subagent:outer:call-1",
      background: false,
      description: "issue #151 の実装",
      subagentType: "dev-impl-implementer",
      prompt: "issue #151 を実装して",
    },
  ]);
});

it("_meta.acpSubagent 付きの途中の知らせは parentToolUseId を付け、uuid に subagent:<id>: を付ける", () => {
  const mapping = new DshMapping("model");
  const meta = { id: "s1", runId: "r1", parentToolUseId: "launch-1" };
  const text = mapping.update({
    sessionUpdate: "agent_message_chunk",
    messageId: "m",
    content: { type: "text", text: "調べます" },
    ...subagentMeta(meta),
  });
  const call = mapping.update({
    sessionUpdate: "tool_call",
    toolCallId: "subagent:s1:c1",
    title: "bash",
    rawInput: { command: "ls" },
    ...subagentMeta(meta),
  });
  const result = mapping.update({
    sessionUpdate: "tool_call_update",
    toolCallId: "subagent:s1:c1",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "ok" } }],
    ...subagentMeta(meta),
  });
  expect([text, call, result]).toEqual([
    {
      kind: "assistant_text",
      uuid: "subagent:s1:m:text:0",
      text: "調べます",
      parentToolUseId: "launch-1",
    },
    {
      kind: "tool_use",
      uuid: "subagent:s1:subagent:s1:c1:tool",
      toolUseId: "subagent:s1:c1",
      name: "Bash",
      input: { command: "ls" },
      parentToolUseId: "launch-1",
    },
    {
      kind: "tool_result",
      uuid: "subagent:s1:subagent:s1:c1:result",
      toolUseId: "subagent:s1:c1",
      parentToolUseId: "launch-1",
      isError: false,
      content: "ok",
      images: [],
      omittedImages: 0,
      diff: null,
    },
  ]);
});

it("_meta.acpSubagent 付きの終わりの tool_call_update は background_task と subagent_ended に写す", () => {
  const mapping = new DshMapping("model");
  expect(
    mapping.update(
      subagentEndedUpdate({
        ended: {
          status: "failed",
          summary: "失敗しました",
          usage: { durationMs: 2500, toolUses: 4 },
        },
      }),
    ),
  ).toEqual([
    {
      kind: "background_task",
      taskId: "s1",
      running: false,
      toolUseId: "launch-1",
      parentTaskId: null,
    },
    {
      kind: "subagent_ended",
      uuid: "s1:subagent_ended:r1",
      taskId: "s1",
      runId: "r1",
      status: "failed",
      summary: "失敗しました",
      usage: { totalTokens: 0, toolUses: 4, durationMs: 2500 },
    },
  ]);
});

it("_meta.acpSubagent 付きの usage_update と agent_thought_chunk は写さない", () => {
  const mapping = new DshMapping("model");
  const meta = { id: "s1", runId: "r1", parentToolUseId: "launch-1" };
  expect([
    mapping.update({ sessionUpdate: "usage_update", used: 10, size: 100, ...subagentMeta(meta) }),
    mapping.update({
      sessionUpdate: "agent_thought_chunk",
      messageId: "m",
      content: { type: "text", text: "思考" },
      ...subagentMeta(meta),
    }),
  ]).toEqual([undefined, undefined]);
});

it("_meta.acpSubagent 付きの子の edit は子のツールの実行から差分を作る", () => {
  const mapping = new DshMapping("model");
  const meta = { id: "s1", runId: "r1", parentToolUseId: "launch-1" };
  mapping.update({
    sessionUpdate: "tool_call",
    toolCallId: "subagent:s1:e1",
    title: "edit",
    rawInput: { file_path: "memo", old_string: "abc", new_string: "def" },
    ...subagentMeta(meta),
  });
  expect(
    mapping.update({
      sessionUpdate: "tool_call_update",
      toolCallId: "subagent:s1:e1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "ok" } }],
      ...subagentMeta(meta),
    }),
  ).toEqual({
    kind: "tool_result",
    uuid: "subagent:s1:subagent:s1:e1:result",
    toolUseId: "subagent:s1:e1",
    parentToolUseId: "launch-1",
    isError: false,
    content: "ok",
    images: [],
    omittedImages: 0,
    diff: {
      path: "memo",
      change: "update",
      hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-abc", "+def"] }],
    },
  });
});
