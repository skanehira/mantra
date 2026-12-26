import { expect, it, vi } from "vite-plus/test";
import { createBuildCheck } from "./build-check";
import { createRestoreConnection } from "./restore-connection";

const me = (build: string, init?: ResponseInit) =>
  Response.json({ login: "dev@example.com", device: "Mac", build }, init);

function gatedJson(build: string, gate: Promise<void>, started: () => void) {
  const response = me(build);
  const clone = response.clone.bind(response);
  response.clone = () => {
    const copy = clone();
    copy.json = async () => {
      started();
      await gate;
      return { login: "dev@example.com", device: "Mac", build };
    };
    return copy;
  };
  return response;
}

function setup() {
  const fetcher = vi.fn<typeof fetch>();
  const reload = vi.fn();
  const show = vi.fn<() => void>();
  const restore = createRestoreConnection({
    fetcher,
    origin: "https://mantra.test",
    storage: window.sessionStorage,
    reload,
  });
  const check = createBuildCheck({ show });
  const send = (
    target: ReturnType<typeof createBuildCheck>,
    build: string,
    headers?: HeadersInit,
  ) => {
    fetcher.mockReturnValueOnce(Promise.resolve(me(build, { headers })));
    return restore.verify(new AbortController().signal, target.observe);
  };
  const connect = (build: string, headers?: HeadersInit) => send(check, build, headers);
  return { check, fetcher, show, connect, send, restore, reload };
}

it("（US-052）画面のサーバーを新しい版で起動し直すと、つながり直したときに最初に確認した版と違う版が現れたのでアプリの更新を知らせ、一度知らせたらページを読み直すまで知らせない", async () => {
  const { connect, fetcher, show } = setup();
  await connect("first");
  const afterFirst = show.mock.calls.length;
  await connect("first");
  const afterSame = show.mock.calls.length;
  await connect("second");
  const afterChange = show.mock.calls.length;
  await connect("second");
  await connect("third");

  expect({
    afterFirst,
    afterSame,
    afterChange,
    total: show.mock.calls.length,
    request: fetcher.mock.lastCall,
  }).toEqual({
    afterFirst: 0,
    afterSame: 0,
    afterChange: 1,
    total: 1,
    request: ["/api/me", { cache: "no-store", signal: expect.any(AbortSignal) }],
  });
});

it("（US-052）画面のサーバーを起動し直さずに画面のファイルだけをビルドし直して画面を読み直しても、最初の応答と同じ版ならアプリの更新を知らせない", async () => {
  const { connect, send, show } = setup();
  await connect("server");
  const beforeReload = show.mock.calls.length;
  const reloadedShow = vi.fn<() => void>();
  const reloaded = createBuildCheck({ show: reloadedShow });
  await send(reloaded, "server");
  const afterReload = reloadedShow.mock.calls.length;
  await send(reloaded, "updated");

  expect({ beforeReload, afterReload, afterUpdate: reloadedShow.mock.calls.length }).toEqual({
    beforeReload: 0,
    afterReload: 0,
    afterUpdate: 1,
  });
});

it("画面を読み直すと覚えた版と通知済みの状態を捨て、そのときの最初の応答から判定し直す", async () => {
  const { connect, send, show } = setup();
  await connect("v1");
  await connect("v2");
  const beforeReload = show.mock.calls.length;
  const reloadedShow = vi.fn<() => void>();
  const reloaded = createBuildCheck({ show: reloadedShow });
  await send(reloaded, "v2");
  const afterReload = reloadedShow.mock.calls.length;
  await send(reloaded, "v3");

  expect({ beforeReload, afterReload, afterChange: reloadedShow.mock.calls.length }).toEqual({
    beforeReload: 1,
    afterReload: 0,
    afterChange: 1,
  });
});

it.each([
  { label: "503", failed: () => me("failed", { status: 503 }) },
  { label: "本文が読めない", failed: () => new Response("not json") },
])(
  "最初の確認が「$label」で失敗したときは識別子を覚えず、次に成功した応答を最初の識別子にする",
  async ({ failed }) => {
    const { check, connect, show } = setup();
    await check.observe(failed());
    await connect("first");
    const afterFirstSuccess = show.mock.calls.length;
    await connect("second");

    expect({ afterFirstSuccess, afterChange: show.mock.calls.length }).toEqual({
      afterFirstSuccess: 0,
      afterChange: 1,
    });
  },
);

