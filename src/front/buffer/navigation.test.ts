import { describe, expect, it, vi } from "vite-plus/test";
import { projectFileTreeView, RightWindow } from "./right-window";
import { BufferController } from "./controller";
import { PositionStore } from "./position-store";
import { JumpHistory } from "./jump-history";
import { openRoute, routeUrl } from "../lib/routes";
import { browserClipboard, copyText } from "./clipboard";

describe("右のウィンドウ", () => {
  it("別の表示を積み、前の表示へ戻り、最後は閉じる", () => {
    const right = new RightWindow();
    right.open({ view: "toc", target: "c1" });
    right.open({ view: "stock", target: "c1" });
    right.open({ view: "stock", target: "c1" });
    expect(right.back()).toEqual({ view: "toc", target: "c1" });
    expect(right.back()).toBeNull();
  });
  it("会話・ファイルへの移動は保ち、ほかの画面では閉じる", () => {
    const right = new RightWindow();
    right.open({ view: "toc", target: "c1" });
    right.navigate("file", "c2");
    expect(right.current).toEqual({ view: "toc", target: "c2" });
    right.navigate("home", "");
    expect(right.current).toBeNull();
    right.open({ view: "timeline", target: "c1" });
    right.navigate("conversation", "c2");
    expect(right.current).toEqual({ view: "timeline", target: "c2" });
  });
  it("サブエージェントの一覧と表示は、同じ会話のファイルへ移っても保ち、別の会話へ移ると閉じて積んだ順からも外す", () => {
    const list = { view: "subagents", target: "c1", parent: "c1" };
    const shown = { view: "subagent", target: "c1/a", parent: "c1" };
    const right = new RightWindow();
    right.open({ view: "toc", target: "c1" });
    right.open(list);
    right.open(shown);
    right.navigate("file", "c1");
    expect(right.state()).toEqual({
      current: shown,
      stack: [{ view: "toc", target: "c1" }, list],
    });
    right.navigate("conversation", "c2");
    expect(right.state()).toEqual({ current: null, stack: [] });
  });
  it("コマンドの一覧と表示も、同じ会話のファイルへ移っても保ち、別の会話へ移ると閉じて積んだ順からも外す", () => {
    const list = { view: "commands", target: "c1", parent: "c1" };
    const shown = { view: "command", target: "c1/task", parent: "c1" };
    const right = new RightWindow();
    right.open({ view: "toc", target: "c1" });
    right.open(list);
    right.open(shown);
    right.navigate("file", "c1");
    expect(right.state()).toEqual({
      current: shown,
      stack: [{ view: "toc", target: "c1" }, list],
    });
    right.navigate("conversation", "c2");
    expect(right.state()).toEqual({ current: null, stack: [] });
  });
  it("ストックの 1 件の表示は、同じ会話のファイルへ移っても保ち、別の会話へ移ると閉じて積んだ順からも外す", () => {
    const list = { view: "stock-list", target: "c1" };
    const shown = { view: "stock-item", target: "i1", parent: "c1" };
    const right = new RightWindow();
    right.open(list);
    right.open(shown);
    right.navigate("file", "c1");
    expect(right.state()).toEqual({ current: shown, stack: [list] });
    const restored = new RightWindow(right.state(), new Set(["stock-list", "stock-item"]));
    expect(restored.current).toEqual(shown);
    right.navigate("conversation", "c2");
    expect(right.state()).toEqual({ current: null, stack: [] });
  });
  it("（US-066）ファイルツリーを開いたままプロジェクトの画面へ移ると、ツリーが閉じる", () => {
    const right = new RightWindow();
    right.open({ view: "file-tree", target: "c1" });
    right.open({ view: "toc", target: "c1" });
    right.navigate("project", "p1");
    expect(right.state()).toEqual({ current: null, stack: [] });
    right.open({ view: projectFileTreeView, target: "p1" });
    right.navigate("project", "p2");
    expect(right.state()).toEqual({ current: null, stack: [] });
  });
  it("プロジェクトのファイルの画面から初めてボードへ移ると、プロジェクトのツリーが閉じる", () => {
    const right = new RightWindow();
    right.open({ view: projectFileTreeView, target: "p1" });
    right.navigate("project-file", "p1");
    right.navigate("project", "p1");
    expect(right.state()).toEqual({ current: null, stack: [] });
  });
  it("プロジェクトのファイルの画面へ移るとツリーだけをそのプロジェクトのツリーにして保ち、会話へ移ると会話のツリーにする", () => {
    const right = new RightWindow();
    right.open({ view: "toc", target: "c1" });
    right.open({ view: "file-tree", target: "c1" });
    right.navigate("project-file", "p1");
    expect(right.state()).toEqual({
      current: { view: projectFileTreeView, target: "p1" },
      stack: [],
    });
    right.navigate("conversation", "c2");
    expect(right.state()).toEqual({ current: { view: "file-tree", target: "c2" }, stack: [] });
    right.open({ view: "toc", target: "c2" });
    right.navigate("project-file", "p1");
    expect(right.state()).toEqual({ current: null, stack: [] });
  });
});

