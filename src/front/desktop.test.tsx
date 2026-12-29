import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { mutate } from "swr";
import { itemTexts, press } from "./items/item-window.test-support";
import { setEditorValue } from "./ime/ImeEditor.test-support";
import { mountDesktop, shownCandidates } from "./desktop";
import { BufferController } from "./buffer/controller";
import type { RealtimeSocket } from "./lib/realtime";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of cleanups.splice(0).reverse()) await stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await mutate("/api/me", undefined);
  sessionStorage.clear();
  localStorage.clear();
  history.replaceState(null, "", "/");
  document.body.replaceChildren();
});

function textWithoutIcons(element: Element) {
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll(".nf").forEach((icon) => icon.remove());
  return clone.textContent;
}

function expectEmptyUsage(scope: Pick<typeof screen, "getAllByRole">) {
  const empty = scope.getAllByRole("option", { name: "直近 7 日のトークンの記録はありません" });
  expect(empty).toHaveLength(1);
  expect(empty[0]).toBeVisible();
}

function pauseResponse() {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, pending };
}

async function setup() {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { workspaceFixture } = await import("../test/workspace-fixture").finally(() =>
    canvas.mockRestore(),
  );
  const f = workspaceFixture();
  cleanups.push(() => f.close());
  const sockets: (RealtimeSocket & { sent: string[] })[] = [];
  vi.stubGlobal(
    "WebSocket",
    class {
      onopen = null;
      onmessage: RealtimeSocket["onmessage"] = null;
      onclose = null;
      onerror = null;
      sent: string[] = [];
      client = {
        bufferedAmount: 0,
        send: (data: string) => this.onmessage?.({ data }),
        close: () => this.close(),
      };
      send(frame: string) {
        this.sent.push(frame);
        const message = JSON.parse(frame);
        if (message.topic === "inbox") f.hub.receive(this.client, message);
      }
      close = vi.fn();
      constructor() {
        f.hub.add(this.client);
        sockets.push(this);
      }
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const request = vi.fn(f.request);
  function pause(path: string) {
    const { release, pending } = pauseResponse();
    request.mockImplementation(async (url, init) => {
      if (url === path) await pending;
      return f.request(url, init);
    });
    return release;
  }
  vi.stubGlobal("fetch", request);
  const host = document.createElement("div");
  host.id = "root";
  document.body.append(host);
  const open = async (url: string, workspace = f.work) => {
    sessionStorage.setItem("mantra:workspace", workspace);
    history.replaceState(null, "", url);
    await act(async () => {
      const stop = mountDesktop();
      cleanups.push(async () => {
        await act(async () => stop());
      });
    });
  };
  const socket = () => sockets.at(-1)!;
  const connect = () => act(async () => socket().onopen?.());
  const change = (id = "q") =>
    act(async () =>
      socket().onmessage?.({
        data: JSON.stringify({
          topic: "inbox",
          type: "changed",
          seq: 1,
          payload: { project_ids: [id], conversation_ids: [] },
        }),
      }),
    );
  return { ...f, requestApi: f.request, open, socket, connect, change, request, pause };
}

function treeConversation(conversationId: string) {
  return screen
    .getByRole("region", { name: "mantra" })
    .querySelector<HTMLButtonElement>(`button[data-conversation-id="${conversationId}"]`)!;
}

it("表示を切り替えて画面を外しても元の未読、通知、下書き、実行中の AI と端末が残る", async () => {
  const f = await setup();
  const work = await f.startWork();
  const before = {
    record: { text: "下書き", unread: 1, dismissed_at: null },
    state: "working",
    terminal: work.terminal,
  };
  await waitFor(() => expect(work.read()).toEqual(before));
  await f.open("/");
  fireEvent.click(await screen.findByRole("button", { name: "予約 を開閉" }));
  const terminal = await screen.findByRole("button", { name: /作業端末/ });
  fireEvent.click(document.querySelector("[data-workspace-toggle]")!);
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  expect(await screen.findByRole("button", { name: "注文 を開閉" })).toBeVisible();
  expect(terminal).not.toBeInTheDocument();
  expect(work.read()).toEqual(before);
}, 15000);

it("（US-052）画面を開いたときの /api/me の応答を基準にし、つながり直したときにサーバーの版が変わっていればアプリの更新を知らせる", async () => {
  const f = await setup();
  let build = "first";
  f.request.mockImplementation(async (url, init) => {
    if (url === "/api/me") return Response.json({ login: "", device: "", build });
    return f.requestApi(url, init);
  });
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  build = "second";
  await f.connect();
  const notice = await screen.findByRole("option", { name: "知らせ: mantra" });
  expect(
    within(notice).getByText("アプリが更新されました。選ぶと読み直して新しい版にします", {
      exact: true,
    }),
  ).toBeVisible();
});

async function chooseNotification(name: string) {
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>u"));
  const card = await screen.findByRole("option", { name });
  await act(async () => fireEvent.click(card));
}

it("表示中でないワークスペースの通知を選ぶと、そのワークスペースに切り替えて開き先を開き、開いた後にその通知を消す", async () => {
  const f = await setup();
  const { conversation } = f.seedTargets();
  f.notify(conversation);
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await chooseNotification("知らせ: 注文の会話 (注文) (個人)");
  await waitFor(() =>
    expect([window.location.pathname, sessionStorage.getItem("mantra:workspace")]).toEqual([
      "/conversations/" + conversation,
      f.personal,
    ]),
  );
  await waitFor(() =>
    expect(
      f.request.mock.calls
        .filter(([url]) => url === "/api/notifications/dismiss")
        .map(([, init]) => init?.body),
    ).toEqual([JSON.stringify({ ids: ["n-other"] })]),
  );
});

it.each([
  ["v", "horizontal", 0],
  ["x", "vertical", 1],
] as const)(
  "通知の領域のカードで Ctrl+%s を押すと、所属を確かめるあいだも今の画面は隠れず、確認が済むまで新しい分割ウィンドウに読み込み中の表示が出て、確認が済むと新しい分割ウィンドウに開き先が開いてフォーカスが移り、通知を消す",
  async (key, _direction, newIndex) => {
    const f = await setup();
    const c1 = "00000000000000000000000051";
    const c2 = "00000000000000000000000052";
    f.seedConversation(c1, "p", "会話1", "一行目");
    f.seedConversation(c2, "p", "会話2", "二行目");
    f.notify(c2);
    await f.open("/conversations/" + c1);
    const first = await screen.findByRole("region", { name: "会話1" });
    await waitFor(() => expect(within(first).getByText("一行目", { exact: true })).toBeVisible());
    await act(async () => press(document.activeElement as HTMLElement, "<Space>u"));
    await screen.findByRole("option", { name: "知らせ: 注文の会話 (注文)" });
    const listbox = screen.getByRole("listbox", { name: "通知の一覧" });
    const resume = f.pause("/api/workspaces");
    await act(async () => fireEvent.keyDown(listbox, { key, ctrlKey: true }));
    const skeleton = await screen.findByRole("status", { name: "読み込み中" });
    const duringState = {
      inert: document.getElementById("root")?.hasAttribute("inert"),
      clip: document.getElementById("root")?.style.clipPath,
      old: screen.queryByRole("region", { name: "会話1" }) !== null,
      next: screen.queryByRole("region", { name: "会話2" }) !== null,
      skeleton: skeleton !== null,
      loaded: f.request.mock.calls.some(([url]) => url === "/api/conversations/" + c2),
      splits: document.querySelectorAll("[data-split-window]").length,
      area: screen.queryByRole("region", { name: "通知" }) !== null,
    };
    await act(async () => resume());
    const second = await screen.findByRole("region", { name: "会話2" });
    const splits = [...document.querySelectorAll<HTMLElement>("[data-split-window]")];
    expect({
      during: duringState,
      after: {
        inert: document.getElementById("root")?.hasAttribute("inert"),
        focused: second.contains(document.activeElement),
        path: window.location.pathname,
        splits: splits.length,
        newSplit: splits[newIndex]?.contains(second),
        area: screen.queryByRole("region", { name: "通知" }) !== null,
        dismissed: f.request.mock.calls
          .filter(([url]) => url === "/api/notifications/dismiss")
          .map(([, init]) => init?.body),
      },
    }).toEqual({
      during: {
        inert: false,
        clip: "",
        old: true,
        next: false,
        skeleton: true,
        loaded: false,
        splits: 2,
        area: false,
      },
      after: {
        inert: false,
        focused: true,
        path: "/conversations/" + c2,
        splits: 2,
        newSplit: true,
        area: false,
        dismissed: [JSON.stringify({ ids: ["n-other"] })],
      },
    });
  },
);

it("表示中でないワークスペースの通知のカードで Ctrl+v を押すと、そのワークスペースに切り替えて一覧と開き先を左右に分割して開き、通知を消す", async () => {
  const f = await setup();
  const { conversation } = f.seedTargets();
  f.notify(conversation);
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>u"));
  await screen.findByRole("option", { name: "知らせ: 注文の会話 (注文) (個人)" });
  const listbox = screen.getByRole("listbox", { name: "通知の一覧" });
  await act(async () => fireEvent.keyDown(listbox, { key: "v", ctrlKey: true }));
  await waitFor(() =>
    expect([window.location.pathname, sessionStorage.getItem("mantra:workspace")]).toEqual([
      "/conversations/" + conversation,
      f.personal,
    ]),
  );
  await waitFor(() => expect(screen.getByRole("textbox", { name: "指示" })).toHaveFocus());
  const splits = [...document.querySelectorAll<HTMLElement>("[data-split-window]")];
  const conversationRegion = screen.getByRole("region", { name: "注文の会話" });
  const listRegion = screen.getByRole("region", { name: "一覧" });
  expect({
    splits: splits.length,
    leftConversation: splits[0]?.contains(conversationRegion),
    rightList: splits[1]?.contains(listRegion),
    area: screen.queryByRole("region", { name: "通知" }) !== null,
    dismissed: f.request.mock.calls
      .filter(([url]) => url === "/api/notifications/dismiss")
      .map(([, init]) => init?.body),
  }).toEqual({
    splits: 2,
    leftConversation: true,
    rightList: true,
    area: false,
    dismissed: [JSON.stringify({ ids: ["n-other"] })],
  });
});

it("表示中でないワークスペースの通知の対象がそのワークスペースから移っていたら、Ctrl+v で切り替えずエラーのメッセージを出す", async () => {
  const f = await setup();
  const { conversation } = f.seedTargets();
  f.notify(conversation);
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>u"));
  await screen.findByRole("option", { name: "知らせ: 注文の会話 (注文) (個人)" });
  const listbox = screen.getByRole("listbox", { name: "通知の一覧" });
  f.move("q", f.other);
  await act(async () => fireEvent.keyDown(listbox, { key: "v", ctrlKey: true }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 通知の対象をこのワークスペースで開けませんでした。別のワークスペースに移ったか、消えています。",
    ),
  );
  expect({
    workspace: sessionStorage.getItem("mantra:workspace"),
    path: window.location.pathname,
    splits: document.querySelectorAll("[data-split-window]").length,
    dismissed: f.request.mock.calls.filter(([url]) => url === "/api/notifications/dismiss"),
  }).toEqual({
    workspace: f.work,
    path: "/",
    splits: 1,
    dismissed: [],
  });
});

it("（US-034）表示中でないワークスペースの通知を選んだときに対象が別のワークスペースへ移っていたら、通知に付いたワークスペースの一覧を開いてエラーのメッセージを出し、通知は残って移った先の名前が付く", async () => {
  const f = await setup();
  const { conversation } = f.seedTargets();
  f.notify(conversation);
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  f.move("q", f.other);
  await chooseNotification("知らせ: 注文の会話 (注文) (個人)");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 通知の対象をこのワークスペースで開けませんでした。別のワークスペースに移ったか、消えています。",
    ),
  );
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>u"));
  expect([
    window.location.pathname,
    sessionStorage.getItem("mantra:workspace"),
    await screen.findByRole("option", { name: "知らせ: 注文の会話 (注文) (別の所属)" }),
    f.request.mock.calls.filter(([url]) => url === "/api/notifications/dismiss"),
  ]).toEqual(["/", f.personal, expect.anything(), []]);
});