it.each([
  { label: "503", failed: () => me("second", { status: 503 }) },
  { label: "本文が読めない", failed: () => new Response("not json") },
])(
  "識別子を覚えたあとの確認が「$label」で失敗しても、覚えた識別子を変えず通知もしない",
  async ({ failed }) => {
    const { check, connect, show } = setup();
    await connect("first");
    await check.observe(failed());
    const afterFailure = show.mock.calls.length;
    await connect("second");

    expect({ afterFailure, afterChange: show.mock.calls.length }).toEqual({
      afterFailure: 0,
      afterChange: 1,
    });
  },
);

it("最初の確認の応答が同時に返ったときは、先に成功した応答を最初の識別子にする", async () => {
  const { check, fetcher, show, restore } = setup();
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  let startedCount = 0;
  let bothStarted!: () => void;
  const ready = new Promise<void>((resolve) => {
    bothStarted = resolve;
  });
  const started = () => {
    if (++startedCount === 2) bothStarted();
  };
  fetcher
    .mockReturnValueOnce(Promise.resolve(gatedJson("first-request", firstGate, started)))
    .mockReturnValueOnce(Promise.resolve(gatedJson("second-request", secondGate, started)));
  const first = restore.verify(new AbortController().signal, check.observe);
  const second = restore.verify(new AbortController().signal, check.observe);
  await ready;
  releaseSecond();
  await second;
  releaseFirst();
  await first;

  expect(show.mock.calls.length).toBe(1);
});

it("確認の途中で接続が閉じた応答を最初の識別子にしない", async () => {
  const { check, fetcher, show, restore, connect } = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const connection = new AbortController();
  fetcher.mockReturnValueOnce(Promise.resolve(gatedJson("aborted", gate, started)));
  const pending = restore.verify(connection.signal, check.observe);
  await ready;
  connection.abort();
  release();
  await pending;
  await connect("first");
  const afterFirst = show.mock.calls.length;
  await connect("second");

  expect({ afterFirst, shown: show.mock.calls.length }).toEqual({ afterFirst: 0, shown: 1 });
});

it("動的チャンクの失敗でも、画面を再読込せずアプリの更新を知らせる", () => {
  const { check, fetcher, show } = setup();
  const detach = check.watchChunks(window);
  try {
    const failed = new Event("vite:preloadError", { cancelable: true });
    window.dispatchEvent(failed);
    detach();
    window.dispatchEvent(new Event("vite:preloadError"));
    expect({
      shown: show.mock.calls.length,
      prevented: failed.defaultPrevented,
      fetched: fetcher.mock.calls.length,
    }).toEqual({ shown: 1, prevented: false, fetched: 0 });
  } finally {
    detach();
  }
});

it("動的チャンクの失敗は、識別子の比較で通知済みでも失敗するたびにアプリの更新を知らせる", async () => {
  const { check, connect, show } = setup();
  const detach = check.watchChunks(window);
  try {
    await connect("first");
    await connect("second");
    const beforeFailure = show.mock.calls.length;
    window.dispatchEvent(new Event("vite:preloadError"));
    window.dispatchEvent(new Event("vite:preloadError"));
    expect({ beforeFailure, shown: show.mock.calls.length }).toEqual({
      beforeFailure: 1,
      shown: 3,
    });
  } finally {
    detach();
  }
});

it("接続が閉じたあとに戻った版を知らせない", async () => {
  const { check, fetcher, show, restore } = setup();
  let sendResponse!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    sendResponse = resolve;
  });
  const connection = new AbortController();
  fetcher.mockReturnValueOnce(response);
  const pending = restore.verify(connection.signal, check.observe);
  connection.abort();
  sendResponse(me("new"));
  await pending;
  expect({ requested: fetcher.mock.calls.length, shown: show.mock.calls.length }).toEqual({
    requested: 1,
    shown: 0,
  });
});

it("データベースが入れ替わった応答では再読込だけを行い、新しい版を知らせない", async () => {
  const { connect, fetcher, show, reload } = setup();
  try {
    await connect("loaded");
    await connect("new", {
      "x-mantra-restore-generation": "replacement",
      "x-mantra-restore-request": "request",
    });
    expect({
      requested: fetcher.mock.calls.length,
      reload: reload.mock.calls,
      shown: show.mock.calls.length,
    }).toEqual({ requested: 2, reload: [["request"]], shown: 0 });
  } finally {
    window.sessionStorage.clear();
  }
});
