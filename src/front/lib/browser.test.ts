import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { projectFileTreeView } from "../buffer/right-window";
import { createWorkspaceStore } from "./workspaces/store";
import { createBrowserController, watchWorkspaceHistory } from "./browser";
import type { WindowHandle } from "../buffer/controller";

afterEach(() => vi.restoreAllMocks());

function boot(
  url: string,
  saved?: Record<string, unknown>,
  historyState: Record<string, unknown> | null = null,
) {
  window.sessionStorage.clear();
  if (saved)
    window.sessionStorage.setItem(
      "mantra:positions:v1",
      JSON.stringify({
        positions: [],
        screens: [],
        commands: [],
        jumps: [],
        rightWidth: 23,
        treeOpen: true,
        ...saved,
      }),
    );
  window.history.replaceState(historyState, "", url);
  const opened = createBrowserController(window, vi.fn());
  return {
    ...opened,
    close() {
      opened.dispose();
      window.history.replaceState(null, "", "/");
      window.sessionStorage.clear();
    },
  };
}

function fakeWindow(side: string, url: string, focus = vi.fn()): WindowHandle {
  return {
    focus,
    lines: () => [{ kind: "text", text: side }],
    position: () => ({ line: 0, column: 0, topLine: 0 }),
    place: () => {},
    view: side,
    name: side,
    posKey: side,
    url,
    scrollCursor: () => {},
    ready: () => true,
  };
}

