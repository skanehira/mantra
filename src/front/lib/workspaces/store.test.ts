import { it, expect, vi, onTestFinished } from "vite-plus/test";
import { workspaceTab } from "./store.test-support";
import { createWorkspaceStore, type WorkspaceDisplay } from "./store";
import type { Workspace } from "../../../shared/api/workspaces";
import type { ServerMessage } from "../../../shared/ws";

function deferredResult<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
const a = { id: "A", name: "仕事", projectIds: ["p"] };
const b = { id: "B", name: "個人", projectIds: [] };
function fixture(saved: string | null = "A") {
  const resume = vi.fn();
  const suspend = vi.fn(() => resume);
  const resumeHold = vi.fn();
  const hold = vi.fn(() => resumeHold);
  const verified = vi.fn();
  const screens: (WorkspaceDisplay | null)[] = [];
  const list = vi.fn(async (): Promise<Workspace[]> => [a, b]);
  const contains = vi.fn(
    async (id: string, _kind: string, target: string) => id === "A" && target === "ok",
  );
  const store = createWorkspaceStore({
    api: { list, contains, homeTerminal: async (id) => id === "home", create: async () => b },
    storage: {
      getItem: (key) => (key === "mantra:workspace" ? saved : null),
      setItem: (key, id) => {
        if (key === "mantra:workspace") saved = id;
      },
    },
    display: (screen) => screens.push(screen),
    suspend,
    hold,
    verified,
  });
  return {
    store,
    screens,
    list,
    contains,
    selection: () => saved,
    suspend,
    resume,
    hold,
    resumeHold,
    verified,
  };
}
it("切り替えの窓から別のワークスペースの会話を分割で開くと、表示先を切り替えて一覧の URL と分割の指定を渡し、消えた表示先なら切り替えない", async () => {
  const { store, screens, selection } = fixture();
  await store.open("/projects/p");
  const opened = await store.openFromSwitcherInSplit("B", "horizontal", "/conversations/c");
  const beforeGone = screens.length;
  const gone = await store.openFromSwitcherInSplit("Z", "vertical", "/conversations/c");
  expect({
    opened,
    selection: selection(),
    screen: screens.at(-1),
    gone,
    extra: screens.length - beforeGone,
  }).toEqual({
    opened: true,
    selection: "B",
    screen: {
      space: b,
      url: "/",
      reset: true,
      switcher: { opened: true },
      splitOpen: { direction: "horizontal", url: "/conversations/c" },
    },
    gone: false,
    extra: 0,
  });
});

it("初回に複数の候補があれば、所属名だけを出し、選択後は一覧を開く", async () => {
  const { store, selection, screens } = fixture(null);
  await store.open("/projects/p");
  expect(store.snapshot()).toEqual({ spaces: [a, b], selected: null, failed: false });
  await store.select("B");
  expect(selection()).toBe("B");
  expect(screens.at(-1)).toEqual({ space: b, url: "/", reset: true });
});
it("初回に選択待ちになったタブは、別の所属先が消えて 1 件になっても表示先を選ぶまで待つ", async () => {
  const { store, selection, screens, list } = fixture(null);
  await store.open("/projects/p");
  list.mockResolvedValue([a]);
  await store.receive({ topic: "inbox", seq: 1, type: "changed", payload: { project_ids: ["q"] } });
  await store.reconnect();
  await store.open("/projects/p");
  expect([selection(), screens.filter(Boolean), store.snapshot()]).toEqual([
    null,
    [],
    { spaces: [a], selected: null, failed: false },
  ]);
});

it("初回の取得に失敗しても再試行で初めて 1 件を確認したら、その所属先を開く", async () => {
  const { store, selection, screens, list } = fixture(null);
  list.mockRejectedValueOnce(new Error("取得失敗")).mockResolvedValue([a]);
  await store.open("/");
  await store.open("/");
  expect([selection(), screens]).toEqual(["A", [null, { space: a, url: "/", reset: false }]]);
});

