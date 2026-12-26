import { describe, expect, it, vi } from "vite-plus/test";
import type { KeymapConfig, KeymapEntry } from "../../shared/settings/keymap-schema";
import type { Settings } from "../../shared/settings/settings-schema";
import { BufferController } from "../buffer/controller";
import { loadSettingsScreen } from "./settings-workspace";
import { createSettingsApi, createSettingsStore } from "./settings-store";

const defaults: Settings = {
  keymap: { version: 1, entries: [] },
  runningAiCount: 0,
  backup: { schedule: "03:00", retentionDays: 3, lastAt: null, lastError: null, items: [] },
  lastRestore: null,
  push: { vapidPublicKey: null },
  defaultAgent: { agent: "claude", apiProvider: "default", model: null },
  improvement: {
    enabled: true,
    personalRepository: "",
    personalPaths: "",
    state: {
      lastStartedAt: null,
      lastFinishedAt: null,
      lastKind: null,
      lastFullStartedAt: null,
      criteriaCheckedAt: null,
      retry: null,
      running: false,
      lastError: null,
      progress: null,
    },
  },
  autoUpdate: { intervalMinutes: 30 },
};
const entry = (keys: string): KeymapEntry => ({ keys, context: "normal", to: { action: "open" } });
const config = (keys: string): KeymapConfig => ({ version: 1, entries: [entry(keys)] });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((finish, fail) => {
    resolve = finish;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("端末間の設定", () => {
  it("起動時にキーの設定を読む間に配信を受けたら、最新の失敗だけを伝える", async () => {
    const error = new Error("最新の設定を読めません");
    const notify = vi.fn();
    const store = createSettingsStore(
      {
        load: vi
          .fn(async () => defaults)
          .mockRejectedValueOnce(new Error("起動時の失敗"))
          .mockRejectedValueOnce(error),
        replace: async () => defaults.keymap,
        saveImprovement: async () => {},
        saveDefaultAgent: async () => {},
        saveBackup: async () => ({ retentionDays: 3 }),
        saveAutoUpdate: async () => {},
      },
      notify,
    );

    const loading = store.keymap.load().catch(notify);
    store.refreshInBackground();
    await loading;

    expect(notify).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("保存前に始まった取得が遅れても、保存結果を取り消さず、その後の別タブの保存を反映する", async () => {
    const stale = deferred<Settings>();
    const remote = deferred<Settings>();
    const read = vi
      .fn(async () => defaults)
      .mockResolvedValueOnce(defaults)
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => remote.promise);
    const local = config("Q");
    const store = createSettingsStore({
      load: read,
      replace: async () => local,
      saveImprovement: async () => {},
      saveDefaultAgent: async () => {},
      saveBackup: async () => ({ retentionDays: 3 }),
      saveAutoUpdate: async () => {},
    });
    await store.refresh();
    const olderRequest = store.refresh();
    await store.keymap.replace(local.entries);
    expect(await store.keymap.load()).toEqual(local);
    stale.resolve(defaults);
    await olderRequest;
    expect(store.snapshot()?.keymap).toEqual(local);

    const newer = config("W");
    const updated = deferred<Settings>();
    const unsubscribe = store.subscribe(() => {
      const value = store.snapshot();
      if (value) updated.resolve(value);
    });
    remote.resolve({ ...defaults, keymap: newer });
    expect((await updated.promise).keymap).toEqual(newer);
    expect(await store.keymap.load()).toEqual(newer);
    unsubscribe();
  });

  it("二つの通知が再確認の取得と重なっても、最後に採用したキーを渡す", async () => {
    const reads = [deferred<Settings>(), deferred<Settings>(), deferred<Settings>()];
    const load = vi.fn(async () => defaults).mockResolvedValueOnce(defaults);
    for (const read of reads) load.mockImplementationOnce(() => read.promise);
    const store = createSettingsStore({
      load,
      replace: async () => defaults.keymap,
      saveImprovement: async () => {},
      saveDefaultAgent: async () => {},
      saveBackup: async () => ({ retentionDays: 3 }),
      saveAutoUpdate: async () => {},
    });
    await store.refresh();

    const beforeApproval = store.keymap.loadLatest!();
    const notification = store.refresh();
    const latest = config("Qz");
    reads[0].resolve({ ...defaults, keymap: config("Qp") });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const newerNotification = store.refresh();
    reads[1].resolve({ ...defaults, keymap: config("Qq") });
    await notification;
    reads[2].resolve({ ...defaults, keymap: latest });
    await newerNotification;

    expect(await beforeApproval).toMatchObject({ entries: latest.entries });
    expect(store.snapshot()?.keymap).toEqual(latest);
  });

  it("最後の読み直しに失敗したら、古い結果を確認の基準として返さない", async () => {
    const earlier = deferred<Settings>();
    const error = new Error("設定を読み直せません");
    const load = vi
      .fn(async () => defaults)
      .mockResolvedValueOnce(defaults)
      .mockImplementationOnce(() => earlier.promise)
      .mockRejectedValueOnce(error);
    const store = createSettingsStore({
      load,
      replace: async () => defaults.keymap,
      saveImprovement: async () => {},
      saveDefaultAgent: async () => {},
      saveBackup: async () => ({ retentionDays: 3 }),
      saveAutoUpdate: async () => {},
    });
    await store.refresh();
    const fresh = store.keymap.loadLatest!();
    await expect(store.refresh()).rejects.toThrow(error.message);
    earlier.resolve({ ...defaults, keymap: config("Q") });
    await expect(fresh).rejects.toThrow(error.message);
    expect(store.snapshot()?.keymap).toEqual(defaults.keymap);
  });

  it("PUT が失敗したら応答の理由を返し、画面に保存前の割り当てを残す", async () => {
    const api = createSettingsApi(async (path, options) =>
      path === "/api/settings/keymap" && options?.method === "PUT"
        ? Response.json(
            { error: { code: "internal", message: "設定ファイルを更新できません" } },
            { status: 500 },
          )
        : Response.json(defaults),
    );
    const store = createSettingsStore(api);
    await store.refresh();
    await expect(store.keymap.replace([entry("Q")])).rejects.toThrow(
      "設定ファイルを更新できません",
    );
    expect(store.snapshot()?.keymap).toEqual(defaults.keymap);
  });
});

it("同じタブで保存中に通知が届いたら送信後に1回だけ読み直し、新しい設定を反映する", async () => {
  const later = deferred<KeymapConfig>();
  const newer: Settings = { ...defaults, keymap: { ...config("Q"), leader: "," } };
  const load = vi.fn(async () => newer).mockResolvedValueOnce(defaults);
  const store = createSettingsStore({
    load,
    replace: () => later.promise,
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveBackup: async () => ({ retentionDays: 3 }),
    saveAutoUpdate: async () => {},
  });
  await store.refresh();
  const writing = store.keymap.replace([], "initial", ",");
  const notices = [store.refresh(), store.refresh()];
  expect(load).toHaveBeenCalledTimes(1);
  later.resolve({ ...defaults.keymap, leader: "," });
  await Promise.all([...notices, writing]);
  expect(store.snapshot()).toEqual(newer);
  expect(load).toHaveBeenCalledTimes(2);
});

it("キーの設定を直接開いたとき初回の読み込みを配信が追い越しても、最新の設定を読めてから画面を開く", async () => {
  const first = deferred<Settings>();
  const newer = deferred<Settings>();
  const load = vi.fn(() => newer.promise).mockReturnValueOnce(first.promise);
  const store = createSettingsStore({
    load,
    replace: async () => defaults.keymap,
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveBackup: async () => ({ retentionDays: 3 }),
    saveAutoUpdate: async () => {},
  });
  const controller = new BufferController({ keymap: store.keymap });
  const opened = loadSettingsScreen(
    { kind: "settings", query: "section=keymap" },
    controller,
    store,
    String,
  )!.then((screen) => ({ kind: screen.kind, keymap: store.snapshot()?.keymap }));
  const initial = store.keymap.load();
  const delivery = store.refresh();
  first.resolve(defaults);
  const keymap = config("Q");
  newer.resolve({ ...defaults, keymap });
  await delivery;
  expect(await initial).toEqual(keymap);
  expect(await opened).toEqual({ kind: "ready", keymap });
});

describe("設定の読み直し", () => {
  const previous: Settings = defaults;
  const other: Settings = { ...defaults, keymap: config("Q") };

  it("開き直しの読み込みが失敗しても、その間に配信で受け取った最新の設定を開く", async () => {
    const stale = deferred<Settings>();
    const store = createSettingsStore({
      load: vi.fn(async (): Promise<Settings> => other).mockImplementationOnce(() => stale.promise),
      replace: async () => defaults.keymap,
      saveImprovement: async () => {},
      saveDefaultAgent: async () => {},
      saveBackup: async () => ({ retentionDays: 3 }),
      saveAutoUpdate: async () => {},
    });
    const opening = store.open();
    await store.refresh();
    stale.reject(new Error("古い読み込みの失敗"));
    expect(await opening).toEqual(other);
    expect(store.snapshot()).toEqual(other);
  });

  it("設定を開く間にキーの割り当てを保存したら、古い成功を捨て、保存後の読み直しの失敗を伝える", async () => {
    const stale = deferred<Settings>();
    const writing = deferred<KeymapConfig>();
    const error = new Error("保存後の再読み込みに失敗");
    const store = createSettingsStore({
      load: vi
        .fn(async (): Promise<Settings> => previous)
        .mockImplementationOnce(() => stale.promise)
        .mockRejectedValueOnce(error),
      replace: () => writing.promise,
      saveImprovement: async () => {},
      saveDefaultAgent: async () => {},
      saveBackup: async () => ({ retentionDays: 3 }),
      saveAutoUpdate: async () => {},
    });
    const opening = store.open();
    const save = store.keymap.replace([]);
    stale.resolve(previous);
    writing.resolve(defaults.keymap);
    await save;
    await expect(opening).rejects.toThrow(error.message);
  });
});

it("保存する日数を保存すると PUT で送り、サーバーから読み直した日数を返す", async () => {
  const calls: { path: string; body?: string }[] = [];
  let current = defaults;
  const api = createSettingsApi(async (path, options) => {
    const url = typeof path === "string" ? path : path instanceof URL ? path.href : path.url;
    const body = typeof options?.body === "string" ? options.body : undefined;
    calls.push({ path: url, ...(body === undefined ? {} : { body }) });
    if (url === "/api/settings/backup" && options?.method === "PUT") {
      const { retentionDays } = JSON.parse(body ?? "") as { retentionDays: number };
      current = { ...defaults, backup: { ...defaults.backup, retentionDays } };
      return Response.json({ retentionDays });
    }
    return Response.json(current);
  });
  const store = createSettingsStore(api);
  await store.refresh();
  await store.saveBackup(7);
  expect(calls).toEqual([
    { path: "/api/settings" },
    { path: "/api/settings/backup", body: '{"retentionDays":7}' },
    { path: "/api/settings" },
  ]);
  expect(store.snapshot()?.backup.retentionDays).toBe(7);
});
