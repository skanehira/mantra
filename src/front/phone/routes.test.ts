import { expect, it } from "vite-plus/test";
import { createMemoryNavigation, memoryWindow } from "./phone.test-support";
import { createHistoryNavigation, phoneScreen, tabUrls } from "./routes";

it.each([
  { url: "/", screen: { kind: "inbox" } },
  { url: "/?tab=projects", screen: { kind: "projects" } },
  { url: "/search?q=%E5%9C%A8%E5%BA%AB", screen: { kind: "search", query: "在庫" } },
  { url: "/projects/p1", screen: { kind: "project", id: "p1" } },
  {
    url: "/conversations/c1?tail=1&seq=4",
    screen: {
      kind: "conversation",
      id: "c1",
      thread: null,
      tail: true,
      seq: 4,
      scheduleNew: false,
    },
  },
  {
    url: "/conversations/c1?thread=t1",
    screen: {
      kind: "conversation",
      id: "c1",
      thread: "t1",
      tail: false,
      seq: null,
      scheduleNew: false,
    },
  },
  { url: "/improvements", screen: { kind: "improvements" } },
  { url: "/improvements/i1", screen: { kind: "improvement", id: "i1" } },
  { url: "/improvements/progress", screen: { kind: "improvements-progress" } },
  { url: "/schedule", screen: { kind: "schedule" } },
  { url: "/schedule/new", screen: { kind: "schedule-new" } },
  { url: "/schedule/t1", screen: { kind: "schedule-task", id: "t1", tab: "rules" } },
  {
    url: "/schedule/t1?tab=records",
    screen: { kind: "schedule-task", id: "t1", tab: "records" },
  },
  { url: "/projects/p1/import", screen: { kind: "unavailable" } },
])("URL $url をスマホの画面に振り分ける", ({ url, screen }) => {
  expect(phoneScreen(url)).toEqual(screen);
});