it("選択待ちの間に別タブの削除で候補が 1 件になり、再読み込みしても選ぶまでプロジェクトを開かない", async () => {
  const { api, work, deliver, move } = await workspaceTab("work");
  move("q", work);
  const screens: (WorkspaceDisplay | null)[] = [];
  onTestFinished(() => window.sessionStorage.clear());
  const reload = async () => {
    const tab = createWorkspaceStore({
      storage: window.sessionStorage,
      api,
      display: (screen) => screens.push(screen),
    });
    await tab.open("/projects/p");
    return tab;
  };
  const waiting = await reload();
  for (const space of waiting.snapshot().spaces.filter(({ id }) => id !== work)) {
    await api.remove(space);
    await deliver(waiting);
  }
  waiting.close();
  const reloaded = await reload();
  const remaining = { id: work, name: "仕事", projectIds: ["p", "q"] };
  expect([screens.filter(Boolean), reloaded.snapshot()]).toEqual([
    [],
    { spaces: [remaining], selected: null, failed: false },
  ]);
  await reloaded.select(work);
  reloaded.close();
  await reload();
  expect(screens.at(-1)).toEqual({ space: remaining, url: "/projects/p", reset: false });
});

it("開いていたプロジェクトが所属を外れて一覧に戻るときは別の移動元で選んでいた候補を捨てる", async () => {
  const { store, screens, list } = fixture();
  const source = { ...b, projectIds: ["q"] };
  list.mockResolvedValue([a, source]);
  await store.open("/projects/p");
  store.beginMove();
  await store.chooseSource("B", async () => [{ id: "q", name: "注文", colorIndex: 0 }]);
  store.pickProject("q");
  list.mockResolvedValue([{ ...a, projectIds: [] }, source]);
  await store.refresh();
  expect([screens.at(-1), store.moveSnapshot()]).toEqual([
    { space: { ...a, projectIds: [] }, url: "/", reset: true, revision: 1 },
    { phase: "closed" },
  ]);
});

it.each([
  ["/projects/p", "/projects/p"],
  ["/settings?project=other", "/"],
  ["/conversations/ok?thread=other", "/"],
  ["/terminals/home", "/terminals/home"],
  ["/search?q=secret", "/"],
])("直接開いた %s は所属を確認してから %s を表示する", async (url, expected) => {
  const { store, screens } = fixture();
  await store.open(url);
  expect(screens.at(-1)?.url).toBe(expected);
});
it("履歴の所属が違う検索は復元せず、別タブが所属を移したら表示を取り消す", async () => {
  const { store, list, screens } = fixture();
  await store.open("/projects/p");
  const show = vi.fn();
  await store.navigate("/search?q=secret", show, { workspaceId: "B" });
  expect(show.mock.calls).toEqual([["/"]]);
  await store.navigate("/projects/p", show);
  list.mockResolvedValueOnce([
    { ...a, projectIds: [] },
    { ...b, projectIds: ["p"] },
  ]);
  await store.refresh();
  expect(screens.at(-1)).toEqual({
    space: { ...a, projectIds: [] },
    url: "/",
    reset: true,
    revision: 1,
  });
});
it("A→B→A と切り替えた後に届く最初の A の確認で、元の会話を開かない", async () => {
  const { store, contains, screens } = fixture();
  await store.open("/");
  const late = deferredResult<boolean>();
  contains.mockReturnValueOnce(late.promise);
  const show = vi.fn();
  const first = store.navigate("/conversations/ok", show);
  await store.select("B");
  await store.select("A");
  late.resolve(true);
  await first;
  expect(screens.at(-1)).toEqual({ space: a, url: "/", reset: true });
  expect(show.mock.calls).toEqual([]);
});
it.each(["配信が先", "応答が先", "操作中に画面を移動", "再確認までに再移動"])(
  "%s のとき保存したタブだけが最新の所属の設定を開く",
  async (order) => {
    const { store, list, screens, selection } = fixture();
    await store.open("/");
    const deferred = deferredResult<string>();
    const saving = store.save("B", () => deferred.promise);
    const moved = { ...b, projectIds: ["p"] };
    if (order !== "再確認までに再移動") list.mockResolvedValue([{ ...a, projectIds: [] }, moved]);
    if (order === "配信が先") await store.refresh();
    if (order === "操作中に画面を移動") await store.navigate("/help", () => {});
    deferred.resolve("p");
    await saving;
    if (order === "応答が先") await store.refresh();
    const success = order === "配信が先" || order === "応答が先";
    expect(selection()).toBe(success ? "B" : "A");
    expect(screens.at(-1)?.url).toBe(
      success ? "/settings?project=p" : order === "操作中に画面を移動" ? "/help" : "/",
    );
  },
);

