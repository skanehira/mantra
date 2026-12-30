import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { board, card, inboxFixture } from "../lib/inbox.test-support";
import { diagramImageUrl } from "../lib/files/markdown-mermaid";
import { appServices, openPhone } from "./app.test-support";
import type { PhoneServices } from "./PhoneApp";
import { createStatusLineSource } from "../lib/status-line/use-status-line";
import {
  assistantText,
  conversationFixture,
  createMemoryNavigation,
  scheduler,
  snapshot,
  userMessage,
} from "./phone.test-support";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

async function openApp(url: string) {
  const fixture = conversationFixture(snapshot({ lastSeq: 1 }), [userMessage(1, "始めて")]);
  const { services } = appServices(url, { inbox: inboxFixture().store }, fixture);
  await openPhone(services);
  return fixture;
}

it("キーボードで画面が狭くなると高さを合わせ、拡大中のスクロールでは返事欄を動かさない", async () => {
  const viewport = Object.assign(new EventTarget(), { scale: 1, height: 800, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  try {
    await openApp("/conversations/c1");
    const reply = screen.getByRole("textbox", { name: "返事" });
    const { style } = reply.closest<HTMLElement>(".phone-viewport")!;
    const area = () => ({
      height: style.getPropertyValue("--phone-height"),
      top: style.getPropertyValue("--phone-top"),
    });

    viewport.height = 420;
    viewport.dispatchEvent(new Event("resize"));
    expect(area()).toEqual({ height: "420px", top: "0px" });

    Object.assign(viewport, { scale: 2, height: 210 });
    viewport.dispatchEvent(new Event("resize"));
    viewport.offsetTop = 100;
    viewport.dispatchEvent(new Event("scroll"));
    expect(area()).toEqual({ height: "420px", top: "0px" });

    viewport.height = 400;
    viewport.dispatchEvent(new Event("resize"));
    expect(area()).toEqual({ height: "800px", top: "0px" });

    Object.assign(viewport, { scale: 1, height: 420 });
    viewport.dispatchEvent(new Event("resize"));
    viewport.offsetTop = 15;
    viewport.dispatchEvent(new Event("scroll"));
    expect(area()).toEqual({ height: "420px", top: "15px" });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("スレッドの URL を開くと、スレッドの会話を読み込み、見出しのために元の会話の題名を読む", async () => {
  const fixture = await openApp("/conversations/c1?thread=t1");

  await waitFor(() => expect(fixture.api.get.mock.calls).toEqual([["t1"], ["c1"]]));
  expect(fixture.api.events.mock.calls.map(([id]) => id)).toEqual(["t1"]);
});

it("会話のシートを開いてブラウザの戻るを押すと、シートだけが閉じ、会話の画面と URL は残る", async () => {
  const navigation = createMemoryNavigation("/");
  const { services } = appServices("/", { navigation });
  await openPhone(services);
  await act(async () => navigation.open("/conversations/c1"));
  fireEvent.click(await screen.findByRole("button", { name: "この会話" }));
  expect(screen.getByRole("dialog", { name: "この会話" })).toBeTruthy();

  await act(async () => navigation.browserBack());

  expect({
    url: navigation.current(),
    sheets: screen.queryAllByRole("dialog").length,
    composer: screen.getByRole("textbox", { name: "返事" }).tagName,
  }).toEqual({ url: "/conversations/c1", sheets: 0, composer: "TEXTAREA" });
});

it("一覧の行からスレッドのシートを開いた状態で開いた会話で、シートの「閉じる」を押すと、シートだけを閉じて会話に留まる", async () => {
  const navigation = createMemoryNavigation("/");
  const { services } = appServices("/", { navigation });
  await openPhone(services);
  await act(async () => navigation.open("/conversations/c1", "threads"));

  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "スレッド" })).getByRole("button", {
      name: "閉じる",
    }),
  );

  expect({
    url: navigation.current(),
    sheets: screen.queryAllByRole("dialog").length,
    composer: screen.getByRole("textbox", { name: "返事" }).tagName,
  }).toEqual({ url: "/conversations/c1", sheets: 0, composer: "TEXTAREA" });
});

it("会話のシートから「ファイル」を開いてブラウザの戻るで会話に戻り、上の「戻る」を押すと、会話を開く前の画面に戻る", async () => {
  const navigation = createMemoryNavigation("/");
  const { services } = appServices("/", { navigation });
  await openPhone(services);
  await act(async () => navigation.open("/conversations/c1"));
  fireEvent.click(await screen.findByRole("button", { name: "この会話" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ファイル" }));
  });
  await act(async () => navigation.browserBack());
  const returned = { url: navigation.current(), sheets: screen.queryAllByRole("dialog").length };

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "戻る" }));
  });

  expect({ returned, url: navigation.current() }).toEqual({
    returned: { url: "/conversations/c1", sheets: 0 },
    url: "/",
  });
});