describe("タブごとの位置", () => {
  it("覚えた右の表示と積んだ表示のうち、アプリに無い表示は戻さずに捨て、右のウィンドウを閉じたまま開く", () => {
    const kept = { view: "example-kept", target: "c1" };
    const store = new PositionStore();
    store.setScreen("/", {
      right: {
        current: { view: "example-gone", target: "c1" },
        stack: [kept, { view: "example-gone", target: "c2" }],
      },
      active: "right",
    });
    const controller = new BufferController({
      positions: store,
      rightViews: new Set([kept.view]),
    });
    expect({ right: controller.right.state(), active: controller.snapshot().active }).toEqual({
      right: { current: null, stack: [kept] },
      active: "main",
    });
  });
  it("300ms 後とページを離れるときに書き、再生成でカーソルと右の表示を戻す", () => {
    vi.useFakeTimers();
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const store = new PositionStore(storage, {
      schedule: (fn, ms) => {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      },
    });
    store.setPosition("/conversations/c1:main", { line: 3, column: 2, topLine: 1, id: "event:1" });
    store.setScreen("/conversations/c1", {
      right: { current: { view: "toc", target: "c1" }, stack: [] },
      active: "right",
    });
    expect(values.size).toBe(0);
    vi.advanceTimersByTime(300);
    expect(values.size).toBe(1);
    const restored = new PositionStore(storage);
    expect(restored.position("/conversations/c1:main")).toEqual({
      line: 3,
      column: 2,
      topLine: 1,
      id: "event:1",
    });
    expect(restored.screen("/conversations/c1")).toEqual({
      right: { current: { view: "toc", target: "c1" }, stack: [] },
      active: "right",
    });
    store.setPosition("/conversations/c1:main", { line: 4, column: 0, topLine: 2 });
    store.flush();
    expect(new PositionStore(storage).position("/conversations/c1:main")).toEqual({
      line: 4,
      column: 0,
      topLine: 2,
    });
    vi.useRealTimers();
  });
  it.each([
    ["幅の項目が無い", {}],
    ["幅の値が数でない", { rightWidth: "wide" }],
  ])(
    "%s保存を読むと、ほかの位置はそのまま戻り、右のウィンドウの覚えた幅は 23rem になる",
    (_, width) => {
      const saved = {
        positions: [["/conversations/c1:main", { line: 3, column: 2, topLine: 1 }]],
        screens: [
          [
            "/conversations/c1",
            { right: { current: { view: "toc", target: "c1" }, stack: [] }, active: "right" },
          ],
        ],
        commands: ["help"],
        jumps: [],
        ...width,
      };
      const store = new PositionStore({
        getItem: (key) => (key === "mantra:positions:v1" ? JSON.stringify(saved) : null),
        setItem: () => {},
      });
      expect({
        position: store.position("/conversations/c1:main"),
        screen: store.screen("/conversations/c1"),
        commands: store.commands(),
        width: store.rightWidth(),
      }).toEqual({
        position: { line: 3, column: 2, topLine: 1 },
        screen: { right: { current: { view: "toc", target: "c1" }, stack: [] }, active: "right" },
        commands: ["help"],
        width: 23,
      });
    },
  );
  it.each([
    ["開閉の項目が無い", {}],
    ["開閉の値が真偽でない", { treeOpen: "closed" }],
  ])("%s保存を読むと、ほかの位置はそのまま戻り、ツリーは開いて出る", (_, tree) => {
    const saved = {
      positions: [["/conversations/c1:main", { line: 3, column: 2, topLine: 1 }]],
      right: { current: null, stack: [] },
      active: "main",
      commands: ["help"],
      jumps: [],
      rightWidth: 30,
      ...tree,
    };
    const store = new PositionStore({
      getItem: (key) => (key === "mantra:positions:v1" ? JSON.stringify(saved) : null),
      setItem: () => {},
    });
    expect({
      position: store.position("/conversations/c1:main"),
      commands: store.commands(),
      width: store.rightWidth(),
      treeOpen: store.treeOpen(),
    }).toEqual({
      position: { line: 3, column: 2, topLine: 1 },
      commands: ["help"],
      width: 30,
      treeOpen: true,
    });
  });
  it("200 件を越えた位置と 50 件を越えた履歴は古いものから落とす", () => {
    const store = new PositionStore();
    for (let i = 0; i < 201; i += 1)
      store.setPosition(String(i), { line: i, column: 0, topLine: i });
    expect(store.position("0")).toBeNull();
    expect(store.position("200")).toEqual({ line: 200, column: 0, topLine: 200 });
    for (let i = 0; i < 51; i += 1) store.addCommand(String(i));
    expect(store.commands()).toEqual(Array.from({ length: 50 }, (_, i) => String(50 - i)));
  });
  it("画面ごとに右の表示と操作中のウィンドウを覚え、新しい方から 50 件に保つ", () => {
    const store = new PositionStore();
    const memory = (active: string) => ({
      right: { current: { view: "timeline", target: "c1" }, stack: [] },
      active,
    });
    for (let i = 0; i < 50; i += 1) store.setScreen(`/s${i}`, memory("main"));
    store.setScreen("/s50", memory("right"));
    expect([store.screen("/s0"), store.screen("/s50")]).toEqual([null, memory("right")]);
    store.setScreen("/s1", memory("side"));
    store.setScreen("/s51", memory("main"));
    expect(store.screen("/s1")).toEqual(memory("side"));
    expect(store.screen("/s2")).toBeNull();
  });
  it("画面の記憶が無い保存を読むと、保存済みの右のウィンドウと操作中のウィンドウを、開いている画面の記憶として読む", () => {
    const right = { current: { view: "timeline", target: "c1" }, stack: [] };
    const saved = {
      positions: [],
      right,
      active: "right",
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
    };
    const storage = {
      getItem: (key: string) => (key === "mantra:positions:v1" ? JSON.stringify(saved) : null),
      setItem: () => {},
    };
    const store = new PositionStore(storage);
    const controller = new BufferController({
      positions: store,
      url: "/conversations/c1",
      rightViews: new Set(["timeline"]),
    });
    expect({
      right: controller.right.state(),
      active: controller.snapshot().active,
      memory: store.screen("/conversations/c1"),
    }).toEqual({ right, active: "right", memory: { right, active: "right" } });
  });
  it("表示先を切り替えると画面の記憶を消す", () => {
    const saved = {
      positions: [],
      screens: [
        [
          "/conversations/c1",
          { right: { current: { view: "timeline", target: "c1" }, stack: [] }, active: "right" },
        ],
      ],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
    };
    const store = new PositionStore(
      {
        getItem: (key) => (key === "mantra:positions:v1:a" ? JSON.stringify(saved) : null),
        setItem: () => {},
      },
      undefined,
      { id: "a", reset: true },
    );
    expect(store.screen("/conversations/c1")).toBeNull();
  });
});

