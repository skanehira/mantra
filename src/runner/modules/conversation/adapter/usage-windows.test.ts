import { afterEach, describe, expect, it } from "vite-plus/test";
import { err, ok, type Result } from "neverthrow";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import type { UsageWindows } from "../../../../shared/status-line";
import { OllamaCloud } from "./ollama-cloud";
import { SqliteConversationStore } from "./sqlite-conversation-store";
import type { AgentError, UsageWindowsAnswer } from "../domain/agent-port";
import { recordRateLimitWindow, recordUsageWindowsEvent } from "../usecase/record-rate-limit";
import { UsageWindowsQuery } from "../usecase/usage-windows";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const sevenDay = { percent: 78, resetsAt: 1_796_540_400_000 };
const answer = (value: Partial<UsageWindowsAnswer> = {}): Result<UsageWindowsAnswer, AgentError> =>
  ok({ available: true, fiveHour: null, sevenDay, ...value });

function fixture(previous?: UsageWindows) {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  cleanups.push(() => {
    database.close();
    removeTempHome(home);
  });
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  if (previous) store.saveUsageWindows(previous, "claude");
  const clock = { time: 1_000, now: () => clock.time, setTimeout: () => () => {} };
  const changes: UsageWindows[] = [];
  const warnings: { message: string; error: unknown }[] = [];
  const query = new UsageWindowsQuery({
    store,
    clock,
    changed: (windows) => changes.push(windows),
  });
  const warn = (message: string, error: unknown) => warnings.push({ message, error });
  let calls = 0;
  const session = (result: Result<UsageWindowsAnswer, AgentError>) => ({
    usageWindows: () => {
      calls += 1;
      return Promise.resolve(result);
    },
  });
  return {
    store,
    clock,
    changes,
    warnings,
    afterTurn: (result: Result<UsageWindowsAnswer, AgentError>) =>
      query.afterTurn("claude", session(result), warn),
    calls: () => calls,
  };
}

describe("番の終わりの利用量の問い合わせ", () => {
  it("答えの窓を保存し、利用枠が変わったことを知らせる", async () => {
    const f = fixture();
    await f.afterTurn(answer());
    const expected = { fiveHour: null, sevenDay, observedAt: 1_000 };
    expect({ saved: f.store.usageWindows("claude"), changes: f.changes }).toEqual({
      saved: expected,
      changes: [expected],
    });
  });

  it("前の問い合わせから 59,999 ミリ秒で終わった番では問い合わせず、60,000 ミリ秒で終わった番では問い合わせる", async () => {
    const f = fixture();
    await f.afterTurn(answer());
    f.clock.time += 59_999;
    await f.afterTurn(answer());
    const before = f.calls();
    f.clock.time += 1;
    await f.afterTurn(answer());
    expect({ before, after: f.calls() }).toEqual({ before: 1, after: 2 });
  });

  it("失敗した問い合わせも 60 秒の数に入り、warn を出して窓の値を変えない", async () => {
    const previous = { fiveHour: null, sevenDay: { percent: 50, resetsAt: null }, observedAt: 1 };
    const f = fixture(previous);
    await f.afterTurn(err({ message: "問い合わせの失敗" }));
    f.clock.time += 59_999;
    await f.afterTurn(answer());
    expect({
      calls: f.calls(),
      saved: f.store.usageWindows("claude"),
      changes: f.changes,
      warnings: f.warnings,
    }).toEqual({
      calls: 1,
      saved: previous,
      changes: [],
      warnings: [{ message: "利用量を問い合わせられませんでした。", error: "問い合わせの失敗" }],
    });
  });

  it("問い合わせが例外を投げても、warn を出して窓の値を変えない", async () => {
    const f = fixture();
    const warnings: unknown[] = [];
    const query = new UsageWindowsQuery({ store: f.store, clock: f.clock, changed: () => {} });
    await query.afterTurn(
      "claude",
      { usageWindows: () => Promise.reject(new Error("壊れた答え")) },
      (message, error) => warnings.push({ message, error }),
    );
    expect({ warnings, saved: f.store.usageWindows("claude") }).toEqual({
      warnings: [{ message: "利用量を問い合わせられませんでした。", error: "壊れた答え" }],
      saved: null,
    });
  });

  it("同時に終わった 2 つの番では、1 回だけ問い合わせる", async () => {
    const f = fixture();
    await Promise.all([f.afterTurn(answer()), f.afterTurn(answer())]);
    expect(f.calls()).toBe(1);
  });

  it.each([
    {
      name: "利用枠が使えないと答えたら、窓の値を変えない",
      result: answer({ available: false, sevenDay: null }),
      expected: { fiveHour: { percent: 10, resetsAt: 5 }, sevenDay: { percent: 50, resetsAt: 6 } },
    },
    {
      name: "null の窓は値を消す",
      result: answer({ fiveHour: null, sevenDay }),
      expected: { fiveHour: null, sevenDay },
    },
    {
      name: "使用率が null の窓は、その窓の値を変えない",
      result: answer({
        fiveHour: { percent: 20, resetsAt: 7 },
        sevenDay: { percent: null, resetsAt: 8 },
      }),
      expected: { fiveHour: { percent: 20, resetsAt: 7 }, sevenDay: { percent: 50, resetsAt: 6 } },
    },
  ])("$name", async ({ result, expected }) => {
    const previous = {
      fiveHour: { percent: 10, resetsAt: 5 },
      sevenDay: { percent: 50, resetsAt: 6 },
      observedAt: 1,
    };
    const f = fixture(previous);
    await f.afterTurn(result);
    const saved = f.store.usageWindows("claude");
    expect({ fiveHour: saved?.fiveHour, sevenDay: saved?.sevenDay }).toEqual(expected);
  });

  it("窓の値が変わらなければ、書かずに知らせない", async () => {
    const previous = { fiveHour: null, sevenDay, observedAt: 1 };
    const f = fixture(previous);
    await f.afterTurn(answer());
    expect({ saved: f.store.usageWindows("claude"), changes: f.changes }).toEqual({
      saved: previous,
      changes: [],
    });
  });
});