it("所属先が 1 件しかなく直接開いた会話も存在しないなら、ほかの所属のデータを取得せず見つからない画面にする", async () => {
  const { store, list, screens } = fixture();
  list.mockResolvedValue([a]);
  await store.open("/conversations/unknown");
  expect(screens.at(-1)).toEqual({ space: a, url: "/not-found", reset: true });
});

it("表示先の確認中に別タブが移したプロジェクトを、遅い所属確認の結果で開かない", async () => {
  const { store, list, contains, screens } = fixture();
  await store.open("/");
  const late = deferredResult<boolean>();
  contains.mockReturnValueOnce(late.promise);
  const show = vi.fn();
  const navigation = store.navigate("/conversations/ok", show);
  await Promise.resolve();
  list.mockResolvedValue([
    { ...a, projectIds: [] },
    { ...b, projectIds: ["p"] },
  ]);
  contains.mockResolvedValue(false);
  await store.refresh();
  late.resolve(true);
  await navigation;
  expect([screens.at(-1)?.space.projectIds, show.mock.calls]).toEqual([[], []]);
});

it("保存応答が切り替えの確認中に届いても、新しい選択を元の所属で上書きしない", async () => {
  const { store, list, screens } = fixture();
  await store.open("/");
  const registration = deferredResult<string>();
  const saving = store.save("A", () => registration.promise);
  const next = deferredResult<Workspace[]>();
  list.mockReturnValueOnce(next.promise);
  const switching = store.select("B");
  const spaces = [{ ...a, projectIds: ["p", "new"] }, b];
  list.mockResolvedValue(spaces);
  registration.resolve("new");
  await saving;
  next.resolve(spaces);
  await switching;
  expect(screens.at(-1)).toEqual({ space: b, url: "/", reset: true });
});