it("質問のシートをブラウザの戻るで閉じると、シートを閉じて会話に留まり、もう一度選んだ範囲から書き始められる", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "期限を決めて"),
    assistantText(2, "期限は **30 分** です"),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1");
  const { services } = appServices("/conversations/c1", { navigation }, fixture);
  await openPhone(services);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && node.textContent !== "30 分") node = walker.nextNode();
  const range = document.createRange();
  range.setStart(node!, 0);
  range.setEnd(node!, 4);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  fireEvent.click(await screen.findByRole("button", { name: "質問" }));
  expect(screen.getByRole("dialog", { name: "質問" })).toBeTruthy();

  await act(async () => navigation.browserBack());

  expect({
    url: navigation.current(),
    sheets: screen.queryAllByRole("dialog").length,
    band: screen.getByText(/^選んだ範囲/).textContent,
  }).toEqual({ url: "/conversations/c1", sheets: 0, band: "選んだ範囲: 30 分" });
});

function toolImageEvents(ids: string[]) {
  return [
    {
      type: "tool_use",
      payload: {
        tool_use_id: "t1",
        name: "Bash",
        input: { command: "shot" },
        parent_tool_use_id: null,
      },
      seq: 1,
      createdAt: 1000,
    },
    {
      type: "tool_result",
      payload: {
        tool_use_id: "t1",
        content: "",
        is_error: false,
        parent_tool_use_id: null,
        images: ids.map((id) => ({ id, media_type: "image/png" })),
      },
      seq: 2,
      createdAt: 2000,
    },
  ] as never[];
}

async function openViewerApp(ids: string[], orientation?: PhoneServices["orientation"]) {
  const fixture = conversationFixture(snapshot(), toolImageEvents(ids));
  const navigation = createMemoryNavigation("/conversations/c1");
  const { services } = appServices(
    "/conversations/c1",
    { navigation, ...(orientation ? { orientation } : {}) },
    fixture,
  );
  await openPhone(services);
  fireEvent.click(await screen.findByRole("button", { name: /^● Bash\(shot\)/ }));
  return navigation;
}

const viewerState = () => {
  const viewer = screen.queryByRole("dialog", { name: "画像のビューア" });
  return viewer
    ? {
        title: within(viewer).getByRole("heading").textContent,
        src: viewer.querySelector("img")?.getAttribute("src") ?? null,
      }
    : null;
};

const touch = (x: number, y = 100) => ({ clientX: x, clientY: y });

it("（US-081）会話の画像を押すと画像のビューアを画面いっぱいに開いて押した画像を出し、左に払うと同じ並びの次の画像に替わり、「閉じる」で会話に戻る", async () => {
  const navigation = await openViewerApp(["a", "b", "c"]);

  fireEvent.click(await screen.findByRole("button", { name: "画像 2 / 3" }));
  const opened = viewerState();
  const area = screen
    .getByRole("dialog", { name: "画像のビューア" })
    .querySelector("[data-viewer-area]")!;
  fireEvent.touchStart(area, { touches: [touch(300)], changedTouches: [touch(300)] });
  fireEvent.touchMove(area, { touches: [touch(200)], changedTouches: [touch(200)] });
  fireEvent.touchEnd(area, { touches: [], changedTouches: [touch(200)] });
  const swiped = viewerState();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  });

  expect({
    opened,
    swiped,
    closed: viewerState(),
    url: navigation.current(),
    composer: screen.getByRole("textbox", { name: "返事" }).tagName,
  }).toEqual({
    opened: { title: "画像 2 / 3", src: "/api/conversations/c1/images/b" },
    swiped: { title: "画像 3 / 3", src: "/api/conversations/c1/images/c" },
    closed: null,
    url: "/conversations/c1",
    composer: "TEXTAREA",
  });
});