describe("画面の記憶", () => {
  it("別の画面へ移っても右のウィンドウの表示と積んだ順は残り、戻ると操作中のウィンドウを画面ごとに戻す", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "timeline", target: "c1" });
    app.controller.openRight({ view: "file-tree", target: "c1" });
    const state = {
      current: { view: "file-tree", target: "c1" },
      stack: [{ view: "timeline", target: "c1" }],
    };
    void app.controller.navigate("/");
    expect({
      right: app.controller.right.state(),
      active: app.controller.snapshot().active,
    }).toEqual({ right: state, active: "right" });
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      right: app.controller.right.state(),
      active: app.controller.snapshot().active,
    }).toEqual({ right: state, active: "right" });
    app.close();
  });
  it("右のウィンドウを q で閉じてから別の画面へ移り、元の画面へ戻っても閉じたままである", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "timeline", target: "c1" });
    app.controller.closeRight();
    void app.controller.navigate("/");
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      right: app.controller.right.state(),
      closed: app.controller.rightClosed,
      active: app.controller.snapshot().active,
    }).toEqual({ right: { current: null, stack: [] }, closed: true, active: "main" });
    app.close();
  });
  it("スレッドを指定した URL を新しく開くとスレッドを右に出して操作中にし、再読み込みと履歴では画面の記憶を優先する", () => {
    const thread = { view: "thread", target: "t1", parent: "c1" };
    const app = boot("/conversations/c1?thread=t1");
    expect({
      right: app.controller.right.state(),
      active: app.controller.snapshot().active,
      memory: app.controller.positions.screen("/conversations/c1"),
    }).toEqual({
      right: { current: thread, stack: [] },
      active: "right",
      memory: { active: "right" },
    });
    app.controller.openRight({ view: "stock-list", target: "c1" });
    window.dispatchEvent(new Event("pagehide"));
    app.dispose();
    const reloaded = createBrowserController(window, vi.fn());
    const restored = {
      current: { view: "stock-list", target: "c1" },
      stack: [thread],
    };
    expect({
      right: reloaded.controller.right.state(),
      active: reloaded.controller.snapshot().active,
    }).toEqual({ right: restored, active: "right" });
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1?thread=t1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      right: reloaded.controller.right.state(),
      active: reloaded.controller.snapshot().active,
    }).toEqual({ right: restored, active: "right" });
    void reloaded.controller.navigate("/conversations/c1?thread=t2");
    expect({
      right: reloaded.controller.right.current,
      active: reloaded.controller.snapshot().active,
    }).toEqual({ right: { view: "thread", target: "t2", parent: "c1" }, active: "right" });
    reloaded.dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });
  it("右のウィンドウを閉じたままスレッドを指定した URL を再読み込みまたは履歴で開くと、そのスレッドを右のウィンドウに出す", () => {
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/conversations/c1?thread=t1");
    const first = createBrowserController(window, vi.fn());
    first.controller.closeRight();
    window.dispatchEvent(new Event("pagehide"));
    first.dispose();
    const second = createBrowserController(window, vi.fn());
    const opened = {
      right: second.controller.right.current,
      active: second.controller.snapshot().active,
    };
    second.controller.closeRight();
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1?thread=t1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      opened,
      popped: {
        right: second.controller.right.current,
        active: second.controller.snapshot().active,
      },
    }).toEqual({
      opened: { right: { view: "thread", target: "t1", parent: "c1" }, active: "right" },
      popped: { right: { view: "thread", target: "t1", parent: "c1" }, active: "right" },
    });
    second.dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });
  it("右のウィンドウを閉じたままスレッドを指定した URL の画面へ履歴で戻ると、URL のスレッドを開く", async () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "stock-list", target: "c1" });
    app.controller.closeRight();
    void app.controller.navigate("/");
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1?thread=t1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(app.controller.right.current).toEqual({ view: "thread", target: "t1", parent: "c1" });
    app.close();
  });
  it("Ctrl+o でスレッドを指定した URL の画面へ戻るときは画面の記憶を優先する", async () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "timeline", target: "c1" });
    void app.controller.navigate("/");
    app.controller.jumps.push({
      url: "/conversations/c1?thread=t1",
      window: "main",
      line: 0,
    });
    await app.controller.jumpBack();
    expect({
      right: app.controller.right.current,
      active: app.controller.snapshot().active,
    }).toEqual({ right: { view: "timeline", target: "c1" }, active: "right" });
    app.close();
  });
  it("別の会話へ移るとスレッドの表示はスレッドの一覧に切り替わり、元の会話へ戻るとその会話のスレッドの一覧になる", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "thread", target: "t1", parent: "c1" });
    void app.controller.navigate("/conversations/c2");
    expect({
      right: app.controller.right.state(),
      active: app.controller.snapshot().active,
      memory: app.controller.positions.screen("/conversations/c2"),
    }).toEqual({
      right: { current: { view: "stock-thread-list", target: "c2" }, stack: [] },
      active: "right",
      memory: { active: "right" },
    });
    void app.controller.navigate("/conversations/c1");
    expect({
      right: app.controller.right.current,
      active: app.controller.snapshot().active,
    }).toEqual({
      right: { view: "stock-thread-list", target: "c1" },
      active: "right",
    });
    app.close();
  });
  it.each([
    ["右のウィンドウを閉じている", { right: { current: null, stack: [] }, active: "right" }, true],
    [
      "会話の横のファイルを出していない",
      {
        right: { current: { view: "timeline", target: "c1" }, stack: [] },
        active: "side",
      },
      true,
    ],
    ["左のツリーを閉じている", { right: { current: null, stack: [] }, active: "tree" }, false],
  ])(
    "画面の記憶の操作中のウィンドウがその画面に無いとき (%s) は、主のウィンドウを操作中にする",
    (_, memory, treeOpen) => {
      const app = boot("/conversations/c1", {
        screens: [["/conversations/c1", memory]],
        treeOpen,
      });
      expect(app.controller.snapshot().active).toBe("main");
      app.close();
    },
  );
  it("画面の記憶の表示のうちアプリに無い表示は戻さずに捨て、現在の表示を捨てたら右のウィンドウを閉じたままにする", () => {
    const timeline = { view: "timeline", target: "c1" };
    const app = boot("/conversations/c1", {
      screens: [
        [
          "/conversations/c1",
          {
            right: {
              current: { view: "example-gone", target: "c1" },
              stack: [timeline],
            },
            active: "right",
          },
        ],
      ],
    });
    expect({
      right: app.controller.right.state(),
      closed: app.controller.rightClosed,
      active: app.controller.snapshot().active,
    }).toEqual({
      right: { current: null, stack: [timeline] },
      closed: true,
      active: "main",
    });
    app.close();
  });
  it("復元するバックアップの一覧も画面の記憶に覚えて戻す", () => {
    const backup = { view: "backups", target: "settings" };
    const app = boot("/settings", {
      screens: [["/settings", { right: { current: backup, stack: [] }, active: "right" }]],
    });
    expect({
      right: app.controller.right.state(),
      memory: app.controller.positions.screen("/settings"),
      active: app.controller.snapshot().active,
    }).toEqual({
      right: { current: backup, stack: [] },
      memory: { active: "right" },
      active: "right",
    });
    app.close();
  });
  it.each([
    ["記録の行を指定する URL", "/conversations/c1?seq=2", "/conversations/c1"],
    ["ファイルの URL", "/conversations/c1/file?path=a.ts&line=1", "/conversations/c1/file"],
  ])(
    "%s で会話を開くときは、画面の記憶の操作中のウィンドウより主のウィンドウを操作中にする",
    (_, url, key) => {
      const timeline = { view: "timeline", target: "c1" };
      const app = boot(url, {
        screens: [[key, { right: { current: timeline, stack: [] }, active: "right" }]],
      });
      expect({
        right: app.controller.right.current,
        active: app.controller.snapshot().active,
      }).toEqual({ right: timeline, active: "main" });
      app.close();
    },
  );
  it.each([
    ["会話の範囲の検索の結果", "/conversations/c1/grep?q=x", "/conversations/c1/grep"],
    ["会話の範囲の名前の検索の結果", "/conversations/c1/files?q=x", "/conversations/c1/files"],
    ["会話の範囲の差分の一覧", "/conversations/c1/changes", "/conversations/c1/changes"],
  ])(
    "%s の画面へ移るときは、画面の記憶の操作中のウィンドウより主のウィンドウを操作中にする",
    (_, url, key) => {
      const right = { view: "timeline", target: "c1" };
      const app = boot("/conversations/c1", {
        right: { current: right, stack: [] },
        screens: [[key, { active: "right" }]],
      });
      void app.controller.navigate(url);
      expect({
        right: app.controller.right.current,
        active: app.controller.snapshot().active,
      }).toEqual({ right, active: "main" });
      app.close();
    },
  );
  it("ファイルの画面を再読み込みで開き直すときは、画面の記憶の操作中のウィンドウを戻す", () => {
    const timeline = { view: "timeline", target: "c1" };
    const app = boot(
      "/conversations/c1/file?path=a.ts&line=1",
      {
        screens: [
          ["/conversations/c1/file", { right: { current: timeline, stack: [] }, active: "right" }],
        ],
      },
      { mantraDepth: 1 },
    );
    expect({
      right: app.controller.right.current,
      active: app.controller.snapshot().active,
    }).toEqual({ right: timeline, active: "right" });
    app.close();
  });
  it("?thread= が付いた URL と会話の画面は同じ操作中のウィンドウの記憶を戻し、右のウィンドウは画面を移っても保つ", () => {
    const timeline = { view: "timeline", target: "c1" };
    const app = boot(
      "/conversations/c1?thread=t1",
      {
        screens: [
          ["/conversations/c1", { active: "right" }],
          ["/conversations/c1/file", { active: "main" }],
        ],
      },
      { mantraDepth: 0 },
    );
    app.controller.openRight({ view: "timeline", target: "c1" });
    expect({
      right: app.controller.right.current,
      active: app.controller.snapshot().active,
    }).toEqual({ right: timeline, active: "right" });
    void app.controller.navigate("/conversations/c1/file?path=a.ts&line=1");
    expect({
      right: app.controller.right.current,
      active: app.controller.snapshot().active,
    }).toEqual({ right: timeline, active: "main" });
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      right: app.controller.right.current,
      active: app.controller.snapshot().active,
    }).toEqual({ right: timeline, active: "right" });
    app.close();
  });
  it("左のツリーへフォーカスを移しても画面の記憶の操作中のウィンドウは変わらず、戻ると最後に操作していたウィンドウが操作中になる", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "timeline", target: "c1" });
    const unregister = app.controller.registerWindow(
      "tree",
      fakeWindow("tree", "/conversations/c1"),
    );
    app.controller.focus("tree");
    expect({
      active: app.controller.snapshot().active,
      memory: app.controller.positions.screen("/conversations/c1")?.active,
    }).toEqual({ active: "tree", memory: "right" });
    void app.controller.navigate("/");
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(app.controller.snapshot().active).toBe("right");
    unregister();
    app.close();
  });
  it("切り替えの窓や通知から記憶の無い画面へ移ると、移った先では主のウィンドウが操作中になり、前の画面の記憶の操作中のウィンドウは変わらない", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "timeline", target: "c1" });
    app.controller.update({ active: "main" });
    void app.controller.navigate("/");
    expect({
      previous: app.controller.positions.screen("/conversations/c1")?.active,
      active: app.controller.snapshot().active,
      destination: app.controller.positions.screen("/")?.active,
    }).toEqual({ previous: "right", active: "main", destination: "main" });
    app.close();
  });
  it("画面の記憶の操作中のウィンドウが右のウィンドウでも、Ctrl+o の復元先が主のウィンドウなら主のウィンドウが操作中になる", async () => {
    const thread = { view: "thread", target: "t1", parent: "c1" };
    const app = boot("/", {
      screens: [["/conversations/c1", { right: { current: thread, stack: [] }, active: "right" }]],
    });
    app.controller.jumps.push({ url: "/conversations/c1", window: "main", line: 0 });
    const focus = vi.fn();
    const unregister = app.controller.registerWindow(
      "main",
      fakeWindow("main", "/conversations/c1", focus),
    );
    await app.controller.jumpBack();
    expect({
      active: app.controller.snapshot().active,
      focus: focus.mock.calls.length > 0,
      memory: app.controller.positions.screen("/conversations/c1")?.active,
    }).toEqual({ active: "main", focus: true, memory: "main" });
    unregister();
    app.close();
  });
});

