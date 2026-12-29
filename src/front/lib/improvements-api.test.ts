import { expect, it, vi } from "vite-plus/test";
import type { ImprovementsResponse } from "../../shared/api/improvements";
import type { ImprovementView } from "../../shared/settings/improvement";
import type { ServerMessage } from "../../shared/ws";
import {
  createImprovementsApi,
  createImprovementsStore,
  createUnconsumedConversationsStore,
  ImprovementApiError,
  reviewCount,
} from "./improvements-api";

const view = (running: boolean): ImprovementView => ({
  enabled: true,
  personalRepository: "",
  personalPaths: "",
  state: {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: null,
    running,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: null,
  },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function feed() {
  const receivers = new Map<string, (message?: ServerMessage) => void>();
  return {
    subscribe: (topic: string, receive: (message?: ServerMessage) => void) => {
      receivers.set(topic, receive);
      return () => receivers.delete(topic);
    },
    send: (topic: string, message?: ServerMessage) => receivers.get(topic)?.(message),
  };
}

it("反映の要求は、採用した改善案の識別子と diffHash を送り、やり直すときは前の反映の回を付ける", async () => {
  const fetcher = vi.fn(async () => Response.json({ runId: "r", state: "applying" }));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  await api.apply([{ improvementId: "i", diffHash: "h" }], "prev");
  expect(fetcher).toHaveBeenCalledWith("/api/improvements/apply", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      improvements: [{ improvementId: "i", diffHash: "h" }],
      retryRunId: "prev",
    }),
  });
});

it("今すぐまとめるの件数を指定すると、拾う会話の件数を本文に付けて回を始めるよう送る", async () => {
  const fetcher = vi.fn(async () => Response.json({}));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  await api.round(3);
  expect(fetcher).toHaveBeenCalledWith("/api/improvements/round", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pickLimit: 3 }),
  });
});

it("失敗の応答は、応答のエラーを文にした例外にする", async () => {
  const fetcher = vi.fn(async () =>
    Response.json(
      { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
      { status: 409 },
    ),
  );
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  const error = await api.adopt("i", true).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ImprovementApiError);
  expect({
    status: (error as ImprovementApiError).status,
    message: (error as Error).message,
  }).toEqual({
    status: 409,
    message: "AI が返信しています。終わるまで待ってください",
  });
});

it("改善案の一覧は、改善案と前回の反映をそのまま読む", async () => {
  const body: ImprovementsResponse = { improvements: [], lastApply: null };
  const fetcher = vi.fn(async () => Response.json(body));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  expect(await api.list()).toEqual(body);
  expect(fetcher).toHaveBeenCalledWith("/api/improvements", undefined);
});

it("改善案の進捗は、回の進捗と改善案の動きを読む", async () => {
  const body = { round: null, proposalEvents: [], proposalEventsMore: false };
  const fetcher = vi.fn(async () => Response.json(body));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  expect(await api.progress()).toEqual(body);
  expect(fetcher).toHaveBeenCalledWith("/api/improvements/progress", undefined);
});

it("配信の changed を受けると一覧と回の状態を読み直し、回が終わったら一覧も読み直す", async () => {
  const list = vi.fn(async (): Promise<ImprovementsResponse> => ({
    improvements: [],
    lastApply: null,
  }));
  const settings = vi.fn(async () => view(true));
  const events = feed();
  const store = createImprovementsStore({ api: { list, settings }, subscribe: events.subscribe });
  store.subscribe(() => {});
  await settle();
  expect(list).toHaveBeenCalledTimes(1);
  expect(settings).toHaveBeenCalledTimes(1);
  settings.mockResolvedValue(view(false));
  events.send("improvements");
  await settle();
  expect(list).toHaveBeenCalledTimes(2);
  events.send("app", {
    topic: "app",
    seq: 1,
    type: "settings_changed",
    payload: {},
  } as ServerMessage);
  await settle();
  expect(list).toHaveBeenCalledTimes(3);
});

it("レビューを待つ件数は、状態が open の改善案の数とする", () => {
  expect(reviewCount([{ state: "open" }, { state: "applying" }, { state: "open" }])).toBe(2);
});

it("コメントは本文だけを送り、引用付きの応答を読む", async () => {
  const quote = { source: "diff" as const, path: "a.md", start: 2, end: 1, lines: ["一行", ""] };
  const comment = {
    id: "c1",
    author: "developer" as const,
    body: "本文",
    quote,
    changedDiff: false,
    failed: false,
    createdAt: 1,
  };
  const fetcher = vi.fn(async () => Response.json({ comment }));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  expect(await api.comment("i1", "本文")).toEqual({ comment });
  expect(fetcher).toHaveBeenCalledWith("/api/improvement-items/i1/comments", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ body: "本文" }),
  });
});

it("改善案の採用と却下は改善案の口へ送る", async () => {
  const fetcher = vi.fn(async () => Response.json({ state: "adopted" }));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  await api.adopt("imp1", true);
  expect(fetcher).toHaveBeenCalledWith("/api/improvements/imp1/adopt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ adopted: true }),
  });
  await api.reject("imp1", "要らない");
  expect(fetcher).toHaveBeenLastCalledWith("/api/improvements/imp1/reject", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reason: "要らない" }),
  });
});