it("所属の再確認を始めたら旧画面と確認を無効にし、確認中の移動先を確かめ直す", async () => {
  const { store, screens, contains, list } = fixture();
  await store.open("/projects/p");
  const old = deferredResult<boolean>();
  contains.mockReturnValueOnce(old.promise);
  const show = vi.fn();
  const navigating = store.navigate("/conversations/ok", show);
  await Promise.resolve();
  const current = deferredResult<Workspace[]>();
  list.mockReturnValueOnce(current.promise);
  const refreshing = store.refresh();
  old.resolve(true);
  await navigating;
  expect([screens.at(-1), store.snapshot().selected, show.mock.calls]).toEqual([null, null, []]);
  current.resolve([a, b]);
  await refreshing;
  expect(screens.at(-1)?.url).toBe("/conversations/ok");
});
it("再移動の配信より前の保存確認の一覧が遅れても選択中の一覧に残す", async () => {
  const { store, screens, list, selection } = fixture();
  await store.open("/");
  const slow = deferredResult<Workspace[]>();
  list.mockReturnValueOnce(slow.promise);
  const saving = store.save("B", async () => "p");
  await Promise.resolve();
  await store.refresh();
  slow.resolve([
    { ...a, projectIds: [] },
    { ...b, projectIds: ["p"] },
  ]);
  await saving;
  expect([selection(), screens.at(-1)?.url]).toEqual(["A", "/"]);
});
it("未選択時も空の配信で候補を追加し、会話の配信では所属を読み直さない", async () => {
  const { store, list } = fixture(null);
  await store.open("/");
  const book = { id: "C", name: "読書会", projectIds: [] };
  list.mockResolvedValue([a, b, book]);
  const changed = (conversation_ids: string[], project_ids: string[]) =>
    store.receive({
      topic: "inbox",
      seq: 1,
      type: "changed",
      payload: { conversation_ids, project_ids },
    });
  await changed([], []);
  expect(store.snapshot()).toEqual({ spaces: [a, b, book], selected: null, failed: false });
  await store.select("A");
  list.mockClear();
  await changed(["chat"], ["p"]);
  await store.receive({
    topic: "inbox",
    seq: 2,
    type: "changed",
    payload: { project_ids: ["p"], membership_changed: false },
  });
  expect([list.mock.calls, store.snapshot().selected]).toEqual([[], a]);
});
it("所属を外れる前の検索を再読み込みや履歴で戻さない", async () => {
  const { store, list, screens } = fixture();
  await store.open("/search?q=old", { workspaceId: "A" });
  list.mockResolvedValue([{ ...a, projectIds: [] }, b]);
  await store.refresh();
  expect(screens.at(-1)?.url).toBe("/");
  const show = vi.fn();
  await store.navigate("/search?q=old", show, { workspaceId: "A" });
  expect(show.mock.calls).toEqual([["/"]]);
});
it("作成や所属の編集を始めた後に画面を移ったら、保存だけ行って移動先を保つ", async () => {
  const { store, list, screens, selection } = fixture();
  await store.open("/settings");
  const edit = store.operation();
  await store.navigate("/help", () => {});
  list.mockResolvedValue([
    { ...a, projectIds: [] },
    { ...b, projectIds: ["p"] },
  ]);
  const write = vi.fn(async () => "p");
  await store.save("B", write, edit);
  expect([write.mock.calls, selection(), screens.at(-1)?.url]).toEqual([[[]], "A", "/help"]);
});

it("再接続中に対象を確かめ直し、同じ所属なら編集中の画面を作り直さない", async () => {
  const { store, contains, screens } = fixture();
  await store.open("/conversations/ok");
  const previous = screens.slice();
  contains.mockClear();
  await store.reconnect();
  expect([contains.mock.calls, screens]).toEqual([[["A", "conversation", "ok"]], previous]);
  contains.mockResolvedValue(false);
  await store.reconnect();
  expect(screens.at(-1)).toEqual({ space: a, url: "/", reset: true });
});

it("購読後の会話の所属確認中に切断したら再試行を出し、遅い応答で選び直した先を変えない", async () => {
  const { store, contains, screens } = fixture();
  await store.open("/conversations/ok");
  const listening = deferredResult<void>();
  const late = deferredResult<boolean>();
  const connection = new AbortController();
  const checking = store.reconnect(async () => true, {
    signal: connection.signal,
    subscribe: async () => {
      contains.mockImplementationOnce(() => {
        listening.resolve();
        return late.promise;
      });
      return true;
    },
  });
  await listening.promise;
  connection.abort();
  expect(store.snapshot().failed).toBe(true);
  await store.select("B");
  late.resolve(true);
  expect(await checking).toBe(false);
  expect(screens.at(-1)).toEqual({ space: b, url: "/", reset: true });
});

it("同じ表示先の中で画面を移すときは、所属を確かめるあいだも画面を隠さず、キーと保存だけを保留して、確認が済んでから移動先を出す", async () => {
  const { store, list, screens, suspend, hold, resume, resumeHold } = fixture();
  await store.open("/");
  const before = screens.length;
  const pending = deferredResult<Workspace[]>();
  list.mockReturnValueOnce(pending.promise);
  const show = vi.fn();
  const navigating = store.navigate("/help", show);
  await Promise.resolve();
  const during = {
    suspend: suspend.mock.calls.slice(),
    hold: hold.mock.calls.slice(),
    show: show.mock.calls.slice(),
    screens: screens.slice(before),
  };
  pending.resolve([a, b]);
  await navigating;
  expect({
    during,
    show: show.mock.calls.slice(),
    resume: resume.mock.calls.slice(),
    resumeHold: resumeHold.mock.calls.slice(),
  }).toEqual({
    during: { suspend: [], hold: [[]], show: [], screens: [] },
    show: [["/help"]],
    resume: [],
    resumeHold: [[]],
  });
});