it("所属の変更が届くと通知の一覧を読み直し、カードのワークスペースの名前を移った先の名前に替える", async () => {
  const f = await setup();
  const { conversation } = f.seedTargets();
  f.notify(conversation);
  await f.open("/");
  await f.connect();
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>u"));
  await screen.findByRole("option", { name: "知らせ: 注文の会話 (注文) (個人)" });
  f.move("q", f.other);
  await f.change("q");
  expect(
    await screen.findByRole("option", { name: "知らせ: 注文の会話 (注文) (別の所属)" }),
  ).toBeVisible();
});

it("（US-034）表示中のワークスペースと表示中でないワークスペースの会話が同時に判断待ちになると、タブの題名の件数は表示中のワークスペースの分だけ増える", async () => {
  const f = await setup();
  f.awaitDecision("00000000000000000000000021", "p");
  await f.open("/");
  await f.connect();
  await waitFor(() => expect(document.title).toBe("(1) mantra"));
  vi.useFakeTimers();
  f.awaitDecision("00000000000000000000000022", "p");
  f.awaitDecision("00000000000000000000000023", "q");
  await act(async () => f.hub.inbox(["00000000000000000000000022", "00000000000000000000000023"]));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  vi.useRealTimers();
  await waitFor(() => expect(document.title).toBe("(2) mantra"));
});

it("（US-001）ワークスペースが 1 つも無いと作成の欄だけが出て、作成するとその空の一覧が開く", async () => {
  const f = await setup();
  f.unregister("p");
  f.unregister("q");
  for (const id of [f.work, f.personal, f.other])
    expect((await f.requestApi("/api/workspaces/" + id, { method: "DELETE" })).status).toBe(204);
  await f.open("/");
  expect(
    await screen.findByText("ワークスペースがありません。最初のワークスペースを作成してください。"),
  ).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), { target: { value: "読書会" } });
  await act(async () => screen.getByRole("button", { name: "作成" }).click());
  expect(await screen.findByText("プロジェクトはまだありません")).toBeVisible();
  expect(textWithoutIcons(screen.getByRole("button", { name: "ワークスペース" }))).toBe("読書会");
});

it("（US-034）通知に付いたワークスペースが削除されていたら、その通知を選んでも表示先は変わらず、削除されていることがエラーのメッセージで出る", async () => {
  const f = await setup();
  const { conversation } = f.seedTargets();
  f.notify(conversation);
  const gone = { id: "00000000000000000000000009", name: "消えた所属" };
  f.request.mockImplementation(async (url, init) => {
    const response = await f.requestApi(url, init);
    if (url !== "/api/notifications") return response;
    const body = (await response.json()) as { notifications: { workspace: unknown }[] };
    return Response.json({
      notifications: body.notifications.map((item) => ({ ...item, workspace: gone })),
    });
  });
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  const loads = () => f.request.mock.calls.filter(([url]) => url === "/api/notifications").length;
  const before = loads();
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>u"));
  await screen.findByRole("option", { name: "知らせ: 注文の会話 (注文) (消えた所属)" });
  await act(async () => press(document.activeElement as HTMLElement, "<CR>"));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 通知のワークスペースは削除されています。通知の一覧から開き直してください。",
    ),
  );
  expect([
    window.location.pathname,
    sessionStorage.getItem("mantra:workspace"),
    loads() - before,
    screen.queryByRole("listbox", { name: "通知の一覧" }),
  ]).toEqual(["/", f.work, 1, null]);
  await act(async () => press(document.activeElement as HTMLElement, "<Space>u"));
  expect(screen.getByRole("listbox", { name: "通知の一覧" })).toHaveFocus();
});

async function switcherLoaded(dialog: HTMLElement) {
  await waitFor(() =>
    expect(
      within(dialog).queryAllByRole("option").length > 0 ||
        within(dialog).queryByText("一致するものはありません") !== null,
    ).toBe(true),
  );
}

async function chooseInSwitcher(text: string, kinds = 0) {
  await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await switcherLoaded(dialog);
  const search = within(dialog).getByRole("combobox");
  for (let count = 0; count < kinds; count++)
    await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  act(() => setEditorValue(search, text));
  await act(async () => fireEvent.keyDown(search, { key: "Enter" }));
}

it.each([
  ["別のワークスペース", "個人", "personal" as const],
  ["「すべてのワークスペース」", "すべてのワークスペース", null],
])(
  "（US-090）種類を「ワークスペース」にして%sを選ぶと、表示先がそれに切り替わり、その一覧が開く",
  async (_name, text, target) => {
    const f = await setup();
    await f.open("/");
    await screen.findByRole("button", { name: "予約 を開閉" });
    await chooseInSwitcher(text, 1);
    expect(await screen.findByRole("button", { name: "注文 を開閉" })).toBeVisible();
    expect([
      window.location.pathname,
      sessionStorage.getItem("mantra:workspace"),
      window.history.state?.mantraDepth,
    ]).toEqual(["/", target ? f[target] : "all", 0]);
  },
);

it("（US-090）「すべてのワークスペース」の表示中にプロジェクトを選ぶと、表示先を変えずにそのプロジェクトの画面が開く", async () => {
  const f = await setup();
  await f.open("/", "all");
  await screen.findByRole("button", { name: "注文 を開閉" });
  await chooseInSwitcher("注文", 2);
  await waitFor(() => expect(window.location.pathname).toBe("/projects/q"));
  expect(sessionStorage.getItem("mantra:workspace")).toBe("all");
});

it("切り替えの窓で別の分割ウィンドウに開いている候補を選ぶと、その分割ウィンドウにフォーカスを移し、画面を開き直さず履歴も増やさない", async () => {
  const f = await setup();
  f.move("q", f.work);
  sessionStorage.setItem(
    "mantra:positions:v1:" + f.work,
    JSON.stringify({
      positions: [],
      screens: [],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [],
      sideRatio: 0.5,
      window: {
        layout: {
          kind: "split",
          direction: "horizontal",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: "w2" },
          ],
        },
        focused: "w1",
        splits: [
          { id: "w1", url: "/projects/p", active: "main" },
          { id: "w2", url: "/projects/q", active: "main" },
        ],
      },
    }),
  );
  await f.open("/projects/p");
  await screen.findByRole("region", { name: "注文" });
  const bold = (name: string) =>
    screen.getByRole("heading", { name }).parentElement?.classList.contains("font-bold") ?? false;
  const before = {
    path: window.location.pathname,
    depth: window.history.state?.mantraDepth,
    bold: { p: bold("予約"), q: bold("注文") },
  };
  await chooseInSwitcher("注文", 2);
  await waitFor(() => expect(window.location.pathname).toBe("/projects/q"));
  expect({
    before,
    after: {
      path: window.location.pathname,
      splitId: window.history.state?.splitId,
      depth: window.history.state?.mantraDepth,
      dialog: screen.queryByRole("dialog", { name: "切り替える" }),
      bold: { p: bold("予約"), q: bold("注文") },
    },
  }).toEqual({
    before: { path: "/projects/p", depth: 0, bold: { p: true, q: false } },
    after: {
      path: "/projects/q",
      splitId: "w2",
      depth: 0,
      dialog: null,
      bold: { p: false, q: true },
    },
  });
});

it("（US-090）表示中でないワークスペースの会話を切り替えの窓で Ctrl+v で選ぶと、そのワークスペースに切り替えて一覧と会話を左右に分割して開く", async () => {
  const f = await setup();
  const { conversation } = f.seedTargets();
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "注文の会話"));
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await waitFor(() =>
    expect([window.location.pathname, sessionStorage.getItem("mantra:workspace")]).toEqual([
      "/conversations/" + conversation,
      f.personal,
    ]),
  );
  await waitFor(() =>
    expect(JSON.parse(sessionStorage.getItem("mantra:positions:v1:" + f.personal)!).window).toEqual(
      {
        layout: {
          kind: "split",
          direction: "horizontal",
          ratio: 0.5,
          children: [
            { kind: "leaf", id: "w2" },
            { kind: "leaf", id: "w1" },
          ],
        },
        focused: "w2",
        splits: [
          { id: "w2", url: "/conversations/" + conversation, active: "main" },
          { id: "w1", url: "/", active: "main" },
        ],
      },
    ),
  );
  expect({
    dialog: screen.queryByRole("dialog", { name: "切り替える" }),
    depth: window.history.state?.mantraDepth,
    splitId: window.history.state?.splitId,
  }).toEqual({ dialog: null, depth: 1, splitId: "w2" });
  expect(await screen.findByRole("region", { name: "注文の会話" })).toBeVisible();
});

