import { expect, it } from "vite-plus/test";
import { ManualClock } from "../../../../test/manual-clock";
import { OllamaCloud, ollamaModelInfo, parseOllamaCatalog, monthlyUsage } from "./ollama-cloud";

it("ツールに対応するモデルだけを重複なく残し、既定の 1214 版を先頭に置いて既定にする", () => {
  const parsed = parseOllamaCatalog({
    models: [
      { model: "llama3", capabilities: ["completion"] },
      { model: "qwen3:cloud", capabilities: ["tools"] },
      { model: "deepseek-v4.1-flash:1214", capabilities: ["tools", "vision"] },
      { model: "qwen3:cloud", capabilities: ["tools"] },
      { model: "bad id", capabilities: ["tools"] },
      { model: "", capabilities: ["tools"] },
    ],
  })._unsafeUnwrap();
  expect(ollamaModelInfo(parsed)).toEqual([
    {
      id: "deepseek-v4.1-flash:1214",
      displayName: "deepseek-v4.1-flash:1214 (既定)",
      isDefault: true,
      apiProvider: "ollama-cloud",
    },
    {
      id: "qwen3:cloud",
      displayName: "qwen3:cloud",
      isDefault: false,
      apiProvider: "ollama-cloud",
    },
  ]);
});

it("既定の 1214 版が一覧に無ければ、別のモデルを既定にしない", () => {
  const parsed = parseOllamaCatalog({
    models: [{ model: "qwen3:cloud", capabilities: ["tools"] }],
  })._unsafeUnwrap();
  expect(ollamaModelInfo(parsed)).toEqual([
    {
      id: "qwen3:cloud",
      displayName: "qwen3:cloud",
      isDefault: false,
      apiProvider: "ollama-cloud",
    },
  ]);
});

it("壊れた応答はエラーにする", () => {
  expect(parseOllamaCatalog({ models: "broken" }).isErr()).toBe(true);
  expect(parseOllamaCatalog(null).isErr()).toBe(true);
});

it("空の一覧は正常な空の配列になる", () => {
  expect(parseOllamaCatalog({ models: [] })._unsafeUnwrap()).toEqual([]);
});

const period = { from: "2026-11-15T09:30:00Z", until: "2026-12-15T09:30:00Z" };
const start = Date.parse(period.from);
const end = Date.parse(period.until);
const included = { allowance_usd: 0.3, balance_usd: 0.27, period };

it.each([
  { name: "月初ちょうどの十進の境界", input: included, now: start, percent: 10 },
  {
    name: "月末直前の残高ゼロ",
    input: { ...included, balance_usd: 0 },
    now: end - 1,
    percent: 100,
  },
  { name: "未使用", input: { ...included, balance_usd: 0.3 }, now: start, percent: 0 },
  { name: "月初より前", input: included, now: start - 1, percent: null },
  { name: "月末ちょうど", input: included, now: end, percent: null },
  { name: "負の残高", input: { ...included, balance_usd: -1 }, now: start, percent: null },
  {
    name: "総額より大きな残高",
    input: { ...included, balance_usd: 0.31 },
    now: start,
    percent: null,
  },
  {
    name: "総額なし",
    input: { ...included, allowance_usd: 0, balance_usd: 0 },
    now: start,
    percent: null,
  },
  {
    name: "不正な日付",
    input: { ...included, period: { ...period, until: "2027-02-30T00:00:00Z" } },
    now: start,
    percent: null,
  },
  {
    name: "UTC 指定なし",
    input: { ...included, period: { ...period, until: "2027-01-01T00:00:00" } },
    now: start,
    percent: null,
  },
  { name: "旧プラン", input: { weekly: { remaining_percent: 90 } }, now: start, percent: null },
])("月枠の算出で $name を扱う", ({ input, now, percent }) => {
  expect(monthlyUsage({ included: input }, now)).toEqual(
    percent === null ? null : { percent, resetsAt: end },
  );
});

it("モデル情報は認証なしで同一タグの取得をまとめ、取得成功から 60 秒で取り直す", async () => {
  let now = 1;
  const calls: unknown[] = [];
  const cloud = new OllamaCloud({
    apiKey: () => "test",
    now: () => now,
    fetch: async (url, init) => {
      calls.push({ url, method: init?.method, body: init?.body, headers: init?.headers });
      return Response.json({
        model_info: {
          "general.architecture": "sample",
          "wrong.context_length": 400,
          "sample.context_length": 200,
        },
      });
    },
  });
  const read = async () => (await cloud.contextLimit("m:1"))._unsafeUnwrap();
  const first = await Promise.all([read(), read()]);
  now += 59999;
  const cached = await read();
  const before = calls.length;
  now++;
  const renewed = await read();
  const request = {
    url: "https://ollama.com/api/show",
    method: "POST",
    body: '{"model":"m:1"}',
    headers: { "Content-Type": "application/json" },
  };
  expect({ first, cached, before, renewed, calls }).toEqual({
    first: [200, 200],
    cached: 200,
    before: 1,
    renewed: 200,
    calls: [request, request],
  });
});

it("モデル情報と月枠の通信は 8 秒で中断し、応答や認証情報をエラーに残さない", async () => {
  const clock = new ManualClock();
  let aborted = 0;
  const cloud = new OllamaCloud({
    apiKey: () => "example",
    clock,
    fetch: async (_, init) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted++;
          reject(new Error("example"));
        });
      }),
  });
  const pending = Promise.all([cloud.contextLimit("m:1"), cloud.usageWindows()]);
  await clock.advance(7999);
  const before = aborted;
  await clock.advance(1);
  expect({ before, aborted, errors: (await pending).map((r) => r._unsafeUnwrapErr()) }).toEqual({
    before: 0,
    aborted: 2,
    errors: [{ message: "時間切れ" }, { message: "時間切れ" }],
  });
});

it("残高がわずかに残るときは浮動小数点の丸めで 100% と表示しない", () => {
  const usage = monthlyUsage(
    { included: { allowance_usd: 100000000, balance_usd: 0.000000001, period } },
    start,
  );
  expect(Math.floor(usage!.percent)).toBe(99);
});
