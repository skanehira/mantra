import { describe, expect, it } from "vite-plus/test";
import { mapSdkMessage, createTurnUsageTracker } from "./sdk-message-mapping";
import { outputEvents, toolResultEvents } from "../domain/event-mapping";

it("モデル利用のない Claude のローカルコマンドを通常の成功と区別する", () => {
  const result = {
    type: "result",
    subtype: "success",
    duration_api_ms: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    modelUsage: {},
  };
  expect(mapSdkMessage(result)).toMatchObject([{ kind: "turn_end", localOnly: true }]);
  expect(
    mapSdkMessage({ ...result, usage: { ...result.usage, cache_read_input_tokens: 12 } })[0],
  ).not.toHaveProperty("localOnly");
});
import { classifyStop } from "../../../../shared/conversation/stop-reason";

const usage = {
  input_tokens: 10,
  output_tokens: 20,
  cache_creation_input_tokens: 30,
  cache_read_input_tokens: 40,
};

describe("SDK の出力の変換", () => {
  it.each([
    {
      result: { subtype: "error_during_execution", errors: ["The server is overloaded"] },
      detail: { errorDetail: "The server is overloaded" },
    },
    {
      result: { subtype: "success", result: "Model unavailable", api_error_status: 503 },
      detail: { errorDetail: "Model unavailable", apiErrorStatus: 503 },
    },
  ])("APIエラーの結果から原因を取り出す ($result.subtype)", ({ result, detail }) => {
    expect(
      mapSdkMessage({ type: "result", is_error: true, terminal_reason: "api_error", ...result }),
    ).toMatchObject([{ kind: "turn_end", terminalReason: "api_error", ...detail }]);
  });

  it.each(
    [
      "MCP result",
      [{ type: "text", text: "MCP result" }],
      { content: [{ type: "text", text: "Agent result" }], totalTokens: 10 },
      { type: "update", filePath: "invalid", structuredPatch: "unknown" },
      { type: "unknown", filePath: "a.ts", structuredPatch: [] },
      { structuredPatch: [] },
    ].map((value) => [value]),
  )("ツール固有の結果 %j があっても正常な tool_result を残す", (toolResult) => {
    expect(
      mapSdkMessage({
        type: "user",
        uuid: "mcp",
        tool_use_result: toolResult,
        message: { content: [{ type: "tool_result", tool_use_id: "tool", content: "saved" }] },
      }),
    ).toEqual([
      {
        kind: "tool_result",
        uuid: "mcp:result:0",
        toolUseId: "tool",
        isError: false,
        content: "saved",
        images: [],
        omittedImages: 0,
        diff: null,
        parentToolUseId: null,
      },
    ]);
  });

  it("画像を含む結果は文字のブロックだけを本文にし、base64 の対象の形式の画像だけを取り出して、ほかの画像を数える", () => {
    const png = Buffer.from("png-bytes");
    expect(
      mapSdkMessage({
        type: "user",
        uuid: "shot",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool",
              content: [
                { type: "text", text: "Took a screenshot." },
                {
                  type: "image",
                  source: { type: "base64", media_type: "image/png", data: png.toString("base64") },
                },
                { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
                {
                  type: "image",
                  source: { type: "base64", media_type: "image/bmp", data: "Qk0=" },
                },
                { type: "text", text: "Saved." },
              ],
            },
          ],
        },
      }),
    ).toEqual([
      {
        kind: "tool_result",
        uuid: "shot:result:0",
        toolUseId: "tool",
        isError: false,
        content: "Took a screenshot.\nSaved.",
        images: [{ mediaType: "image/png", data: png }],
        omittedImages: 2,
        diff: null,
        parentToolUseId: null,
      },
    ]);
  });

  it("画像を含まない配列の結果は、配列を JSON の文字にしたまま残す", () => {
    const content = [{ type: "text", text: '{"issue":{"number":43}}' }];
    expect(
      mapSdkMessage({
        type: "user",
        uuid: "mcp",
        message: { content: [{ type: "tool_result", tool_use_id: "tool", content }] },
      }),
    ).toEqual([
      {
        kind: "tool_result",
        uuid: "mcp:result:0",
        toolUseId: "tool",
        isError: false,
        content: JSON.stringify(content),
        images: [],
        omittedImages: 0,
        diff: null,
        parentToolUseId: null,
      },
    ]);
  });

  it.each(["edit"] as const)("%s の差分を全hunk合計5000行で切る", (change) => {
    for (const count of [5000, 5001])
      for (const parts of [[count], [3000, count - 3000]]) {
        const hunks = parts.map((length, index) => ({
          old_start: index + 1,
          old_lines: length,
          new_start: index + 1,
          new_lines: length,
          lines: Array.from({ length }, (_, line) => `+${index}:${line}`),
        }));
        const expectedHunks =
          parts.length === 1
            ? [{ ...hunks[0], lines: hunks[0].lines.slice(0, 5000) }]
            : [hunks[0], { ...hunks[1], lines: hunks[1].lines.slice(0, 2000) }];
        const output = outputEvents({
          kind: "tool_result",
          uuid: "r",
          toolUseId: "t",
          isError: false,
          content: "ok",
          images: [],
          omittedImages: 0,
          parentToolUseId: null,
          diff: { path: "a.ts", change, hunks },
        });
        expect(output).toEqual([
          {
            type: "tool_result",
            sdkUuid: "r",
            payload: {
              tool_use_id: "t",
              is_error: false,
              content: "ok",
              bytes: 2,
              truncated: false,
            },
          },
          {
            type: "diff",
            sdkUuid: "r:diff",
            payload: {
              tool_use_id: "t",
              path: "a.ts",
              change,
              hunks: expectedHunks,
              truncated: count > 5000,
            },
          },
        ]);
      }
    const first = {
      old_start: 1,
      old_lines: 5001,
      new_start: 1,
      new_lines: 5001,
      lines: Array.from({ length: 5001 }, () => "+x"),
    };
    expect(
      outputEvents({
        kind: "tool_result",
        uuid: "r",
        toolUseId: "t",
        isError: false,
        content: "ok",
        images: [],
        omittedImages: 0,
        parentToolUseId: null,
        diff: { path: "a.ts", change, hunks: [first, { ...first, lines: ["+later"] }] },
      }),
    ).toEqual([
      {
        type: "tool_result",
        sdkUuid: "r",
        payload: { tool_use_id: "t", is_error: false, content: "ok", bytes: 2, truncated: false },
      },
      {
        type: "diff",
        sdkUuid: "r:diff",
        payload: {
          tool_use_id: "t",
          path: "a.ts",
          change,
          hunks: [{ ...first, lines: first.lines.slice(0, 5000) }],
          truncated: true,
        },
      },
    ]);
  });
  it("発言・ツール・サブエージェントの発言・番の終わりを順に写す", () => {
    expect(
      mapSdkMessage({
        type: "assistant",
        uuid: "a",
        parent_tool_use_id: "parent",
        message: {
          content: [
            { type: "text", text: "実行します" },
            { type: "tool_use", id: "t", name: "Edit", input: { file_path: "a.ts" } },
          ],
        },
      }),
    ).toEqual([
      { kind: "assistant_text", uuid: "a:text:0", text: "実行します", parentToolUseId: "parent" },
      {
        kind: "tool_use",
        uuid: "a:tool:1",
        toolUseId: "t",
        name: "Edit",
        input: { file_path: "a.ts" },
        parentToolUseId: "parent",
      },
    ]);
    expect(
      mapSdkMessage({
        type: "result",
        subtype: "success",
        usage,
        total_cost_usd: 0.12,
        duration_ms: 123,
        permission_denials: [{ tool: "Bash" }],
      }),
    ).toEqual([
      {
        kind: "turn_end",
        subtype: "success",
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          cacheCreationInputTokens: 30,
          cacheReadInputTokens: 40,
        },
        model: null,
        durationMs: 123,
        apiDurationMs: 0,
        contextWindows: {},
        fast: false,
        permissionDenials: 1,
        terminalReason: null,
      },
    ]);
    expect(mapSdkMessage({ type: "unknown" })).toEqual([]);
  });

  it.each(["edit", "update", "create"])(
    "%s のツール結果を差分とともに保存用の形へ写す",
    (change) => {
      const source = {
        type: "user",
        uuid: "r",
        message: {
          content: [{ type: "tool_result", tool_use_id: "t", content: "ok", is_error: false }],
        },
        tool_use_result: {
          type: change,
          filePath: "a.ts",
          content: "new",
          structuredPatch: [
            { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-old", "+new"] },
          ],
        },
      };
      const output = mapSdkMessage(source);
      expect(output.flatMap(outputEvents)).toEqual([
        {
          type: "tool_result",
          sdkUuid: "r:result:0",
          payload: { tool_use_id: "t", is_error: false, content: "ok", truncated: false, bytes: 2 },
        },
        {
          type: "diff",
          sdkUuid: "r:result:0:diff",
          payload: {
            tool_use_id: "t",
            path: "a.ts",
            change,
            hunks:
              change === "create"
                ? []
                : [
                    {
                      old_start: 1,
                      old_lines: 1,
                      new_start: 1,
                      new_lines: 1,
                      lines: ["-old", "+new"],
                    },
                  ],
            ...(change === "create" ? { content: "new" } : {}),
            truncated: false,
          },
        },
      ]);
    },
  );

  it("大きいツール結果・入力・差分を UTF-8 と行の上限で切る", () => {
    const result = outputEvents({
      kind: "tool_result",
      uuid: "r",
      toolUseId: "t",
      isError: false,
      content: "あ".repeat(30000),
      images: [],
      omittedImages: 0,
      parentToolUseId: null,
      diff: {
        path: "new",
        change: "create",
        hunks: [],
        content: Array.from({ length: 5001 }, () => "x").join("\n"),
      },
    });
    expect(result).toEqual([
      {
        type: "tool_result",
        sdkUuid: "r",
        payload: {
          tool_use_id: "t",
          is_error: false,
          content: "あ".repeat(21845),
          truncated: true,
          bytes: 90000,
        },
      },
      {
        type: "diff",
        sdkUuid: "r:diff",
        payload: {
          tool_use_id: "t",
          path: "new",
          change: "create",
          hunks: [],
          content: Array.from({ length: 5000 }, () => "x").join("\n"),
          truncated: true,
        },
      },
    ]);
    expect(
      outputEvents({
        kind: "tool_use",
        uuid: "u",
        toolUseId: "t",
        name: "Bash",
        input: { nested: ["a".repeat(16385)] },
        parentToolUseId: null,
      }),
    ).toEqual([
      {
        type: "tool_use",
        sdkUuid: "u",
        payload: {
          tool_use_id: "t",
          name: "Bash",
          input: { nested: ["a".repeat(16384)] },
          parent_tool_use_id: null,
        },
      },
    ]);
  });
});

