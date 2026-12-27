import { describe, expect, it, vi } from "vite-plus/test";
import { projectFileTreeView, RightWindow, rightGuide } from "./right-window";
import { BufferController } from "./controller";
import { PositionStore } from "./position-store";
import { JumpHistory } from "./jump-history";
import { openRoute, routeUrl } from "../lib/routes";
import { browserClipboard, copyText } from "./clipboard";

describe("右のウィンドウ", () => {
  const context = (
    conversation: string | null,
    fileRange: { kind: "conversation" | "project"; id: string } | null = null,
  ) => ({ conversation, fileRange });
  it("別の表示を積み、前の表示へ戻り、最後は閉じる", () => {
    const right = new RightWindow();
    right.open({ view: "toc", target: "c1" });
    right.open({ view: "stock", target: "c1" });
    right.open({ view: "stock", target: "c1" });
    expect(right.back()).toEqual({ view: "toc", target: "c1" });
    expect(right.back()).toBeNull();
  });
  it("操作中の会話が変わると、会話に結び付いた表示をその会話のものに切り替える", () => {
    const right = new RightWindow();
    right.open({ view: "timeline", target: "c1" });
    expect(right.follow(context("c2"))).toBe(true);
    expect(right.current).toEqual({ view: "timeline", target: "c2" });
  });
  it("操作中の会話が同じときや、バックアップとメッセージの一覧では表示を変えない", () => {
    const right = new RightWindow();
    right.open({ view: "timeline", target: "c1" });
    expect(right.follow(context("c1"))).toBe(false);
    expect(right.current).toEqual({ view: "timeline", target: "c1" });
    const backups = new RightWindow();
    backups.open({ view: "backups", target: "settings" });
    expect(backups.follow(context("c2"))).toBe(false);
    expect(backups.current).toEqual({ view: "backups", target: "settings" });
    const messages = new RightWindow();
    messages.open({ view: "messages", target: "" });
    expect(messages.follow(context("c2"))).toBe(false);
    expect(messages.current).toEqual({ view: "messages", target: "" });
  });
  it.each([
    ["タイムライン", { view: "timeline", target: "c1" }, { view: "timeline", target: "c2" }],
    ["タスクの詳細", { view: "timeline-task", target: "c1" }, { view: "timeline", target: "c2" }],
    ["ストックの一覧", { view: "stock-list", target: "c1" }, { view: "stock-list", target: "c2" }],
    [
      "ストックの 1 件の表示",
      { view: "stock-item", target: "i1", parent: "c1" },
      { view: "stock-list", target: "c2" },
    ],
    [
      "スレッドの一覧",
      { view: "stock-thread-list", target: "c1" },
      { view: "stock-thread-list", target: "c2" },
    ],
    [
      "スレッドの表示",
      { view: "thread", target: "t1", parent: "c1" },
      { view: "stock-thread-list", target: "c2" },
    ],
    [
      "ストックのスレッドの表示",
      { view: "stock-thread", target: "t1", parent: "c1" },
      { view: "stock-thread-list", target: "c2" },
    ],
    [
      "サブエージェントの一覧",
      { view: "subagents", target: "c1", parent: "c1" },
      { view: "subagents", target: "c2", parent: "c2" },
    ],
    [
      "サブエージェントの表示",
      { view: "subagent", target: "c1/a", parent: "c1" },
      { view: "subagents", target: "c2", parent: "c2" },
    ],
    [
      "コマンドの一覧",
      { view: "commands", target: "c1", parent: "c1" },
      { view: "commands", target: "c2", parent: "c2" },
    ],
    [
      "コマンドの表示",
      { view: "command", target: "c1/t", parent: "c1" },
      { view: "commands", target: "c2", parent: "c2" },
    ],
  ])("会話の %s は、別の会話へ移ると移った先の会話の一覧に切り替える", (_, before, after) => {
    const right = new RightWindow();
    right.open(before);
    expect(right.follow(context("c2"))).toBe(true);
    expect(right.current).toEqual(after);
  });
  it("会話を開いていない画面を経由して同じ会話へ戻ると、元の表示のままにする", () => {
    const item = { view: "stock-item", target: "i1", parent: "c1" };
    const right = new RightWindow();
    right.open(item);
    expect(right.follow(context(null))).toBe(false);
    expect(right.current).toEqual(item);
    expect(right.follow(context("c1"))).toBe(false);
    expect(right.current).toEqual(item);
  });
  it("別の会話へ移ると積んだ表示の順も切り替え、現在の表示を優先して 1 つにまとめる", () => {
    const right = new RightWindow();
    right.open({ view: "timeline", target: "c1" });
    right.open({ view: "stock-thread-list", target: "c1" });
    right.open({ view: "thread", target: "t1", parent: "c1" });
    right.follow(context("c2"));
    expect(right.state()).toEqual({
      current: { view: "stock-thread-list", target: "c2" },
      stack: [{ view: "timeline", target: "c2" }],
    });
  });
  it("積んだ表示の順で切り替えた結果が同じ表示になったら、新しい方だけを残す", () => {
    const right = new RightWindow();
    right.open({ view: "timeline", target: "c1" });
    right.open({ view: "thread", target: "t1", parent: "c1" });
    right.open({ view: "stock-thread-list", target: "c1" });
    right.open({ view: "timeline", target: "c1" });
    right.follow(context("c2"));
    expect(right.state()).toEqual({
      current: { view: "timeline", target: "c2" },
      stack: [{ view: "stock-thread-list", target: "c2" }],
    });
  });
  it("ファイルツリーは画面のファイルの範囲に合わせて種類と対象を切り替え、範囲が同じなら変えない", () => {
    const right = new RightWindow();
    right.open({ view: "file-tree", target: "c1" });
    expect(right.follow(context("c1", { kind: "conversation", id: "c1" }))).toBe(false);
    expect(right.follow(context(null, { kind: "project", id: "p1" }))).toBe(true);
    expect(right.current).toEqual({ view: projectFileTreeView, target: "p1" });
    expect(right.follow(context(null, { kind: "project", id: "p2" }))).toBe(true);
    expect(right.current).toEqual({ view: projectFileTreeView, target: "p2" });
    expect(right.follow(context("c2", { kind: "conversation", id: "c2" }))).toBe(true);
    expect(right.current).toEqual({ view: "file-tree", target: "c2" });
    expect(right.follow(context("c2", null))).toBe(false);
    expect(right.current).toEqual({ view: "file-tree", target: "c2" });
  });
  it("操作中の会話が無い画面へ移っても、会話に結び付いた表示は閉じずに残す", () => {
    const right = new RightWindow();
    right.open({ view: "timeline", target: "c1" });
    right.follow(context(null));
    expect(right.current).toEqual({ view: "timeline", target: "c1" });
  });
  it("会話を開いていない画面で開いたタイムラインは、会話を開くとその会話のタイムラインに切り替える", () => {
    const right = new RightWindow();
    right.open({ view: "timeline", target: "" });
    right.follow(context("c1"));
    expect(right.current).toEqual({ view: "timeline", target: "c1" });
  });
  it.each([
    [{ view: "timeline", target: "c1" }, "タイムライン"],
    [{ view: "timeline-task", target: "c1" }, "タイムライン"],
    [{ view: "stock-list", target: "c1" }, "ストック"],
    [{ view: "stock-item", target: "i1", parent: "c1" }, "ストック"],
    [{ view: "stock-thread-list", target: "c1" }, "スレッド"],
    [{ view: "thread", target: "t1", parent: "c1" }, "スレッド"],
    [{ view: "stock-thread", target: "t1", parent: "c1" }, "スレッド"],
    [{ view: "subagents", target: "c1", parent: "c1" }, "サブエージェント"],
    [{ view: "subagent", target: "c1/a", parent: "c1" }, "サブエージェント"],
    [{ view: "commands", target: "c1", parent: "c1" }, "コマンド"],
    [{ view: "command", target: "c1/t", parent: "c1" }, "コマンド"],
  ])(
    "操作中の会話が無いときは、%s の表示に「会話を開くと、%sを使えます。」と案内を出す",
    (view, name) => {
      expect(rightGuide(view, context(null))).toEqual({
        title: name,
        message: `会話を開くと、${name}を使えます。`,
      });
    },
  );
  it("操作中の会話があるときとバックアップとメッセージの一覧では案内を出さない", () => {
    expect(rightGuide({ view: "timeline", target: "c1" }, context("c1"))).toBeNull();
    expect(rightGuide({ view: "backups", target: "settings" }, context(null))).toBeNull();
    expect(rightGuide({ view: "messages", target: "" }, context(null))).toBeNull();
  });
  it("ファイルツリーは範囲が無い画面で案内を出し、範囲があるときは出さない", () => {
    const guide = {
      title: "ファイル",
      message: "会話かプロジェクトを開くと、ファイルツリーを使えます。",
    };
    expect(rightGuide({ view: "file-tree", target: "c1" }, context(null))).toEqual(guide);
    expect(rightGuide({ view: projectFileTreeView, target: "p1" }, context("c1"))).toEqual(guide);
    expect(
      rightGuide(
        { view: "file-tree", target: "c1" },
        context("c1", { kind: "conversation", id: "c1" }),
      ),
    ).toBeNull();
  });
});