it("画像のビューアの「前の画像」「次の画像」で画像を替え、端の画像ではその向きのボタンを押せない", async () => {
  await openViewerApp(["a", "b"]);
  fireEvent.click(await screen.findByRole("button", { name: "画像 1 / 2" }));
  const buttons = () => ({
    title: viewerState()?.title,
    previous: (screen.getByRole("button", { name: "前の画像" }) as HTMLButtonElement).disabled,
    next: (screen.getByRole("button", { name: "次の画像" }) as HTMLButtonElement).disabled,
  });
  const first = buttons();

  fireEvent.click(screen.getByRole("button", { name: "次の画像" }));

  expect({ first, last: buttons() }).toEqual({
    first: { title: "画像 1 / 2", previous: true, next: false },
    last: { title: "画像 2 / 2", previous: false, next: true },
  });
});

it("画像のビューアで読み込めない画像は、画像の代わりに「画像が見つかりません」を出す", async () => {
  await openViewerApp(["gone"]);
  fireEvent.click(await screen.findByRole("button", { name: "画像 1 / 1" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });

  fireEvent.error(viewer.querySelector("img")!);

  expect(within(viewer).getByText("画像が見つかりません").textContent).toBe("画像が見つかりません");
});

it("（US-081）Markdown の画像をビューアに出すと、画像の下に説明文を出し、次の画像に替えると説明文も替わり、説明文の無い画像では出さず、スクロールの位置を先頭に戻す", async () => {
  const fixture = conversationFixture(snapshot(), [
    assistantText(
      1,
      "![最初の画面](https://a.test/1.png)\n![次の画面](https://a.test/2.png)\n![](https://a.test/3.png)",
    ),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1");
  const { services } = appServices("/conversations/c1", { navigation }, fixture);
  await openPhone(services);

  fireEvent.click(await screen.findByRole("button", { name: "最初の画面" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  const area = viewer.querySelector("[data-viewer-area]")!;
  const nextButton = within(viewer).getByRole("button", { name: "次の画像" });
  const first = within(viewer).getByText("最初の画面", { exact: true });
  const opened = {
    imgAlt: within(viewer).getByRole("img", { name: "画像 1 / 3" }).getAttribute("alt"),
    description: first.textContent,
    below: (area.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    beforeButtons:
      (first.compareDocumentPosition(nextButton) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  };
  first.scrollTop = 40;
  fireEvent.click(nextButton);
  const second = within(viewer).getByText("次の画面", { exact: true });
  const switched = {
    imgAlt: within(viewer).getByRole("img", { name: "画像 2 / 3" }).getAttribute("alt"),
    description: second.textContent,
    scrollTop: second.scrollTop,
  };
  fireEvent.click(within(viewer).getByRole("button", { name: "次の画像" }));
  const third = {
    imgAlt: within(viewer).getByRole("img", { name: "画像 3 / 3" }).getAttribute("alt"),
    text: viewer.textContent,
  };

  expect({ opened, switched, third }).toEqual({
    opened: {
      imgAlt: "画像 1 / 3",
      description: "最初の画面",
      below: true,
      beforeButtons: true,
    },
    switched: { imgAlt: "画像 2 / 3", description: "次の画面", scrollTop: 0 },
    third: { imgAlt: "画像 3 / 3", text: "画像 3 / 3閉じる" },
  });
});

it("（US-081）Markdown の画像をビューアで読み込めないときも説明文を出す", async () => {
  const fixture = conversationFixture(snapshot(), [
    assistantText(1, "![壊れた画面](https://a.test/gone.png)"),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1");
  const { services } = appServices("/conversations/c1", { navigation }, fixture);
  await openPhone(services);

  fireEvent.click(await screen.findByRole("button", { name: "壊れた画面" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  fireEvent.error(viewer.querySelector("img")!);

  expect({
    missing: within(viewer).getByText("画像が見つかりません").textContent,
    description: within(viewer).getByText("壊れた画面", { exact: true }).textContent,
  }).toEqual({ missing: "画像が見つかりません", description: "壊れた画面" });
});

it("（US-081）Markdown の動画の画像をビューアに出すと操作付きの video を自動で繰り返し再生し、次の画像は img で出し、読み込めないときも説明文を出す", async () => {
  const videoUrl = `/api/conversations/c1/files/image?path=${encodeURIComponent("docs/spin.webm")}`;
  const fixture = conversationFixture(snapshot(), [
    assistantText(
      1,
      "動画です\n![回る印](docs/spin.webm)\n![外の動画](https://a.test/outside.webm)\n![次の画面](https://a.test/2.png)",
    ),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1");
  const { services } = appServices("/conversations/c1", { navigation }, fixture);
  await openPhone(services);
  expect(screen.getByRole("button", { name: "外の動画" }).textContent).toBe(
    "外部の動画は再生できません",
  );

  fireEvent.click(await screen.findByRole("button", { name: "回る印" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  const openedVideo = () => {
    const video = viewer.querySelector("video");
    return video
      ? {
          src: video.getAttribute("src"),
          controls: video.controls,
          autoplay: video.autoplay,
          loop: video.loop,
          muted: video.muted,
          playsInline: video.playsInline,
          preload: video.getAttribute("preload"),
        }
      : null;
  };
  const opened = {
    title: within(viewer).getByRole("heading").textContent,
    video: openedVideo(),
    img: viewer.querySelector("img"),
  };
  fireEvent.click(within(viewer).getByRole("button", { name: "次の画像" }));
  const next = {
    title: within(viewer).getByRole("heading").textContent,
    video: openedVideo(),
    img: viewer.querySelector("img")?.getAttribute("src"),
    description: within(viewer).getByText("次の画面", { exact: true }).textContent,
  };
  fireEvent.click(within(viewer).getByRole("button", { name: "前の画像" }));
  const video = viewer.querySelector("video")!;
  fireEvent.error(video);

  expect({
    opened,
    next,
    missing: {
      text: within(viewer).getByText("画像が見つかりません").textContent,
      description: within(viewer).getByText("回る印", { exact: true }).textContent,
    },
  }).toEqual({
    opened: {
      title: "画像 1 / 2",
      video: {
        src: videoUrl,
        controls: true,
        autoplay: true,
        loop: true,
        muted: true,
        playsInline: true,
        preload: "metadata",
      },
      img: null,
    },
    next: {
      title: "画像 2 / 2",
      video: null,
      img: "https://a.test/2.png",
      description: "次の画面",
    },
    missing: { text: "画像が見つかりません", description: "回る印" },
  });
});

it("画像のビューアで 2 本の指で広げてから画面の向きを変えると、拡大を 1 倍に戻す", async () => {
  let current = "portrait";
  const listeners = new Set<() => void>();
  await openViewerApp(["a"], {
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "画像 1 / 1" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  const area = viewer.querySelector("[data-viewer-area]")!;
  const scale = () => (viewer.querySelector("img") as HTMLImageElement).style.transform;
  fireEvent.touchStart(area, { touches: [touch(100), touch(200)] });
  fireEvent.touchMove(area, { touches: [touch(50), touch(250)] });
  const zoomed = scale();

  await act(async () => {
    current = "landscape";
    listeners.forEach((listener) => listener());
  });

  expect({ zoomed, rotated: scale() }).toEqual({
    zoomed: "translate(0px, 0px) scale(2)",
    rotated: "translate(0px, 0px) scale(1)",
  });
});

it("画像のビューアで画像を 2 回続けて押すと 2 倍に拡大し、もう一度 2 回続けて押すと 1 倍に戻す", async () => {
  await openViewerApp(["a"]);
  fireEvent.click(await screen.findByRole("button", { name: "画像 1 / 1" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  const area = viewer.querySelector("[data-viewer-area]")!;
  const scale = () => (viewer.querySelector("img") as HTMLImageElement).style.transform;
  const tap = () => {
    fireEvent.touchStart(area, { touches: [touch(100)], changedTouches: [touch(100)] });
    fireEvent.touchEnd(area, { touches: [], changedTouches: [touch(100)] });
  };

  tap();
  tap();
  const zoomed = scale();
  tap();
  tap();

  expect({ zoomed, reset: scale() }).toEqual({
    zoomed: "translate(0px, 0px) scale(2)",
    reset: "translate(0px, 0px) scale(1)",
  });
});

it("画像のビューアで 2 本の指で広げてから指を離すと、拡大したまま同じ画像を出す", async () => {
  await openViewerApp(["a", "b"]);
  fireEvent.click(await screen.findByRole("button", { name: "画像 1 / 2" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  const area = viewer.querySelector("[data-viewer-area]")!;

  fireEvent.touchStart(area, { touches: [touch(100), touch(200)] });
  fireEvent.touchMove(area, { touches: [touch(50), touch(250)] });
  fireEvent.touchEnd(area, { touches: [touch(250)], changedTouches: [touch(50)] });
  fireEvent.touchEnd(area, { touches: [], changedTouches: [touch(250)] });

  expect({
    title: viewerState()?.title,
    transform: (viewer.querySelector("img") as HTMLImageElement).style.transform,
  }).toEqual({ title: "画像 1 / 2", transform: "translate(0px, 0px) scale(2)" });
});

async function openDiagramApp() {
  const svgs: Record<string, string> = {
    "graph TD": '<svg viewBox="0 0 200 100"><text>TD</text></svg>',
    "graph LR": '<svg viewBox="0 0 300 100"><text>LR</text></svg>',
  };
  const fixture = conversationFixture(snapshot(), [
    assistantText(1, "流れです\n```mermaid\ngraph TD\n```\n```mermaid\ngraph LR\n```"),
  ]);
  const { services } = appServices("/conversations/c1", {}, fixture);
  await openPhone(services, async (code) => svgs[code]);
  return { urls: [diagramImageUrl(svgs["graph TD"]), diagramImageUrl(svgs["graph LR"])] };
}

it("（US-081）AI の発言の Mermaid の図を押すと、図のビューアを開いて押した図を出し、左に払うと同じ発言の次の図に、「前の図」で前の図に替わる", async () => {
  const { urls } = await openDiagramApp();

  fireEvent.click(await screen.findByRole("button", { name: "図 1 / 2" }));
  const opened = viewerState();
  const area = screen
    .getByRole("dialog", { name: "画像のビューア" })
    .querySelector("[data-viewer-area]")!;
  fireEvent.touchStart(area, { touches: [touch(300)], changedTouches: [touch(300)] });
  fireEvent.touchMove(area, { touches: [touch(200)], changedTouches: [touch(200)] });
  fireEvent.touchEnd(area, { touches: [], changedTouches: [touch(200)] });
  const swiped = viewerState();
  fireEvent.click(screen.getByRole("button", { name: "前の図" }));

  expect({ opened, swiped, back: viewerState() }).toEqual({
    opened: { title: "図 1 / 2", src: urls[0] },
    swiped: { title: "図 2 / 2", src: urls[1] },
    back: { title: "図 1 / 2", src: urls[0] },
  });
});

it("図のビューアで図を画像として読み込めなければ、図の代わりに「図を出せませんでした」を出す", async () => {
  await openDiagramApp();
  fireEvent.click(await screen.findByRole("button", { name: "図 1 / 2" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });

  fireEvent.error(viewer.querySelector("img")!);

  expect(within(viewer).getByText("図を出せませんでした").textContent).toBe("図を出せませんでした");
});

it("図のビューアでは、2 本の指で、図を元の大きさの 2 倍で出す拡大率まで広げられる", async () => {
  await openDiagramApp();
  fireEvent.click(await screen.findByRole("button", { name: "図 1 / 2" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  const area = viewer.querySelector("[data-viewer-area]")!;
  const picture = viewer.querySelector("img")!;
  Object.defineProperty(picture, "naturalWidth", { value: 1000 });
  Object.defineProperty(picture, "offsetWidth", { value: 200 });

  fireEvent.touchStart(area, { touches: [touch(100), touch(200)] });
  fireEvent.touchMove(area, { touches: [touch(0), touch(2000)] });

  expect(picture.style.transform).toBe("translate(0px, 0px) scale(10)");
});

it("画像のビューアで 2 本の指を動かすとブラウザのページ拡大を止め、1 本の指のときは止めない", async () => {
  await openViewerApp(["a"]);
  fireEvent.click(await screen.findByRole("button", { name: "画像 1 / 1" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  const area = viewer.querySelector("[data-viewer-area]")!;
  const move = (points: ReturnType<typeof touch>[]) => {
    const event = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "touches", { value: points });
    area.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect({
    one: move([touch(100)]),
    two: move([touch(100), touch(200)]),
  }).toEqual({ one: false, two: true });
});

it.each(["gesturestart", "gesturechange"])(
  "画像のビューアで iOS Safari の %s が起きるとブラウザのページ拡大を止める",
  async (name) => {
    await openViewerApp(["a"]);
    fireEvent.click(await screen.findByRole("button", { name: "画像 1 / 1" }));
    const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
    const area = viewer.querySelector("[data-viewer-area]")!;
    const event = new Event(name, { bubbles: true, cancelable: true });

    area.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  },
);

it("スマホでは利用枠の戻る時刻が過ぎると、一覧と会話の状況の行やシートで時刻だけが消える", async () => {
  const clock = scheduler();
  const time = clock.now();
  const navigation = createMemoryNavigation("/");
  const { services } = appServices("/", { navigation });
  const source = createStatusLineSource({
    conversation: { subscribe: () => () => {}, snapshot: () => null },
    subscribeApp: () => () => {},
    fetchWindows: async () => ({
      agents: ["claude"],
      windows: {
        claude: {
          fiveHour: { percent: 25, resetsAt: time + 1_000 },
          sevenDay: { percent: 30, resetsAt: time + 2_000 },
          observedAt: time,
        },
        codex: null,
      },
    }),
    now: clock.now,
    schedule: clock.schedule,
  });
  services.conversations.windows = source;
  const stop = source.start();
  try {
    await openPhone(services);
    const status = () => screen.getByRole("status", { name: "状況の行" });
    expect(status()).toHaveTextContent(/5h:25% →.+, 7d:30% →/);
    act(() => clock.advance(1_000));
    expect(status()).toHaveTextContent(/5h:25%, 7d:30% →/);

    await act(async () => {
      navigation.open("/conversations/c1");
    });
    await screen.findByRole("textbox", { name: "返事" });
    act(() => navigation.openSheet("status"));
    const sheet = () => screen.getByRole("dialog", { name: "状況" });
    expect(sheet()).toHaveTextContent(/5h:25%, 7d:30% →/);

    act(() => clock.advance(1_000));

    expect(status().textContent).toBe("5h:25%, 7d:30%");
    expect(within(sheet()).getByText("5h:25%, 7d:30%")).toBeVisible();
  } finally {
    stop();
  }
});

it("（US-028）スマホの一覧のタブの赤い丸に、要対応の行の数 (判断待ちと指示待ちの合計) を出す", async () => {
  const fixture = inboxFixture(
    board({
      urgent: [
        card({ id: "d", key: "conversation:d", title: "判断の行" }),
        card({
          id: "i",
          key: "conversation:i",
          title: "指示の行",
          sign: "instruction",
          section: "instruction",
          reason: "turn_ended",
          status: "終わりました",
          unread: false,
        }),
      ],
    }),
  );
  const { services } = appServices("/", { inbox: fixture.store });
  await openPhone(services);
  const badge = within(screen.getByRole("navigation", { name: "タブ" })).getByLabelText(
    "要対応 2 件",
  );
  expect({
    text: badge.textContent,
    red: badge.className.includes("bg-wait"),
    tab: screen.getByRole("button", { name: /一覧/ }).textContent,
  }).toEqual({ text: "2", red: true, tab: "一覧2" });
});

it("（US-028）スマホの改善案の画面は下のタブと状況の行を出し、改善案のタブが現在のページとして選ばれ、上の帯に戻るが出ない", async () => {
  const fixture = conversationFixture(snapshot(), []);
  fixture.setConnected(false);
  const { services } = appServices("/improvements", {}, fixture);
  await openPhone(services);
  await screen.findByText("反映していない改善案はありません");
  const nav = screen.getByRole("navigation", { name: "タブ" });
  const buttons = within(nav).getAllByRole("button");
  expect(buttons).toHaveLength(5);
  expect(buttons[0]!.textContent?.startsWith("一覧")).toBe(true);
  expect(buttons.slice(1).map((button) => button.textContent)).toEqual([
    "プロジェクト",
    "検索",
    "改善案",
    "定期タスク",
  ]);
  expect(
    ["プロジェクト", "検索", "改善案", "定期タスク"].map((name) =>
      within(nav).getByRole("button", { name }).className.includes("h-12"),
    ),
  ).toEqual([true, true, true, true]);
  expect(
    buttons.map((button) => ({
      current: button.getAttribute("aria-current"),
      bold: button.className.includes("font-bold"),
      accent: button.className.includes("text-accent"),
    })),
  ).toEqual([
    { current: null, bold: false, accent: false },
    { current: null, bold: false, accent: false },
    { current: null, bold: false, accent: false },
    { current: "page", bold: true, accent: true },
    { current: null, bold: false, accent: false },
  ]);
  expect(screen.getByRole("status", { name: "状況の行" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: /^改善案/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "戻る" })).toBeNull();
});

it("（US-028）スマホの改善案の詳細の画面も、下のタブと状況の行を出し、改善案のタブが現在のページとして選ばれ、上の帯に戻るが出ない", async () => {
  const fixture = conversationFixture(snapshot(), []);
  fixture.setConnected(false);
  const { services } = appServices("/improvements/i1", {}, fixture);
  await openPhone(services);
  await screen.findByText("反映していない改善案はありません");
  const nav = screen.getByRole("navigation", { name: "タブ" });
  const active = within(nav).getByRole("button", { name: "改善案" });
  expect({
    tabs: within(nav).getAllByRole("button").length,
    current: active.getAttribute("aria-current"),
    bold: active.className.includes("font-bold"),
    accent: active.className.includes("text-accent"),
    status: screen.getByRole("status", { name: "状況の行" }) !== null,
    heading: screen.getByRole("heading", { name: /^改善案/ }) !== null,
    back: screen.queryByRole("button", { name: "戻る" }),
  }).toEqual({
    tabs: 5,
    current: "page",
    bold: true,
    accent: true,
    status: true,
    heading: true,
    back: null,
  });
});

it("（US-103）スマホの定期タスクの一覧は下のタブと状況の行を出し、定期タスクのタブが現在のページとして選ばれ、上の帯に戻るが出ない", async () => {
  const fixture = conversationFixture(snapshot(), []);
  fixture.setConnected(false);
  const { services } = appServices("/schedule", {}, fixture);
  await openPhone(services);
  await screen.findByText("定期タスクはありません");
  const nav = screen.getByRole("navigation", { name: "タブ" });
  const buttons = within(nav).getAllByRole("button");
  const active = within(nav).getByRole("button", { name: "定期タスク" });
  expect({
    tabs: [
      buttons[0]!.textContent?.startsWith("一覧"),
      ...buttons.slice(1).map((b) => b.textContent),
    ],
    current: active.getAttribute("aria-current"),
    bold: active.className.includes("font-bold"),
    accent: active.className.includes("text-accent"),
    status: screen.getByRole("status", { name: "状況の行" }) !== null,
    heading: screen.getByRole("heading", { name: "定期タスク" }) !== null,
    back: screen.queryByRole("button", { name: "戻る" }),
  }).toEqual({
    tabs: [true, "プロジェクト", "検索", "改善案", "定期タスク"],
    current: "page",
    bold: true,
    accent: true,
    status: true,
    heading: true,
    back: null,
  });
});

it.each(["/", "/?tab=projects", "/search", "/improvements"])(
  "（US-103）$url のタブの画面から定期タスクのタブを押すと /schedule の一覧が開く",
  async (url) => {
    const fixture = conversationFixture(snapshot(), []);
    const navigation = createMemoryNavigation(url);
    const { services } = appServices(url, { navigation }, fixture);
    await openPhone(services);
    const nav = screen.getByRole("navigation", { name: "タブ" });
    fireEvent.click(within(nav).getByRole("button", { name: "定期タスク" }));
    await waitFor(() => expect(navigation.current()).toBe("/schedule"));
    expect(await screen.findByText("定期タスクはありません")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "定期タスク" })).toBeInTheDocument();
  },
);

it("スマホでスレッドを開くと月枠を読み直し、状況の行とシートにスレッドの値を出し、更新日時で月枠を消す", async () => {
  const data = snapshot({
    kind: "thread",
    id: "t1",
    parentConversationId: "c1",
    apiProvider: "ollama-cloud",
  });
  data.statusLine = {
    model: "deepseek-v4.1-flash:1214",
    contextPercent: 93.9176,
    apiDurationMs: null,
    sessionId: null,
    effort: null,
    thinking: false,
    fast: false,
  };
  const fixture = conversationFixture(data);
  fixture.api.get.mockImplementation(async (id) => (id === "t1" ? data : snapshot()));
  const { services } = appServices("/conversations/c1?thread=t1", {}, fixture);
  const time = fixture.clock.now();
  const reset = new Date(2026, 11, 15, 18, 30).getTime();
  let percent = 12;
  const source = createStatusLineSource({
    conversation: { subscribe: () => () => {}, snapshot: () => null },
    subscribeApp: () => () => {},
    fetchWindows: async () => ({
      agents: ["claude"],
      providers: ["claude", "ollama-cloud"],
      windows: {
        claude: { fiveHour: null, sevenDay: { percent: 78, resetsAt: null }, observedAt: time },
        codex: null,
        "ollama-cloud": {
          fiveHour: null,
          sevenDay: null,
          monthly: { percent, resetsAt: reset },
          observedAt: time,
        },
      },
    }),
    now: () => reset - 1000 + fixture.clock.now() - time,
    schedule: fixture.clock.schedule,
  });
  services.conversations.windows = source;
  const stop = source.start();
  try {
    percent = 27.5;
    await openPhone(services);
    act(() => services.navigation.openSheet("status"));
    const line = () => screen.getByRole("status", { name: "状況の行" }).textContent;
    const sheet = () => screen.getByRole("dialog", { name: "状況" }).textContent;
    const before = { line: line(), sheet: sheet() };
    act(() => fixture.clock.advance(1000));
    expect({ before, line: line(), sheet: sheet() }).toEqual({
      before: {
        line: "ctx:93% | ollama m:27% →12/15 18:30 | Ollama Cloud / deepseek-v4.1-flash:1214",
        sheet:
          "状況閉じるコンテキストctx:93%利用枠ollama m:27% →12/15 18:30モデルOllama Cloud / deepseek-v4.1-flash:1214会話の設定",
      },
      line: "ctx:93% | Ollama Cloud / deepseek-v4.1-flash:1214",
      sheet: "状況閉じるコンテキストctx:93%モデルOllama Cloud / deepseek-v4.1-flash:1214会話の設定",
    });
  } finally {
    stop();
  }
});

it("スレッドの会話で文字を選ぶと帯に「引用」だけが出て、押すと引用を上に表示した返信の入力シートが開く", async () => {
  const thread = snapshot({ id: "t1", kind: "thread", title: "期限の質問" });
  const fixture = conversationFixture(thread, [assistantText(1, "延ばせます")]);
  fixture.api.get.mockImplementation(async (id: string) =>
    structuredClone(id === "c1" ? snapshot() : thread),
  );
  const navigation = createMemoryNavigation("/conversations/c1?thread=t1");
  const { services } = appServices("/conversations/c1?thread=t1", { navigation }, fixture);
  await openPhone(services);
  await screen.findByRole("textbox", { name: "返事" });
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && node.textContent !== "延ばせます") node = walker.nextNode();
  const range = document.createRange();
  range.setStart(node!, 0);
  range.setEnd(node!, 5);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  const band = await screen.findByText(/^選んだ範囲/);
  const buttons = within(band.parentElement!)
    .getAllByRole("button")
    .map((button) => button.textContent);
  fireEvent.click(screen.getByRole("button", { name: "引用" }));
  await act(async () => {});
  const dialog = screen.getByRole("dialog", { name: "返信" });
  expect({
    buttons,
    target: within(dialog).getByText("スレッド: 期限の質問").textContent,
    quoted: within(dialog).getByText("延ばせます").textContent,
    reply: (screen.getByRole("textbox", { name: "返事" }) as HTMLTextAreaElement).value,
  }).toEqual({
    buttons: ["引用"],
    target: "スレッド: 期限の質問",
    quoted: "延ばせます",
    reply: "",
  });
});