describe("右のウィンドウの表示の切り替え", () => {
  it.each([
    [
      "スレッドの表示",
      { view: "thread", target: "t1", parent: "c1" },
      { view: "stock-thread-list", target: "c2" },
    ],
    [
      "ストックの 1 件の表示",
      { view: "stock-item", target: "i1", parent: "c1" },
      { view: "stock-list", target: "c2" },
    ],
    [
      "サブエージェントの表示",
      { view: "subagent", target: "c1/a", parent: "c1" },
      { view: "subagents", target: "c2", parent: "c2" },
    ],
    [
      "コマンドの表示",
      { view: "command", target: "c1/t", parent: "c1" },
      { view: "commands", target: "c2", parent: "c2" },
    ],
    ["タスクの詳細", { view: "timeline-task", target: "c1" }, { view: "timeline", target: "c2" }],
    ["ストックの一覧", { view: "stock-list", target: "c1" }, { view: "stock-list", target: "c2" }],
    [
      "スレッドの一覧",
      { view: "stock-thread-list", target: "c1" },
      { view: "stock-thread-list", target: "c2" },
    ],
    [
      "サブエージェントの一覧",
      { view: "subagents", target: "c1", parent: "c1" },
      { view: "subagents", target: "c2", parent: "c2" },
    ],
    [
      "コマンドの一覧",
      { view: "commands", target: "c1", parent: "c1" },
      { view: "commands", target: "c2", parent: "c2" },
    ],
    ["タイムライン", { view: "timeline", target: "c1" }, { view: "timeline", target: "c2" }],
    ["ファイルツリー", { view: "file-tree", target: "c1" }, { view: "file-tree", target: "c2" }],
    [
      "プロジェクトのファイルツリー",
      { view: projectFileTreeView, target: "p1" },
      { view: "file-tree", target: "c2" },
    ],
  ])(
    "別の会話へ移ると、右のウィンドウの %s は閉じずに移った先の会話のものに切り替わる",
    (_, before, after) => {
      const app = boot("/conversations/c1");
      app.controller.openRight(before, { focus: false });
      void app.controller.navigate("/conversations/c2");
      expect(app.controller.right.current).toEqual(after);
      app.close();
    },
  );
  it("操作中の会話が変わっても、バックアップとメッセージの一覧の表示を変えない", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "backups", target: "settings" }, { focus: false });
    void app.controller.navigate("/conversations/c2");
    expect(app.controller.right.current).toEqual({ view: "backups", target: "settings" });
    app.controller.openRight({ view: "messages", target: "" }, { focus: false });
    void app.controller.navigate("/conversations/c1");
    expect(app.controller.right.current).toEqual({ view: "messages", target: "" });
    app.close();
  });
  it("別の会話へ移ると積んだ表示の順も切り替え、同じ表示が重なったら現在の表示を優先して 1 つにまとめる", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "stock-list", target: "c1" }, { focus: false });
    app.controller.openRight({ view: "stock-item", target: "i1", parent: "c1" }, { focus: false });
    app.controller.openRight({ view: "timeline", target: "c1" }, { focus: false });
    void app.controller.navigate("/conversations/c2");
    expect(app.controller.right.state()).toEqual({
      current: { view: "timeline", target: "c2" },
      stack: [{ view: "stock-list", target: "c2" }],
    });
    app.close();
  });
  it("会話を開いていない画面へ移っても右のウィンドウを閉じず、戻ると同じ表示に戻る", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "timeline", target: "c1" });
    void app.controller.navigate("/");
    expect({
      right: app.controller.right.current,
      closed: app.controller.rightClosed,
    }).toEqual({ right: { view: "timeline", target: "c1" }, closed: false });
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(app.controller.right.current).toEqual({ view: "timeline", target: "c1" });
    app.close();
  });
  it("ファイルツリーはプロジェクトの画面へ移るとそのプロジェクトのツリーに切り替わり、別のプロジェクトへ移ると切り替わる", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "file-tree", target: "c1" }, { focus: false });
    void app.controller.navigate("/projects/p1");
    expect(app.controller.right.current).toEqual({ view: projectFileTreeView, target: "p1" });
    void app.controller.navigate("/projects/p2");
    expect(app.controller.right.current).toEqual({ view: projectFileTreeView, target: "p2" });
    app.close();
  });
  it("別の画面へ移っても積んだ表示の順は残り、戻ったあと Ctrl+h で 1 つ前の表示に戻れる", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "timeline", target: "c1" });
    app.controller.openRight({ view: "file-tree", target: "c1" });
    void app.controller.navigate("/conversations/c2");
    expect(app.controller.right.state()).toEqual({
      current: { view: "file-tree", target: "c2" },
      stack: [{ view: "timeline", target: "c2" }],
    });
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(app.controller.right.state()).toEqual({
      current: { view: "file-tree", target: "c1" },
      stack: [{ view: "timeline", target: "c1" }],
    });
    app.controller.previousRight();
    expect(app.controller.right.current).toEqual({ view: "timeline", target: "c1" });
    app.close();
  });
  it("再読み込みすると右のウィンドウの表示と積んだ順を戻し、操作中の会話に合わせる", () => {
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/conversations/c1");
    const first = createBrowserController(window, vi.fn());
    first.controller.openRight({ view: "timeline", target: "c1" });
    first.controller.openRight({ view: "file-tree", target: "c1" });
    void first.controller.navigate("/conversations/c2");
    window.dispatchEvent(new Event("pagehide"));
    first.dispose();
    const second = createBrowserController(window, vi.fn());
    expect({
      right: second.controller.right.state(),
      active: second.controller.snapshot().active,
    }).toEqual({
      right: {
        current: { view: "file-tree", target: "c2" },
        stack: [{ view: "timeline", target: "c2" }],
      },
      active: "right",
    });
    second.dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });
  it("履歴の戻る・進むで右のウィンドウを閉じず、操作中の会話に合わせて内容を切り替える", () => {
    const app = boot("/conversations/c1");
    app.controller.openRight({ view: "timeline", target: "c1" });
    void app.controller.navigate("/conversations/c2");
    window.history.replaceState({ mantraDepth: 0 }, "", "/conversations/c1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(app.controller.right.current).toEqual({ view: "timeline", target: "c1" });
    window.history.replaceState({ mantraDepth: 1 }, "", "/conversations/c2");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(app.controller.right.current).toEqual({ view: "timeline", target: "c2" });
    app.close();
  });
});