describe("ツールの結果の画像の保存", () => {
  const megabytes5 = 5 * 1024 * 1024;
  const result = (images: { mediaType: string; data: Buffer }[], omittedImages = 0) =>
    ({
      kind: "tool_result",
      uuid: "r",
      toolUseId: "t",
      isError: false,
      content: "Took a screenshot.",
      images,
      omittedImages,
      diff: null,
      parentToolUseId: null,
    }) as const;
  const saved = () => {
    const calls: { mediaType: string; bytes: number }[] = [];
    return {
      calls,
      save: (image: { mediaType: string; data: Buffer }) => {
        calls.push({ mediaType: image.mediaType, bytes: image.data.length });
        return { id: `img-${calls.length}`, mediaType: image.mediaType };
      },
    };
  };
  const payload = (extra: object) => ({
    type: "tool_result",
    sdkUuid: "r",
    payload: {
      tool_use_id: "t",
      is_error: false,
      content: "Took a screenshot.",
      truncated: false,
      bytes: 18,
      ...extra,
    },
  });

  it.each([
    { name: "ちょうど 5 MB の画像は保存する", bytes: megabytes5, kept: true },
    { name: "5 MB を 1 バイト超える画像は保存しない", bytes: megabytes5 + 1, kept: false },
  ])("$name", async ({ bytes, kept }) => {
    const target = saved();
    expect(
      await toolResultEvents(
        result([{ mediaType: "image/png", data: Buffer.alloc(bytes) }]),
        target.save,
      ),
    ).toEqual([
      payload(
        kept ? { images: [{ id: "img-1", media_type: "image/png" }] } : { omitted_images: 1 },
      ),
    ]);
    expect(target.calls).toEqual(kept ? [{ mediaType: "image/png", bytes }] : []);
  });

  it("20 枚目までを保存し、21 枚目からは保存せずに数える", async () => {
    const target = saved();
    const images = Array.from({ length: 21 }, () => ({
      mediaType: "image/webp",
      data: Buffer.from("x"),
    }));
    expect(await toolResultEvents(result(images), target.save)).toEqual([
      payload({
        images: Array.from({ length: 20 }, (_, index) => ({
          id: `img-${index + 1}`,
          media_type: "image/webp",
        })),
        omitted_images: 1,
      }),
    ]);
  });
});

