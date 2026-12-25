import { describe, expect, it } from "vite-plus/test";
import type { PublicStatusLine, UsageWindows } from "../../../shared/status-line";
import { formatStatusLine } from "./format";

const now = Date.parse("2026-12-01T09:00:00+09:00");
const sevenDayReset = Date.parse("2026-12-06T16:00:00+09:00");
const fiveHourReset = Date.parse("2026-12-01T18:00:00+09:00");
const fireworksFiveHourReset = Date.parse("2026-12-26T03:07:00+09:00");
const fireworksMonthlyReset = Date.parse("2027-01-21T09:00:00+09:00");
const fireworksWindows: UsageWindows = {
  fiveHour: { percent: 2.9637631725, resetsAt: fireworksFiveHourReset },
  sevenDay: null,
  monthly: { percent: 43.505420118, resetsAt: fireworksMonthlyReset },
  observedAt: now,
};
const conversation: PublicStatusLine = {
  model: "Opus 5.5",
  effort: "high",
  thinking: true,
  fast: false,
  apiDurationMs: 397_000,
  contextPercent: 15.2,
  sessionId: "a02857f8-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
};
const windows: UsageWindows = {
  fiveHour: null,
  sevenDay: { percent: 78, resetsAt: sevenDayReset },
  observedAt: now,
};
const format = (
  overrides: Partial<PublicStatusLine> | null,
  usage: UsageWindows | null = windows,
  at = now,
) =>
  formatStatusLine({
    conversation: overrides === null ? null : { ...conversation, ...overrides },
    windows: { claude: usage, codex: null },
    agents: ["claude"],
    conversationAgent: overrides === null ? undefined : "claude",
    conversationApiProvider: overrides === null ? undefined : "default",
    now: at,
    timeZone: "Asia/Tokyo",
  });