describe("分割ウィンドウの記憶と履歴", () => {
  it("フォーカスを移すとアドレスバーの URL と履歴の状態を replaceState で替え、履歴を増やさない", async () => {
    const app = boot("/conversations/c1");
    await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    const [first, second] = app.controller.splitWindows.ids();
    const length = window.history.length;
    expect({
      url: window.location.pathname,
      state: window.history.state,
      split: app.controller.snapshot().splitId,
    }).toEqual({
      url: "/conversations/c2",
      state: { mantraDepth: 1, splitId: second },
      split: second,
    });
    app.controller.focusSplit(first);
    expect({
      url: window.location.pathname,
      state: window.history.state,
      split: app.controller.snapshot().splitId,
      length: window.history.length,
    }).toEqual({
      url: "/conversations/c1",
      state: { mantraDepth: 1, splitId: first },
      split: first,
      length,
    });
    app.close();
  });

  it("再読み込みすると分割の構成とフォーカスを戻し、URL の画面の分割ウィンドウを操作中にする", async () => {
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/conversations/c1");
    const app = createBrowserController(window, vi.fn());
    await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    const [first, second] = app.controller.splitWindows.ids();
    app.controller.focusSplit(first);
    window.dispatchEvent(new Event("pagehide"));
    app.dispose();
    const reloaded = createBrowserController(window, vi.fn());
    expect({
      ids: reloaded.controller.splitWindows.ids(),
      focused: reloaded.controller.snapshot().splitId,
      urls: reloaded.controller.splitWindows.splits().map((split) => split.url),
      url: window.location.pathname,
    }).toEqual({
      ids: [first, second],
      focused: first,
      urls: ["/conversations/c1", "/conversations/c2"],
      url: "/conversations/c1",
    });
    reloaded.dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });

  it("再読み込みで URL の画面が保存したどの分割ウィンドウにも無ければ、分割の構成を戻さず 1 つだけで開く", async () => {
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/conversations/c1");
    const app = createBrowserController(window, vi.fn());
    await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    window.dispatchEvent(new Event("pagehide"));
    app.dispose();
    window.history.replaceState(null, "", "/conversations/other");
    const reloaded = createBrowserController(window, vi.fn());
    expect({
      ids: reloaded.controller.splitWindows.ids(),
      urls: reloaded.controller.splitWindows.splits().map((split) => split.url),
    }).toEqual({
      ids: [reloaded.controller.splitWindows.focused],
      urls: ["/conversations/other"],
    });
    reloaded.dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });

  it("戻る・進むでは URL の画面がどの分割ウィンドウかにあるならそこへ移し、無ければ記録した分割ウィンドウの画面を URL に替える", async () => {
    const app = boot("/conversations/c1");
    await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    const [first, second] = app.controller.splitWindows.ids();
    await app.controller.navigate("/conversations/c3");
    window.history.replaceState({ mantraDepth: 0, splitId: second }, "", "/conversations/c1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      focused: app.controller.snapshot().splitId,
      urls: app.controller.splitWindows.splits().map((split) => split.url),
    }).toEqual({
      focused: first,
      urls: ["/conversations/c1", "/conversations/c3"],
    });
    window.history.replaceState({ mantraDepth: 0, splitId: second }, "", "/conversations/new");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      focused: app.controller.snapshot().splitId,
      urls: app.controller.splitWindows.splits().map((split) => split.url),
    }).toEqual({
      focused: second,
      urls: ["/conversations/c1", "/conversations/new"],
    });
    window.history.replaceState({ mantraDepth: 0, splitId: "w-gone" }, "", "/conversations/other");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      focused: app.controller.snapshot().splitId,
      urls: app.controller.splitWindows.splits().map((split) => split.url),
    }).toEqual({
      focused: second,
      urls: ["/conversations/c1", "/conversations/other"],
    });
    app.close();
  });

  it("画面を開こうとしたとき同じ画面が別の分割ウィンドウにあれば、その分割ウィンドウへフォーカスを移し、要求された URL を開く", async () => {
    const app = boot("/conversations/c1");
    await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    const [first, second] = app.controller.splitWindows.ids();
    await app.controller.navigate("/conversations/c1?seq=5");
    expect({
      focused: app.controller.snapshot().splitId,
      urls: app.controller.splitWindows.splits().map((split) => split.url),
      url: window.location.pathname + window.location.search,
      state: window.history.state,
    }).toEqual({
      focused: first,
      urls: ["/conversations/c1?seq=5", "/conversations/c2"],
      url: "/conversations/c1?seq=5",
      state: { mantraDepth: 2, splitId: first },
    });
    expect(second).not.toBe(first);
    app.close();
  });

  it("操作中の分割に同じ URL を開いても、履歴を積まず、画面を作り直さない", async () => {
    const app = boot("/conversations/c1");
    await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");
    const depth = window.history.state.mantraDepth;
    const openings = {
      w1: app.controller.splitOpening("w1"),
      w2: app.controller.splitOpening("w2"),
    };
    await app.controller.navigate("/conversations/c2");
    expect({
      focused: app.controller.snapshot().splitId,
      urls: app.controller.splitWindows.splits().map((split) => split.url),
      url: window.location.pathname,
      state: window.history.state,
      depth: window.history.state.mantraDepth,
      push: push.mock.calls.length,
      replace: replace.mock.calls.length,
      openings: {
        w1: app.controller.splitOpening("w1"),
        w2: app.controller.splitOpening("w2"),
      },
    }).toEqual({
      focused: "w2",
      urls: ["/conversations/c1", "/conversations/c2"],
      url: "/conversations/c2",
      state: { mantraDepth: depth, splitId: "w2" },
      depth,
      push: 0,
      replace: 0,
      openings,
    });
    app.close();
  });

  it("同じ画面が別の分割ウィンドウにあって URL も同じなら、フォーカスだけを移し、履歴を積まず、画面を作り直さない", async () => {
    const app = boot("/conversations/c1");
    await app.controller.openInNewSplit("vertical", "/conversations/c2", "none");
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");
    const depth = window.history.state.mantraDepth;
    const openings = {
      w1: app.controller.splitOpening("w1"),
      w2: app.controller.splitOpening("w2"),
    };
    await app.controller.navigate("/conversations/c1");
    expect({
      focused: app.controller.snapshot().splitId,
      urls: app.controller.splitWindows.splits().map((split) => split.url),
      url: window.location.pathname,
      state: window.history.state,
      push: push.mock.calls.length,
      replace: replace.mock.calls.length,
      openings: {
        w1: app.controller.splitOpening("w1"),
        w2: app.controller.splitOpening("w2"),
      },
    }).toEqual({
      focused: "w1",
      urls: ["/conversations/c1", "/conversations/c2"],
      url: "/conversations/c1",
      state: { mantraDepth: depth, splitId: "w1" },
      push: 0,
      replace: 1,
      openings,
    });
    app.close();
  });
});