describe("停止理由", () => {
  it.each([
    ["rejected", null, null, "usage_limit", "usage_limited"],
    ["rejected", null, "credits_required", "credits_required", "failed"],
    ["rejected", "allowed", null, null, "idle"],
    ["rejected", "allowed_warning", null, null, "idle"],
    ["allowed", null, null, null, "idle"],
  ] as const)(
    "利用枠 %s と超過分 %s とエラー %s を判定する",
    (status, overageStatus, errorCode, reason, state) => {
      expect(
        classifyStop(
          { subtype: "success", terminalReason: null },
          {
            kind: "rate_limit",
            status,
            overageStatus,
            errorCode,
            resetsAt: 123,
            rateLimitType: null,
            utilization: null,
            raw: {},
          },
          null,
          null,
        ),
      ).toEqual({
        state,
        stopped:
          reason === null
            ? null
            : { reason, ...(reason === "usage_limit" ? { resets_at: 123000 } : {}) },
      });
    },
  );
});

it("init の plugins と plugin_errors を写し、version と path が無ければ null にする", () => {
  expect(
    mapSdkMessage({
      type: "system",
      subtype: "init",
      session_id: "session",
      model: "claude-opus-5-5",
      plugins: [
        {
          name: "harness",
          path: "/state/harness/versions/abc",
          source: "harness@inline",
          version: "0.1.0",
        },
        { name: "other", path: "/plugins/other", source: "other@market" },
      ],
      plugin_errors: [
        { plugin: "broken", type: "load", message: "読めません", path: "/plugins/broken" },
        { plugin: "lost", type: "load", message: "見つかりません" },
      ],
    }),
  ).toEqual([
    {
      kind: "init",
      sessionId: "session",
      model: "claude-opus-5-5",
      modelDisplayName: null,
      thinking: null,
      fast: false,
      plugins: [
        { name: "harness", path: "/state/harness/versions/abc", version: "0.1.0" },
        { name: "other", path: "/plugins/other", version: null },
      ],
      pluginErrors: [
        { path: "/plugins/broken", message: "読めません" },
        { path: null, message: "見つかりません" },
      ],
    },
  ]);
});

it("init・逐次出力・利用枠とバックグラウンドの見本を写す", () => {
  expect(
    mapSdkMessage({
      type: "system",
      subtype: "init",
      session_id: "session",
      model: "claude-opus-5-5",
      fast_mode_state: "on",
      slash_commands: ["dev-spec"],
      skills: ["dev-spec", "test"],
    }),
  ).toEqual([
    {
      kind: "init",
      sessionId: "session",
      model: "claude-opus-5-5",
      modelDisplayName: null,
      thinking: null,
      fast: true,
      plugins: [],
      pluginErrors: [],
    },
  ]);
  expect(
    mapSdkMessage({
      type: "stream_event",
      parent_tool_use_id: null,
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "途中" } },
    }),
  ).toEqual([{ kind: "text_delta", text: "途中", parentToolUseId: null }]);
  expect(
    mapSdkMessage({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [{ task_id: "one" }, { task_id: "two" }],
    }),
  ).toEqual([
    { kind: "background_task", taskId: "one", running: true, toolUseId: null, parentTaskId: null },
    { kind: "background_task", taskId: "two", running: true, toolUseId: null, parentTaskId: null },
    {
      kind: "background_tasks",
      tasks: [
        {
          taskId: "one",
          taskType: "",
          subagentType: null,
          parentTaskId: null,
          description: "",
          ambient: false,
        },
        {
          taskId: "two",
          taskType: "",
          subagentType: null,
          parentTaskId: null,
          description: "",
          ambient: false,
        },
      ],
    },
  ]);
  const rate = {
    type: "rate_limit_event",
    rate_limit_info: {
      status: "rejected",
      resetsAt: 123,
      overageStatus: "denied",
      errorCode: "credits_required",
      rateLimitType: "seven_day",
      utilization: 0.82,
    },
  };
  expect(mapSdkMessage(rate)).toEqual([
    {
      kind: "rate_limit",
      status: "rejected",
      resetsAt: 123,
      overageStatus: "denied",
      errorCode: "credits_required",
      rateLimitType: "seven_day",
      utilization: 0.82,
      raw: rate,
    },
  ]);
});