it("（US-090）表示先と同じワークスペースの会話を切り替えの窓で Ctrl+x で選ぶと、上下に分割して下の分割ウィンドウに開く", async () => {
  const f = await setup();
  const conversation = "00000000000000000000000031";
  f.seedConversation(conversation, "p", "予約の会話", "本文");
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "予約の会話"));
  await act(async () => fireEvent.keyDown(search, { key: "x", ctrlKey: true }));
  await waitFor(() => expect(window.location.pathname).toBe("/conversations/" + conversation));
  expect({
    workspace: sessionStorage.getItem("mantra:workspace"),
    window: JSON.parse(sessionStorage.getItem("mantra:positions:v1:" + f.work)!).window,
    depth: window.history.state?.mantraDepth,
    splitId: window.history.state?.splitId,
    dialog: screen.queryByRole("dialog", { name: "切り替える" }),
  }).toEqual({
    workspace: f.work,
    window: {
      layout: {
        kind: "split",
        direction: "vertical",
        ratio: 0.5,
        children: [
          { kind: "leaf", id: "w1" },
          { kind: "leaf", id: "w2" },
        ],
      },
      focused: "w2",
      splits: [
        { id: "w1", url: "/", active: "main" },
        { id: "w2", url: "/conversations/" + conversation, active: "main" },
      ],
    },
    depth: 1,
    splitId: "w2",
    dialog: null,
  });
  expect(await screen.findByRole("region", { name: "予約の会話" })).toBeVisible();
});

it("切り替えの窓を開いているあいだに配信の app の schedule_changed を受けたら候補を読み直し、結び付いた有効な定期タスクの時計の印を付ける", async () => {
  const f = await setup();
  const conversation = "00000000000000000000000061";
  f.seedConversation(conversation, "p", "予約の会話", "本文");
  await f.open("/");
  await f.connect();
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const rowOf = () =>
    within(dialog)
      .getAllByRole("option")
      .find((row) => row.textContent?.includes("予約の会話"))!;
  const before = within(rowOf()).queryByRole("img", { name: "定期タスク 1 件" });
  f.sqlite
    .prepare(
      "INSERT INTO scheduled_tasks(id,title,prompt,timing,target_kind,target_conversation_id,status,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,100,100)",
    )
    .run(
      "t1",
      "デプロイの確認",
      "確認してください。",
      JSON.stringify({ kind: "daily", time: "09:00" }),
      "conversation",
      conversation,
      "active",
    );
  await act(async () => f.hub.scheduleChanged());
  await waitFor(() =>
    expect(within(rowOf()).getByRole("img", { name: "定期タスク 1 件" })).toBeVisible(),
  );
  expect(before).toBeNull();
});

it("（US-090）「すべてのワークスペース」の表示中に切り替えの窓で会話を Ctrl+v で選ぶと、表示先を変えずに左の分割ウィンドウで開く", async () => {
  const f = await setup();
  const { conversation } = f.seedTargets();
  await f.open("/", "all");
  await screen.findByRole("button", { name: "注文 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "注文の会話"));
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await waitFor(() => expect(window.location.pathname).toBe("/conversations/" + conversation));
  expect({
    workspace: sessionStorage.getItem("mantra:workspace"),
    splits: JSON.parse(sessionStorage.getItem("mantra:positions:v1:all")!).window.splits,
  }).toEqual({
    workspace: "all",
    splits: [
      { id: "w2", url: "/conversations/" + conversation, active: "main" },
      { id: "w1", url: "/", active: "main" },
    ],
  });
});

it("（US-090）切り替えの窓で Ctrl+v を押した会話が別の分割ウィンドウに開いていれば、新しい分割を作らずその分割へフォーカスを移す", async () => {
  const f = await setup();
  const conversation = "00000000000000000000000032";
  f.seedConversation(conversation, "p", "予約の会話", "本文");
  sessionStorage.setItem(
    "mantra:positions:v1:" + f.work,
    JSON.stringify({
      positions: [],
      screens: [],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [],
      sideRatio: 0.5,
      window: {
        layout: {
          kind: "split",
          direction: "horizontal",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: "w2" },
          ],
        },
        focused: "w1",
        splits: [
          { id: "w1", url: "/", active: "main" },
          { id: "w2", url: "/conversations/" + conversation, active: "main" },
        ],
      },
    }),
  );
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "予約の会話"));
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await waitFor(() => expect(window.location.pathname).toBe("/conversations/" + conversation));
  await waitFor(() =>
    expect(
      JSON.parse(sessionStorage.getItem("mantra:positions:v1:" + f.work)!).window.focused,
    ).toBe("w2"),
  );
  expect({
    dialog: screen.queryByRole("dialog", { name: "切り替える" }),
    splitId: window.history.state?.splitId,
    depth: window.history.state?.mantraDepth,
    window: JSON.parse(sessionStorage.getItem("mantra:positions:v1:" + f.work)!).window,
  }).toEqual({
    dialog: null,
    splitId: "w2",
    depth: 0,
    window: {
      layout: {
        kind: "split",
        direction: "horizontal",
        ratio: 0.5,
        children: [
          { kind: "leaf", id: "w1" },
          { kind: "leaf", id: "w2" },
        ],
      },
      focused: "w2",
      splits: [
        { id: "w1", url: "/", active: "main" },
        { id: "w2", url: "/conversations/" + conversation, active: "main" },
      ],
    },
  });
});

it("（US-090）切り替えの窓を開いた後に同じワークスペースの会話が別のワークスペースへ移っていたら、Ctrl+v で分割せずエラーのメッセージを出す", async () => {
  const f = await setup();
  const conversation = "00000000000000000000000033";
  f.seedConversation(conversation, "p", "予約の会話", "本文");
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "予約の会話"));
  f.move("p", f.other);
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。",
    ),
  );
  expect({
    workspace: sessionStorage.getItem("mantra:workspace"),
    path: window.location.pathname,
    splits: document.querySelectorAll("[data-split-window]").length,
  }).toEqual({ workspace: f.work, path: "/", splits: 1 });
});

it("（US-090）切り替えの窓を開いた後に別のワークスペースの会話がさらに別のワークスペースへ移っていたら、Ctrl+v で切り替えずエラーのメッセージを出す", async () => {
  const f = await setup();
  f.seedTargets();
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "注文の会話"));
  f.move("q", f.other);
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。",
    ),
  );
  expect({
    workspace: sessionStorage.getItem("mantra:workspace"),
    path: window.location.pathname,
    splits: document.querySelectorAll("[data-split-window]").length,
  }).toEqual({ workspace: f.work, path: "/", splits: 1 });
});

it("（US-090）切り替えの窓を開いた後に会話の所属するワークスペースが削除されていたら、Ctrl+v で切り替えず削除されているメッセージを出す", async () => {
  const f = await setup();
  f.seedTargets();
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "注文の会話"));
  f.move("q", f.other);
  expect((await f.requestApi("/api/workspaces/" + f.personal, { method: "DELETE" })).status).toBe(
    204,
  );
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  expect(
    await screen.findByText(
      "選んだワークスペースは削除されています。切り替えの窓から選び直してください。",
    ),
  ).toBeVisible();
});

