import { expect, it, vi } from "vite-plus/test";
import type { ImprovementItem } from "../../shared/api/improvements";
import type { ImprovementView } from "../../shared/settings/improvement";
import type { ServerMessage } from "../../shared/ws";
import {
  createImprovementsApi,
  createImprovementsStore,
  ImprovementApiError,
} from "./improvements-api";

const item = (id: string, extra: Partial<ImprovementItem> = {}): ImprovementItem => ({
  id,
  kind: "add",
  target: "harness",
  project: null,
  title: id,
  repository: "owner/harness",
  defaultBranch: "main",
  headCommit: `${id}-head`,
  lessonStatement: "教訓",
  stage: null,
  evidenceCount: 2,
  loosensVerification: false,
  state: "open",
  error: null,
  revertError: null,
  regenerating: false,
  createdAt: 1,
  ...extra,
});
const view = (running: boolean): ImprovementView => ({
  enabled: true,
  provider: "claude",
  providerSaved: false,
  personalRepository: "",
  personalPaths: "",
  sukunaProject: null,
  state: {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: null,
    running,
    lastError: null,
    progress: null,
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

it("選んでいる改善案が読み直しの結果から外れても、別の改善案を選ぶまで同じ位置にカードを残す", async () => {
  const list = vi
    .fn()
    .mockResolvedValueOnce([item("a"), item("b"), item("c")])
    .mockResolvedValue([item("a"), item("c")]);
  const events = feed();
  const store = createImprovementsStore({
    api: { list, detail: vi.fn(async () => ({}) as never) },
    subscribe: events.subscribe,
    selected: "b",
  });
  store.subscribe(() => {});
  await settle();
  events.send("improvements");
  await settle();
  expect(store.snapshot().items?.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  void store.select("a");
  expect(store.snapshot().items?.map((entry) => entry.id)).toEqual(["a", "c"]);
});

it("まとめて反映した改善案は、反映中を読み直す前に反映済みになって外れても、別の改善案を選ぶまで反映済みのカードを同じ位置に残す", async () => {
  const applying = { state: "applying" as const };
  const list = vi
    .fn()
    .mockResolvedValueOnce([item("a"), item("b"), item("c"), item("d")])
    .mockResolvedValueOnce([item("a"), item("b", applying), item("d")])
    .mockResolvedValue([item("a"), item("d")]);
  const events = feed();
  const store = createImprovementsStore({
    api: { list, detail: vi.fn(async () => ({}) as never) },
    subscribe: events.subscribe,
    selected: "a",
  });
  store.subscribe(() => {});
  await settle();
  store.keep(["b", "c"]);
  events.send("improvements");
  await settle();
  events.send("improvements");
  await settle();
  expect(store.snapshot().items?.map((entry) => [entry.id, entry.state])).toEqual([
    ["a", "open"],
    ["b", "applied"],
    ["c", "applied"],
    ["d", "open"],
  ]);
  void store.select("d");
  expect(store.snapshot().items?.map((entry) => entry.id)).toEqual(["a", "d"]);
});

it("まとめた反映の要求は本文に改善案とコミットを付けて送り、失敗の応答の details.ids を失敗に残す", async () => {
  const fetcher = vi.fn(async () =>
    Response.json(
      { error: { code: "conflict", message: "1 件は変わりました。", details: { ids: ["b"] } } },
      { status: 409 },
    ),
  );
  const api = createImprovementsApi(fetcher as typeof fetch);
  const failure = (await api
    .applyMany([{ id: "b", headCommit: "h" }])
    .catch((error: unknown) => error)) as ImprovementApiError;
  expect([
    fetcher.mock.calls,
    failure instanceof ImprovementApiError,
    failure.status,
    failure.message,
    failure.ids,
  ]).toEqual([
    [
      [
        "/api/improvements/apply",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items: [{ id: "b", headCommit: "h" }] }),
        },
      ],
    ],
    true,
    409,
    "1 件は変わりました。",
    ["b"],
  ]);
});

it("URL の改善案が見つからなければ、見つからないことを知らせる", async () => {
  const missing = vi.fn();
  const store = createImprovementsStore({
    api: {
      list: vi.fn(async () => [item("a")]),
      detail: vi.fn(async () => {
        throw new ImprovementApiError(404, "not_found", "改善案が見つかりません。");
      }),
    },
    subscribe: () => () => {},
    selected: "gone",
    missing,
  });
  store.subscribe(() => {});
  await settle();
  expect([store.snapshot().detail, missing.mock.calls.length]).toEqual([{ kind: "missing" }, 1]);
});

it("回の状態が動いているから止まったに変わったときだけ、一覧を読み直す", async () => {
  const list = vi.fn(async () => [item("a")]);
  const settings = vi
    .fn()
    .mockResolvedValueOnce(view(false))
    .mockResolvedValueOnce(view(true))
    .mockResolvedValueOnce(view(false));
  const events = feed();
  const store = createImprovementsStore({
    api: { list, detail: vi.fn() },
    subscribe: events.subscribe,
    settings,
  });
  store.subscribe(() => {});
  await settle();
  events.send("app", { topic: "app", seq: 1, type: "settings_changed", payload: {} });
  await settle();
  expect(list).toHaveBeenCalledTimes(1);
  events.send("app", { topic: "app", seq: 2, type: "settings_changed", payload: {} });
  await settle();
  expect([list.mock.calls.length, store.snapshot().round?.state.running]).toEqual([2, false]);
});

it("一覧を読めなければ、一覧の失敗に応答のメッセージを残す", async () => {
  const store = createImprovementsStore({
    api: {
      list: vi.fn(async () => {
        throw new ImprovementApiError(503, "unavailable", "ランナーにつながりません。");
      }),
      detail: vi.fn(),
    },
    subscribe: () => () => {},
  });
  store.subscribe(() => {});
  await settle();
  expect(store.snapshot().listError).toBe("ランナーにつながりません。");
});

it("選んだ改善案を見つからない以外の理由で読めなければ、詳細を失敗にして応答のメッセージを残す", async () => {
  const store = createImprovementsStore({
    api: {
      list: vi.fn(async () => [item("a")]),
      detail: vi.fn(async () => {
        throw new ImprovementApiError(500, "internal", "サーバーで失敗しました。");
      }),
    },
    subscribe: () => () => {},
    selected: "a",
  });
  store.subscribe(() => {});
  await settle();
  expect(store.snapshot().detail).toEqual({
    kind: "error",
    message: "サーバーで失敗しました。",
  });
});