describe("タブごとの位置", () => {
  it("覚えた右の表示と積んだ表示のうち、アプリに無い表示は戻さずに捨て、右のウィンドウを閉じたまま開く", () => {
    const kept = { view: "example-kept", target: "c1" };
    const store = new PositionStore();
    store.setRight({
      current: { view: "example-gone", target: "c1" },
      stack: [kept, { view: "example-gone", target: "c2" }],
    });
    store.setScreen("/", { active: "right" });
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
    store.setRight({ current: { view: "toc", target: "c1" }, stack: [] });
    store.setScreen("/conversations/c1", { active: "right" });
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
    expect(restored.right()).toEqual({ current: { view: "toc", target: "c1" }, stack: [] });
    expect(restored.screen("/conversations/c1")).toEqual({ active: "right" });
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
        getItem: (key: string) => (key === "mantra:positions:v1" ? JSON.stringify(saved) : null),
        setItem: () => {},
      });
      expect({
        position: store.position("/conversations/c1:main"),
        screen: store.screen("/conversations/c1"),
        commands: store.commands(),
        width: store.rightWidth(),
      }).toEqual({
        position: { line: 3, column: 2, topLine: 1 },
        screen: { active: "right" },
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
      getItem: (key: string) => (key === "mantra:positions:v1" ? JSON.stringify(saved) : null),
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
  it("画面ごとに操作中のウィンドウを覚え、新しい方から 50 件に保つ", () => {
    const store = new PositionStore();
    const memory = (active: string) => ({ active });
    for (let i = 0; i < 50; i += 1) store.setScreen(`/s${i}`, memory("main"));
    store.setScreen("/s50", memory("right"));
    expect([store.screen("/s0"), store.screen("/s50")]).toEqual([null, memory("right")]);
    store.setScreen("/s1", memory("side"));
    store.setScreen("/s51", memory("main"));
    expect(store.screen("/s1")).toEqual(memory("side"));
    expect(store.screen("/s2")).toBeNull();
  });
  it("画面ごとに右のウィンドウを持つ旧い保存は、開いている画面の記憶の右のウィンドウをタブの右のウィンドウとして読む", () => {
    const timeline = { current: { view: "timeline", target: "c1" }, stack: [] };
    const fileTree = { current: { view: "file-tree", target: "c2" }, stack: [] };
    const saved = {
      positions: [],
      screens: [
        ["/conversations/c1", { right: timeline, active: "right" }],
        ["/conversations/c2", { right: fileTree, active: "main" }],
      ],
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
      rightViews: new Set(["timeline", "file-tree"]),
    });
    expect({
      right: controller.right.state(),
      active: controller.snapshot().active,
      screens: [store.screen("/conversations/c1"), store.screen("/conversations/c2")],
    }).toEqual({
      right: timeline,
      active: "right",
      screens: [{ active: "right" }, { active: "main" }],
    });
  });
  it("タブの右のウィンドウの表示と積んだ順は、保存から戻し、表示先を切り替えると消す", () => {
    const right = {
      current: { view: "timeline", target: "c1" },
      stack: [{ view: "file-tree", target: "c1" }],
    };
    const saved = {
      positions: [],
      screens: [["/conversations/c1", { active: "right" }]],
      right,
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
    };
    const storage = {
      getItem: (key: string) => (key === "mantra:positions:v1" ? JSON.stringify(saved) : null),
      setItem: () => {},
    };
    const restored = new PositionStore(storage);
    const reset = new PositionStore(storage, undefined, { id: "a", reset: true });
    expect({
      right: restored.right(),
      screen: restored.screen("/conversations/c1"),
      reset: { right: reset.right(), screen: reset.screen("/conversations/c1") },
    }).toEqual({
      right,
      screen: { active: "right" },
      reset: { right: null, screen: null },
    });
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
    }).toEqual({ right, active: "right", memory: { active: "right" } });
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
    expect({ screen: store.screen("/conversations/c1"), right: store.right() }).toEqual({
      screen: null,
      right: null,
    });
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

  it.each([
    ["/improvements", { kind: "improvements" }],
    ["/improvements/i1", { kind: "improvements", id: "i1" }],
    ["/improvements/progress", { kind: "improvements", view: "progress" }],
  ])("%s を改善案の URL として解析し、組み立て直す", (url, route) => {
    const open = vi.fn();
    openRoute(url, open);
    expect(open.mock.calls).toEqual([[route]]);
    expect(routeUrl(route)).toBe(url);
  });

  it.each([
    ["/schedule", { kind: "schedule" }],
    ["/schedule/new", { kind: "schedule", view: "new" }],
    ["/schedule/t1", { kind: "schedule", id: "t1" }],
    ["/schedule/t1?tab=records", { kind: "schedule", id: "t1", query: "tab=records" }],
    ["/schedule/new?project=p1", { kind: "schedule", view: "new", query: "project=p1" }],
  ])("%s を定期タスクの URL として解析し、組み立て直す", (url, route) => {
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

it("同じ会話のファイルで右のスレッドを保ち、別の会話へ移るとスレッドの一覧に切り替える", () => {
  const thread = { view: "stock-thread", target: "t1", parent: "c1" };
  const list = { view: "stock-thread-list", target: "c1" };
  const right = new RightWindow();
  right.open(list);
  right.open(thread);
  right.follow({ conversation: "c1", fileRange: { kind: "conversation", id: "c1" } });
  expect(right.state()).toEqual({ current: thread, stack: [list] });
  const values = new Map<string, string>();
  const store = new PositionStore({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  });
  store.setRight(right.state());
  store.flush();
  const restored = new RightWindow(
    new PositionStore({ getItem: (key) => values.get(key) ?? null, setItem: () => {} }).right()!,
  );
  restored.follow({ conversation: "c1", fileRange: { kind: "conversation", id: "c1" } });
  expect(restored.current).toEqual(thread);
  restored.follow({ conversation: "c2", fileRange: { kind: "conversation", id: "c2" } });
  expect(restored.state()).toEqual({
    current: { view: "stock-thread-list", target: "c2" },
    stack: [],
  });
});

describe("操作中の会話とファイルの範囲", () => {
  it("ターミナルの送り先の会話が替わると、右のファイルツリーも新しい送り先の会話に切り替える", () => {
    const controller = new BufferController({
      url: "/conversations/c1",
      terminalDestination: (id) => (id === "t1" ? "c2" : null),
    });
    controller.openRight({ view: "file-tree", target: "c1" }, { focus: false });
    controller.changeScreen("/terminals/t1");
    expect(controller.right.current).toEqual({ view: "file-tree", target: "c2" });
  });

  it("ターミナルの送り先の会話が無いときは、操作中の会話もファイルの範囲も無い", () => {
    const controller = new BufferController({
      url: "/terminals/t1",
      terminalDestination: () => null,
    });
    expect({
      conversation: controller.activeConversation(),
      fileRange: controller.activeFileRange(),
    }).toEqual({ conversation: null, fileRange: null });
  });

  it("スレッドのファイルの画面では、ファイルの範囲を元の会話にする", () => {
    const controller = new BufferController({
      url: "/conversations/t1/file?path=src%2Forder.ts",
      conversationRoot: (id) => (id === "t1" ? "c1" : id),
    });
    expect(controller.activeFileRange()).toEqual({ kind: "conversation", id: "c1" });
  });

  it("ターミナルの送り先がスレッドのときは、ファイルの範囲を元の会話にする", () => {
    const controller = new BufferController({
      url: "/terminals/t1",
      terminalDestination: () => "t1",
      conversationRoot: (id) => (id === "t1" ? "c1" : id),
    });
    expect(controller.activeFileRange()).toEqual({ kind: "conversation", id: "c1" });
  });

  it("右の表示も案内も変わらないときは、syncRight で通知しない", () => {
    let destination: string | null = null;
    const controller = new BufferController({
      url: "/terminals/t1",
      terminalDestination: () => destination,
    });
    controller.openRight({ view: "timeline", target: "c1" }, { focus: false });
    const listener = vi.fn();
    const stop = controller.subscribe(listener);
    controller.syncRight();
    expect(listener).not.toHaveBeenCalled();
    destination = "c1";
    controller.syncRight();
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it("右のウィンドウを閉じているときは、送り先の会話が変わっても syncRight で通知しない", () => {
    let destination: string | null = "c1";
    const controller = new BufferController({
      url: "/terminals/t1",
      terminalDestination: () => destination,
    });
    const listener = vi.fn();
    const stop = controller.subscribe(listener);
    destination = null;
    controller.syncRight();
    expect(listener).not.toHaveBeenCalled();
    controller.openRight({ view: "timeline", target: "c1" }, { focus: false });
    listener.mockClear();
    destination = "c1";
    controller.syncRight();
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });
});
