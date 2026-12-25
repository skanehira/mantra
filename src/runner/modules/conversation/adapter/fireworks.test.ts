import { describe, expect, it } from "vite-plus/test";
import { ManualClock } from "../../../../test/manual-clock";
import { Fireworks } from "./fireworks";

const key = "fw-secret";
const account = "acct";
const email = "dev@example.com";
const accountHeader = "x-fireworks-account-id";
const emailHeader = "x-fireworks-developer-email";
const verifyUrl = "https://api.fireworks.ai/verifyApiKey";
const usersUrl =
  "https://api.fireworks.ai/v1/accounts/acct/users?filter=email%3D%22dev%40example.com%22&pageSize=2";
const usageUrl = "https://api.fireworks.ai/v1/accounts/acct/users/u1/nexusPlanUsage";
const verifyHeaders = { [accountHeader]: account, [emailHeader]: email };
const usersBody = { users: [{ name: `accounts/${account}/users/u1` }] };
const fiveHourReset = Date.parse("2026-12-25T18:07:44Z");
const monthlyReset = Date.parse("2027-01-21T00:00:00Z");
const usageBody = {
  rollingWindow: { usedPercent: 2.9637631725, endTime: "2026-12-25T18:07:44Z" },
  monthly: { usedPercent: 43.505420118, endTime: "2027-01-21T00:00:00Z" },
};
const expectedUsage = {
  available: true,
  fiveHour: { percent: 2.9637631725, resetsAt: fiveHourReset },
  sevenDay: null,
  monthly: { percent: 43.505420118, resetsAt: monthlyReset },
};
const emptyUsage = { available: true, fiveHour: null, sevenDay: null, monthly: null };

const verify =
  (headers: Record<string, string> = verifyHeaders, body = "not json") =>
  () =>
    new Response(body, { status: 200, headers });
const users =
  (body: unknown = usersBody) =>
  () =>
    Response.json(body);
const usage =
  (body: unknown = usageBody) =>
  () =>
    Response.json(body);

function scripted(replies: (() => Response | Promise<Response>)[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const reply = replies.shift();
    if (!reply) throw new Error(`unexpected request: ${url}`);
    return reply();
  };
  return { fetch: fetch as typeof fetch, calls };
}