it("（US-090）窓を開いた後に対象が別のワークスペースへ移っていたら、選んでも対象は開かず、エラーのメッセージが出る", async () => {
  const f = await setup();
  f.seedTargets();
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  act(() => setEditorValue(within(dialog).getByRole("combobox"), "注文の会話"));
  f.move("q", f.other);
  await act(async () => fireEvent.keyDown(within(dialog).getByRole("combobox"), { key: "Enter" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。",
    ),
  );
  expect([window.location.pathname, sessionStorage.getItem("mantra:workspace")]).toEqual([
    "/",
    f.personal,
  ]);
});

it("画面と表示先を開くと記録し、窓を開くと記録の新しい順に並ぶ", async () => {
  const f = await setup();
  f.seedTargets();
  f.move("q", f.work);
  await f.open("/projects/p");
  await waitFor(() => expect(window.location.pathname).toBe("/projects/p"));
  await chooseInSwitcher("注文", 2);
  await waitFor(() => expect(window.location.pathname).toBe("/projects/q"));
  const read = async () => {
    await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
    const dialog = await screen.findByRole("dialog", { name: "切り替える" });
    await within(dialog).findAllByRole("option");
    const search = within(dialog).getByRole("combobox");
    const titles = () =>
      within(dialog)
        .getAllByRole("option")
        .map((option) => option.querySelector(".flex-1")?.firstChild?.textContent);
    const next = () => act(async () => fireEvent.keyDown(search, { key: "Tab" }));
    return { search, titles, next };
  };
  const inWork = await read();
  const workConversation = inWork.titles();
  await inWork.next();
  const workWorkspace = inWork.titles();
  await inWork.next();
  const workProject = inWork.titles();
  await inWork.next();
  await inWork.next();
  act(() => setEditorValue(inWork.search, "個人"));
  await act(async () => fireEvent.keyDown(inWork.search, { key: "Enter" }));
  await screen.findByText("プロジェクトはまだありません");
  const inPersonal = await read();
  const personalConversation = inPersonal.titles();
  await inPersonal.next();
  const personalWorkspace = inPersonal.titles();
  await inPersonal.next();
  const personalProject = inPersonal.titles();
  expect({
    inWork: { conversation: workConversation, workspace: workWorkspace, project: workProject },
    inPersonal: {
      conversation: personalConversation,
      workspace: personalWorkspace,
      project: personalProject,
    },
  }).toEqual({
    inWork: {
      conversation: ["注文の会話"],
      workspace: ["個人", "別の所属", "すべてのワークスペース", "仕事"],
      project: ["予約", "注文"],
    },
    inPersonal: {
      conversation: ["注文の会話"],
      workspace: ["仕事", "別の所属", "すべてのワークスペース", "個人"],
      project: ["注文", "予約"],
    },
  });
});

it.each([["プロジェクト", "予約"]])(
  "表示先と同じワークスペースの%sが窓を開いた後に別のワークスペースへ移っていたら、今の画面のままエラーのメッセージが出る",
  async (_kind, query) => {
    const f = await setup();
    f.seedTargets();
    await f.open("/usage");
    expect(await screen.findByRole("listbox", { name: "利用量" })).toBeVisible();
    await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
    const dialog = await screen.findByRole("dialog", { name: "切り替える" });
    await switcherLoaded(dialog);
    const search = within(dialog).getByRole("combobox");
    for (let count = 0; count < 2; count++)
      await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
    act(() => setEditorValue(search, query));
    f.move("p", f.other);
    await act(async () =>
      fireEvent.keyDown(within(dialog).getByRole("combobox"), { key: "Enter" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "! 選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。",
      ),
    );
    expect([window.location.pathname, sessionStorage.getItem("mantra:workspace")]).toEqual([
      "/usage",
      f.work,
    ]);
    await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
    expect(await screen.findByRole("dialog", { name: "切り替える" })).toBeVisible();
  },
);

it("表示先と同じワークスペースの対象を窓から選んだとき、開く前の所属の確かめが通信の失敗で終わっても、対象が無いとは扱わず表示先の確かめに任せる", async () => {
  const f = await setup();
  f.move("q", f.work);
  const { conversation } = f.seedTargets();
  let failed = false;
  f.request.mockImplementation(async (url, init) => {
    if (!failed && String(url).startsWith(`/api/workspaces/${f.work}/contains?`)) {
      failed = true;
      throw new TypeError("Failed to fetch");
    }
    return f.requestApi(url, init);
  });
  await f.open("/usage");
  expect(await screen.findByRole("listbox", { name: "利用量" })).toBeVisible();
  await chooseInSwitcher("注文の会話");
  await waitFor(() => expect(window.location.pathname).toBe("/conversations/" + conversation));
  expect([failed, sessionStorage.getItem("mantra:workspace")]).toEqual([true, f.work]);
  expect(screen.queryAllByRole("alert").map((alert) => alert.textContent)).not.toContain(
    "! 選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。",
  );
});

it("選んだワークスペースが窓を開いた後に削除されていたら、表示先を選び直す画面に削除されていることが出る", async () => {
  const f = await setup();
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await switcherLoaded(dialog);
  const search = within(dialog).getByRole("combobox");
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  act(() => setEditorValue(search, "別の所属"));
  expect((await f.requestApi("/api/workspaces/" + f.other, { method: "DELETE" })).status).toBe(204);
  await act(async () => fireEvent.keyDown(search, { key: "Enter" }));
  expect(
    await screen.findByText(
      "選んだワークスペースは削除されています。切り替えの窓から選び直してください。",
    ),
  ).toBeVisible();
});

it("窓の候補より先にワークスペースの削除が表示先の選択肢に届いていたら、そのワークスペースを窓で選んでも表示先は変わらず、削除されていることがエラーのメッセージで出る", async () => {
  const f = await setup();
  const stale = await (await f.requestApi("/api/switcher")).json();
  expect((await f.requestApi("/api/workspaces/" + f.other, { method: "DELETE" })).status).toBe(204);
  f.request.mockImplementation(async (url, init) =>
    url === "/api/switcher" ? Response.json(stale) : f.requestApi(url, init),
  );
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await chooseInSwitcher("別の所属", 1);
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 選んだワークスペースは削除されています。切り替えの窓から選び直してください。",
    ),
  );
  expect([window.location.pathname, sessionStorage.getItem("mantra:workspace")]).toEqual([
    "/",
    f.work,
  ]);
  expect(screen.getByRole("button", { name: "予約 を開閉" })).toBeVisible();
});

it.each(["初回接続", "初回の接続前に切断して再接続"])(
  "%sで所属が確かめられなければ、購読前に画面を外して再試行を出す",
  async (when) => {
    const f = await setup();
    await f.open("/usage");
    expect(await screen.findByRole("listbox", { name: "利用量" })).toBeVisible();
    if (when !== "初回接続") {
      vi.useFakeTimers();
      f.socket().onclose?.();
      await act(async () => vi.advanceTimersByTimeAsync(500));
      vi.useRealTimers();
    }
    const next = f.socket();
    f.request.mockImplementation((url, init) =>
      url === "/api/workspaces"
        ? Promise.resolve(new Response(null, { status: 503 }))
        : f.requestApi(url, init),
    );
    await f.connect();
    expect(screen.getByRole("button", { name: "再試行" })).toBeVisible();
    expect(next.sent).toEqual([]);
  },
);

it("購読要求の配送が遅れても受付まで画面を止め、配信前に移ったプロジェクトの料金を戻さない", async () => {
  const f = await setup();
  f.seedUsage();
  f.move("q", f.work);
  await f.open("/usage");
  const usage = screen.getByRole("listbox", { name: "利用量" });
  expect(within(usage).getByRole("option", { name: /注文/ })).toBeVisible();
  const socket = f.socket();
  const deliver = socket.send.bind(socket);
  const pending: string[] = [];
  vi.spyOn(socket, "send").mockImplementation((data) => {
    pending.push(data);
  });
  f.request.mockClear();
  await f.connect();
  f.move("q", f.personal);
  await act(async () => f.hub.inbox([], ["q"]));
  expect(f.request.mock.calls.filter(([url]) => url === "/api/workspaces")).toHaveLength(1);
  expect(screen.queryAllByRole("option")).toEqual([]);
  expect(document.getElementById("root")).toHaveAttribute("inert");
  await act(async () => pending.splice(0).forEach(deliver));
  expectEmptyUsage(screen);
  expect(screen.queryAllByRole("option", { name: /注文/ })).toEqual([]);
});

it("購読の受付待ちで切断したら選択と再試行を出し、遅れて届いた受付を無視する", async () => {
  const f = await setup();
  await f.open("/usage");
  const socket = f.socket();
  const deliver = socket.send.bind(socket);
  const send = vi.spyOn(socket, "send").mockImplementationOnce(() => {});
  await f.connect();
  await act(async () => socket.onclose?.());
  expect(screen.getByRole("button", { name: "再試行" })).toBeVisible();
  await act(async () => deliver(send.mock.calls[0]![0]));
  expect(screen.getByRole("button", { name: "個人" })).toBeVisible();
  expect(screen.queryAllByRole("option")).toEqual([]);
});

it("購読の受付が届かなければ ping が届いても待ちを打ち切り、再試行を案内する", async () => {
  const f = await setup();
  await f.open("/usage");
  vi.useFakeTimers();
  vi.spyOn(f.socket(), "send").mockImplementationOnce(() => {});
  await f.connect();
  await act(async () => {
    for (let i = 0; i < 2; i++) {
      await vi.advanceTimersByTimeAsync(20000);
      f.hub.ping();
    }
  });
  expect(document.getElementById("root")).toHaveAttribute("inert");
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByRole("button", { name: "再試行" })).toBeVisible();
});

it("初回接続で購読前に移ったプロジェクトは、購読後の確認中も失敗後も利用量に出さず再試行できる", async () => {
  const f = await setup();
  f.seedUsage();
  f.move("q", f.work);
  await f.open("/usage");
  const usage = screen.getByRole("listbox", { name: "利用量" });
  expect(within(usage).getByRole("option", { name: /注文/ })).toBeVisible();
  const socket = f.socket();
  const { release, pending } = pauseResponse();
  let read = 0;
  f.request.mockImplementation(async (url, init) => {
    if (url === "/api/workspaces") {
      if (++read === 1) {
        const before = await f.requestApi(url, init);
        f.move("q", f.personal);
        return before;
      }
      if (read === 2) {
        await pending;
        return new Response(null, { status: 503 });
      }
    }
    return f.requestApi(url, init);
  });
  await f.connect();
  expect(screen.queryAllByRole("option")).toEqual([]);
  expect(document.activeElement).toBe(document.body);
  expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
    { op: "subscribe", topic: "inbox", ack: true },
  ]);
  await act(async () => release());
  expect(usage).not.toBeInTheDocument();
  await f.connect();
  expect(screen.getByRole("button", { name: "個人" })).toBeVisible();
  await act(async () => screen.getByRole("button", { name: "再試行" }).click());
  expectEmptyUsage(screen);
});

it("再接続の購読直後に所属の変更を受けたら、遅れた確認で移動前の利用量を戻さない", async () => {
  const f = await setup();
  f.seedUsage();
  f.move("q", f.work);
  await f.open("/usage");
  await f.connect();
  vi.useFakeTimers();
  f.socket().onclose?.();
  await act(async () => vi.advanceTimersByTimeAsync(500));
  vi.useRealTimers();
  const socket = f.socket();
  let read = 0;
  const { release, pending } = pauseResponse();
  f.request.mockImplementation(async (url, init) => {
    const response = await f.requestApi(url, init);
    if (url === "/api/workspaces" && ++read === 2) await pending;
    return response;
  });
  await f.connect();
  f.move("q", f.personal);
  await f.change();
  expectEmptyUsage(screen);
  await act(async () => release());
  expect(screen.queryAllByRole("option", { name: /注文/ })).toEqual([]);
  expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([
    { op: "subscribe", topic: "inbox", ack: true },
  ]);
});

it("同じ表示先で新しい分割ウィンドウに画面を開くとき、所属を確かめるあいだも今の画面は隠れず、確認が済むまで新しい分割ウィンドウには読み込み中の表示が出て、済むとその画面が開く", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000041";
  const c2 = "00000000000000000000000042";
  f.seedConversation(c1, "p", "会話1", "一行目");
  f.seedConversation(c2, "p", "会話2", "二行目");
  await f.open("/conversations/" + c1);
  const first = await screen.findByRole("region", { name: "会話1" });
  await waitFor(() => expect(within(first).getByText("一行目", { exact: true })).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "予約 を開閉" }));
  const row = treeConversation(c2);
  const resume = f.pause("/api/workspaces");
  await act(async () => press(row, "<C-v>"));
  const skeleton = await screen.findByRole("status", { name: "読み込み中" });
  const during = {
    inert: document.getElementById("root")?.hasAttribute("inert"),
    clip: document.getElementById("root")?.style.clipPath,
    old: screen.queryByRole("region", { name: "会話1" }) !== null,
    next: screen.queryByRole("region", { name: "会話2" }) !== null,
    splits: document.querySelectorAll("[data-split-window]").length,
    skeleton: skeleton !== null,
    loaded: f.request.mock.calls.some(([url]) => String(url).includes(c2)),
  };
  await act(async () => resume());
  const second = await screen.findByRole("region", { name: "会話2" });
  expect({
    during,
    after: {
      inert: document.getElementById("root")?.hasAttribute("inert"),
      old: screen.queryByRole("region", { name: "会話1" }) !== null,
      skeleton: screen.queryByRole("status", { name: "読み込み中" }) === null,
      focused: second.contains(document.activeElement),
    },
  }).toEqual({
    during: {
      inert: false,
      clip: "",
      old: true,
      next: false,
      splits: 2,
      skeleton: true,
      loaded: false,
    },
    after: { inert: false, old: true, skeleton: true, focused: true },
  });
});