describe("ジャンプ", () => {
  it("別画面の位置へは画面を開いたあとに移り、積んだだけでは移らない", async () => {
    const store = new PositionStore();
    const history = new JumpHistory(store);
    const calls: unknown[] = [];
    history.push({ url: "/conversations/c1", window: "main", line: 8, id: "event:8" });
    expect(calls).toEqual([]);
    await history.back("/conversations/c2", {
      open: async (url) => {
        calls.push(url);
      },
      place: (entry) => {
        calls.push(entry);
      },
    });
    expect(calls).toEqual([
      "/conversations/c1",
      { url: "/conversations/c1", window: "main", line: 8, id: "event:8" },
    ]);
    expect(history.pop()).toBeNull();
  });

  it("分割ウィンドウごとのジャンプを取り出し、ほかの分割ウィンドウの分は残す", () => {
    const store = new PositionStore();
    const history = new JumpHistory(store);
    history.push({ url: "/a", window: "main", line: 1, splitId: "w1" });
    history.push({ url: "/b", window: "main", line: 2, splitId: "w2" });
    history.push({ url: "/c", window: "main", line: 3, splitId: "w1" });
    expect({
      w2: history.pop("w2"),
      rest: store.jumps().map((jump) => jump.url),
      missing: history.pop("w3"),
      w1: history.pop("w1"),
    }).toEqual({
      w2: { url: "/b", window: "main", line: 2, splitId: "w2" },
      rest: ["/a", "/c"],
      missing: null,
      w1: { url: "/c", window: "main", line: 3, splitId: "w1" },
    });
  });
  it("旧い版の保存の splitId の無いジャンプは、復元した分割ウィンドウのものとして扱い、ほかの分割では使わず、その分割を閉じると捨てる", async () => {
    const store = new PositionStore();
    store.setJumps([{ url: "/legacy", window: "main", line: 4 }]);
    const controller = new BufferController({
      url: "/a",
      positions: store,
      navigate: vi.fn(),
    });
    await controller.openInNewSplit("vertical", "/b", "none");
    const assigned = store.jumps();
    await controller.jumpBack();
    const afterOther = { url: controller.options.url, jumps: store.jumps() };
    controller.focusSplit("w1");
    await controller.jumpBack();
    const afterOwn = { url: controller.options.url, jumps: store.jumps() };
    const closedStore = new PositionStore();
    closedStore.setJumps([{ url: "/legacy", window: "main", line: 4 }]);
    const closed = new BufferController({
      url: "/a",
      positions: closedStore,
      navigate: vi.fn(),
    });
    await closed.openInNewSplit("vertical", "/b", "none");
    closed.focusSplit("w1");
    closed.closeSplitWindow();
    expect({
      assigned,
      afterOther,
      afterOwn,
      afterClose: closedStore.jumps(),
    }).toEqual({
      assigned: [{ url: "/legacy", window: "main", line: 4, splitId: "w1" }],
      afterOther: {
        url: "/b",
        jumps: [{ url: "/legacy", window: "main", line: 4, splitId: "w1" }],
      },
      afterOwn: { url: "/legacy", jumps: [] },
      afterClose: [],
    });
  });
});