describe("ブラウザのタブ", () => {
  it("通知の URL を開き、画面の移動と戻る操作をそのタブの履歴につなぐ", () => {
    window.history.replaceState(null, "", "/conversations/c1?thread=t1");
    const open = vi.fn();
    const { controller, dispose } = createBrowserController(window, open);
    expect(open.mock.calls).toEqual([[{ kind: "conversation", id: "c1", thread: "t1" }]]);
    expect(controller.right.current).toEqual({ view: "thread", target: "t1", parent: "c1" });
    void controller.navigate("/conversations/c1");
    expect(window.location.pathname).toBe("/conversations/c1");
    expect(open.mock.calls.at(-1)).toEqual([{ kind: "conversation", id: "c1" }]);
    dispose();
    window.history.replaceState(null, "", "/");
  });
  it("画面の移動を始めてから、タブの時計で 1 秒たつと、切り替えのあいだに押したキーを溜めない", () => {
    window.history.replaceState(null, "", "/");
    const now = vi.spyOn(window.performance, "now").mockReturnValue(5000);
    const { controller, dispose } = createBrowserController(window, vi.fn());
    void controller.navigate("/conversations/c1");
    const hold = () => controller.holdKey(new KeyboardEvent("keydown", { key: "j" }), true);
    const before = hold();
    now.mockReturnValue(6000);
    expect([before, hold()]).toEqual([true, false]);
    dispose();
    window.history.replaceState(null, "", "/");
  });
  it("pagehide で位置を保存し、同じタブの再読み込みで右の表示と位置を戻す", () => {
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
    const first = createBrowserController(window, vi.fn());
    first.controller.positions.setPosition("/:main:home", { line: 4, column: 2, topLine: 1 });
    first.controller.openRight({ view: "timeline", target: "c1" });
    window.dispatchEvent(new Event("pagehide"));
    first.dispose();
    const second = createBrowserController(window, vi.fn());
    expect(second.controller.positions.position("/:main:home")).toEqual({
      line: 4,
      column: 2,
      topLine: 1,
    });
    expect(second.controller.right.current).toEqual({ view: "timeline", target: "c1" });
    expect(second.controller.snapshot().active).toBe("right");
    second.dispose();
    window.sessionStorage.clear();
  });
  it("再読み込みで、覚えた右の表示のうちアプリに無い表示は戻さず、右のウィンドウを閉じたまま開く", () => {
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
    const timeline = { view: "timeline", target: "c1" };
    const first = createBrowserController(window, vi.fn());
    first.controller.positions.setRight({
      current: { view: "example-gone", target: "c1" },
      stack: [timeline],
    });
    first.controller.positions.setScreen("/", { active: "right" });
    window.dispatchEvent(new Event("pagehide"));
    first.dispose();
    const second = createBrowserController(window, vi.fn());
    expect({
      right: second.controller.right.state(),
      active: second.controller.snapshot().active,
    }).toEqual({ right: { current: null, stack: [timeline] }, active: "main" });
    second.dispose();
    window.sessionStorage.clear();
  });
});

describe("プロジェクトの範囲のファイルの画面", () => {
  it("プロジェクトの画面でファイルツリーを開いてファイルへ移り、- でボードへ戻るとファイルツリーが開いたままになる", () => {
    const app = boot("/projects/p1");
    app.controller.openRight({ view: projectFileTreeView, target: "p1" });
    void app.controller.navigate("/projects/p1/file?path=README.md&line=1");
    expect(app.controller.snapshot().active).toBe("main");
    window.history.replaceState({ mantraDepth: 0 }, "", "/projects/p1");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect({
      right: app.controller.right.current,
      active: app.controller.snapshot().active,
    }).toEqual({ right: { view: projectFileTreeView, target: "p1" }, active: "right" });
    app.close();
  });
  it("ツリーを開いたままファイルの画面や検索の結果の画面へ移ってもツリーを保つ", () => {
    window.history.replaceState(null, "", "/projects/p1");
    window.sessionStorage.clear();
    const { controller, dispose } = createBrowserController(window, vi.fn());
    controller.openRight({ view: projectFileTreeView, target: "p1" });
    void controller.navigate("/projects/p1/file?path=README.md&line=1");
    const kept = controller.right.current;
    void controller.navigate("/projects/p1/grep?q=a");
    expect({ kept, searched: controller.right.current }).toEqual({
      kept: { view: projectFileTreeView, target: "p1" },
      searched: { view: projectFileTreeView, target: "p1" },
    });
    dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });
});

describe("プロジェクトのツリーの再読み込み", () => {
  it("プロジェクトの画面で開いたツリーは、同じタブの再読み込みで右に戻る", () => {
    window.history.replaceState(null, "", "/projects/p1");
    window.sessionStorage.clear();
    const first = createBrowserController(window, vi.fn());
    first.controller.openRight({ view: projectFileTreeView, target: "p1" });
    window.dispatchEvent(new Event("pagehide"));
    first.dispose();
    const second = createBrowserController(window, vi.fn());
    expect(second.controller.right.current).toEqual({ view: projectFileTreeView, target: "p1" });
    second.dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });
});

it("表示先の違う履歴を戻しても対象を開かず、ツリーの開閉だけ引き継ぎ右とコマンドを分ける", async () => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  const open = vi.fn();
  const guard = {
    navigate: async (
      url: string,
      show: (url: string) => void,
      history?: { workspaceId?: string },
    ) => show(!history || history.workspaceId === "a" ? url : "/"),
  };
  const first = createBrowserController(window, open, { ...guard, id: "a", reset: true });
  first.controller.toggleTree();
  first.controller.positions.addCommand("project work");
  first.controller.openRight({ view: "timeline", target: "a-chat" });
  await first.controller.navigate("/search?q=work");
  expect(window.history.state.workspaceId).toBe("a");
  first.dispose();
  window.history.replaceState(null, "", "/");
  const other = createBrowserController(window, open, { ...guard, id: "b", reset: true });
  expect([
    other.controller.positions.commands(),
    other.controller.right.current,
    other.controller.snapshot().treeOpen,
  ]).toEqual([[], null, false]);
  window.history.replaceState({ workspaceId: "b", mantraDepth: 1 }, "", "/search?q=other");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect([open.mock.calls.at(-1), window.location.href.endsWith("/")]).toEqual([
    [{ kind: "home" }],
    true,
  ]);
  other.dispose();
  window.sessionStorage.clear();
});