function historyWindow(url: string) {
  const entries: { url: string; state: unknown }[] = [{ url, state: null }];
  let index = 0;
  const backs: string[] = [];
  const location = () => new URL(entries[index].url, "http://localhost");
  return {
    backs,
    browser: {
      location: {
        get pathname() {
          return location().pathname;
        },
        get search() {
          return location().search;
        },
      },
      history: {
        get state() {
          return entries[index].state;
        },
        pushState(next: unknown, _title: string, to: string) {
          entries.splice(index + 1);
          entries.push({ url: to, state: next });
          index++;
        },
        replaceState(next: unknown, _title: string, to: string) {
          entries[index] = { url: to, state: next };
        },
        back() {
          backs.push(entries[index].url);
        },
      },
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Parameters<typeof createHistoryNavigation>[0],
  };
}

it.each([
  {
    label: "直接開いたスレッドの会話では、元の会話に置き換える",
    start: "/conversations/c1?thread=t1",
    steps: [],
    expected: { url: "/conversations/c1", backs: [] },
  },
  {
    label: "直接開いた会話では、一覧に置き換える",
    start: "/conversations/c1",
    steps: [],
    expected: { url: "/", backs: [] },
  },
  {
    label: "直接開いた改善案の進捗の画面では、改善案の画面に置き換える",
    start: "/improvements/progress",
    steps: [],
    expected: { url: "/improvements", backs: [] },
  },
  {
    label: "開いた後に URL を置き換えた画面では、ブラウザの履歴を 1 つ戻る",
    start: "/",
    steps: [{ open: "/projects/p1" }, { replace: "/search?q=a" }],
    expected: { url: "/search?q=a", backs: ["/search?q=a"] },
  },
])("画面の上の「戻る」: $label", ({ start, steps, expected }) => {
  const { browser, backs } = historyWindow(start);
  const navigation = createHistoryNavigation(browser);
  for (const step of steps as ({ open: string } | { replace: string })[])
    if ("open" in step) navigation.open(step.open);
    else navigation.replace(step.replace);

  navigation.back();

  expect({ url: navigation.current(), backs }).toEqual(expected);
});

it("下のタブの URL は 5 つのタブの画面を指す", () => {
  expect(tabUrls).toEqual({
    inbox: "/",
    projects: "/?tab=projects",
    search: "/search",
    improvements: "/improvements",
    schedule: "/schedule",
  });
});

it("積んだ画面を戻って改善案の画面に着き、ブラウザの戻るで進捗の画面に戻らない", () => {
  const navigation = createMemoryNavigation("/improvements");
  const stop = navigation.subscribe(() => {});
  navigation.open("/improvements/progress");

  navigation.returnToTab("improvements");
  const arrived = navigation.current();
  navigation.browserBack();

  stop();
  expect({ arrived, afterBack: navigation.current() }).toEqual({
    arrived: "/improvements",
    afterBack: "/improvements",
  });
});

it("直接開いた進捗の画面で改善案のタブの画面へ戻ると、改善案の画面に置き換える", () => {
  const navigation = createMemoryNavigation("/improvements/progress");

  navigation.returnToTab("improvements");

  expect(navigation.current()).toBe("/improvements");
});

it("積んだ画面の一番下が改善案のタブの画面でなければ、改善案の画面に置き換える", () => {
  const navigation = createMemoryNavigation("/");
  const stop = navigation.subscribe(() => {});
  navigation.open("/improvements/progress");

  navigation.returnToTab("improvements");

  stop();
  expect(navigation.current()).toBe("/improvements");
});

it("積んだ画面の一番下が改善案の詳細なら、改善案のタブの画面のまま留まる", () => {
  const navigation = createMemoryNavigation("/improvements/i1");
  const stop = navigation.subscribe(() => {});
  navigation.open("/improvements/progress");

  navigation.returnToTab("improvements");

  stop();
  expect(navigation.current()).toBe("/improvements/i1");
});

it("積んだ画面を戻って定期タスクの一覧に着き、ブラウザの戻るで詳細に戻らない", () => {
  const navigation = createMemoryNavigation("/schedule");
  const stop = navigation.subscribe(() => {});
  navigation.open("/schedule/t1");

  navigation.returnToTab("schedule");
  const arrived = { url: navigation.current(), depth: navigation.depth() };
  navigation.browserBack();

  stop();
  expect({ arrived, afterBack: navigation.current() }).toEqual({
    arrived: { url: "/schedule", depth: 0 },
    afterBack: "/schedule",
  });
});

it.each([
  { tab: "inbox", arrived: "/", target: "/", other: "/projects/p1" },
  { tab: "projects", arrived: "/?tab=projects", target: "/?tab=projects", other: "/" },
  { tab: "search", arrived: "/search?q=a", target: "/search", other: "/" },
  { tab: "schedule", arrived: "/schedule", target: "/schedule", other: "/schedule/t1" },
] as const)(
  "積んだ画面を戻って $tab のタブの画面に着き、着いた画面が違えば $tab の画面に置き換える",
  ({ tab, arrived, target, other }) => {
    const stay = createMemoryNavigation(arrived);
    const stopStay = stay.subscribe(() => {});
    stay.open("/improvements/progress");
    stay.returnToTab(tab);
    stopStay();
    const replaced = createMemoryNavigation(other);
    const stopReplaced = replaced.subscribe(() => {});
    replaced.open("/improvements/progress");
    replaced.returnToTab(tab);
    stopReplaced();

    expect({ stay: stay.current(), replaced: replaced.current() }).toEqual({
      stay: arrived,
      replaced: target,
    });
  },
);

it.each([
  {
    url: "/conversations/c1/files?q=stock",
    screen: { kind: "files", scope: { collection: "conversations", id: "c1" }, query: "stock" },
  },
  {
    url: "/projects/p1/files",
    screen: { kind: "files", scope: { collection: "projects", id: "p1" }, query: "" },
  },
  {
    url: "/conversations/c1/file?path=src%2Fa.ts&line=12",
    screen: {
      kind: "file",
      scope: { collection: "conversations", id: "c1" },
      path: "src/a.ts",
      line: 12,
    },
  },
  {
    url: "/projects/p1/file?path=README.md",
    screen: {
      kind: "file",
      scope: { collection: "projects", id: "p1" },
      path: "README.md",
      line: null,
    },
  },
])("作る画面と読む画面の URL $url をスマホの画面に振り分ける", ({ url, screen }) => {
  expect(phoneScreen(url)).toEqual(screen);
});

it("URL を持たない画面を開いた後に読み込み直すと、その画面を出さずに下の画面に戻る", () => {
  const { browser } = historyWindow("/conversations/c1");
  const overlay = { kind: "timeline", target: { kind: "conversation", id: "c1" } } as const;
  const opened = createHistoryNavigation(browser, "first-load");
  opened.openOverlay(overlay);

  const reloaded = createHistoryNavigation(browser, "second-load");

  expect({ opened: opened.overlay(), reloaded: reloaded.overlay() }).toEqual({
    opened: overlay,
    reloaded: null,
  });
});

it("URL を持たない画面を開いたまま読み込み直してから「戻る」を押すと、下の画面の 1 つ前の画面へ戻る", () => {
  const browser = memoryWindow("/");
  const opened = createHistoryNavigation(browser, "first-load");
  opened.open("/projects/p1");
  opened.openOverlay({ kind: "start", project: "p1" });
  const reloaded = createHistoryNavigation(browser, "second-load");
  const stop = reloaded.subscribe(() => {});

  reloaded.back();

  stop();
  expect(reloaded.current()).toBe("/");
});

it("入力欄にフォーカスを置く印を付けて画面を置き換えると、印は 1 度だけ受け取れる", () => {
  const navigation = createHistoryNavigation(memoryWindow("/"), "load");
  navigation.openOverlay({ kind: "start", project: null });

  navigation.replace("/conversations/c1", { focusInput: true });

  expect([navigation.takeInputFocus(), navigation.takeInputFocus()]).toEqual([true, false]);
});

it("入力欄にフォーカスを置く印を受け取る前に履歴で移ると、印は受け取れない", () => {
  const navigation = createHistoryNavigation(memoryWindow("/"), "load");
  const stop = navigation.subscribe(() => {});
  navigation.openOverlay({ kind: "start", project: null });
  navigation.replace("/conversations/c1", { focusInput: true });
  navigation.open("/projects/p1");

  navigation.back();

  stop();
  expect({ url: navigation.current(), focus: navigation.takeInputFocus() }).toEqual({
    url: "/conversations/c1",
    focus: false,
  });
});

const shots = [
  { url: "/api/conversations/c1/images/a", alt: "画像 1 / 2" },
  { url: "/api/conversations/c1/images/b", alt: "画像 2 / 2" },
];

it("画像のビューアを URL を変えずに開き、ブラウザの戻るで閉じると、下の画面の URL のまま留まる", () => {
  const browser = memoryWindow("/conversations/c1");
  const navigation = createHistoryNavigation(browser, "load");
  const stop = navigation.subscribe(() => {});

  navigation.openViewer(shots, 1);
  const opened = { url: navigation.current(), viewer: navigation.viewer() };
  browser.history.back();

  stop();
  expect({ opened, closed: { url: navigation.current(), viewer: navigation.viewer() } }).toEqual({
    opened: { url: "/conversations/c1", viewer: { images: shots, index: 1 } },
    closed: { url: "/conversations/c1", viewer: null },
  });
});

it("閉じた画像のビューアの項目にブラウザの進むで着いても、ビューアを開かずに下の画面を出し、「戻る」はその項目を飛ばす", () => {
  const browser = memoryWindow("/");
  const navigation = createHistoryNavigation(browser, "load");
  const stop = navigation.subscribe(() => {});
  navigation.open("/conversations/c1");
  navigation.openViewer(shots, 0);
  browser.history.back();

  browser.history.go(1);
  const forward = navigation.viewer();
  navigation.back();

  stop();
  expect({ forward, url: navigation.current() }).toEqual({ forward: null, url: "/" });
});

it("画像のビューアの「閉じる」を押すと、戻り終える前にビューアを閉じ、もう一度押しても 1 回だけ戻る", () => {
  const { browser, backs } = historyWindow("/conversations/c1");
  const navigation = createHistoryNavigation(browser, "load");
  navigation.openViewer(shots, 0);

  navigation.closeViewer();
  const closing = navigation.viewer();
  navigation.closeViewer();

  expect({ closing, backs }).toEqual({ closing: null, backs: ["/conversations/c1"] });
});

it("ストックの「直す」からブラウザで戻って進んでも入力欄は開かず、「戻る」で会話の前へ移る", () => {
  const browser = memoryWindow("/");
  const navigation = createHistoryNavigation(browser);
  const stop = navigation.subscribe(() => {});
  navigation.open("/conversations/c1");
  navigation.openSheet("stock");
  navigation.openSheet("prompt");
  expect(navigation.sheet()).toBe("prompt");

  browser.history.back();
  expect(navigation.sheet()).toBeNull();
  browser.history.go(1);
  expect(navigation.sheet()).toBeNull();
  navigation.back();

  stop();
  expect(navigation.current()).toBe("/");
});

function delayedHistoryWindow(initial: string) {
  const entries: { url: string; state: unknown }[] = [{ url: initial, state: null }];
  let index = 0;
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  let pending: (() => void) | null = null;
  const location = () => new URL(entries[index]!.url, "http://localhost");
  const browser = {
    location: {
      get pathname() {
        return location().pathname;
      },
      get search() {
        return location().search;
      },
    },
    history: {
      get state() {
        return entries[index]!.state;
      },
      pushState(next: unknown, _title: string, to: string) {
        entries.splice(index + 1);
        entries.push({ url: to, state: structuredClone(next) });
        index++;
      },
      replaceState(next: unknown, _title: string, to: string) {
        entries[index] = { url: to, state: structuredClone(next) };
      },
      back() {
        calls.push("back");
        pending = () => {
          index = Math.max(0, index - 1);
          listeners.forEach((listener) => listener());
        };
      },
      go(delta: number) {
        calls.push(`go:${delta}`);
        pending = () => {
          index = Math.min(entries.length - 1, Math.max(0, index + delta));
          listeners.forEach((listener) => listener());
        };
      },
    },
    addEventListener(_type: string, listener: () => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: string, listener: () => void) {
      listeners.delete(listener);
    },
  } as unknown as Parameters<typeof createHistoryNavigation>[0];
  return {
    browser,
    calls,
    completeBack() {
      const run = pending;
      pending = null;
      run?.();
    },
  };
}

it("シートを閉じる待ちの間に open すると、待ちの完了後に会話を開く", () => {
  const fake = delayedHistoryWindow("/search?q=old");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=new");
  navigation.open("/conversations/c1");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/conversations/c1", sheet: null, calls: ["go:-1"] });
  stop();
});

it("シートを閉じる待ちの間に replace すると、待ちの完了後に URL を置き換える", () => {
  const fake = delayedHistoryWindow("/search?q=old");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=new");
  navigation.replace("/");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/", sheet: null, calls: ["go:-1"] });
  stop();
});

it("シートを閉じる待ちの間に back すると、待ちの完了後に前の画面へ戻り、待ちが残らない", () => {
  const fake = delayedHistoryWindow("/projects/p1");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.open("/search?q=old");
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=new");
  navigation.back();
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/search?q=new", sheet: null, calls: ["go:-1", "back"] });
  fake.completeBack();
  expect({ url: navigation.current(), calls: fake.calls }).toEqual({
    url: "/projects/p1",
    calls: ["go:-1", "back"],
  });
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=later");
  expect(fake.calls).toEqual(["go:-1", "back", "go:-1"]);
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({
    url: "/search?q=later",
    sheet: null,
    calls: ["go:-1", "back", "go:-1"],
  });
  stop();
});

it("シートを閉じる待ちの間に home すると、待ちの完了後に一覧へ移る", () => {
  const fake = delayedHistoryWindow("/search?q=old");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=new");
  navigation.home();
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/", sheet: null, calls: ["go:-1"] });
  stop();
});

it("シートを閉じる待ちの間に returnToTab すると、待ちの完了後に改善案の画面へ移る", () => {
  const fake = delayedHistoryWindow("/search?q=old");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=new");
  navigation.returnToTab("improvements");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/improvements", sheet: null, calls: ["go:-1"] });
  stop();
});

it("シートを閉じる待ちの間に openSheet すると、待ちの完了後にそのシートを開く", () => {
  const fake = delayedHistoryWindow("/search?q=old");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=new");
  navigation.openSheet("status");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/search?q=new", sheet: "status", calls: ["go:-1"] });
  stop();
});

it("シートを閉じる待ちの間に closeSheet しても、待ちの完了後はシートが無いので何もしない", () => {
  const fake = delayedHistoryWindow("/search?q=old");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=new");
  navigation.closeSheet();
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/search?q=new", sheet: null, calls: ["go:-1"] });
  stop();
});

function assertPendingCleared(
  navigation: ReturnType<typeof createHistoryNavigation>,
  fake: ReturnType<typeof delayedHistoryWindow>,
) {
  const before = fake.calls.length;
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=after");
  expect(fake.calls.slice(before)).toEqual(["go:-1"]);
  fake.completeBack();
  expect({ url: navigation.current(), sheet: navigation.sheet() }).toEqual({
    url: "/search?q=after",
    sheet: null,
  });
}

it("シートを閉じる待ちの間に open すると、待ちの完了後に会話を開き、待ちが残らない", () => {
  const fake = delayedHistoryWindow("/search?q=old");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.openSheet("search-preview");
  navigation.closeSheet();
  navigation.open("/conversations/c1");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/conversations/c1", sheet: null, calls: ["back"] });
  assertPendingCleared(navigation, fake);
  stop();
});

it("ビューアを閉じる待ちの間に open すると、待ちの完了後に会話を開き、待ちが残らない", () => {
  const fake = delayedHistoryWindow("/conversations/c1");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.openViewer(shots, 0);
  navigation.closeViewer();
  navigation.open("/conversations/c2");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    viewer: navigation.viewer(),
    calls: fake.calls,
  }).toEqual({
    url: "/conversations/c2",
    sheet: null,
    viewer: null,
    calls: ["back"],
  });
  assertPendingCleared(navigation, fake);
  stop();
});