it("確認待ちのあいだにフォーカスを別の分割ウィンドウへ移しても確認待ちは続き、確認が済んでもフォーカスは移らない", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000048";
  const c2 = "00000000000000000000000049";
  f.seedConversation(c1, "p", "会話1", "一行目");
  f.seedConversation(c2, "p", "会話2", "二行目");
  await f.open("/conversations/" + c1);
  const first = await screen.findByRole("region", { name: "会話1" });
  await waitFor(() => expect(within(first).getByText("一行目", { exact: true })).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "予約 を開閉" }));
  const row = treeConversation(c2);
  const resume = f.pause("/api/workspaces");
  await act(async () => press(row, "<C-v>"));
  await screen.findByRole("status", { name: "読み込み中" });
  const activeRegion = screen.getByRole("region", { name: "会話1" });
  fireEvent.mouseDown(activeRegion);
  expect(activeRegion.contains(document.activeElement)).toBe(true);
  await act(async () => resume());
  expect(await screen.findByRole("region", { name: "会話2" })).toBeVisible();
  expect({
    path: window.location.pathname,
    focused: activeRegion.contains(document.activeElement),
    pending: screen.queryByRole("status", { name: "読み込み中" }) === null,
  }).toEqual({ path: "/conversations/" + c1, focused: true, pending: true });
});

it("分割で開く画面の所属確認に失敗したときは、新しい分割ウィンドウの中身は読み込まず、今までどおり再試行の画面に替わる", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000043";
  const c2 = "00000000000000000000000044";
  f.seedConversation(c1, "p", "会話1", "一行目");
  f.seedConversation(c2, "p", "会話2", "二行目");
  await f.open("/conversations/" + c1);
  await screen.findByRole("region", { name: "会話1" });
  fireEvent.click(screen.getByRole("button", { name: "予約 を開閉" }));
  const row = treeConversation(c2);
  f.request.mockImplementation((url, init) =>
    url === "/api/workspaces"
      ? Promise.resolve(new Response(null, { status: 503 }))
      : f.requestApi(url, init),
  );
  await act(async () => {
    press(row, "<C-v>");
  });
  expect(await screen.findByRole("button", { name: "再試行" })).toBeVisible();
  expect({
    loaded: f.request.mock.calls.some(([url]) => String(url).includes(c2)),
    skeleton: screen.queryByRole("status", { name: "読み込み中" }) === null,
    splits: document.querySelectorAll("[data-split-window]").length,
  }).toEqual({ loaded: false, skeleton: true, splits: 0 });
});

it("確認待ちの分割ウィンドウの対象が表示先に入らないときは、その分割ウィンドウに一覧を出す", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000045";
  const c2 = "00000000000000000000000046";
  f.seedConversation(c1, "p", "会話1", "一行目");
  f.seedConversation(c2, "p", "会話2", "二行目");
  await f.open("/conversations/" + c1);
  await screen.findByRole("region", { name: "会話1" });
  fireEvent.click(screen.getByRole("button", { name: "予約 を開閉" }));
  const row = treeConversation(c2);
  f.request.mockImplementation(async (url, init) => {
    if (
      typeof url === "string" &&
      url.startsWith(`/api/workspaces/${f.work}/contains`) &&
      url.includes("target=" + c2)
    )
      return Response.json({ included: false });
    return f.requestApi(url, init);
  });
  await act(async () => press(row, "<C-v>"));
  await waitFor(() => expect(window.location.pathname).toBe("/"));
  expect({
    old: screen.queryByRole("region", { name: "会話1" }) !== null,
    next: screen.queryByRole("region", { name: "会話2" }) === null,
    list: screen.getByRole("region", { name: "一覧" }) !== null,
    splits: document.querySelectorAll("[data-split-window]").length,
  }).toEqual({ old: true, next: true, list: true, splits: 2 });
});

it("画面の記憶の操作中のウィンドウがツリーのままの指示をまだ送っていない会話を左のツリーから分割で開くと、入力欄にフォーカスが移り、記憶の操作中のウィンドウは主のウィンドウになる", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000047";
  f.seedConversation(c1, "p", "会話1", "一行目");
  const { conversation } = f.seedTargets();
  f.move("q", f.work);
  sessionStorage.setItem(
    "mantra:positions:v1:" + f.work,
    JSON.stringify({
      positions: [],
      screens: [
        ["/conversations/" + conversation, { right: { current: null, stack: [] }, active: "tree" }],
      ],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [],
      sideRatio: 0.5,
    }),
  );
  await f.open("/conversations/" + c1);
  await screen.findByRole("region", { name: "会話1" });
  fireEvent.click(screen.getByRole("button", { name: "注文 を開閉" }));
  const row = treeConversation(conversation);
  await act(async () => press(row, "<C-v>"));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "指示" })).toHaveFocus());
  await waitFor(() => {
    const saved = JSON.parse(sessionStorage.getItem("mantra:positions:v1:" + f.work)!);
    expect(
      saved.screens.find(([key]: [string]) => key === "/conversations/" + conversation)?.[1]
        ?.active,
    ).toBe("main");
  });
});

it("画面の記憶の操作中のウィンドウがツリーのままの指示をまだ送っていない会話を切り替えの窓から分割で開くと、入力欄にフォーカスが移り、記憶の操作中のウィンドウは主のウィンドウになる", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000050";
  f.seedConversation(c1, "p", "会話1", "一行目");
  const { conversation } = f.seedTargets();
  f.move("q", f.work);
  sessionStorage.setItem(
    "mantra:positions:v1:" + f.work,
    JSON.stringify({
      positions: [],
      screens: [
        ["/conversations/" + conversation, { right: { current: null, stack: [] }, active: "tree" }],
      ],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [],
      sideRatio: 0.5,
    }),
  );
  await f.open("/conversations/" + c1);
  await screen.findByRole("region", { name: "会話1" });
  await waitFor(() => expect(screen.getByRole("textbox", { name: "バッファ" })).toHaveFocus());
  await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "注文の会話"));
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "指示" })).toHaveFocus());
  await waitFor(() => {
    const saved = JSON.parse(sessionStorage.getItem("mantra:positions:v1:" + f.work)!);
    expect(
      saved.screens.find(([key]: [string]) => key === "/conversations/" + conversation)?.[1]
        ?.active,
    ).toBe("main");
  });
});

it("同じ表示先の中で別の画面へ移るとき、所属を確かめるあいだも今の画面は隠れず、確認が済んでから移動先の画面が出る", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000024";
  const c2 = "00000000000000000000000025";
  f.seedConversation(c1, "p", "会話1", "一行目");
  f.seedConversation(c2, "p", "会話2", "二行目");
  await f.open("/conversations/" + c1);
  await screen.findByRole("region", { name: "会話1" });
  fireEvent.click(screen.getByRole("button", { name: "予約 を開閉" }));
  const tree = screen.getByRole("region", { name: "mantra" });
  const row = tree.querySelector<HTMLButtonElement>(`button[data-conversation-id="${c2}"]`)!;
  const resume = f.pause("/api/workspaces");
  await act(async () => fireEvent.click(row));
  const during = {
    inert: document.getElementById("root")?.hasAttribute("inert"),
    clip: document.getElementById("root")?.style.clipPath,
    old: screen.queryByRole("region", { name: "会話1" }) !== null,
    next: screen.queryByRole("region", { name: "会話2" }) !== null,
  };
  await act(async () => resume());
  expect(await screen.findByRole("region", { name: "会話2" })).toBeVisible();
  expect({
    during,
    after: {
      inert: document.getElementById("root")?.hasAttribute("inert"),
      next: screen.queryByRole("region", { name: "会話2" }) !== null,
    },
  }).toEqual({
    during: { inert: false, clip: "", old: true, next: false },
    after: { inert: false, next: true },
  });
});

it("所属の再確認で画面を隠して戻すとき、隠す前にフォーカスのあった要素が操作中のウィンドウに属していなければ、その要素ではなく今の操作中のウィンドウへフォーカスを置く", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000026";
  const c2 = "00000000000000000000000027";
  f.seedConversation(c1, "p", "会話1", "一行目");
  f.seedConversation(c2, "p", "会話2", "二行目");
  sessionStorage.setItem(
    "mantra:positions:v1:" + f.work,
    JSON.stringify({
      positions: [],
      screens: [],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [],
      sideRatio: 0.5,
      window: {
        layout: {
          kind: "split",
          direction: "horizontal",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: "w2" },
          ],
        },
        focused: "w1",
        splits: [
          { id: "w1", url: "/conversations/" + c1, active: "main" },
          { id: "w2", url: "/conversations/" + c2, active: "main" },
        ],
      },
    }),
  );
  await f.open("/conversations/" + c1);
  const first = await screen.findByRole("region", { name: "会話1" });
  const second = await screen.findByRole("region", { name: "会話2" });
  await waitFor(() => expect(within(second).getByText("二行目", { exact: true })).toBeVisible());
  await f.connect();
  await waitFor(() => expect(f.socket().sent.length).toBeGreaterThan(0));
  const other = second.querySelector<HTMLElement>(".cm-content")!;
  act(() => other.focus());
  expect(other).toHaveFocus();
  const resume = f.pause("/api/workspaces");
  await f.change();
  expect(document.getElementById("root")).toHaveAttribute("inert");
  await act(async () => resume());
  expect({
    onOther: document.activeElement === other,
    inActive: first.contains(document.activeElement),
  }).toEqual({ onOther: false, inActive: true });
});