it.each([
  ["通知", { notification: { id: "n", opened: true } }],
  ["切り替えの窓", { switcher: { opened: true } }],
])(
  "%sから切り替えて開いた画面は切り替え先の一覧の上に積み、戻る操作で表示先を変えずに一覧を開く",
  async (_origin, from) => {
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    const open = vi.fn();
    const navigate = vi.fn(
      async (url: string, show: (url: string) => void, _history?: { workspaceId?: string }) =>
        show(url),
    );
    const current = createBrowserController(window, open, {
      navigate,
      id: "b",
      reset: true,
      initial: { url: "/conversations/c", ...from },
    });
    const opened = [window.location.pathname, window.history.state];
    const popped = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    const back = current.controller.options.back?.();
    await popped;
    expect([opened, back, navigate.mock.calls.at(-1)?.slice(0, 1), open.mock.calls.at(-1)]).toEqual(
      [
        ["/conversations/c", { mantraDepth: 1, workspaceId: "b", splitId: "w1" }],
        true,
        ["/"],
        [{ kind: "home" }],
      ],
    );
    expect(navigate.mock.calls.at(-1)?.[2]).toEqual({
      mantraDepth: 0,
      workspaceId: "b",
      splitId: "w1",
    });
    current.dispose();
    window.history.replaceState(null, "", "/");
  },
);

it("所属からプロジェクトが外れると検索・ジャンプ履歴を消し、通常の再読み込みでは残す", () => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  const guard = { id: "a", reset: false, navigate: async () => {} };
  const first = createBrowserController(window, vi.fn(), guard);
  first.controller.positions.addCommand("find secret");
  first.controller.positions.setJumps([{ url: "/search?q=secret", window: "main", line: 2 }]);
  first.controller.toggleTree();
  first.dispose();
  const same = createBrowserController(window, vi.fn(), guard);
  expect(same.controller.positions.commands()).toEqual(["find secret"]);
  same.dispose();
  const changed = createBrowserController(window, vi.fn(), { ...guard, revision: 1, reset: true });
  expect([
    changed.controller.positions.commands(),
    changed.controller.positions.jumps(),
    changed.controller.snapshot().treeOpen,
  ]).toEqual([[], [], false]);
  changed.dispose();
  window.sessionStorage.clear();
});

it("初回の確認中に別の所属の履歴に戻ったら、最新の URL を確かめて一覧に戻す", async () => {
  window.sessionStorage.clear();
  window.history.replaceState({ workspaceId: "A", mantraDepth: 1 }, "", "/");
  const spaces = [
    { id: "A", name: "仕事", projectIds: [] },
    { id: "B", name: "個人", projectIds: [] },
  ];
  let release!: (rows: typeof spaces) => void;
  const pending = new Promise<typeof spaces>((resolve) => {
    release = resolve;
  });
  const list = vi.fn(async () => spaces).mockReturnValueOnce(pending);
  const display = vi.fn();
  window.sessionStorage.setItem("mantra:workspace", "A");
  const workspace = createWorkspaceStore({
    storage: window.sessionStorage,
    display,
    api: {
      list,
      contains: async () => false,
      homeTerminal: async () => false,
      create: async () => spaces[0]!,
    },
  });
  const history = watchWorkspaceHistory(window, workspace, () => true);
  try {
    const first = history.open();
    window.history.replaceState({ workspaceId: "B", mantraDepth: 0 }, "", "/search?q=secret");
    window.dispatchEvent(new PopStateEvent("popstate"));
    release(spaces);
    await first;
    expect(display.mock.calls).toEqual([[{ space: spaces[0], url: "/", reset: true }]]);
  } finally {
    history.stop();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  }
});

async function workspaceTab(
  contains: (id: string, kind: string, target: string) => Promise<boolean>,
) {
  window.sessionStorage.clear();
  window.sessionStorage.setItem("mantra:workspace", "A");
  window.history.replaceState(null, "", "/");
  let space = { id: "A", name: "仕事", projectIds: ["p", "q"] };
  let current: ReturnType<typeof createBrowserController> | undefined;
  const open = vi.fn();
  const store = createWorkspaceStore({
    storage: window.sessionStorage,
    api: {
      list: async () => [space],
      contains,
      create: async () => space,
      homeTerminal: async () => false,
    },
    display(next) {
      current?.dispose();
      current = undefined;
      if (!next) return;
      current = createBrowserController(window, open, {
        id: next.space.id,
        initial: next,
        reset: next.reset,
        revision: next.revision,
        navigate: store.navigate,
        rememberView: store.rememberView,
        replaceView: store.replaceView,
      });
    },
  });
  await store.open("/");
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  return {
    store,
    back,
    open,
    controller: () => current!.controller,
    remove() {
      space = { ...space, projectIds: ["p"] };
    },
    close() {
      store.close();
      window.sessionStorage.clear();
      window.history.replaceState(null, "", "/");
    },
  };
}