describe("利用枠のイベント", () => {
  const rate = { rateLimitType: "five_hour", utilization: 0.36, resetsAt: 1_796_115_600 };
  const previous = {
    fiveHour: { percent: 10, resetsAt: 5 },
    sevenDay: { percent: 50, resetsAt: 6 },
    observedAt: 1,
  };
  it.each([
    {
      name: "five_hour の使用率を 100 倍し、戻る時刻を Unix 秒からミリ秒に直して替える",
      event: rate,
      expected: {
        fiveHour: { percent: 36, resetsAt: 1_796_115_600_000 },
        sevenDay: previous.sevenDay,
      },
    },
    {
      name: "seven_day の窓を替える",
      event: { ...rate, rateLimitType: "seven_day" },
      expected: {
        fiveHour: previous.fiveHour,
        sevenDay: { percent: 36, resetsAt: 1_796_115_600_000 },
      },
    },
    {
      name: "戻る時刻が無ければ、使用率だけを替えて前の戻る時刻を残す",
      event: { ...rate, resetsAt: null },
      expected: { fiveHour: { percent: 36, resetsAt: 5 }, sevenDay: previous.sevenDay },
    },
    {
      name: "5 時間と 7 日でない種類なら替えない",
      event: { ...rate, rateLimitType: "seven_day_opus" },
      expected: { fiveHour: previous.fiveHour, sevenDay: previous.sevenDay },
    },
    {
      name: "使用率が無ければ替えない",
      event: { ...rate, utilization: null },
      expected: { fiveHour: previous.fiveHour, sevenDay: previous.sevenDay },
    },
  ])("$name", ({ event, expected }) => {
    const f = fixture(previous);
    recordRateLimitWindow(
      { store: f.store, clock: f.clock, changed: (windows) => f.changes.push(windows) },
      "claude",
      event,
    );
    const saved = f.store.usageWindows("claude");
    expect({ fiveHour: saved?.fiveHour, sevenDay: saved?.sevenDay }).toEqual(expected);
  });

  it("利用枠をまだ受け取っていなければ、イベントの窓だけを持つ値を作って知らせる", () => {
    const f = fixture();
    recordRateLimitWindow(
      { store: f.store, clock: f.clock, changed: (windows) => f.changes.push(windows) },
      "claude",
      { ...rate, resetsAt: null },
    );
    const expected = {
      fiveHour: { percent: 36, resetsAt: null },
      sevenDay: null,
      observedAt: 1_000,
    };
    expect({ saved: f.store.usageWindows("claude"), changes: f.changes }).toEqual({
      saved: expected,
      changes: [expected],
    });
  });
});

it("Claude Code の利用枠を取得した直後でも、Codex の利用枠を取得して別々に保存する", async () => {
  const f = fixture();
  const query = new UsageWindowsQuery({ store: f.store, clock: f.clock, changed: () => {} });
  const warn = (message: string) => {
    throw new Error(message);
  };

  await query.afterTurn("claude", { usageWindows: async () => answer() }, warn);
  await query.afterTurn(
    "codex",
    {
      usageWindows: async () => answer({ sevenDay: { percent: 12, resetsAt: null } }),
    },
    warn,
  );

  expect(f.store.usageWindows("claude")?.sevenDay?.percent).toBe(78);
  expect(f.store.usageWindows("codex")?.sevenDay?.percent).toBe(12);
});

