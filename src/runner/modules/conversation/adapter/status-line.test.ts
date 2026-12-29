import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import type { ConversationStatusLine } from "../../../../shared/status-line";
import { SqliteConversationStore } from "./sqlite-conversation-store";
import { turnEnd } from "./scripted-agent";
import { createTurnUsageTracker, mapSdkMessage } from "./sdk-message-mapping";
import { recordInitStatusLine, recordTurnStatusLine } from "../usecase/status-line";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const saved: ConversationStatusLine = {
  model: "Sonnet 5",
  effort: "low",
  thinking: false,
  fast: true,
  apiDurationMs: 1_000,
  contextPercent: 3,
  contextModel: "claude-sonnet-5",
};

function fixture(previous: ConversationStatusLine | null = saved) {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  cleanups.push(() => {
    database.close();
    removeTempHome(home);
  });
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  store.create({
    id: "c",
    projectId: "p",
    kind: "chat",
    apiProvider: null,
    agent: "claude",
    parentConversationId: null,
    title: "会話",
    sessionId: null,
    cwd: "/tmp",
    worktreeId: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 0,
    lastActivityAt: null,
    backgroundTasks: 0,
    closedAt: null,
    stage: null,
    stageChangedAt: null,
    stageManual: false,
    ended: false,
    completed: false,
  });
  if (previous) store.saveStatusLine("c", previous);
  const changed: string[] = [];
  return { store, changed, deps: { store, changed: (id: string) => changed.push(id) } };
}
const end = {
  ...turnEnd("success", "claude-sonnet-5"),
  apiDurationMs: 397_000,
  contextWindows: { "claude-opus-5-5": 1_000_000 },
  fast: false,
};

describe("会話のステータスラインの値", () => {
  it("init でモデルの表示名が替われば測定元が同じでも使用率を消し、思考・fast mode を書いて知らせる", () => {
    const f = fixture({ ...saved, contextModel: "claude-opus-5-5" });
    recordInitStatusLine(
      f.deps,
      "c",
      { model: "claude-opus-5-5", modelDisplayName: "Opus 5.5", thinking: true, fast: false },
      false,
    );
    expect({ value: f.store.statusLine("c"), changed: f.changed }).toEqual({
      value: {
        ...saved,
        model: "Opus 5.5",
        thinking: true,
        fast: false,
        contextPercent: null,
        contextModel: null,
      },
      changed: ["c"],
    });
  });

  it("番の終わりには、経過時間・料金・コンテキストの使用率・effort・fast mode を書き替える", () => {
    const f = fixture();
    recordTurnStatusLine(f.deps, "c", {
      end,
      context: { model: "claude-opus-5-5", tokens: 152_000 },
      effort: "high",
    });
    expect(f.store.statusLine("c")).toEqual({
      model: "Sonnet 5",
      effort: "high",
      thinking: false,
      fast: false,
      apiDurationMs: 397_000,
      contextPercent: 15.2,
      contextModel: "claude-opus-5-5",
    });
  });

  it.each([
    {
      name: "同じモデルのコンテキストの大きさが分からなければ、使用率は前の値を残す",
      context: { model: "claude-sonnet-5", tokens: 1 },
      effort: "high",
      expected: { contextPercent: 3, effort: "high" },
    },
    {
      name: "番の中に会話の AI の発言が無ければ、使用率は前の値を残す",
      context: null,
      effort: "high",
      expected: { contextPercent: 3, effort: "high" },
    },
    {
      name: "フックの入力に effort が無ければ、effort を消す",
      context: null,
      effort: null,
      expected: { contextPercent: 3, effort: null },
    },
    {
      name: "フックが呼ばれなかった番では、effort を残す",
      context: null,
      effort: undefined,
      expected: { contextPercent: 3, effort: "low" },
    },
    {
      name: "モデルの大きさの名前に [ 以降の添え字があっても、発言のモデルの大きさとして使う",
      context: { model: "claude-opus-5-5", tokens: 500_000 },
      effort: "high",
      windows: { "claude-opus-5-5[1m]": 1_000_000 },
      expected: { contextPercent: 50, effort: "high" },
    },
  ])("$name", ({ context, effort, windows, expected }) => {
    const f = fixture();
    recordTurnStatusLine(f.deps, "c", {
      end: { ...end, ...(windows ? { contextWindows: windows } : {}) },
      context,
      effort,
    });
    const value = f.store.statusLine("c");
    expect({ contextPercent: value?.contextPercent, effort: value?.effort }).toEqual(expected);
  });

  it("まだ値の無い会話の init は、ほかの値を null にして書く", () => {
    const f = fixture(null);
    recordInitStatusLine(
      f.deps,
      "c",
      { model: "", modelDisplayName: null, thinking: null, fast: true },
      false,
    );
    expect(f.store.statusLine("c")).toEqual({
      model: null,
      effort: null,
      thinking: null,
      fast: true,
      apiDurationMs: null,
      contextPercent: null,
      contextModel: null,
    });
  });

  it("値が変わらなければ書かずに知らせず、セッションを保存した init では値が同じでも知らせる", () => {
    const f = fixture();
    const same = {
      model: "claude-sonnet-5",
      modelDisplayName: "Sonnet 5",
      thinking: false,
      fast: true,
    };
    recordInitStatusLine(f.deps, "c", same, false);
    const unchanged = [...f.changed];
    recordInitStatusLine(f.deps, "c", same, true);
    expect({ unchanged, changed: f.changed }).toEqual({ unchanged: [], changed: ["c"] });
  });
});