describe("ステータスラインの文字列", () => {
  it("会話の全要素を、決まった順と書式で ` | ` で区切って並べる", () => {
    expect(format({})).toBe(
      "6m37s | ctx:15% | 7d:78% →12/6 16:00 | デフォルト / Opus 5.5, high, think | sid:a02857f8",
    );
  });

  it("会話が無ければ、利用枠の要素だけを出す", () => {
    expect(format(null)).toBe("7d:78% →12/6 16:00");
  });

  it("利用枠も会話も無ければ、空の文字列になる", () => {
    expect(format(null, null)).toBe("");
  });

  it("月枠のない古い応答では Ollama Cloud の会話に他社の利用枠を出さず、プロバイダー名も Ollama Cloud にする", () => {
    expect(
      formatStatusLine({
        conversation,
        windows: { claude: windows, codex: null },
        agents: ["claude"],
        conversationAgent: "claude",
        conversationApiProvider: "ollama-cloud",
        now,
        timeZone: "Asia/Tokyo",
      }),
    ).toBe("6m37s | ctx:15% | Ollama Cloud / Opus 5.5, high, think | sid:a02857f8");
  });

  it("Ollama Cloud の会話で最後の番の effort が max のとき、モデルの項目に max を出す", () => {
    expect(
      formatStatusLine({
        conversation: { ...conversation, model: "deepseek-v4.1-flash:1214", effort: "max" },
        windows: { claude: windows, codex: null },
        agents: ["claude"],
        conversationAgent: "claude",
        conversationApiProvider: "ollama-cloud",
        now,
        timeZone: "Asia/Tokyo",
      }),
    ).toBe("6m37s | ctx:15% | Ollama Cloud / deepseek-v4.1-flash:1214, max, think | sid:a02857f8");
  });

  it("（US-083）Fireworks の会話では、モデルを Fireworks / deepseek-v4p1-flash-1214-ultrafast と出し、利用枠を 5h と m の順に出す", () => {
    expect(
      formatStatusLine({
        conversation: {
          ...conversation,
          model: "deepseek-v4p1-flash-1214-ultrafast",
          effort: "max",
        },
        windows: {
          claude: windows,
          codex: windows,
          "ollama-cloud": { ...windows, monthly: { percent: 27, resetsAt: sevenDayReset } },
          fireworks: fireworksWindows,
        },
        agents: ["claude", "codex"],
        providers: ["fireworks"],
        conversationAgent: "claude",
        conversationApiProvider: "fireworks",
        now,
        timeZone: "Asia/Tokyo",
      }),
    ).toBe(
      "6m37s | ctx:15% | 5h:2% →12/26 03:07, m:43% →1/21 09:00 | Fireworks / deepseek-v4p1-flash-1214-ultrafast, max, think | sid:a02857f8",
    );
  });

  it("（US-083）Fireworks の会話で Nexus のプランがないときは、利用枠の要素を出さない", () => {
    expect(
      formatStatusLine({
        conversation: {
          ...conversation,
          model: "deepseek-v4p1-flash-1214-ultrafast",
          effort: "max",
        },
        windows: { claude: windows, codex: windows, fireworks: null },
        agents: ["claude", "codex"],
        providers: ["fireworks"],
        conversationAgent: "claude",
        conversationApiProvider: "fireworks",
        now,
        timeZone: "Asia/Tokyo",
      }),
    ).toBe(
      "6m37s | ctx:15% | Fireworks / deepseek-v4p1-flash-1214-ultrafast, max, think | sid:a02857f8",
    );
  });

  it("（US-083）Fireworks の使用率が 100% を超えたときは 100 に丸めず、切り捨てた値を出す", () => {
    expect(
      formatStatusLine({
        conversation: null,
        windows: {
          claude: null,
          codex: null,
          fireworks: {
            ...fireworksWindows,
            fiveHour: { percent: 100.9, resetsAt: fireworksFiveHourReset },
            monthly: { percent: 105.9, resetsAt: fireworksMonthlyReset },
          },
        },
        agents: [],
        providers: ["fireworks"],
        now,
        timeZone: "Asia/Tokyo",
      }),
    ).toBe("5h:100% →12/26 03:07, m:105% →1/21 09:00");
  });

  it("Ollama Cloud の月枠が 100% を超える保存値なら、月枠の要素を出さない", () => {
    expect(
      formatStatusLine({
        conversation: null,
        windows: {
          claude: null,
          codex: null,
          "ollama-cloud": {
            ...windows,
            fiveHour: null,
            sevenDay: null,
            monthly: { percent: 105, resetsAt: sevenDayReset },
          },
        },
        agents: [],
        providers: ["ollama-cloud"],
        now,
        timeZone: "Asia/Tokyo",
      }),
    ).toBe("");
  });

  it.each([
    {
      name: "5 時間の窓は戻る時刻を過ぎると矢印以降を消し、月枠は戻る時刻を過ぎると区切りごと消す",
      at: fireworksMonthlyReset,
      expected: "5h:2%",
    },
    {
      name: "5 時間の窓の戻る時刻ちょうどでは矢印以降を消し、月枠は残す",
      at: fireworksFiveHourReset,
      expected: "5h:2%, m:43% →1/21 09:00",
    },
    {
      name: "戻る時刻の 1 ミリ秒前は、まだ時刻を出す",
      at: fireworksFiveHourReset - 1,
      expected: "5h:2% →12/26 03:07, m:43% →1/21 09:00",
    },
  ])("Fireworks の $name", ({ at, expected }) => {
    expect(
      formatStatusLine({
        conversation: null,
        windows: { claude: null, codex: null, fireworks: fireworksWindows },
        agents: [],
        providers: ["fireworks"],
        now: at,
        timeZone: "Asia/Tokyo",
      }),
    ).toBe(expected);
  });

  it.each([
    {
      name: "5 時間の窓の戻る時刻が分からなければ 5 時間の窓を省き、月枠は出す",
      windows: {
        ...fireworksWindows,
        fiveHour: { percent: 2, resetsAt: null },
      },
      expected: "m:43% →1/21 09:00",
    },
    {
      name: "月枠の戻る時刻が分からなければ月枠を省き、5 時間の窓は出す",
      windows: {
        ...fireworksWindows,
        monthly: { percent: 43, resetsAt: null as unknown as number },
      },
      expected: "5h:2% →12/26 03:07",
    },
    {
      name: "どちらの戻る時刻も分からなければ、利用枠の要素を出さない",
      windows: {
        ...fireworksWindows,
        fiveHour: { percent: 2, resetsAt: null },
        monthly: { percent: 43, resetsAt: Number.NaN },
      },
      expected: "",
    },
    {
      name: "負の使用率の窓は出さず、ほかの窓は出す",
      windows: {
        ...fireworksWindows,
        fiveHour: { percent: -1, resetsAt: fireworksFiveHourReset },
      },
      expected: "m:43% →1/21 09:00",
    },
    {
      name: "非有限の使用率の窓は出さず、ほかの窓は出す",
      windows: {
        ...fireworksWindows,
        monthly: { percent: Number.POSITIVE_INFINITY, resetsAt: fireworksMonthlyReset },
      },
      expected: "5h:2% →12/26 03:07",
    },
  ])("Fireworks の $name", ({ windows: fireworks, expected }) => {
    expect(
      formatStatusLine({
        conversation: null,
        windows: { claude: null, codex: null, fireworks },
        agents: [],
        providers: ["fireworks"],
        now,
        timeZone: "Asia/Tokyo",
      }),
    ).toBe(expected);
  });

  it.each([
    {
      name: "番が終わっていない会話は、経過時間とコンテキストを区切りごと出さない",
      values: { apiDurationMs: null, contextPercent: null, effort: null },
      usage: windows,
      expected: "7d:78% →12/6 16:00 | デフォルト / Opus 5.5, think | sid:a02857f8",
    },
    {
      name: "利用枠が無ければ、利用枠の要素を区切りごと出さない",
      values: {},
      usage: null,
      expected: "6m37s | ctx:15% | デフォルト / Opus 5.5, high, think | sid:a02857f8",
    },
    {
      name: "モデルの 4 項目がどれも無ければ、モデルの要素を区切りごと出さない",
      values: { model: null, effort: null, thinking: false, fast: null },
      usage: windows,
      expected: "6m37s | ctx:15% | 7d:78% →12/6 16:00 | sid:a02857f8",
    },
    {
      name: "モデルが不明でも effort があればプロバイダー名と / を省いて出す",
      values: { model: null, effort: "high" },
      usage: windows,
      expected: "6m37s | ctx:15% | 7d:78% →12/6 16:00 | high, think | sid:a02857f8",
    },
    {
      name: "セッションの識別子がまだ無ければ、セッションの要素を出さない",
      values: { sessionId: null },
      usage: windows,
      expected: "6m37s | ctx:15% | 7d:78% →12/6 16:00 | デフォルト / Opus 5.5, high, think",
    },
  ])("$name", ({ values, usage, expected }) => {
    expect(format(values, usage)).toBe(expected);
  });

  it.each([
    { apiDurationMs: 59_999, expected: "59s" },
    { apiDurationMs: 60_000, expected: "1m00s" },
    { apiDurationMs: 3_599_999, expected: "59m59s" },
    { apiDurationMs: 3_600_000, expected: "1h00m" },
    { apiDurationMs: 3_900_000, expected: "1h05m" },
  ])("経過時間 $apiDurationMs ミリ秒は $expected と書く", ({ apiDurationMs, expected }) => {
    expect(format({ apiDurationMs }, null).split(" | ")[0]).toBe(expected);
  });

  it.each([
    { contextPercent: 0, expected: "ctx:0%" },
    { contextPercent: 15.99, expected: "ctx:15%" },
    { contextPercent: 100, expected: "ctx:100%" },
  ])("コンテキストの使用率 $contextPercent は $expected と書く", ({ contextPercent, expected }) => {
    expect(format({ contextPercent }, null).split(" | ")[1]).toBe(expected);
  });

  it.each([
    {
      name: "2 つの窓は 5h を先に置き、`, ` で区切る",
      usage: {
        fiveHour: { percent: 36.9, resetsAt: fiveHourReset },
        sevenDay: { percent: 0, resetsAt: sevenDayReset },
      },
      at: now,
      expected: "5h:36% →12/1 18:00, 7d:0% →12/6 16:00",
    },
    {
      name: "戻る時刻が分からない窓は ` →` 以降を出さない",
      usage: { fiveHour: null, sevenDay: { percent: 78, resetsAt: null } },
      at: now,
      expected: "7d:78%",
    },
    {
      name: "戻る時刻を過ぎた窓は、使用率を出したまま ` →` 以降だけを消す",
      usage: {
        fiveHour: { percent: 36, resetsAt: fiveHourReset },
        sevenDay: { percent: 78, resetsAt: sevenDayReset },
      },
      at: fiveHourReset,
      expected: "5h:36%, 7d:78% →12/6 16:00",
    },
    {
      name: "戻る時刻の 1 ミリ秒前は、まだ時刻を出す",
      usage: { fiveHour: { percent: 36, resetsAt: fiveHourReset }, sevenDay: null },
      at: fiveHourReset - 1,
      expected: "5h:36% →12/1 18:00",
    },
    {
      name: "時と分は 2 桁、月と日は 0 を付けずに書く",
      usage: {
        fiveHour: { percent: 5, resetsAt: Date.parse("2027-01-02T03:04:00+09:00") },
        sevenDay: null,
      },
      at: now,
      expected: "5h:5% →1/2 03:04",
    },
  ])("$name", ({ usage, at, expected }) => {
    expect(format(null, { ...usage, observedAt: now }, at)).toBe(expected);
  });

  it("戻る時刻は、指定した地域の時刻で書く", () => {
    expect(
      formatStatusLine({
        conversation: null,
        windows: { claude: windows, codex: null },
        agents: ["claude"],
        now,
        timeZone: "UTC",
      }),
    ).toBe("7d:78% →12/6 07:00");
  });

  it.each([
    {
      name: "表示名の ` (` 以降を落とす",
      values: { model: "Opus 5.5 (1M context)" },
      expected: "デフォルト / Opus 5.5, high, think",
    },
    {
      name: "fast mode なら fast を足し、無効の思考は落とす",
      values: { thinking: false, fast: true },
      expected: "デフォルト / Opus 5.5, high, fast",
    },
  ])("モデルの要素は、$name", ({ values, expected }) => {
    expect(format({ ...values, sessionId: null }, null).split(" | ")[2]).toBe(expected);
  });
});