it("新しい利用枠通知を保存してから古い照会の応答を受け取っても、利用枠を戻さない", async () => {
  const f = fixture();
  const deps = { store: f.store, clock: f.clock, changed: () => {}, lastObservations: new Map() };
  const query = new UsageWindowsQuery(deps);
  const old = query.afterTurn(
    "codex",
    { usageWindows: async () => answer({ sevenDay: null, observation: 1 }) },
    () => {},
  );
  recordUsageWindowsEvent(deps, "codex", { fiveHour: null, sevenDay, observation: 2 });
  await old;

  expect(f.store.usageWindows("codex")?.sevenDay).toEqual(sevenDay);
});

it("月枠の取得をまとめ、429 の再試行日時まで前回値を保ち、認証拒否で消し、再取得で戻す", async () => {
  const f = fixture();
  const query = new UsageWindowsQuery({
    store: f.store,
    clock: f.clock,
    changed: (value) => f.changes.push(value),
  });
  const warnings: unknown[] = [];
  const warn = (message: string, error: unknown) => warnings.push({ message, error });
  const success = () =>
    Response.json({
      included: {
        allowance_usd: 100,
        balance_usd: 72.5,
        period: { from: "1970-01-01T00:00:00Z", until: "1970-01-02T00:00:00Z" },
      },
    });
  const responses = [
    success(),
    new Response(null, { status: 429, headers: { "Retry-After": "90" } }),
    new Response("secret", { status: 403 }),
    success(),
    success(),
    new Response("secret", { status: 500 }),
    Response.json({ included: { weekly: {} } }),
  ];
  let calls = 0;
  const cloud = new OllamaCloud({
    apiKey: () => "example",
    now: f.clock.now,
    fetch: async () => responses[calls++]!,
  });
  const read = () => query.afterTurn("ollama-cloud", cloud, warn);
  const saved = () => f.store.usageWindows("ollama-cloud");
  const after = async (ms: number) => {
    f.clock.time += ms;
    await read();
    return saved();
  };
  await Promise.all([
    read(),
    read(),
    query.afterTurn("claude", { usageWindows: async () => answer() }, warn),
  ]);
  const first = saved();
  const limited = await after(60000);
  await after(89999);
  const retryCount = calls;
  const denied = await after(1);
  await after(59999);
  const deniedCount = calls;
  const restored = await after(1);
  const same = await after(60000);
  const unavailable = await after(60000);
  const legacy = await after(60000);
  const window = {
    fiveHour: null,
    sevenDay: null,
    monthly: { percent: 27.5, resetsAt: 86400000 },
    observedAt: 1000,
  };
  const next = { ...window, observedAt: 211000 };
  expect({
    first,
    limited,
    retryCount,
    denied,
    deniedCount,
    restored,
    same,
    unavailable,
    legacy,
    changes: f.changes.length,
    claude: f.store.usageWindows("claude"),
    warnings,
  }).toEqual({
    first: window,
    limited: window,
    retryCount: 2,
    denied: null,
    deniedCount: 3,
    restored: next,
    same: next,
    unavailable: next,
    legacy: null,
    changes: 5,
    claude: { fiveHour: null, sevenDay, observedAt: 1000 },
    warnings: ["取得制限", "認証拒否", "サーバーエラー", "月枠なし、または値が不正"].map(
      (error) => ({ message: "Ollama Cloud の月枠を取得できませんでした。", error }),
    ),
  });
});

it("鍵のないときは月枠を問い合わせず、通信エラーの詳細も外に出さない", async () => {
  let calls = 0;
  let key: string | null = null;
  const cloud = new OllamaCloud({
    apiKey: () => key,
    fetch: async () => {
      calls++;
      throw new Error("example");
    },
  });
  const empty = (await cloud.usageWindows())._unsafeUnwrap();
  key = "test";
  const failure = (await cloud.usageWindows())._unsafeUnwrapErr();
  expect({ calls, empty, failure }).toEqual({
    calls: 1,
    empty: { available: false, fiveHour: null, sevenDay: null },
    failure: { message: "通信失敗" },
  });
});

it("ランナーの終了後に届いた前の契約の応答で消去後の月枠を戻さない", async () => {
  const f = fixture();
  const query = new UsageWindowsQuery({
    store: f.store,
    clock: f.clock,
    changed: (value) => f.changes.push(value),
  });
  const pending = query.afterTurn(
    "ollama-cloud",
    { usageWindows: async () => answer({ monthly: { percent: 27.5, resetsAt: 5000 } }) },
    () => {},
  );
  query.close();
  await pending;
  expect({ saved: f.store.usageWindows("ollama-cloud"), changes: f.changes }).toEqual({
    saved: null,
    changes: [],
  });
});