it.each<{
  name: string;
  model: string;
  windows: Record<string, number>;
  initialModel?: string;
  expected: number | null;
}>([
  {
    name: "完全一致の上限を優先する",
    model: "m:1[1m]",
    windows: { "m:1": 50, "m:1[1m]": 100 },
    expected: 20,
  },
  {
    name: "応答モデルにだけコンテキスト指定があるときも一意の上限を使う",
    model: "m:1[1m]",
    windows: { "m:1": 50 },
    expected: 40,
  },
  {
    name: "複数の指定が一致したら別の上限で補わない",
    model: "m:1",
    windows: { "m:1[1m]": 100, "m:1[2m]": 200 },
    expected: 3,
  },
  { name: "モデルが空のときは前の使用率を消す", model: "", windows: {}, expected: null },
  {
    name: "測定元と一致しても実行開始時とモデルが違えば上限不明のときは前の使用率を消す",
    model: "m:2",
    windows: { "m:1": 100 },
    initialModel: "m:1",
    expected: null,
  },
  { name: "上限がゼロなら前の使用率を消す", model: "m:1", windows: { "m:1": 0 }, expected: null },
])("$name", ({ model, windows, expected, initialModel }) => {
  const f = fixture({ ...saved, contextModel: model || saved.contextModel });
  recordTurnStatusLine(f.deps, "c", {
    context: { model, tokens: 20 },
    end: { ...end, contextWindows: windows },
    initialModel,
    effort: undefined,
  });
  expect(f.store.statusLine("c")).toEqual({
    ...saved,
    apiDurationMs: 397000,
    fast: false,
    contextPercent: expected,
    contextModel: expected === null ? null : model,
  });
});

it.each([
  { name: "完全一致の上限がない", key: "m:1", value: { contextWindow: null } },
  { name: "上限不明のモデルも含めて候補が複数ある", key: "m:1[2m]", value: {} },
])("$name ときは別の指定で補わずデフォルトの前回値を残す", ({ key, value }) => {
  const [result] = mapSdkMessage({
    type: "result",
    subtype: "success",
    modelUsage: { [key]: value, "m:1[1m]": { contextWindow: 200 } },
  });
  if (result?.kind !== "turn_end") throw new Error("番の終了が届かない");
  const prior = { ...saved, contextModel: "m:1" };
  const f = fixture(prior);
  recordTurnStatusLine(f.deps, "c", {
    context: { model: "m:1", tokens: 10 },
    initialModel: "m:1",
    end: result,
    effort: undefined,
  });
  expect(f.store.statusLine("c")).toEqual({ ...prior, apiDurationMs: 0, fast: false });
});

it("入力の通知がなくても番の終了でモデル変更が判明すれば前の使用率を消す", () => {
  const f = fixture();
  recordTurnStatusLine(f.deps, "c", {
    context: null,
    initialModel: "claude-sonnet-5",
    end: { ...end, model: "claude-opus-5-5" },
    effort: undefined,
  });
  expect(f.store.statusLine("c")).toEqual({
    ...saved,
    apiDurationMs: 397000,
    fast: false,
    contextPercent: null,
    contextModel: null,
  });
});

it.each([
  {
    name: "子の通知だけが届いたローカルコマンドでは同じモデルの使用率を保つ",
    result: { terminal_reason: "completed", is_error: false },
    event: { type: "assistant", parent_tool_use_id: "tool", message: { id: "child" } },
    expected: 3,
  },
  {
    name: "SDK がローカルコマンドを明示すれば前の番の累計が残っても同じモデルの使用率を保つ",
    result: {
      local_command: "usage",
      duration_api_ms: 1_000,
      modelUsage: { "deepseek-v4.1-flash:1214": { contextWindow: 1_000_000 } },
    },
    expected: 3,
  },
  {
    name: "コマンドの明示がなく API の所要時間があれば使用率を消す",
    result: { duration_api_ms: 1_000 },
    expected: null,
  },
  {
    name: "コマンドの明示がなくモデルの利用記録があれば使用率を消す",
    result: { modelUsage: { "deepseek-v4.1-flash:1214": { contextWindow: 1_000_000 } } },
    expected: null,
  },
  {
    name: "SDK が失敗したら使用率を消す",
    result: { subtype: "error_during_execution" },
    expected: null,
  },
  { name: "成功にエラーが付いたら使用率を消す", result: { is_error: true }, expected: null },
  {
    name: "API エラーで終了したら使用率を消す",
    result: { terminal_reason: "api_error" },
    expected: null,
  },
  {
    name: "完了通知に HTTP エラーが付いたら使用率を消す",
    result: { terminal_reason: "completed", api_error_status: 503 },
    expected: null,
  },
  {
    name: "主の開始があれば使用率を消す",
    event: { type: "stream_event", event: { type: "message_start" } },
    expected: null,
  },
  {
    name: "主の応答でエラーが出たら使用率を消す",
    event: { type: "assistant", error: "overloaded" },
    expected: null,
  },
])("Ollama Cloud で利用量がゼロのとき、$name", ({ result, event, expected }) => {
  const tracker = createTurnUsageTracker("ollama-cloud");
  if (event) mapSdkMessage(event, undefined, tracker);
  const [output] = mapSdkMessage(
    {
      type: "result",
      subtype: "success",
      duration_api_ms: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
      modelUsage: {},
      ...result,
    },
    undefined,
    tracker,
  );
  if (output?.kind !== "turn_end") throw new Error("番の終了が届かない");
  const model = "deepseek-v4.1-flash:1214";
  const previous = { ...saved, model, contextModel: model };
  const f = fixture(previous);
  recordTurnStatusLine(f.deps, "c", {
    cloud: true,
    initialModel: model,
    context: null,
    end: output,
    effort: undefined,
  });
  expect(f.store.statusLine("c")).toEqual({
    ...previous,
    apiDurationMs: result?.duration_api_ms ?? 0,
    fast: false,
    contextPercent: expected,
    contextModel: expected === null ? null : model,
  });
});