it("画面を隠すのは、別の表示先へ切り替えるときと所属を再確認するとき、確認に失敗したときだけにする", async () => {
  const { store, list, screens, suspend, hold } = fixture();
  await store.open("/");
  suspend.mockClear();
  hold.mockClear();
  const show = vi.fn();
  await store.navigate("/help", show);
  const afterNavigate = { suspend: suspend.mock.calls.slice(), hold: hold.mock.calls.slice() };
  const refreshingList = deferredResult<Workspace[]>();
  list.mockReturnValueOnce(refreshingList.promise);
  const refreshing = store.refresh();
  await Promise.resolve();
  const duringRefresh = suspend.mock.calls.length;
  refreshingList.resolve([a, b]);
  await refreshing;
  const beforeSwitch = screens.length;
  await store.select("B");
  const switched = screens.slice(beforeSwitch);
  const beforeSave = screens.length;
  await store.save("B", async () => "p");
  const saved = screens.slice(beforeSave);
  list.mockRejectedValueOnce(new Error("offline"));
  await store.refresh();
  expect({
    afterNavigate,
    duringRefresh,
    switched: switched.map((screen) => screen === null),
    saved: saved.map((screen) => screen === null),
    failed: screens.at(-1),
  }).toEqual({
    afterNavigate: { suspend: [], hold: [[]] },
    duringRefresh: 1,
    switched: [true, false],
    saved: [true, false],
    failed: null,
  });
});

it("再接続の途中で履歴を戻すと、古い確認の完了後も新しい所属を確認するまで接続を再開しない", async () => {
  const { store, list, screens, suspend, resume } = fixture();
  await store.open("/");
  const old = deferredResult<Workspace[]>();
  const latest = deferredResult<Workspace[]>();
  list.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  const finished = vi.fn();
  const connection = store.reconnect().then(finished);
  const show = vi.fn();
  const history = store.navigate("/help", show, { workspaceId: "A" });
  old.resolve([a, b]);
  await old.promise;
  await Promise.resolve();
  expect([suspend.mock.calls, resume.mock.calls, finished.mock.calls]).toEqual([[[]], [], []]);
  const emptied = { ...a, projectIds: [] };
  latest.resolve([emptied, { ...b, projectIds: ["p"] }]);
  await Promise.all([history, connection]);
  expect([resume.mock.calls, finished.mock.calls.length, show.mock.calls, screens.at(-1)]).toEqual([
    [[]],
    1,
    [],
    { space: emptied, url: "/help", reset: true, revision: 1 },
  ]);
});

it("再接続の確認が残っていても履歴の確認が失敗した時点で再試行を案内する", async () => {
  const { store, list, screens } = fixture();
  await store.open("/");
  const old = deferredResult<Workspace[]>();
  list.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error("offline"));
  const finished = vi.fn();
  const connection = store.reconnect().then(finished);
  await store.navigate("/help", () => {}, { workspaceId: "A" });
  await connection;
  expect([finished.mock.calls, store.snapshot().failed, screens.at(-1)]).toEqual([
    [[false]],
    true,
    null,
  ]);
  old.resolve([a, b]);
  await old.promise;
  expect(store.snapshot().failed).toBe(true);
  await store.open("/help");
  expect(screens.at(-1)).toEqual({ space: a, url: "/help", reset: false });
});