it("back の待ちの間に open すると、待ちの完了後に会話を開き、待ちが残らない", () => {
  const fake = delayedHistoryWindow("/projects/p1");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.open("/search?q=old");
  navigation.back();
  navigation.open("/conversations/c1");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/conversations/c1", sheet: null, calls: ["back"] });
  assertPendingCleared(navigation, fake);
  stop();
});

it("home の待ちの間に open すると、待ちの完了後に会話を開き、待ちが残らない", () => {
  const fake = delayedHistoryWindow("/projects/p1");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.open("/search?q=old");
  navigation.home();
  navigation.open("/conversations/c1");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/conversations/c1", sheet: null, calls: ["go:-1"] });
  assertPendingCleared(navigation, fake);
  stop();
});

it("シートを閉じる待ちの間に back と open を順に呼ぶと、back の完了後に open が実行される", () => {
  const fake = delayedHistoryWindow("/projects/p1");
  const navigation = createHistoryNavigation(fake.browser, "test");
  const stop = navigation.subscribe(() => {});
  navigation.open("/search?q=old");
  navigation.openSheet("search-preview");
  navigation.replaceClosingSheet("/search?q=new");
  navigation.back();
  navigation.open("/conversations/c1");
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/search?q=new", sheet: null, calls: ["go:-1", "back"] });
  fake.completeBack();
  expect({
    url: navigation.current(),
    sheet: navigation.sheet(),
    calls: fake.calls,
  }).toEqual({ url: "/conversations/c1", sheet: null, calls: ["go:-1", "back"] });
  assertPendingCleared(navigation, fake);
  stop();
});

it("会話の URL に schedule_new=1 が付いていると scheduleNew を真にする", () => {
  expect(phoneScreen("/conversations/c1?schedule_new=1")).toEqual({
    kind: "conversation",
    id: "c1",
    thread: null,
    tail: false,
    seq: null,
    scheduleNew: true,
  });
});