it("一覧では利用枠を Claude Code、Codex の順に名前付きで出す", () => {
  expect(
    formatStatusLine({
      conversation: null,
      windows: {
        claude: windows,
        codex: { ...windows, sevenDay: { percent: 12, resetsAt: null } },
      },
      agents: ["claude", "codex"],
      now,
      timeZone: "Asia/Tokyo",
    }),
  ).toBe("claude 7d:78% →12/6 16:00 | codex 7d:12%");
});

it("（US-083）一覧では Fireworks を他の接続先の後に fireworks の名前を付けて出す", () => {
  expect(
    formatStatusLine({
      conversation: null,
      windows: {
        claude: windows,
        codex: null,
        "ollama-cloud": { ...windows, monthly: { percent: 27, resetsAt: sevenDayReset } },
        fireworks: fireworksWindows,
      },
      agents: ["claude"],
      providers: ["claude", "codex", "ollama-cloud", "fireworks"],
      now,
      timeZone: "Asia/Tokyo",
    }),
  ).toBe(
    "claude 7d:78% →12/6 16:00 | ollama m:27% →12/6 16:00 | fireworks 5h:2% →12/26 03:07, m:43% →1/21 09:00",
  );
});

it.each([
  { view: "一覧", conversationAgent: undefined, expected: "7d:78% →12/6 16:00" },
  {
    view: "登録から外れた Codex の会話",
    conversationAgent: "codex" as const,
    expected: "codex 7d:12%",
  },
])("$view では対象のエージェントの利用枠だけを出す", ({ conversationAgent, expected }) => {
  expect(
    formatStatusLine({
      conversation: null,
      conversationAgent,
      windows: {
        claude: windows,
        codex: { ...windows, sevenDay: { percent: 12, resetsAt: null } },
      },
      agents: ["claude"],
      now,
      timeZone: "Asia/Tokyo",
    }),
  ).toBe(expected);
});

it.each([-0.1, 103.4])("範囲外のコンテキスト使用率 %s を区切りごと省く", (contextPercent) => {
  expect(format({ contextPercent })).toBe(
    "6m37s | 7d:78% →12/6 16:00 | デフォルト / Opus 5.5, high, think | sid:a02857f8",
  );
});
it("会話の値が届く前でも、一覧対象外の Ollama Cloud の月枠だけを名前付きで出す", () => {
  expect(
    formatStatusLine({
      conversation: null,
      conversationAgent: "claude",
      conversationApiProvider: "ollama-cloud",
      agents: ["claude"],
      windows: {
        claude: windows,
        codex: null,
        "ollama-cloud": { ...windows, monthly: { percent: 0, resetsAt: sevenDayReset } },
      },
      now,
      timeZone: "Asia/Tokyo",
    }),
  ).toBe("ollama m:0% →12/6 16:00");
});