describe("Fireworks の Nexus のプランの利用枠", () => {
  it("FIREWORKS_API_KEY が空白だけのときは、キーが無いとみなして問い合わせない", async () => {
    let calls = 0;
    const fireworks = new Fireworks({
      apiKey: () => "   ",
      fetch: (async () => {
        calls++;
        throw new Error("問い合わせない");
      }) as typeof fetch,
    });
    expect({
      hasKey: fireworks.hasKey(),
      apiKey: fireworks.apiKey(),
      answer: (await fireworks.usageWindows())._unsafeUnwrap(),
      calls,
    }).toEqual({
      hasKey: false,
      apiKey: null,
      answer: { available: false, fiveHour: null, sevenDay: null },
      calls: 0,
    });
  });

  it("アカウントとユーザーを解決して 5 時間の窓と月枠を写し、キーが変わらないあいだは解決を覚える", async () => {
    const fireworksKey = { value: key as string };
    const { fetch, calls } = scripted([
      verify(),
      users(),
      usage(),
      usage(),
      verify(),
      users(),
      usage(),
    ]);
    const fireworks = new Fireworks({ apiKey: () => fireworksKey.value, fetch });
    const first = await fireworks.usageWindows();
    const second = await fireworks.usageWindows();
    fireworksKey.value = "fw-next";
    const third = await fireworks.usageWindows();
    expect({
      results: [first, second, third].map((result) => result._unsafeUnwrap()),
      urls: calls.map(({ url }) => url),
      request: {
        method: calls[0]!.init?.method,
        headers: calls[0]!.init?.headers,
        redirect: calls[0]!.init?.redirect,
      },
    }).toEqual({
      results: [expectedUsage, expectedUsage, expectedUsage],
      urls: [verifyUrl, usersUrl, usageUrl, usageUrl, verifyUrl, usersUrl, usageUrl],
      request: {
        method: "GET",
        headers: { Authorization: `Bearer ${key}` },
        redirect: "manual",
      },
    });
  });

  it.each([
    {
      name: "アカウント ID のヘッダーが無い",
      replies: () => [verify({ [emailHeader]: email }), verify({ [emailHeader]: email })],
      calls: 2,
    },
    {
      name: "メールのヘッダーが空",
      replies: () => [
        verify({ [accountHeader]: account, [emailHeader]: "" }),
        verify({ [accountHeader]: account, [emailHeader]: "" }),
      ],
      calls: 2,
    },
    {
      name: "ユーザーが 0 件",
      replies: () => [verify(), users({ users: [] }), verify(), users({ users: [] })],
      calls: 4,
    },
    {
      name: "ユーザーが 2 件以上",
      replies: () => [
        verify(),
        users({ users: [{ name: "accounts/acct/users/u1" }, { name: "accounts/acct/users/u2" }] }),
        verify(),
        users({ users: [{ name: "accounts/acct/users/u1" }, { name: "accounts/acct/users/u2" }] }),
      ],
      calls: 4,
    },
    {
      name: "ユーザーが 1 件でも name の形が違う",
      replies: () => [
        verify(),
        users({ users: [{ name: "accounts/other/users/u1" }] }),
        verify(),
        users({ users: [{ name: "accounts/other/users/u1" }] }),
      ],
      calls: 4,
    },
  ])(
    "$name ときは両方の窓を null で返し、失敗した解決を覚えない",
    async ({ replies, calls: count }) => {
      const { fetch, calls } = scripted(replies());
      const fireworks = new Fireworks({ apiKey: () => key, fetch });
      const first = (await fireworks.usageWindows())._unsafeUnwrap();
      const second = (await fireworks.usageWindows())._unsafeUnwrap();
      expect({ first, second, calls: calls.length }).toEqual({
        first: emptyUsage,
        second: emptyUsage,
        calls: count,
      });
    },
  );

  it.each([
    {
      name: "verifyApiKey",
      replies: () => [() => new Response("no", { status: 401 })],
    },
    {
      name: "ユーザーの一覧",
      replies: () => [verify(), () => new Response("no", { status: 401 })],
    },
    {
      name: "nexusPlanUsage",
      replies: () => [verify(), users(), () => new Response("no", { status: 401 })],
    },
  ])("$name の 401 は認証拒否として利用枠を消す", async ({ replies }) => {
    const { fetch } = scripted(replies());
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    expect((await fireworks.usageWindows())._unsafeUnwrapErr()).toEqual({
      message: "認証拒否",
      clearWindows: true,
    });
  });

  it("nexusPlanUsage の 401 で覚えたアカウントとユーザーの組を消し、次の番で取り直す", async () => {
    const { fetch, calls } = scripted([
      verify(),
      users(),
      usage(),
      () => new Response("no", { status: 401 }),
      verify(),
      users(),
      usage(),
    ]);
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    await fireworks.usageWindows();
    const denied = await fireworks.usageWindows();
    const restored = await fireworks.usageWindows();
    expect({
      denied: denied._unsafeUnwrapErr(),
      restored: restored._unsafeUnwrap(),
      urls: calls.map(({ url }) => url),
    }).toEqual({
      denied: { message: "認証拒否", clearWindows: true },
      restored: expectedUsage,
      urls: [verifyUrl, usersUrl, usageUrl, usageUrl, verifyUrl, usersUrl, usageUrl],
    });
  });

  it.each([
    { name: "verifyApiKey の 403", replies: () => [() => new Response("no", { status: 403 })] },
    {
      name: "ユーザーの一覧の 404",
      replies: () => [verify(), () => new Response("no", { status: 404 })],
    },
    {
      name: "nexusPlanUsage の 400",
      replies: () => [verify(), users(), () => new Response("no", { status: 400 })],
    },
  ])("$name は Nexus のプランがないとして両方の窓を null で返す", async ({ replies }) => {
    const { fetch } = scripted(replies());
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    expect((await fireworks.usageWindows())._unsafeUnwrap()).toEqual(emptyUsage);
  });

  it("no plan の 4xx では覚えた組を残す", async () => {
    const { fetch, calls } = scripted([
      verify(),
      users(),
      usage(),
      () => new Response("no", { status: 403 }),
      usage(),
    ]);
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    await fireworks.usageWindows();
    const noPlan = await fireworks.usageWindows();
    const restored = await fireworks.usageWindows();
    expect({
      noPlan: noPlan._unsafeUnwrap(),
      restored: restored._unsafeUnwrap(),
      urls: calls.map(({ url }) => url),
    }).toEqual({
      noPlan: emptyUsage,
      restored: expectedUsage,
      urls: [verifyUrl, usersUrl, usageUrl, usageUrl, usageUrl],
    });
  });

  it.each<{
    name: string;
    status: number;
    headers: Record<string, string>;
    error: { message: string; retryAfterMs: number };
  }>([
    {
      name: "408 は要求の時間切れとして Retry-After の秒数を返す",
      status: 408,
      headers: { "Retry-After": "5" },
      error: { message: "要求の時間切れ", retryAfterMs: 5_000 },
    },
    {
      name: "429 は取得制限として Retry-After の秒数を返す",
      status: 429,
      headers: { "Retry-After": "90" },
      error: { message: "取得制限", retryAfterMs: 90_000 },
    },
    {
      name: "429 で Retry-After が無ければ待ち時間は 0 にする",
      status: 429,
      headers: {},
      error: { message: "取得制限", retryAfterMs: 0 },
    },
  ])("$name し、覚えた組を残す", async ({ status, headers, error }) => {
    const { fetch, calls } = scripted([
      verify(),
      users(),
      usage(),
      () => new Response("no", { status, headers }),
      usage(),
    ]);
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    await fireworks.usageWindows();
    const failed = await fireworks.usageWindows();
    const restored = await fireworks.usageWindows();
    expect({
      failed: failed._unsafeUnwrapErr(),
      restored: restored._unsafeUnwrap(),
      urls: calls.map(({ url }) => url),
    }).toEqual({
      failed: error,
      restored: expectedUsage,
      urls: [verifyUrl, usersUrl, usageUrl, usageUrl, usageUrl],
    });
  });

  it.each([
    {
      name: "5xx",
      reply: () => new Response("no", { status: 500 }),
      message: "サーバーエラー",
    },
    {
      name: "3xx",
      reply: () =>
        new Response("no", { status: 302, headers: { Location: "https://example.com" } }),
      message: "リダイレクト",
    },
    {
      name: "通信の失敗",
      reply: () => {
        throw new Error("secret fw-secret");
      },
      message: "通信失敗",
    },
  ])("$name は利用枠を残して失敗し、覚えた組を残す", async ({ reply, message }) => {
    const { fetch, calls } = scripted([verify(), users(), usage(), reply, usage()]);
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    await fireworks.usageWindows();
    const failed = await fireworks.usageWindows();
    const restored = await fireworks.usageWindows();
    expect({
      failed: failed._unsafeUnwrapErr(),
      restored: restored._unsafeUnwrap(),
      urls: calls.map(({ url }) => url),
    }).toEqual({
      failed: { message },
      restored: expectedUsage,
      urls: [verifyUrl, usersUrl, usageUrl, usageUrl, usageUrl],
    });
  });

  it("アカウントの解決から利用量の取得までをまとめて 8 秒で打ち切る", async () => {
    const clock = new ManualClock();
    let aborted = 0;
    const calls: string[] = [];
    const fireworks = new Fireworks({
      apiKey: () => key,
      clock,
      fetch: async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        if (calls.length === 1) return verify()();
        if (calls.length === 2) return users()();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted++;
            reject(new Error("secret"));
          });
        });
      },
    });
    let settled = false;
    const pending = fireworks.usageWindows().then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    await clock.advance(7_999);
    const before = { aborted, settled, calls: calls.length };
    await clock.advance(1);
    const result = await pending;
    expect({ before, after: { aborted, result: result._unsafeUnwrapErr() } }).toEqual({
      before: { aborted: 0, settled: false, calls: 3 },
      after: { aborted: 1, result: { message: "時間切れ" } },
    });
  });

  it.each([
    {
      name: "ユーザーの一覧の本文が読めない",
      replies: () => [verify(), () => new Response("not json", { status: 200 })],
    },
    {
      name: "nexusPlanUsage の本文が読めない",
      replies: () => [verify(), users(), () => new Response("not json", { status: 200 })],
    },
  ])("$name ときは利用枠を消して失敗する", async ({ replies }) => {
    const { fetch } = scripted(replies());
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    expect((await fireworks.usageWindows())._unsafeUnwrapErr()).toEqual({
      message: "応答の形式が不正",
      clearWindows: true,
    });
  });

  it("verifyApiKey は本文を読まない", async () => {
    const { fetch } = scripted([verify(verifyHeaders, "not json"), users(), usage()]);
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    expect((await fireworks.usageWindows())._unsafeUnwrap()).toEqual(expectedUsage);
  });

  it.each([
    {
      name: "両方の窓が正しく、100% を超える使用率もそのまま写す",
      body: {
        rollingWindow: { usedPercent: 2.9637631725, endTime: "2026-12-25T18:07:44Z" },
        monthly: { usedPercent: 105.7, endTime: "2027-01-21T00:00:00Z" },
      },
      expected: {
        available: true,
        fiveHour: { percent: 2.9637631725, resetsAt: fiveHourReset },
        sevenDay: null,
        monthly: { percent: 105.7, resetsAt: monthlyReset },
      },
    },
    {
      name: "5 時間の窓の使用率が負なら 5 時間の窓だけを null にする",
      body: {
        rollingWindow: { usedPercent: -1, endTime: "2026-12-25T18:07:44Z" },
        monthly: usageBody.monthly,
      },
      expected: {
        available: true,
        fiveHour: null,
        sevenDay: null,
        monthly: expectedUsage.monthly,
      },
    },
    {
      name: "5 時間の窓の endTime が解釈できなければ 5 時間の窓だけを null にする",
      body: {
        rollingWindow: { usedPercent: 2, endTime: "not a date" },
        monthly: usageBody.monthly,
      },
      expected: {
        available: true,
        fiveHour: null,
        sevenDay: null,
        monthly: expectedUsage.monthly,
      },
    },
    {
      name: "月枠の使用率が数でなければ月枠だけを null にする",
      body: {
        rollingWindow: usageBody.rollingWindow,
        monthly: { usedPercent: "43", endTime: "2027-01-21T00:00:00Z" },
      },
      expected: {
        available: true,
        fiveHour: expectedUsage.fiveHour,
        sevenDay: null,
        monthly: null,
      },
    },
    {
      name: "月枠の endTime が欠けていれば月枠だけを null にする",
      body: { rollingWindow: usageBody.rollingWindow, monthly: { usedPercent: 43 } },
      expected: {
        available: true,
        fiveHour: expectedUsage.fiveHour,
        sevenDay: null,
        monthly: null,
      },
    },
    {
      name: "両方の窓が無ければ両方の窓を null にする",
      body: {},
      expected: emptyUsage,
    },
  ])("$name", async ({ body, expected }) => {
    const { fetch } = scripted([verify(), users(), usage(body)]);
    const fireworks = new Fireworks({ apiKey: () => key, fetch });
    expect((await fireworks.usageWindows())._unsafeUnwrap()).toEqual(expected);
  });

  it("同時に始まった問い合わせはアカウントの解決と利用量の取得を共有する", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    const fireworks = new Fireworks({
      apiKey: () => key,
      fetch: async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        calls.push(url);
        if (calls.length === 3) await gate;
        if (url === verifyUrl) return verify()();
        if (url === usersUrl) return users()();
        return usage()();
      },
    });
    const pending = Promise.all([fireworks.usageWindows(), fireworks.usageWindows()]);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const results = (await pending).map((result) => result._unsafeUnwrap());
    expect({ results, urls: calls }).toEqual({
      results: [expectedUsage, expectedUsage],
      urls: [verifyUrl, usersUrl, usageUrl],
    });
  });
});