describe("ステータスラインの値の見本", () => {
  it("サブエージェントでない発言の使用トークンは、入力・キャッシュの作成・キャッシュの読み取りの和を、発言のモデルと一緒に写す", () => {
    expect(
      mapSdkMessage({
        type: "assistant",
        uuid: "a",
        parent_tool_use_id: null,
        message: {
          id: "ordinary",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "はい" }],
          usage: {
            input_tokens: 2,
            output_tokens: 500,
            cache_creation_input_tokens: 30_000,
            cache_read_input_tokens: 121_998,
          },
        },
      }),
    ).toEqual([
      { kind: "assistant_text", uuid: "a:text:0", text: "はい", parentToolUseId: null },
      { kind: "context_usage", model: "claude-opus-5-5", tokens: 152_000 },
    ]);
  });

  it("サブエージェントの発言は親ツールと発言の ID を結びつける", () => {
    expect(
      mapSdkMessage({
        type: "assistant",
        uuid: "a",
        parent_tool_use_id: "parent",
        message: {
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "はい" }],
          id: "msg1",
          usage: {
            input_tokens: 2,
            output_tokens: 5,
            cache_creation_input_tokens: 7,
            cache_read_input_tokens: 9,
          },
        },
      }),
    ).toEqual([
      { kind: "assistant_text", uuid: "a:text:0", text: "はい", parentToolUseId: "parent" },
      { kind: "subagent_message", parentToolUseId: "parent", messageId: "msg1" },
    ]);
  });

  it("番の終わりの API を待った時間、モデルごとのコンテキストの大きさ、fast mode を写す", () => {
    expect(
      mapSdkMessage({
        type: "result",
        subtype: "success",
        usage,
        total_cost_usd: 3.57,
        duration_ms: 1000,
        duration_api_ms: 397_000,
        fast_mode_state: "on",
        modelUsage: {
          "claude-opus-5-5": { contextWindow: 1_000_000, costUSD: 3 },
          "claude-haiku-5": { contextWindow: 200_000, costUSD: 0.57 },
        },
      }),
    ).toEqual([
      {
        kind: "turn_end",
        subtype: "success",
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          cacheCreationInputTokens: 30,
          cacheReadInputTokens: 40,
        },
        model: null,
        durationMs: 1000,
        apiDurationMs: 397_000,
        contextWindows: { "claude-opus-5-5": 1_000_000, "claude-haiku-5": 200_000 },
        fast: true,
        permissionDenials: 0,
        terminalReason: null,
      },
    ]);
  });
});

it("出力トークンの数に使うストリームの見本を写す", () => {
  const stream = (parent: string | null, event: unknown) =>
    mapSdkMessage({
      type: "stream_event",
      uuid: "stream",
      session_id: "session",
      parent_tool_use_id: parent,
      event,
    });
  expect([
    ...stream(null, {
      type: "message_start",
      message: { id: "msg", type: "message", role: "assistant", content: [], usage: usage },
    }),
    ...stream("task", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: "考え😀中", estimated_tokens: null },
    }),
    ...stream(null, {
      type: "content_block_delta",
      index: 1,
      delta: { type: "input_json_delta", partial_json: '{"a":' },
    }),
    ...stream(null, {
      type: "message_delta",
      context_management: null,
      delta: { container: null, stop_details: null, stop_reason: "end_turn", stop_sequence: null },
      usage: {
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
        input_tokens: null,
        output_tokens: 42,
        server_tool_use: null,
      },
    }),
  ]).toEqual([
    { kind: "message_start", parentToolUseId: null, messageId: "msg" },
    { kind: "output_chars", characters: 4, parentToolUseId: "task" },
    { kind: "output_chars", characters: 5, parentToolUseId: null },
    {
      kind: "message_usage",
      outputTokens: 42,
      parentToolUseId: null,
      usage: {
        inputTokens: 0,
        outputTokens: 42,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
      },
    },
  ]);
});

it.each([
  ["success", null, null, null, { state: "idle", stopped: null }],
  ["error_during_execution", null, null, "user", { state: "stopped", stopped: { reason: "user" } }],
  ["error_during_execution", null, null, "interrupt", { state: "working", stopped: null }],
  ["error_max_turns", null, null, null, { state: "failed", stopped: { reason: "error" } }],
  [
    "error_during_execution",
    "api_error",
    null,
    null,
    { state: "failed", stopped: { reason: "api_error" } },
  ],
  ["success", null, "overloaded", null, { state: "failed", stopped: { reason: "api_error" } }],
  ["success", null, "rate_limit", null, { state: "idle", stopped: null }],
] as const)(
  "番の終わり %s と API エラー %s と発言のエラー %s と停止 %s を判定する",
  (subtype, terminalReason, assistantError, intent, expected) => {
    expect(classifyStop({ subtype, terminalReason }, null, assistantError, intent)).toEqual(
      expected,
    );
  },
);