async function duringNavigation(included = true) {
  let release!: (value: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const checking = new Promise<void>((resolve) => {
    started = resolve;
  });
  const contains = vi
    .fn(async () => included)
    .mockImplementationOnce(() => {
      started();
      return pending;
    });
  const tab = await workspaceTab(contains);
  await tab.controller().navigate("/help");
  const push = vi.spyOn(window.history, "pushState");
  return { ...tab, push, checking, release };
}

it("移動中に別の所属変更で確認をやり直しても、許可された移動を履歴に一度だけ追加して戻れる", async () => {
  const tab = await duringNavigation();
  try {
    const url = "/conversations/i";
    const moving = tab.controller().navigate(url, "f2");
    await tab.checking;
    tab.remove();
    await tab.store.receive({
      topic: "inbox",
      type: "changed",
      seq: 1,
      payload: { project_ids: ["q"] },
    });
    tab.release(true);
    await moving;
    const state = {
      workspaceId: "A",
      revision: 1,
      mantraDepth: 2,
      mantraEntry: "f2",
      splitId: "w1",
    };
    expect([
      tab.push.mock.calls,
      window.location.pathname,
      window.history.state,
      tab.controller().options.back?.(),
      tab.back.mock.calls,
    ]).toEqual([[[state, "", url]], url, state, true, [[]]]);
  } finally {
    tab.close();
  }
});

it("置き換え中の再接続では履歴を追加せず、深さと移動先の項目を保つ", async () => {
  const tab = await duringNavigation();
  try {
    const moving = tab.controller().replace("/conversations/i", "f2");
    await tab.checking;
    await tab.store.reconnect();
    tab.release(false);
    await moving;
    expect([tab.push.mock.calls, window.location.pathname, window.history.state]).toEqual([
      [],
      "/conversations/i",
      { workspaceId: "A", mantraDepth: 1, mantraEntry: "f2", splitId: "w1" },
    ]);
  } finally {
    tab.close();
  }
});

it("移動中の再確認で所属外と分かった対象は、古い許可が届いても履歴に加えない", async () => {
  const tab = await duringNavigation(false);
  try {
    const moving = tab.controller().navigate("/conversations/i", "f2");
    await tab.checking;
    await tab.store.refresh();
    tab.release(true);
    await moving;
    expect([tab.push.mock.calls, window.location.pathname, window.history.state]).toEqual([
      [],
      "/",
      { workspaceId: "A", mantraDepth: 0, splitId: "w1" },
    ]);
  } finally {
    tab.close();
  }
});

it("分割ウィンドウへフォーカスを移す・分割を閉じるとき、表示先の URL とアドレスバーと開く画面を移った先の分割に合わせる", async () => {
  const tab = await workspaceTab(async () => true);
  try {
    await tab.controller().navigate("/conversations/c1");
    await tab.controller().openInNewSplit("horizontal", "/conversations/c2", "none");
    const [left, right] = tab.controller().splitWindows.ids();
    const before = {
      path: window.location.pathname,
      state: window.history.state,
      open: tab.open.mock.calls.at(-1),
    };
    tab.open.mockClear();
    tab.controller().focusSplit(right);
    const focused = {
      path: window.location.pathname,
      state: window.history.state,
      open: tab.open.mock.calls.at(-1),
    };
    tab.controller().focusSplit(left);
    tab.controller().closeSplitWindow();
    const closed = {
      path: window.location.pathname,
      state: window.history.state,
      open: tab.open.mock.calls.at(-1),
    };
    expect({ before, focused, closed }).toEqual({
      before: {
        path: "/conversations/c2",
        state: { workspaceId: "A", mantraDepth: 2, splitId: left },
        open: [{ kind: "conversation", id: "c2" }],
      },
      focused: {
        path: "/conversations/c1",
        state: { workspaceId: "A", mantraDepth: 2, splitId: right },
        open: [{ kind: "conversation", id: "c1" }],
      },
      closed: {
        path: "/conversations/c1",
        state: { workspaceId: "A", mantraDepth: 2, splitId: right },
        open: [{ kind: "conversation", id: "c1" }],
      },
    });
  } finally {
    tab.close();
  }
});

it("確認待ちの分割ウィンドウを閉じたときは、後から届いた確認の結果で画面も URL も変わらない", async () => {
  let release!: (value: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  const contains = vi.fn(async (_id: string, _kind: string, target: string) =>
    target === "c2" ? pending : true,
  );
  const tab = await workspaceTab(contains);
  try {
    await tab.controller().navigate("/conversations/c1");
    const original = tab.controller().snapshot().splitId;
    const before = { path: window.location.pathname, state: window.history.state };
    const opening = tab.controller().openExistingInNewSplit("horizontal", "/conversations/c2");
    const [opened] = tab.controller().splitWindows.ids();
    expect({
      pending: tab
        .controller()
        .splitShell()
        .splits.map((split) => split.pending === true),
      focused: tab.controller().snapshot().splitId,
      path: window.location.pathname,
    }).toEqual({ pending: [true, false], focused: opened, path: "/conversations/c1" });
    tab.controller().closeSplitWindow();
    release(true);
    await opening;
    expect({
      ids: tab.controller().splitWindows.ids(),
      focused: tab.controller().snapshot().splitId,
      path: window.location.pathname,
      state: window.history.state,
    }).toEqual({ ids: [original], focused: original, path: before.path, state: before.state });
  } finally {
    tab.close();
  }
});

it("確認待ちのあいだに別の画面の移動が始まったときは、確認待ちの分割ウィンドウを閉じ、後から届いた確認の結果で画面も URL も変わらない", async () => {
  let release!: (value: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  const contains = vi.fn(async (_id: string, _kind: string, target: string) =>
    target === "c2" ? pending : true,
  );
  const tab = await workspaceTab(contains);
  try {
    await tab.controller().navigate("/conversations/c1");
    const original = tab.controller().snapshot().splitId;
    const opening = tab.controller().openExistingInNewSplit("horizontal", "/conversations/c2");
    tab.controller().focusSplit(original);
    await tab.controller().navigate("/help");
    const moved = {
      ids: tab.controller().splitWindows.ids(),
      path: window.location.pathname,
      state: window.history.state,
      pending: tab
        .controller()
        .splitShell()
        .splits.some((split) => split.pending === true),
    };
    release(true);
    await opening;
    expect({
      moved,
      after: {
        ids: tab.controller().splitWindows.ids(),
        path: window.location.pathname,
        state: window.history.state,
      },
    }).toEqual({
      moved: {
        ids: [original],
        path: "/help",
        state: { workspaceId: "A", mantraDepth: 2, splitId: original },
        pending: false,
      },
      after: {
        ids: [original],
        path: "/help",
        state: { workspaceId: "A", mantraDepth: 2, splitId: original },
      },
    });
  } finally {
    tab.close();
  }
});

it("確認待ちのあいだにフォーカスを別の分割ウィンドウへ移しても確認待ちは続き、確認が済んでもフォーカスは移らない", async () => {
  let release!: (value: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  const contains = vi.fn(async (_id: string, _kind: string, target: string) =>
    target === "c2" ? pending : true,
  );
  const tab = await workspaceTab(contains);
  try {
    await tab.controller().navigate("/conversations/c1");
    const original = tab.controller().snapshot().splitId;
    const opening = tab.controller().openExistingInNewSplit("horizontal", "/conversations/c2");
    tab.controller().focusSplit(original);
    const focusedPending = {
      focused: tab.controller().snapshot().splitId,
      pending: tab
        .controller()
        .splitShell()
        .splits.map((split) => split.pending === true),
      path: window.location.pathname,
    };
    release(true);
    await opening;
    expect({
      focusedPending,
      focused: tab.controller().snapshot().splitId,
      path: window.location.pathname,
      urls: tab
        .controller()
        .splitWindows.splits()
        .map((split) => split.url),
      pending: tab
        .controller()
        .splitShell()
        .splits.map((split) => split.pending === true),
    }).toEqual({
      focusedPending: { focused: original, pending: [true, false], path: "/conversations/c1" },
      focused: original,
      path: "/conversations/c1",
      urls: ["/conversations/c2", "/conversations/c1"],
      pending: [false, false],
    });
  } finally {
    tab.close();
  }
});

it("確認待ちの分割ウィンドウの対象が表示先に入らないときは、その分割ウィンドウに一覧を出す", async () => {
  const contains = vi.fn(async (_id: string, _kind: string, target: string) => target !== "c2");
  const tab = await workspaceTab(contains);
  try {
    await tab.controller().navigate("/conversations/c1");
    await tab.controller().openExistingInNewSplit("horizontal", "/conversations/c2");
    const [opened] = tab.controller().splitWindows.ids();
    expect({
      focused: tab.controller().snapshot().splitId,
      urls: tab
        .controller()
        .splitWindows.splits()
        .map((split) => split.url),
      path: window.location.pathname,
      state: window.history.state,
      pending: tab
        .controller()
        .splitShell()
        .splits.some((split) => split.pending === true),
    }).toEqual({
      focused: opened,
      urls: ["/", "/conversations/c1"],
      path: "/",
      state: { workspaceId: "A", mantraDepth: 1, splitId: opened },
      pending: false,
    });
  } finally {
    tab.close();
  }
});

it("ページ内部の URL の置き換えは、操作中の分割の id を履歴に記録し、画面を開き直さない", () => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/conversations/c1");
  const open = vi.fn();
  const current = createBrowserController(window, open, {
    id: "a",
    reset: true,
    navigate: async () => {},
  });
  try {
    open.mockClear();
    current.controller.replaceViewUrl("/conversations/c1?tab=2");
    expect({
      path: window.location.pathname + window.location.search,
      state: window.history.state,
      open: open.mock.calls,
    }).toEqual({
      path: "/conversations/c1?tab=2",
      state: { workspaceId: "a", mantraDepth: 0, splitId: "w1" },
      open: [],
    });
  } finally {
    current.dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  }
});

it("ページ内部の URL の置き換えで表示先が替わらないときは、履歴と URL を変えない", () => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/conversations/c1");
  const open = vi.fn();
  const replaceView = vi.fn(() => false);
  const current = createBrowserController(window, open, {
    id: "a",
    reset: true,
    navigate: async () => {},
    replaceView,
  });
  try {
    const before = {
      path: window.location.pathname + window.location.search,
      state: window.history.state,
    };
    open.mockClear();
    current.controller.replaceViewUrl("/conversations/c1?tab=2");
    expect({
      replaceView: replaceView.mock.calls,
      after: {
        path: window.location.pathname + window.location.search,
        state: window.history.state,
      },
      open: open.mock.calls,
    }).toEqual({
      replaceView: [
        ["/conversations/c1?tab=2", { workspaceId: "a", mantraDepth: 0, splitId: "w1" }],
      ],
      after: before,
      open: [],
    });
  } finally {
    current.dispose();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  }
});

it("破棄したあとのページ内部の URL の置き換えは履歴を変えない", () => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/conversations/c1");
  const open = vi.fn();
  const current = createBrowserController(window, open, {
    id: "a",
    reset: true,
    navigate: async () => {},
  });
  const before = {
    path: window.location.pathname + window.location.search,
    state: window.history.state,
  };
  current.dispose();
  open.mockClear();
  current.controller.replaceViewUrl("/conversations/c1?tab=2");
  expect({
    path: window.location.pathname + window.location.search,
    state: window.history.state,
    open: open.mock.calls,
  }).toEqual({ ...before, open: [] });
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
});

it("所属外の画面へ移ろうとして一覧に置き換えられても、履歴の深さを増やさず戻る操作をしない", async () => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  const open = vi.fn();
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  const current = createBrowserController(window, open, {
    id: "a",
    reset: true,
    navigate: async (_url, show) => show("/"),
  });
  try {
    const length = window.history.length;
    await current.controller.navigate("/conversations/forbidden");
    expect({
      url: window.location.pathname,
      state: window.history.state,
      back: current.controller.options.back?.(),
      backCalls: back.mock.calls.length,
      length: window.history.length,
    }).toEqual({
      url: "/",
      state: { mantraDepth: 0, workspaceId: "a", splitId: "w1" },
      back: false,
      backCalls: 0,
      length,
    });
  } finally {
    current.dispose();
    back.mockRestore();
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  }
});