it("ファイル全体は行の印と行番号付きで読み、バイナリと大きすぎるファイルの印も読む", async () => {
  const body = {
    path: "a.md",
    binary: false,
    tooLarge: false,
    lines: [{ kind: "add" as const, lineNo: 3, text: "足した" }],
  };
  const fetcher = vi.fn(async () => Response.json(body));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  expect(await api.file("i1")).toEqual(body);
  expect(fetcher).toHaveBeenCalledWith("/api/improvement-items/i1/file", undefined);
});

it("反映の回を閉じる要求は本文なしで送り、閉じた時刻を読む", async () => {
  const fetcher = vi.fn(async () => Response.json({ closedAt: 123 }));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  expect(await api.closeApply("r/1")).toEqual({ closedAt: 123 });
  expect(fetcher).toHaveBeenCalledWith("/api/improvements/apply/r%2F1/close", {
    method: "POST",
  });
});

it("失敗を AI と直す会話の応答は、引用の無いメッセージを読む", async () => {
  const message = {
    id: "m1",
    author: "developer" as const,
    body: "直して",
    changedDiff: false,
    failed: false,
    createdAt: 1,
  };
  const fetcher = vi.fn(async () => Response.json({ message }));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  expect(await api.failureMessage("r1", "直して")).toEqual({ message });
});

it("まだ消費していない会話の数は GET /api/improvements/unconsumed-conversations で読む", async () => {
  const fetcher = vi.fn(async () => Response.json({ count: 4 }));
  const api = createImprovementsApi(fetcher as unknown as typeof fetch);
  expect(await api.unconsumedConversations()).toEqual({ count: 4 });
  expect(fetcher).toHaveBeenCalledWith("/api/improvements/unconsumed-conversations", undefined);
});

function multiFeed() {
  const receivers = new Map<string, Set<(message?: ServerMessage) => void>>();
  return {
    subscribe: (topic: string, receive: (message?: ServerMessage) => void) => {
      const set = receivers.get(topic) ?? new Set();
      set.add(receive);
      receivers.set(topic, set);
      return () => {
        set.delete(receive);
        if (set.size === 0) receivers.delete(topic);
      };
    },
    send: (topic: string, message?: ServerMessage) => {
      for (const receive of receivers.get(topic) ?? []) receive(message);
    },
  };
}

it("まだ消費していない会話の数は画面を開くと読み、配信の improvements・app の settings_changed・inbox の changed で読み直し、inbox では数だけを読み直す", async () => {
  const count = vi.fn(async () => ({ count: 4 }));
  const list = vi.fn(async (): Promise<ImprovementsResponse> => ({
    improvements: [],
    lastApply: null,
  }));
  const settings = vi.fn(async () => view(false));
  const events = multiFeed();
  const unconsumed = createUnconsumedConversationsStore({
    api: { unconsumedConversations: count },
    subscribe: events.subscribe,
  });
  const listStore = createImprovementsStore({
    api: { list, settings },
    subscribe: events.subscribe,
  });
  unconsumed.subscribe(() => {});
  listStore.subscribe(() => {});
  unconsumed.dispatch({ type: "open" });
  await settle();
  expect({ count: count.mock.calls.length, list: list.mock.calls.length }).toEqual({
    count: 1,
    list: 1,
  });
  events.send("inbox");
  await settle();
  expect({
    count: count.mock.calls.length,
    list: list.mock.calls.length,
    settings: settings.mock.calls.length,
  }).toEqual({ count: 2, list: 1, settings: 1 });
  events.send("improvements");
  await settle();
  expect({ count: count.mock.calls.length, list: list.mock.calls.length }).toEqual({
    count: 3,
    list: 2,
  });
  events.send("app", {
    topic: "app",
    seq: 1,
    type: "settings_changed",
    payload: {},
  } as ServerMessage);
  await settle();
  expect({ count: count.mock.calls.length, settings: settings.mock.calls.length }).toEqual({
    count: 4,
    settings: 2,
  });
});

it("重なった数の要求は最後に送った応答だけを使い、失敗したら前の値を残す", async () => {
  const pending: {
    resolve: (value: { count: number }) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const count = vi.fn(
    () =>
      new Promise<{ count: number }>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  const events = multiFeed();
  const store = createUnconsumedConversationsStore({
    api: { unconsumedConversations: count },
    subscribe: events.subscribe,
  });
  store.subscribe(() => {});
  store.dispatch({ type: "open" });
  events.send("improvements");
  expect(count).toHaveBeenCalledTimes(2);
  pending[1]!.resolve({ count: 5 });
  await settle();
  expect(store.snapshot()).toEqual({ status: "fetched", issued: 2, count: 5 });
  pending[0]!.resolve({ count: 9 });
  await settle();
  expect(store.snapshot()).toEqual({ status: "fetched", issued: 2, count: 5 });
  events.send("inbox");
  expect(count).toHaveBeenCalledTimes(3);
  pending[2]!.reject(new Error("失敗"));
  await settle();
  expect(store.snapshot()).toEqual({ status: "fetched", issued: 3, count: 5 });
});

it("一度も読めていないときに失敗したら未取得のままにし、画面を離れて購読が無くなったら要求を送らない", async () => {
  const count = vi.fn(async () => {
    throw new Error("失敗");
  });
  const events = multiFeed();
  const store = createUnconsumedConversationsStore({
    api: { unconsumedConversations: count },
    subscribe: events.subscribe,
  });
  const unsubscribe = store.subscribe(() => {});
  store.dispatch({ type: "open" });
  await settle();
  expect(store.snapshot()).toEqual({ status: "unfetched", issued: 1 });
  unsubscribe();
  events.send("inbox");
  await settle();
  expect(count).toHaveBeenCalledTimes(1);
});