it("再接続直後の確認から所属確認まで操作を保留し、サーバーが応答しない場合も古い再接続を進めない", async () => {
  const { store, list, suspend, resume } = fixture();
  await store.open("/");
  list.mockClear();
  const ready = deferredResult<boolean>();
  const checking = store.reconnect(() => ready.promise);
  expect([suspend.mock.calls, list.mock.calls, resume.mock.calls]).toEqual([[[]], [], []]);
  ready.resolve(false);
  const offline = await checking;
  expect([offline, list.mock.calls, resume.mock.calls]).toEqual([false, [], [[]]]);
  const connected = await store.reconnect(async () => true);
  expect([connected, list.mock.calls, suspend.mock.calls, resume.mock.calls]).toEqual([
    true,
    [[]],
    [[], []],
    [[], []],
  ]);
});

it("再接続できない間は保留した操作を進めず、最新の所属確認が成功したときだけ再開する", async () => {
  const { store, verified, list } = fixture();
  await store.open("/");
  verified.mockClear();
  await store.reconnect(async () => false);
  expect(verified.mock.calls).toEqual([]);
  const stale = deferredResult<Workspace[]>();
  list.mockReturnValueOnce(stale.promise);
  const first = store.refresh();
  await store.reconnect();
  stale.resolve([a, b]);
  await first;
  expect(verified.mock.calls).toEqual([[]]);
});

it.each(["成功", "失敗"])(
  "移動の%sが選び直した後に届き、所属を検証できないときは現在の選択で再試行を案内する",
  async (result) => {
    const { store, list, screens, selection } = fixture();
    await store.open("/settings?project=p");
    const operation = store.operation();
    await store.select("B");
    list.mockRejectedValueOnce(new Error("offline"));
    const saved = store.move(
      "B",
      async () => {
        if (result === "失敗") throw new Error("conflict");
        return "p";
      },
      operation,
      "A",
    );
    await saved;
    expect([selection(), store.snapshot().failed, screens.at(-1)]).toEqual(["B", true, null]);
  },
);

it("購読受付を待つ間に履歴を戻ったら、購読を重ねず受付後の所属で移動先を確認する", async () => {
  const { store, list, resume, screens } = fixture();
  await store.open("/");
  const started = deferredResult<void>();
  const accepted = deferredResult<boolean>();
  const subscribe = vi.fn(() => {
    started.resolve();
    return accepted.promise;
  });
  const checking = store.reconnect(async () => true, {
    signal: new AbortController().signal,
    subscribe,
  });
  await started.promise;
  const show = vi.fn();
  const navigating = store.navigate("/projects/p", show, { workspaceId: "A" });
  const emptied = { ...a, projectIds: [] };
  list.mockResolvedValue([emptied, { ...b, projectIds: ["p"] }]);
  accepted.resolve(true);
  await Promise.all([checking, navigating]);
  expect([subscribe.mock.calls, show.mock.calls, resume.mock.calls, screens.at(-1)]).toEqual([
    [[]],
    [],
    [[]],
    { space: emptied, url: "/", reset: true, revision: 1 },
  ]);
});

it("接続先の確認中に履歴を戻し、購読の受付前に切断しても、元の画面を出さず再試行を案内する", async () => {
  const { store, screens } = fixture();
  await store.open("/");
  const connection = new AbortController();
  const started = deferredResult<void>();
  const checking = store.reconnect(async () => true, {
    signal: connection.signal,
    subscribe: () =>
      new Promise<boolean>((resolve) => {
        connection.signal.addEventListener("abort", () => resolve(false));
        started.resolve();
      }),
  });
  const show = vi.fn();
  const navigating = store.navigate("/projects/p", show, { workspaceId: "A" });
  await started.promise;
  connection.abort();
  await navigating;
  expect([store.snapshot().failed, screens.at(-1), show.mock.calls]).toEqual([true, null, []]);
  expect(await checking).toBe(false);
});