it("Ctrl+o で別の分割ウィンドウに同じ URL の画面が開いていれば、フォーカスを移して行を戻し、画面を替えず履歴も積まない", async () => {
  const place = vi.fn();
  const focus = vi.fn();
  const handle = { ...fakeWindow("main", "/conversations/c1", focus), place };
  const app = boot("/conversations/c1", {
    window: {
      layout: {
        kind: "split",
        direction: "horizontal",
        children: [
          { kind: "leaf", id: "w1" },
          { kind: "leaf", id: "w2" },
        ],
      },
      focused: "w2",
      splits: [
        { id: "w1", url: "/", active: "main" },
        { id: "w2", url: "/conversations/c1", active: "main" },
      ],
    },
  });
  const unregister = app.controller.registerWindow("main", handle, undefined, "w1");
  app.controller.jumps.push({
    url: "/conversations/c1",
    window: "main",
    line: 2,
    splitId: "w2",
  });
  await app.controller.navigate("/conversations/c2");
  app.controller.focusSplit("w1");
  await app.controller.navigate("/conversations/c1");
  app.controller.focusSplit("w2");
  const push = vi.spyOn(window.history, "pushState");
  const before = {
    path: window.location.pathname,
    depth: window.history.state?.mantraDepth,
    length: window.history.length,
  };
  await app.controller.jumpBack();
  expect({
    before,
    after: {
      path: window.location.pathname,
      depth: window.history.state?.mantraDepth,
      length: window.history.length,
      state: window.history.state,
    },
    push: push.mock.calls.length,
    focused: app.controller.snapshot().splitId,
    active: app.controller.snapshot().active,
    urls: app.controller.splitWindows.splits().map((split) => split.url),
    place: place.mock.calls,
    focusedHandle: focus.mock.calls.length > 0,
  }).toEqual({
    before: { path: "/conversations/c2", depth: 2, length: window.history.length },
    after: {
      path: "/conversations/c1",
      depth: 2,
      length: window.history.length,
      state: { mantraDepth: 2, splitId: "w1" },
    },
    push: 0,
    focused: "w1",
    active: "main",
    urls: ["/conversations/c1", "/conversations/c2"],
    place: [[{ line: 2, column: 0, topLine: 2 }, { preserveFocus: false }]],
    focusedHandle: true,
  });
  unregister();
  app.close();
});