it("所属を再確認している間は古い行とフォーカスを外し、所属が同じときだけ元の操作に戻す", async () => {
  const f = await setup();
  await f.open("/usage");
  await f.connect();
  const usage = await screen.findByRole("listbox", { name: "利用量" });
  expect(usage).toHaveFocus();
  const resume = f.pause("/api/workspaces");
  await f.change();
  expect(screen.queryAllByRole("option")).toEqual([]);
  expect(document.activeElement).toBe(document.body);
  await act(async () => resume());
  expect(usage).toHaveFocus();
  expect(screen.getByRole("button", { name: "予約 を開閉" })).toBeVisible();
});

it("表示中の所属に別のプロジェクトが加わると利用量を再集計する", async () => {
  const f = await setup();
  f.seedUsage();
  await f.open("/usage");
  await f.connect();
  const usage = () => within(screen.getByRole("listbox", { name: "利用量" }));
  expectEmptyUsage(usage());
  f.move("q", f.work);
  await f.change();
  expect(usage().getByRole("option", { name: /注文/ })).toBeVisible();
  const lines = itemTexts(screen.getByRole("listbox", { name: "利用量" }));
  expect(
    lines.slice(
      lines.indexOf("エージェントごとの利用量"),
      lines.indexOf("プロジェクトと会話ごとの利用量"),
    ),
  ).toEqual([
    "エージェントごとの利用量",
    "名前  直近 5 時間のトークン  直近 7 日のトークン",
    "Claude Code  38  38",
    "  会話  10  10",
    "  サブエージェント  20  20",
    "  アプリの AI 呼び出し  8  8",
    "    会話の題名  8  8",
  ]);
});

it("表示先変更後の設定の再取得が失敗しても、無効にしたキーは動かない", async () => {
  const f = await setup();
  f.setKeymap();
  await f.open("/");
  const select = () => screen.getByRole("button", { name: "ワークスペース" });
  const toggle = () => press(screen.getByLabelText("一覧のボード"), "<Space>m");
  await screen.findByRole("button", { name: "予約 を開閉" });
  toggle();
  fireEvent.click(select());
  f.request.mockImplementation((url, init) =>
    url === "/api/settings"
      ? Promise.resolve(new Response(null, { status: 503 }))
      : f.requestApi(url, init),
  );
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  await screen.findByRole("button", { name: "注文 を開閉" });
  toggle();
  expect(textWithoutIcons(select())).toBe("個人");
});

async function openField(name: RegExp) {
  const settings = await screen.findByRole("region", { name: "設定" });
  const row = await within(settings).findByRole("button", { name });
  act(() => row.focus());
  fireEvent.keyDown(row, { key: "Enter" });
}

it("同じ設定画面で他のプロジェクトが外れても編集中の値と選択範囲が残る", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^名前/);
  const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "名前" });
  fireEvent.change(field(), { target: { value: "未保存の名前" } });
  field().setSelectionRange(1, 3);
  f.move("q", f.personal);
  await f.change();
  await waitFor(() => expect(screen.queryByRole("button", { name: "注文 を開閉" })).toBeNull());
  expect(field()).toHaveValue("未保存の名前");
  expect(field()).toHaveFocus();
  expect([field().selectionStart, field().selectionEnd]).toEqual([1, 3]);
});

it("所属の変更が競合して設定から一覧に戻ると、保存したタブで選び直しを案内する", async () => {
  const f = await setup();
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^ワークスペース/);
  f.move("p", f.other);
  await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: /個人/ })));
  await waitFor(() => expect(location.pathname).toBe("/"));
  expect(screen.getByRole("alert").textContent).toBe(
    "! 所属が変更されました。選び直してください。",
  );
});

it("移動の失敗より先に所属変更が配信されたときも、移動元の一覧へ一度だけ案内を出す", async () => {
  const f = await setup();
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^ワークスペース/);
  const release = f.pause("/api/projects/p");
  fireEvent.click(screen.getByRole("menuitemradio", { name: /個人/ }));
  f.move("p", f.other);
  await f.change();
  expect(location.pathname).toBe("/");
  await act(async () => release());
  expect(screen.getByRole("alert").textContent).toBe(
    "! 所属が変更されました。選び直してください。",
  );
});

it("移動の応答を待つ間に表示先を選び直したら、移動の失敗を選び直した先で出さない", async () => {
  const f = await setup();
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^ワークスペース/);
  const release = f.pause("/api/projects/p");
  fireEvent.click(screen.getByRole("menuitemradio", { name: /個人/ }));
  f.move("p", f.other);
  fireEvent.click(document.querySelector("[data-workspace-toggle]")!);
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  await act(async () => release());
  expect(textWithoutIcons(screen.getByRole("button", { name: "ワークスペース" }))).toBe("個人");
  expect(screen.queryAllByRole("alert")).toEqual([]);
});

it("移動が競合した時点で設定を隠し、所属を再確認できなければ再試行を出す", async () => {
  const f = await setup();
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^ワークスペース/);
  f.move("p", f.other);
  let release!: (value: Response) => void;
  const list = new Promise<Response>((resolve) => {
    release = resolve;
  });
  f.request.mockImplementation((url, init) =>
    url === "/api/workspaces" ? list : f.requestApi(url, init),
  );
  await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: /個人/ })));
  expect(screen.queryAllByRole("button", { name: "予約 を開閉" })).toEqual([]);
  await act(async () => release(new Response(null, { status: 503 })));
  expect(screen.getByRole("button", { name: "再試行" })).toBeVisible();
});

it("全体設定の入力は最後のプロジェクトが外れても値と選択範囲が残る", async () => {
  const f = await setup();
  await f.open("/settings");
  await f.connect();
  await openField(/^個人の指示のリポジトリ$/);
  const field = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "個人の指示のリポジトリ" });
  fireEvent.change(field(), { target: { value: "x/y" } });
  field().setSelectionRange(0, 2);
  f.move("p", f.personal);
  await f.change("p");
  expect(screen.getByRole("tab", { name: "プロジェクト" })).toBeVisible();
  expect(field()).toHaveFocus();
  expect([field().value, field().selectionStart, field().selectionEnd]).toEqual(["x/y", 0, 2]);
});

it("設定の復元を待つ間に表示先の作成を始めたら、作成中の欄を閉じずに入力を続けられる", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^名前/);
  const resume = f.pause("/api/projects/p");
  f.move("q", f.personal);
  await f.change();
  fireEvent.click(document.querySelector("[data-workspace-toggle]")!);
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  const name = screen.getByRole("textbox", { name: "名前" });
  fireEvent.change(name, { target: { value: "読書" } });
  await act(async () => resume());
  expect(screen.getByRole("tab", { name: "予約", selected: true })).toBeVisible();
  expect(name).toHaveFocus();
  expect(name).toHaveValue("読書");
});

it("登録先の確定前にツリーで設定を選ぶと、所属の再確認後も Enter で設定を開ける", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/usage");
  await f.connect();
  const tree = () => screen.getByRole("region", { name: "mantra" });
  await act(async () =>
    within(tree()).getByRole("button", { name: "プロジェクトを登録する" }).click(),
  );
  expect(screen.getByRole("button", { name: "登録先のワークスペース" })).toHaveFocus();
  const settings = () => within(tree()).getByRole("button", { name: "設定" });
  act(() => settings().focus());
  f.move("q", f.personal);
  await f.change();
  expect(settings()).toHaveFocus();
  await act(async () => press(settings(), "<CR>"));
  expect(location.pathname).toBe("/settings");
});

it("利用量に戻って登録先を選び直す途中で再集計されても、候補の操作を続けられる", async () => {
  const f = await setup();
  f.seedUsage();
  await f.open("/usage");
  await f.connect();
  const tree = screen.getByRole("region", { name: "mantra" });
  await act(async () =>
    within(tree).getByRole("button", { name: "プロジェクトを登録する" }).click(),
  );
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => press(target, "<CR>"));
  expect(screen.getByRole("textbox", { name: "プロジェクトのパス" })).toHaveFocus();
  act(() => screen.getByRole("listbox", { name: "利用量" }).focus());
  expect(screen.getByRole("listbox", { name: "利用量" })).toHaveFocus();
  act(() => target.focus());
  fireEvent.click(target);
  const choice = screen.getByRole("button", { pressed: true });
  f.move("q", f.work);
  await f.change();
  expect(
    within(screen.getByRole("listbox", { name: "利用量" })).getByRole("option", { name: /注文/ }),
  ).toBeVisible();
  expect(choice).toHaveFocus();
});

function pauseSave(f: Awaited<ReturnType<typeof setup>>) {
  let release!: (response?: Response) => void;
  const waiting = new Promise<Response | undefined>((resolve) => {
    release = resolve;
  });
  const writes: (BodyInit | null | undefined)[] = [];
  f.request.mockImplementation(async (url, init) => {
    if (init?.method === "PATCH" || init?.method === "PUT") {
      writes.push(init.body);
      const response = await waiting;
      if (response) return response;
    }
    return f.requestApi(url, init);
  });
  return {
    writes,
    release,
    fail: () =>
      release(
        Response.json(
          { error: { code: "invalid_input", message: "設定を修正してください。" } },
          { status: 400 },
        ),
      ),
  };
}

it("設定の再表示後に名前の保存が成功すると、配信がなくても保存した名前に替わる", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^名前/);
  const field = screen.getByRole("textbox", { name: "名前" });
  fireEvent.change(field, { target: { value: "new-name" } });
  const save = pauseSave(f);
  press(field, "<CR>");
  f.move("q", f.personal);
  await f.change();
  await act(async () => save.release());
  expect(screen.getByRole("button", { name: "名前" })).toHaveTextContent(/^new-name✎$/);
  expect(screen.queryAllByRole("textbox", { name: "名前" })).toEqual([]);
});

it("全体設定の保存が遅れて失敗しても後から選んだ作成欄を閉じず、全体設定の入力を残す", async () => {
  const f = await setup();
  await f.open("/settings");
  await f.connect();
  await openField(/^個人の指示のリポジトリ$/);
  const field = screen.getByRole("textbox", { name: "個人の指示のリポジトリ" });
  fireEvent.change(field, { target: { value: "x/y" } });
  const save = pauseSave(f);
  press(field, "<CR>");
  fireEvent.click(document.querySelector("[data-workspace-toggle]")!);
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  const name = screen.getByRole("textbox", { name: "名前" });
  fireEvent.change(name, { target: { value: "読書" } });
  await act(async () => save.fail());
  expect(name).toHaveFocus();
  expect(field).toHaveValue("x/y");
  expect(screen.getByRole("alert").textContent).toBe("! 設定を修正してください。");
});