describe("通知の URL", () => {
  it.each([
    ["/conversations/c1", { kind: "conversation", id: "c1" }],
    ["/projects/p1", { kind: "project", id: "p1" }],
    ["/conversations/c1?thread=t1", { kind: "conversation", id: "c1", thread: "t1" }],
  ])("%s で対象を開く", (url, route) => {
    const open = vi.fn();
    openRoute(url, open);
    expect(open.mock.calls).toEqual([[route]]);
    expect(routeUrl(route)).toBe(url);
  });
});

describe("コピー", () => {
  it("安全でないオリジンでは fallback に選んだ文字を渡す", async () => {
    const fallback = vi.fn(() => true);
    const write = vi.fn();
    const notify = vi.fn();
    await copyText("選んだ文字", { secure: false, write, fallback, notify });
    expect(fallback.mock.calls).toEqual([["選んだ文字"]]);
    expect(write.mock.calls).toEqual([]);
    expect(notify.mock.calls).toEqual([]);
  });
  it("安全なオリジンでは Clipboard を使い、失敗は通知する", async () => {
    const write = vi.fn(async () => {
      throw new Error("denied");
    });
    const notify = vi.fn();
    await copyText("選んだ文字", { secure: true, write, fallback: vi.fn(), notify });
    expect(write.mock.calls).toEqual([["選んだ文字"]]);
    expect(notify.mock.calls).toEqual([
      ["クリップボードに書けませんでした。Vim のレジスタには入っています", "error"],
    ]);
  });
  it("macOS かをプラットフォームの名前で決める", () => {
    const platformIsMac = (platform: string) =>
      browserClipboard(document, { platform } as Navigator, true, vi.fn()).mac;
    expect({ mac: platformIsMac("MacIntel"), other: platformIsMac("Win32") }).toEqual({
      mac: true,
      other: false,
    });
  });
});

it("同じ会話のファイルと再読込で右のスレッドを保ち、別の親に移すと古い履歴を除く", () => {
  const thread = { view: "stock-thread", target: "t1", parent: "c1" };
  const list = { view: "stock-thread-list", target: "c1" };
  const right = new RightWindow();
  right.open(list);
  right.open(thread);
  right.navigate("file", "c1");
  expect(right.state()).toEqual({ current: thread, stack: [list] });
  const values = new Map<string, string>();
  const store = new PositionStore({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  });
  store.setScreen("/conversations/c1", { right: right.state(), active: "right" });
  store.flush();
  const restored = new RightWindow(
    new PositionStore({ getItem: (key) => values.get(key) ?? null, setItem: () => {} }).screen(
      "/conversations/c1",
    )!.right,
  );
  restored.navigate("conversation", "c1");
  expect(restored.current).toEqual(thread);
  restored.open({ view: "stock-list", target: "c1" });
  restored.navigate("conversation", "c2");
  expect(restored.state()).toEqual({
    current: { view: "stock-list", target: "c2" },
    stack: [{ view: "stock-thread-list", target: "c2" }],
  });
});