it("保存上限の直前に元からある置換文字を消さない", () => {
  const text = "a".repeat(65533) + "�";
  expect(
    outputEvents({
      kind: "tool_result",
      uuid: "r",
      toolUseId: "t",
      isError: false,
      content: text + "x",
      images: [],
      omittedImages: 0,
      parentToolUseId: null,
      diff: null,
    }),
  ).toEqual([
    {
      type: "tool_result",
      sdkUuid: "r",
      payload: { tool_use_id: "t", is_error: false, content: text, bytes: 65537, truncated: true },
    },
  ]);
});

it("バックグラウンドのタスクの集合の見本は種類・親・ambient ごと写し、task_started は集合を出さずにツールの実行の ID と親を持つ", () => {
  expect(
    mapSdkMessage(
      {
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [
          {
            task_id: "agent",
            task_type: "local_agent",
            subagent_type: "general-purpose",
            description: "レビュー",
          },
          {
            task_id: "watch",
            task_type: "local_bash",
            description: "監視",
            parent_task_id: "agent",
            ambient: true,
          },
        ],
      },
      new Set(["done"]),
    ),
  ).toEqual([
    {
      kind: "background_task",
      taskId: "done",
      running: false,
      toolUseId: null,
      parentTaskId: null,
    },
    {
      kind: "background_task",
      taskId: "agent",
      running: true,
      toolUseId: null,
      parentTaskId: null,
    },
    {
      kind: "background_task",
      taskId: "watch",
      running: true,
      toolUseId: null,
      parentTaskId: null,
    },
    {
      kind: "background_tasks",
      tasks: [
        {
          taskId: "agent",
          taskType: "local_agent",
          subagentType: "general-purpose",
          parentTaskId: null,
          description: "レビュー",
          ambient: false,
        },
        {
          taskId: "watch",
          taskType: "local_bash",
          subagentType: null,
          parentTaskId: "agent",
          description: "監視",
          ambient: true,
        },
      ],
    },
  ]);
  expect(
    mapSdkMessage({
      type: "system",
      subtype: "task_started",
      task_id: "nested",
      tool_use_id: "launch",
      parent_task_id: "agent",
    }),
  ).toEqual([
    {
      kind: "background_task",
      taskId: "nested",
      running: true,
      toolUseId: "launch",
      parentTaskId: "agent",
    },
  ]);
});

it.each([
  {
    name: "task_progress",
    message: { type: "system", subtype: "task_progress", task_id: "agent", description: "進む" },
    output: { kind: "task_activity", taskId: "agent", parentToolUseId: null },
  },
  {
    name: "task_updated",
    message: { type: "system", subtype: "task_updated", task_id: "agent", patch: {} },
    output: { kind: "task_activity", taskId: "agent", parentToolUseId: null },
  },
  {
    name: "サブエージェントの中の tool_progress",
    message: {
      type: "tool_progress",
      tool_use_id: "bash",
      tool_name: "Bash",
      parent_tool_use_id: "launch",
      elapsed_time_seconds: 3,
    },
    output: { kind: "task_activity", taskId: null, parentToolUseId: "launch" },
  },
  {
    name: "タスクの ID を持つ tool_progress",
    message: {
      type: "tool_progress",
      tool_use_id: "bash",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 3,
      task_id: "agent",
    },
    output: { kind: "task_activity", taskId: "agent", parentToolUseId: null },
  },
])("$name の見本は、タスクの活動になる", ({ message, output }) => {
  expect(mapSdkMessage(message)).toEqual([output]);
});

it("タスクの ID も親のツールの実行の ID も無い tool_progress は、活動にならない", () => {
  expect(
    mapSdkMessage({
      type: "tool_progress",
      tool_use_id: "bash",
      tool_name: "Bash",
      parent_tool_use_id: null,
      elapsed_time_seconds: 3,
    }),
  ).toEqual([]);
});

describe("サブエージェントの始まりと終わり", () => {
  it("task_type が local_agent の task_started は、タスクの始まりに加えてサブエージェントの始まりになる", () => {
    expect(
      mapSdkMessage({
        type: "system",
        subtype: "task_started",
        uuid: "u1",
        task_id: "a1",
        run_id: "r1",
        tool_use_id: "agent-tool",
        task_type: "local_agent",
        is_backgrounded: true,
        description: "期限を調べる",
        subagent_type: "Explore",
        prompt: "決済の期限を調べて",
        spawn_depth: 1,
      }),
    ).toEqual([
      {
        kind: "background_task",
        taskId: "a1",
        running: true,
        toolUseId: "agent-tool",
        parentTaskId: null,
      },
      {
        kind: "subagent_started",
        uuid: "u1",
        taskId: "a1",
        runId: "r1",
        toolUseId: "agent-tool",
        background: true,
        description: "期限を調べる",
        subagentType: "Explore",
        prompt: "決済の期限を調べて",
      },
    ]);
  });
  it("前景の local_agent の task_started で、無い項目は null と偽にする", () => {
    expect(
      mapSdkMessage({
        type: "system",
        subtype: "task_started",
        uuid: "u2",
        task_id: "a2",
        task_type: "local_agent",
        description: "前景",
      }),
    ).toEqual([
      { kind: "background_task", taskId: "a2", running: true, toolUseId: null, parentTaskId: null },
      {
        kind: "subagent_started",
        uuid: "u2",
        taskId: "a2",
        runId: null,
        toolUseId: null,
        background: false,
        description: "前景",
        subagentType: null,
        prompt: null,
      },
    ]);
  });
  it("local_bash の task_started は、サブエージェントの始まりにならない", () => {
    expect(
      mapSdkMessage({
        type: "system",
        subtype: "task_started",
        uuid: "u3",
        task_id: "b1",
        task_type: "local_bash",
        is_backgrounded: true,
        description: "監視",
      }),
    ).toEqual([
      { kind: "background_task", taskId: "b1", running: true, toolUseId: null, parentTaskId: null },
    ]);
  });
  it("task_notification は、タスクの終わりに加えてサブエージェントの終わりになる", () => {
    expect(
      mapSdkMessage({
        type: "system",
        subtype: "task_notification",
        uuid: "u4",
        task_id: "a1",
        run_id: "r1",
        tool_use_id: "agent-tool",
        status: "completed",
        output_file: "/tmp/out",
        summary: "期限は 30 日です",
        usage: { total_tokens: 1200, tool_uses: 3, duration_ms: 4500 },
      }),
    ).toEqual([
      {
        kind: "background_task",
        taskId: "a1",
        running: false,
        toolUseId: null,
        parentTaskId: null,
      },
      {
        kind: "subagent_ended",
        uuid: "u4",
        taskId: "a1",
        runId: "r1",
        status: "completed",
        summary: "期限は 30 日です",
        usage: { toolUses: 3, durationMs: 4500 },
      },
    ]);
  });
});