it("設定の再表示後もエージェントを保存中はモデルも重ねて変更できず、失敗を通知する", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^エージェント$/);
  const save = pauseSave(f);
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Codex/ }));
  f.move("q", f.personal);
  await f.change();
  await openField(/^モデル$/);
  expect(screen.queryAllByRole("menu")).toEqual([]);
  await act(async () => save.fail());
  expect(screen.getByRole("alert").textContent).toBe("! 設定を修正してください。");
  expect(screen.getByRole("button", { name: "エージェント" })).toHaveTextContent(
    /^全体の設定と同じ \(Claude Code\)⌄$/,
  );
});

it.each(["成功", "失敗"])(
  "所属の再確認中に保存が%sしてから別のプロジェクトが外れても、応答の結果が残る",
  async (result) => {
    const f = await setup();
    f.move("q", f.work);
    await f.open("/settings?project=p");
    await f.connect();
    await openField(/^名前/);
    const field = screen.getByRole("textbox", { name: "名前" });
    fireEvent.change(field, { target: { value: "saved" } });
    const save = pauseSave(f);
    press(field, "<CR>");
    const resume = f.pause("/api/workspaces");
    f.move("q", f.personal);
    await f.change();
    await act(async () => (result === "成功" ? save.release() : save.fail()));
    await act(async () => resume());
    if (result === "成功") {
      expect(screen.getByRole("button", { name: "名前" })).toHaveTextContent(/^saved✎$/);
      expect(screen.queryAllByRole("textbox", { name: "名前" })).toEqual([]);
    } else {
      expect(screen.getByRole("alert").textContent).toBe("! 設定を修正してください。");
      expect(screen.getByRole("textbox", { name: "名前" })).toHaveValue("saved");
    }
  },
);

it("別の画面を自分で開いた後は設定の保存失敗を通知しない", async () => {
  const f = await setup();
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^名前/);
  const field = screen.getByRole("textbox", { name: "名前" });
  fireEvent.change(field, { target: { value: "stale" } });
  const save = pauseSave(f);
  press(field, "<CR>");
  await act(async () => {
    history.pushState({ mantraDepth: 1, workspaceId: f.work }, "", "/usage");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await act(async () => save.fail());
  expect(screen.getByRole("listbox", { name: "利用量" })).toBeVisible();
  expect(screen.queryAllByRole("alert")).toEqual([]);
});

it("全体設定を保存中に作成欄へ移り、最後のプロジェクトが外れても、作成欄と失敗した設定値を保つ", async () => {
  const f = await setup();
  await f.open("/settings");
  await f.connect();
  await openField(/^個人の指示のリポジトリ$/);
  const field = screen.getByRole("textbox", { name: "個人の指示のリポジトリ" });
  fireEvent.change(field, { target: { value: "x/y" } });
  const save = pauseSave(f);
  press(field, "<CR>");
  fireEvent.click(document.querySelector("[data-workspace-toggle]")!);
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), { target: { value: "読書" } });
  f.move("p", f.personal);
  await f.change("p");
  await act(async () => save.fail());
  expect(screen.getByRole("textbox", { name: "名前" })).toHaveFocus();
  expect(screen.getByRole("textbox", { name: "個人の指示のリポジトリ" })).toHaveValue("x/y");
  expect(screen.getByRole("alert").textContent).toBe("! 設定を修正してください。");
});

it.each(["ツリー", "設定"])("別の項目を経て登録を取り消すと%sの登録ボタンに戻る", async (scope) => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  const target = (name: string) =>
    within(screen.getByRole("region", { name: scope === "ツリー" ? "mantra" : "設定" })).getByRole(
      "button",
      { name },
    );
  const start = target("プロジェクトを登録する");
  act(() => start.focus());
  press(start, "<CR>");
  await act(async () =>
    press(screen.getByRole("button", { name: "登録先のワークスペース" }), "<CR>"),
  );
  const path = screen.getByRole("textbox", { name: "プロジェクトのパス" });
  expect(path).toHaveFocus();
  await act(async () => fireEvent.change(path, { target: { value: "work/new" } }));
  const other = target(scope === "設定" ? "名前" : "ヘルプ");
  act(() => other.focus());
  expect(other).toHaveFocus();
  act(() => path.focus());
  press(path, "<Esc>");
  expect(start).toHaveFocus();
});

it.each([
  ["/settings", "予約", "名前"],
  ["/settings?project=p", "全体", "個人の指示のリポジトリ"],
])(
  "%s の初期表示から %s に切り替えて %s を書くと、別の所属変更後も選択範囲を保つ",
  async (url, tab, name) => {
    const f = await setup();
    f.move("q", f.work);
    await f.open(url);
    await f.connect();
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    await openField(new RegExp("^" + name + "$"));
    const input = () => screen.getByRole<HTMLInputElement>("textbox", { name });
    fireEvent.change(input(), { target: { value: "draft" } });
    input().setSelectionRange(1, 4);
    f.move("q", f.personal);
    await f.change();
    expect(screen.getByRole("tab", { name: tab, selected: true })).toBeVisible();
    expect(input()).toHaveFocus();
    expect([input().value, input().selectionStart, input().selectionEnd]).toEqual(["draft", 1, 4]);
  },
);

it("全体から切り替えた設定で登録を開き、所属の再確認後に取り消すと設定の登録ボタンに戻る", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings");
  await f.connect();
  fireEvent.click(screen.getByRole("tab", { name: "予約" }));
  const button = () =>
    within(screen.getByRole("region", { name: "設定" })).getByRole("button", {
      name: "プロジェクトを登録する",
    });
  act(() => button().focus());
  press(button(), "<CR>");
  await act(async () =>
    press(screen.getByRole("button", { name: "登録先のワークスペース" }), "<CR>"),
  );
  const path = () => screen.getByRole("textbox", { name: "プロジェクトのパス" });
  await act(async () => fireEvent.change(path(), { target: { value: "work/new" } }));
  const resume = f.pause("/api/projects/p");
  f.move("q", f.personal);
  await f.change();
  expect(path()).toHaveFocus();
  expect(path()).toHaveValue("work/new");
  press(path(), "<Esc>");
  await act(async () => resume());
  expect(button()).toHaveFocus();
});

it("左のツリーの「改善案」は、設定の回の状態を読み、回が動いていれば手順の文と件数を出す", async () => {
  const f = await setup();
  f.request.mockImplementation(async (url, init) => {
    const response = await f.requestApi(url, init);
    if (url !== "/api/settings") return response;
    const body = await response.json();
    const state = { ...body.improvement.state, running: true };
    state.progress = { step: "pick", done: 12, total: 40 };
    return Response.json({ ...body, improvement: { ...body.improvement, state } });
  });
  await f.open("/");
  expect(
    await screen.findByRole("button", {
      name: "改善案、会話から教訓を拾っています、12 / 40 件 · 30.00%",
    }),
  ).toBeInTheDocument();
});

it("分割ウィンドウごとに表示中の候補を集める", async () => {
  const controller = new BufferController({ url: "/conversations/c1" });
  await controller.openInNewSplit("horizontal", "/projects/p1", "none");
  expect(shownCandidates(controller)).toEqual([
    { key: "project:p1", splitId: "w2" },
    { key: "conversation:c1", splitId: "w1" },
  ]);
});

it("背景の分割ウィンドウの会話を読み込んでも、操作中の分割ウィンドウのストックの送り先とリカップの記憶を変えない", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000021";
  const c2 = "00000000000000000000000022";
  f.seedConversation(c1, "p", "会話1", "一行目");
  f.seedConversation(c2, "p", "会話2", "二行目");
  sessionStorage.setItem(
    "mantra:positions:v1:" + f.work,
    JSON.stringify({
      positions: [],
      screens: [],
      commands: [],
      jumps: [],
      rightWidth: 23,
      treeOpen: true,
      sideFiles: [],
      sideRatio: 0.5,
      window: {
        layout: {
          kind: "split",
          direction: "horizontal",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: "w2" },
          ],
        },
        focused: "w1",
        splits: [
          { id: "w1", url: "/conversations/" + c1, active: "main" },
          { id: "w2", url: "/conversations/" + c2, active: "main" },
        ],
      },
    }),
  );
  const release = f.pause("/api/conversations/" + c2);
  await f.open("/conversations/" + c1);
  const first = await screen.findByRole("region", { name: "会話1" });
  await waitFor(() => expect(within(first).getByText("一行目", { exact: true })).toBeVisible());
  const before = sessionStorage.getItem("mantra:recap:" + c1);
  release();
  const second = await screen.findByRole("region", { name: "会話2" });
  await waitFor(() => expect(within(second).getByText("二行目", { exact: true })).toBeVisible());
  const editor = first.querySelector<HTMLElement>(".cm-content")!;
  await act(async () => press(editor, "<Space>l"));
  await screen.findByRole("region", { name: "ストック: 会話1" });
  expect({
    recapBefore: before !== null,
    recap: sessionStorage.getItem("mantra:recap:" + c1),
    stock: screen.getByRole("region", { name: "ストック: 会話1" }) !== null,
  }).toEqual({
    recapBefore: true,
    recap: before,
    stock: true,
  });
});

it("（US-001）一覧で Space P を押すと登録の欄が開き、Esc で閉じると元の画面にフォーカスを戻す", async () => {
  const f = await setup();
  await f.open("/");
  await f.connect();
  const board = await screen.findByLabelText("一覧のボード");
  act(() => board.focus());
  press(board, "<Space>P");
  const target = await screen.findByRole("button", { name: "登録先のワークスペース" });
  expect(target).toHaveFocus();
  expect(screen.getByRole("textbox", { name: "プロジェクトのパス" })).toBeDisabled();
  press(target, "<Esc>");
  expect(screen.queryByRole("button", { name: "登録先のワークスペース" })).toBeNull();
  expect(board).toHaveFocus();
});

it("（US-001）キーの割り当ての画面では Space P と Space D で登録の欄も解除の窓も開かない", async () => {
  const f = await setup();
  await f.open("/settings?section=keymap");
  await f.connect();
  const row = await screen.findByRole("button", { name: "開く・実行するを編集" });
  act(() => row.focus());
  press(row, "<Space>P");
  expect(screen.queryByRole("button", { name: "登録先のワークスペース" })).toBeNull();
  press(row, "<Space>D");
  expect(screen.queryByRole("dialog", { name: "登録を解除する" })).toBeNull();
});