it("空の削除の配信で所属の確認に失敗したら、移動元を閉じて表示先の再試行を案内する", async () => {
  const { store, list, screens, suspend } = fixture();
  await store.open("/");
  store.beginMove();
  await store.chooseSource("B", async () => []);
  list.mockRejectedValueOnce(new Error("取得失敗"));
  await store.receive({ topic: "inbox", type: "changed", seq: 1, payload: { project_ids: [] } });
  expect([suspend.mock.calls, screens.at(-1), store.snapshot(), store.moveSnapshot()]).toEqual([
    [[]],
    null,
    { spaces: [a, b], selected: null, failed: true },
    { phase: "closed" },
  ]);
});

it("削除応答が遅れても保存中に選んだ別の表示先に留まり、削除を重ねない", async () => {
  const { store, screens, selection, api, other, deliver, move, work } =
    await workspaceTab("personal");
  move("q", work);
  await store.refresh();
  const target = store.snapshot().selected!;
  const pending = deferredResult<void>();
  const deleted = deferredResult<void>();
  const remove = store.remove(target, async () => {
    await api.remove(target);
    deleted.resolve();
    await pending.promise;
  });
  const second = vi.fn();
  expect(await store.remove(target, second)).toBe(false);
  await deleted.promise;
  await store.select(other);
  await deliver();
  pending.resolve();
  await remove;
  expect([selection(), screens.at(-1), second.mock.calls]).toEqual([
    other,
    { space: { id: other, name: "別の所属", projectIds: [] }, url: "/", reset: true },
    [],
  ]);
});

const membershipChanged: ServerMessage = {
  topic: "inbox",
  seq: 1,
  type: "changed",
  payload: { project_ids: ["q"] },
};
it("「すべて」の表示中に別タブでワークスペースの削除とプロジェクトの移動があっても、表示先と開いている画面を保ち、候補だけを新しくする", async () => {
  const tab = await workspaceTab("work");
  const { store, api, screens, deliver, selection, work, personal, other } = tab;
  await store.select("all");
  const show = vi.fn();
  await store.navigate("/projects/q", show);
  const shown = screens.length;
  tab.move("q", other);
  await store.receive(membershipChanged);
  const removed = store.snapshot().spaces.find(({ id }) => id === personal)!;
  await api.remove(removed);
  await deliver();
  expect([
    selection(),
    store.visible(),
    show.mock.calls,
    screens.length - shown,
    store.snapshot().selected,
    store.snapshot().spaces.map(({ id, projectIds }) => ({ id, projectIds })),
  ]).toEqual([
    "all",
    true,
    [["/projects/q"]],
    0,
    { id: "all", name: "すべてのワークスペース", projectIds: ["p", "q"] },
    [
      { id: work, projectIds: ["p"] },
      { id: other, projectIds: ["q"] },
    ],
  ]);
});
it("「すべて」の表示中は直接の URL、再読み込み、戻る操作でどのワークスペースの会話も開き、登録を解除したプロジェクトの会話は開かない", async () => {
  const tab = await workspaceTab("work");
  const { store, api, seedTargets, unregister } = tab;
  const { conversation } = seedTargets();
  const chat = "/conversations/" + conversation;
  await store.select("all");
  const show = vi.fn();
  await store.navigate(chat, show);
  const screens: (WorkspaceDisplay | null)[] = [];
  const reloaded = createWorkspaceStore({
    api,
    storage: { getItem: (key) => (key === "mantra:workspace" ? "all" : null), setItem: () => {} },
    display: (screen) => screens.push(screen),
  });
  onTestFinished(() => reloaded.close());
  await reloaded.open(chat, { workspaceId: "all", revision: 0 });
  const shown = tab.screens.length;
  unregister("q");
  await store.receive(membershipChanged);
  const rebuilt = tab.screens.slice(shown);
  await store.navigate(chat, show);
  expect([show.mock.calls, screens.map((screen) => screen?.url), rebuilt]).toEqual([
    [[chat], ["/"]],
    [chat],
    [
      {
        space: { id: "all", name: "すべてのワークスペース", projectIds: ["p"] },
        url: "/",
        reset: true,
        revision: 1,
      },
    ],
  ]);
});