it("発言ごとのモデルと 4 種のトークン数からモデル別の内訳を作り、合計と一致しなければモデルを null にする", () => {
  const tracker = createTurnUsageTracker();
  const map = (event: unknown) =>
    mapSdkMessage(
      { type: "stream_event", uuid: "s", session_id: "session", parent_tool_use_id: null, event },
      new Set(),
      tracker,
    );
  const delta = (input: number, output: number, cacheCreation: number, cacheRead: number) =>
    map({
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: {
        input_tokens: input,
        output_tokens: output,
        cache_creation_input_tokens: cacheCreation,
        cache_read_input_tokens: cacheRead,
      },
    });
  map({
    type: "message_start",
    message: { id: "m1", model: "model-a", content: [], usage: {} },
  });
  delta(10, 2, 1, 1);
  map({
    type: "message_start",
    message: { id: "m2", model: "model-b", content: [], usage: {} },
  });
  delta(5, 3, 0, 0);
  const [end] = mapSdkMessage(
    {
      type: "result",
      subtype: "success",
      usage: {
        input_tokens: 15,
        output_tokens: 5,
        cache_creation_input_tokens: 1,
        cache_read_input_tokens: 1,
      },
      duration_ms: 1,
    },
    new Set(),
    tracker,
  );
  expect(end).toMatchObject({
    kind: "turn_end",
    model: null,
    usageByModel: [
      {
        model: "model-a",
        inputTokens: 10,
        outputTokens: 2,
        cacheCreationInputTokens: 1,
        cacheReadInputTokens: 1,
      },
      {
        model: "model-b",
        inputTokens: 5,
        outputTokens: 3,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
      },
    ],
  });
  const mismatchTracker = createTurnUsageTracker();
  mapSdkMessage(
    {
      type: "stream_event",
      uuid: "s",
      session_id: "session",
      parent_tool_use_id: null,
      event: {
        type: "message_start",
        message: { id: "m", model: "a", content: [], usage: {} },
      },
    },
    new Set(),
    mismatchTracker,
  );
  mapSdkMessage(
    {
      type: "stream_event",
      uuid: "s",
      session_id: "session",
      parent_tool_use_id: null,
      event: {
        type: "message_delta",
        delta: {},
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    },
    new Set(),
    mismatchTracker,
  );
  const [mismatch] = mapSdkMessage(
    {
      type: "result",
      subtype: "success",
      usage: {
        input_tokens: 99,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      duration_ms: 1,
    },
    new Set(),
    mismatchTracker,
  );
  expect(mismatch).toMatchObject({ kind: "turn_end", model: null });
  expect(mismatch).not.toHaveProperty("usageByModel");
});

it("サブエージェントのツールの結果と差分を記録すると parent_tool_use_id が入る", () => {
  const output = mapSdkMessage({
    type: "user",
    uuid: "s",
    parent_tool_use_id: "agent-tool",
    message: { content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] },
    tool_use_result: { type: "create", filePath: "b.ts", content: "x" },
  });
  expect(output.flatMap(outputEvents)).toEqual([
    {
      type: "tool_result",
      sdkUuid: "s:result:0",
      payload: {
        tool_use_id: "t",
        is_error: false,
        content: "ok",
        truncated: false,
        bytes: 2,
        parent_tool_use_id: "agent-tool",
      },
    },
    {
      type: "diff",
      sdkUuid: "s:result:0:diff",
      payload: {
        tool_use_id: "t",
        path: "b.ts",
        change: "create",
        hunks: [],
        content: "x",
        truncated: false,
        parent_tool_use_id: "agent-tool",
      },
    },
  ]);
});

describe("Ollama Cloud の主の最後の応答", () => {
  const model = "deepseek-v4.1-flash:1214";
  const start = (id: string, usage?: unknown) => ({
    type: "stream_event",
    event: { type: "message_start", message: { id, model, usage } },
  });
  const delta = (usage: unknown) => ({
    type: "stream_event",
    event: { type: "message_delta", usage },
  });
  const assistant = (id: string, input: number, stop: string | null = null) => ({
    type: "assistant",
    message: {
      content: [],
      id,
      model,
      stop_reason: stop,
      usage: { input_tokens: input, cache_read_input_tokens: 936064 },
    },
  });
  const end = { type: "result", subtype: "success" };
  const context = (tokens: number) => ({ kind: "context_usage", model, tokens });
  const contexts = (...events: unknown[]) => {
    const tracker = createTurnUsageTracker("ollama-cloud");
    return events
      .flatMap((event) => mapSdkMessage(event, undefined, tracker))
      .filter((output) => output.kind === "context_usage");
  };
  it("子の開始・応答・使用量を除外し、主の暫定値を同じ応答の最終通知で置き換えて番の終了直前にだけ渡す", () => {
    const tracker = createTurnUsageTracker("ollama-cloud");
    const map = (event: unknown) => mapSdkMessage(event, undefined, tracker);
    const child = (raw: object) => ({ ...raw, parent_tool_use_id: "tool" });
    const before = [
      start("a"),
      delta({ input_tokens: 12 }),
      start("b"),
      assistant("b", 1250970),
      child(start("c")),
      child(assistant("c", 999)),
      child(delta({ input_tokens: 18 })),
      delta({
        input_tokens: 3112,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 936064,
      }),
      assistant("b", 1),
    ].flatMap(map);
    const result = map(end);
    expect({
      before: before.filter((o) => o.kind === "context_usage"),
      end: result.map((o) => (o.kind === "context_usage" ? o : o.kind)),
      next: map(end).map((o) => o.kind),
    }).toEqual({
      before: [],
      end: [context(939176), "turn_end"],
      next: ["turn_end"],
    });
  });
  it.each([
    {
      name: "途中の通知で分かった作成数と読み取り数は区分ごとに最後の値を使う",
      events: [
        start("a", { cache_creation_input_tokens: 2 }),
        delta({ input_tokens: 4, cache_creation_input_tokens: 19, cache_read_input_tokens: 6 }),
        delta({ cache_read_input_tokens: 31 }),
        delta({ input_tokens: 10, cache_read_input_tokens: null }),
      ],
      expected: [context(60)],
    },
    {
      name: "入力が読めない発言と出力が読めない通知からも有効な区分を使う",
      events: [
        start("a"),
        delta({ input_tokens: 10, output_tokens: "3", cache_read_input_tokens: 31 }),
        {
          type: "assistant",
          message: {
            content: [],
            id: "a",
            model,
            usage: { input_tokens: "9", cache_creation_input_tokens: 19 },
          },
        },
      ],
      expected: [context(60)],
    },
    {
      name: "最終通知の後で同じ発言から初めて分かったキャッシュ作成と読み取りを補う",
      events: [
        start("a", { input_tokens: 9 }),
        delta({ input_tokens: 10 }),
        {
          type: "assistant",
          message: {
            content: [],
            id: "a",
            model,
            stop_reason: null,
            usage: {
              input_tokens: 988,
              cache_creation_input_tokens: 19,
              cache_read_input_tokens: 31,
            },
          },
        },
      ],
      expected: [context(60)],
    },
    {
      name: "使用量が null の開始でも前の応答の確定値を外す",
      events: [start("a"), delta({ input_tokens: 10 }), start("b", null)],
      expected: [],
    },
    {
      name: "主の開始で ID が読めないときは後続の通知を前の発言に結び付けない",
      events: [
        start("a"),
        delta({ input_tokens: 10 }),
        { type: "stream_event", event: { type: "message_start", message: { id: null, model } } },
        delta({ input_tokens: 20 }),
      ],
      expected: [],
    },
    {
      name: "主の開始でモデルが不明でも同じ発言から補い、開始時のキャッシュを使う",
      events: [
        start("a"),
        {
          type: "stream_event",
          event: {
            type: "message_start",
            message: { id: "b", model: null, usage: { cache_creation_input_tokens: 12 } },
          },
        },
        delta({ input_tokens: 10 }),
        { type: "assistant", message: { id: "b", model, content: [] } },
      ],
      expected: [context(22)],
    },
    {
      name: "新しい主の発言のモデルが読めなければ前の使用率を渡さない",
      events: [
        start("a"),
        delta({ input_tokens: 10 }),
        { type: "assistant", message: { id: "b", model: null, content: [] } },
      ],
      expected: [],
    },
    {
      name: "主の発言の本文と任意の項目を読めなくても同じ ID の確定値を使う",
      events: [
        start("a"),
        delta({ input_tokens: 10 }),
        {
          type: "assistant",
          error: null,
          message: {
            id: "b",
            model,
            content: null,
            stop_reason: "end_turn",
            usage: { input_tokens: 3 },
          },
        },
      ],
      expected: [context(3)],
    },
    {
      name: "別の発言の入力を読めなければ前の応答の確定値を外す",
      events: [
        start("a"),
        delta({ input_tokens: 10 }),
        {
          type: "assistant",
          message: {
            content: [],
            id: "b",
            model,
            stop_reason: "end_turn",
            usage: { input_tokens: "10" },
          },
        },
      ],
      expected: [],
    },
    {
      name: "最後の通知の入力が文字なら同じ発言の確定値を使い、通知のキャッシュは 0 を保つ",
      events: [
        start("a"),
        assistant("a", 6, "end_turn"),
        delta({ input_tokens: 10 }),
        delta({ input_tokens: "11", cache_read_input_tokens: 0 }),
      ],
      expected: [context(6)],
    },
    {
      name: "省略されたキャッシュ区分だけを同じ発言から補う",
      events: [
        start("a"),
        assistant("a", 42),
        delta({ input_tokens: 0, cache_creation_input_tokens: 3 }),
      ],
      expected: [context(936067)],
    },
    {
      name: "キャッシュ区分の明示的な 0 を保つ",
      events: [
        start("a"),
        assistant("a", 42),
        delta({ input_tokens: 0, cache_read_input_tokens: 0 }),
      ],
      expected: [context(0)],
    },
    {
      name: "出力数だけの通知なら終了理由がある発言の入力を使う",
      events: [start("a"), assistant("a", 6, "end_turn"), delta({ output_tokens: 15 })],
      expected: [context(936070)],
    },
    {
      name: "出力数だけの通知なら暫定の発言を使わない",
      events: [start("a"), assistant("a", 6), delta({ output_tokens: 15 })],
      expected: [],
    },
    {
      name: "途中の通知で入力を受け取っても最後が出力数だけなら入力を持ち越さない",
      events: [start("a"), delta({ input_tokens: 10 }), delta({ output_tokens: 15 })],
      expected: [],
    },
    {
      name: "ストリームがなければ最後の発言 ID の確定値を使う",
      events: [assistant("a", 2, "tool_use"), assistant("b", 10, "end_turn"), assistant("b", 2)],
      expected: [context(936074)],
    },
    {
      name: "次の主の発言が始まったら前の確定値を使わない",
      events: [start("a"), assistant("a", 3, "tool_use"), start("b"), delta({ output_tokens: 1 })],
      expected: [],
    },
    {
      name: "開始時と異なる ID の暫定の発言には最終通知の入力を結び付けない",
      events: [start("a"), assistant("b", 7), delta({ input_tokens: 13 })],
      expected: [],
    },
    {
      name: "確定した通知で省略されたキャッシュを後から来た暫定値で上書きしない",
      events: [
        start("a"),
        assistant("a", 7),
        delta({ input_tokens: 13 }),
        {
          type: "assistant",
          message: {
            content: [],
            id: "a",
            model,
            usage: { input_tokens: 50, cache_read_input_tokens: 700 },
          },
        },
      ],
      expected: [context(936077)],
    },
    {
      name: "異なる発言のキャッシュを足さない",
      events: [assistant("a", 15), start("b"), delta({ input_tokens: 1 })],
      expected: [context(1)],
    },
    {
      name: "ID が不明な発言の入力を渡さない",
      events: [assistant("", 15, "end_turn")],
      expected: [],
    },
    {
      name: "失敗した番の候補を次の番に渡さない",
      events: [
        start("a"),
        assistant("a", 15),
        { type: "result", subtype: "error_during_execution" },
        delta({ input_tokens: 1 }),
      ],
      expected: [],
    },
  ])("$name", ({ events, expected }) => expect(contexts(...events, end)).toEqual(expected));
});

it("使用量が読めない発言でも本文を渡す", () => {
  expect(
    mapSdkMessage({
      type: "assistant",
      uuid: "a",
      message: { id: "a", content: [{ type: "text", text: "完了" }], usage: null },
    }),
  ).toEqual([{ kind: "assistant_text", uuid: "a:text:0", text: "完了", parentToolUseId: null }]);
});

it("ID が読めない主の発言でも本文とツールを渡し、後続の通知を前の発言に集計しない", () => {
  const tracker = createTurnUsageTracker("ollama-cloud");
  const map = (event: unknown) => mapSdkMessage(event, undefined, tracker);
  map({
    type: "stream_event",
    event: { type: "message_start", message: { id: "a", model: "first" } },
  });
  const usage = { input_tokens: 10, output_tokens: 1 };
  map({ type: "stream_event", event: { type: "message_delta", usage } });
  const blocks = map({
    type: "assistant",
    uuid: "b",
    message: {
      id: 42,
      model: "second",
      content: [
        { type: "text", text: "読みます" },
        { type: "tool_use", id: "r", name: "Read", input: { path: "README.md" } },
      ],
    },
  });
  map({ type: "stream_event", event: { type: "message_delta", usage: { input_tokens: 20 } } });
  const ended = map({ type: "result", subtype: "success", usage });
  expect({ blocks, end: ended.map((o) => (o.kind === "turn_end" ? o.model : o.kind)) }).toEqual({
    blocks: [
      { kind: "assistant_text", uuid: "b:text:0", text: "読みます", parentToolUseId: null },
      {
        kind: "tool_use",
        uuid: "b:tool:1",
        toolUseId: "r",
        name: "Read",
        input: { path: "README.md" },
        parentToolUseId: null,
      },
    ],
    end: ["first"],
  });
});

it("モデル別の内訳は子の開始を除き、確定通知の後の発言からは欠けたモデルだけを補う", () => {
  const tracker = createTurnUsageTracker();
  const usage = { input_tokens: 10, output_tokens: 3 };
  const stream = (event: unknown, parent_tool_use_id: string | null = null) =>
    mapSdkMessage({ type: "stream_event", event, parent_tool_use_id }, undefined, tracker);
  stream({ type: "message_start", message: { id: "a" } });
  stream({ type: "message_start", message: { id: "b", model: "child" } }, "tool");
  stream({ type: "message_delta", usage });
  mapSdkMessage(
    {
      type: "assistant",
      message: {
        id: "a",
        model: "main",
        content: [],
        stop_reason: null,
        usage: { ...usage, input_tokens: 999 },
      },
    },
    undefined,
    tracker,
  );
  const [result] = mapSdkMessage({ type: "result", subtype: "success", usage }, undefined, tracker);
  expect(result).toMatchObject({
    kind: "turn_end",
    model: "main",
    usageByModel: [
      {
        model: "main",
        inputTokens: 10,
        outputTokens: 3,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
      },
    ],
  });
});

it("モデルの上限が欠けていても番の終了とほかのモデルの上限を届ける", () => {
  const result = mapSdkMessage({
    type: "result",
    subtype: "success",
    modelUsage: { main: {}, other: { contextWindow: 200 } },
  });
  expect(result).toMatchObject([{ kind: "turn_end", contextWindows: { other: 200 } }]);
});