it("（US-001）ワークスペースが 1 つも無い画面では Space P で登録の欄を開かない", async () => {
  const f = await setup();
  f.sqlite.exec("DELETE FROM projects; DELETE FROM workspaces;");
  await f.open("/");
  expect(
    await screen.findByText("ワークスペースがありません。最初のワークスペースを作成してください。"),
  ).toBeVisible();
  const name = screen.getByRole("textbox", { name: "名前" });
  act(() => name.focus());
  press(name, "<Space>P");
  expect(screen.queryByRole("button", { name: "登録先のワークスペース" })).toBeNull();
});

it("（US-001）プロジェクトのボードで Space D を押すと、そのプロジェクトを選んだ状態で解除の窓が開く", async () => {
  const f = await setup();
  await f.open("/projects/p");
  await f.connect();
  const board = await screen.findByLabelText("予約のボード");
  act(() => board.focus());
  press(board, "<Space>D");
  const dialog = await screen.findByRole("dialog", { name: "登録を解除する" });
  await within(dialog).findAllByRole("option");
  expect(
    within(dialog)
      .getAllByRole("option")
      .map((option) => [
        option.textContent?.includes("予約"),
        option.getAttribute("aria-selected"),
      ]),
  ).toEqual([
    [true, "true"],
    [false, "false"],
  ]);
  expect(within(dialog).getByText("選んだ 1 件")).toBeVisible();
  press(within(dialog).getByRole("combobox"), "<Esc>");
  expect(screen.queryByRole("dialog", { name: "登録を解除する" })).toBeNull();
});

it("（US-001）設定のプロジェクトのタブで Space D を押すとそのプロジェクトが選ばれ、「全体」のタブでは選ばれない", async () => {
  const f = await setup();
  await f.open("/settings?project=p");
  await f.connect();
  const settings = await screen.findByRole("region", { name: "設定" });
  await within(settings).findByRole("tab", { name: "予約", selected: true });
  const agent = within(settings).getByRole("button", { name: /^エージェント$/ });
  act(() => agent.focus());
  press(agent, "<Space>D");
  const fromProjectTab = await screen.findByRole("dialog", { name: "登録を解除する" });
  await within(fromProjectTab).findAllByRole("option");
  expect(within(fromProjectTab).getByText("選んだ 1 件")).toBeVisible();
  press(within(fromProjectTab).getByRole("combobox"), "<Esc>");
  await waitFor(() => expect(agent).toHaveFocus());
  press(agent, "h");
  await waitFor(() =>
    expect(within(settings).getByRole("tab", { name: "全体", selected: true })).toBeVisible(),
  );
  press(document.activeElement as HTMLElement, "<Space>D");
  const fromGlobalTab = await screen.findByRole("dialog", { name: "登録を解除する" });
  await within(fromGlobalTab).findAllByRole("option");
  expect(within(fromGlobalTab).getByText("選んだ 0 件")).toBeVisible();
  press(within(fromGlobalTab).getByRole("combobox"), "<Esc>");
});

it("（US-001）会話の画面で入力欄を開いていたときは、Space P で入力欄を閉じて登録の欄を開き、書きかけは残る", async () => {
  const f = await setup();
  const c1 = "00000000000000000000000031";
  f.seedConversation(c1, "p", "会話1", "一行目");
  f.sqlite
    .prepare("INSERT INTO drafts(conversation_id,text,updated_at,updated_by) VALUES (?,?,1,'pc')")
    .run(c1, "書きかけ");
  await f.open("/conversations/" + c1);
  await f.connect();
  const region = await screen.findByRole("region", { name: "会話1" });
  const main = within(region).getByRole("textbox", { name: "バッファ" });
  act(() => main.focus());
  press(main, "i");
  const prompt = await screen.findByRole("textbox", { name: "指示" });
  expect(prompt.textContent).toBe("書きかけ");
  press(prompt, "<Esc>");
  press(prompt, "<C-w>k");
  expect(main).toHaveFocus();
  press(main, "<Space>P");
  const target = await screen.findByRole("button", { name: "登録先のワークスペース" });
  expect(target).toHaveFocus();
  expect(screen.queryByRole("textbox", { name: "指示" })).toBeNull();
  press(target, "<Esc>");
  expect(screen.queryByRole("button", { name: "登録先のワークスペース" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "指示" })).toBeNull();
  expect(main).toHaveFocus();
  press(main, "i");
  expect((await screen.findByRole("textbox", { name: "指示" })).textContent).toBe("書きかけ");
});

it("（US-001）左のツリーのプロジェクトの行にフォーカスして dd を押すと確認が出て、y でそのプロジェクトの登録が解除される", async () => {
  const f = await setup();
  await f.startWork();
  await f.open("/");
  await f.connect();
  const tree = await screen.findByRole("region", { name: "mantra" });
  const row = tree.querySelector<HTMLButtonElement>('[data-focus="project:p"]')!;
  act(() => row.focus());
  press(row, "dd");
  await waitFor(() =>
    expect(screen.getByLabelText("操作の確認").textContent).toBe(
      "プロジェクト「予約」の登録を解除しますか? AI を止める会話 1 件があります。 リポジトリのファイルは消しません。 (y / n)",
    ),
  );
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "y" });
  });
  await waitFor(() =>
    expect(
      f.sqlite.prepare("SELECT removed_at FROM projects WHERE id = 'p'").get() as {
        removed_at: number | null;
      },
    ).toEqual({ removed_at: expect.any(Number) }),
  );
  await waitFor(() => expect(tree.querySelector('[data-focus="project:p"]')).toBeNull());
});

it("（US-001）解除の窓で 2 つのプロジェクトを選んで Enter を押すと、選んだ件数と止まる会話の件数が確認に出て、y でまとめて登録が解除される", async () => {
  const f = await setup();
  await f.startWork();
  await f.open("/");
  await f.connect();
  const list = await screen.findByLabelText("一覧のボード");
  act(() => list.focus());
  press(list, "<Space>D");
  const dialog = await screen.findByRole("dialog", { name: "登録を解除する" });
  await within(dialog).findAllByRole("option");
  press(within(dialog).getByRole("combobox"), "<Tab><Down><Tab>");
  expect(within(dialog).getByText("選んだ 2 件")).toBeVisible();
  press(within(dialog).getByRole("combobox"), "<CR>");
  await waitFor(() =>
    expect(screen.getByLabelText("操作の確認").textContent).toBe(
      "選んだ 2 件のプロジェクトの登録を解除しますか? AI を止める会話 1 件があります。 リポジトリのファイルは消しません。 (y / n)",
    ),
  );
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "y" });
  });
  await waitFor(() => {
    const rows = f.sqlite
      .prepare("SELECT id, removed_at FROM projects WHERE id IN ('p', 'q') ORDER BY id")
      .all() as { id: string; removed_at: number | null }[];
    expect(rows.every((row) => typeof row.removed_at === "number")).toBe(true);
  });
  const tree = screen.getByRole("region", { name: "mantra" });
  await waitFor(() => expect(tree.querySelector('[data-focus="project:p"]')).toBeNull());
  expect(tree.querySelector('[data-focus="project:q"]')).toBeNull();
});

it("（US-062）会話の検索で Ctrl+v を押した後に所属を確かめ、確かめられなければ分割せずメッセージを出す", async () => {
  const f = await setup();
  const conversation = "00000000000000000000000041";
  f.seedConversation(conversation, "p", "検索の会話", "本文");
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  const list = screen.getByLabelText("一覧のボード");
  act(() => list.focus());
  await act(async () => press(list, "<Space>f"));
  const dialog = await screen.findByRole("dialog", { name: "会話を検索" });
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "検索の会話"));
  await waitFor(() =>
    expect(within(dialog).getByRole("option", { name: /検索の会話/ })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  f.move("p", f.other);
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。",
    ),
  );
  expect({
    workspace: sessionStorage.getItem("mantra:workspace"),
    path: window.location.pathname,
    splits: document.querySelectorAll("[data-split-window]").length,
  }).toEqual({ workspace: f.work, path: "/", splits: 1 });
});

it("（US-062）会話の検索の所属を確かめる要求が失敗したときは開く側に進み、確かめるのはモーダルを閉じた後で 1 回だけ", async () => {
  const f = await setup();
  const conversation = "00000000000000000000000042";
  f.seedConversation(conversation, "p", "検索の会話", "本文");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const containsUrls: string[] = [];
  const base = f.requestApi;
  f.request.mockImplementation(async (url, init) => {
    if (typeof url === "string" && url.startsWith(`/api/workspaces/${f.work}/contains?`)) {
      containsUrls.push(url);
      if (containsUrls.length === 1) {
        await pending;
        return Response.json({ error: { code: "internal", message: "失敗" } }, { status: 500 });
      }
    }
    return base(url, init);
  });
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  const list = screen.getByLabelText("一覧のボード");
  act(() => list.focus());
  await act(async () => press(list, "<Space>f"));
  const dialog = await screen.findByRole("dialog", { name: "会話を検索" });
  const search = within(dialog).getByRole("combobox");
  act(() => setEditorValue(search, "検索の会話"));
  await waitFor(() =>
    expect(within(dialog).getByRole("option", { name: /検索の会話/ })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await waitFor(() => expect(containsUrls).toHaveLength(1));
  expect({
    dialog: screen.queryByRole("dialog", { name: "会話を検索" }),
    splits: document.querySelectorAll("[data-split-window]").length,
  }).toEqual({ dialog: null, splits: 1 });
  await act(async () => release());
  await waitFor(() => expect(window.location.pathname).toBe("/conversations/" + conversation));
  const splits = [...document.querySelectorAll<HTMLElement>("[data-split-window]")];
  await waitFor(() =>
    expect(splits[0]!.contains(screen.getByRole("region", { name: /^検索の会話$/ }))).toBe(true),
  );
  expect({ splits: splits.length, firstContains: containsUrls[0] }).toEqual({
    splits: 2,
    firstContains: `/api/workspaces/${f.work}/contains?kind=conversation&target=${conversation}`,
  });
});
