import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { mutate } from "swr";
import { itemTexts, press } from "./items/item-window.test-support";
import { mountDesktop } from "./desktop";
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

function expectEmptyUsage(scope: Pick<typeof screen, "getAllByRole">) {
  const empty = scope.getAllByRole("option", { name: "直近 7 日に AI は動いていません" });
  expect(empty).toHaveLength(2);
  for (const item of empty) expect(item).toBeVisible();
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
    sessionStorage.setItem("sukuna:workspace", workspace);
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
          payload: { project_ids: [id], issue_ids: [], conversation_ids: [] },
        }),
      }),
    );
  return { ...f, requestApi: f.request, open, socket, connect, change, request, pause };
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
    expect([window.location.pathname, sessionStorage.getItem("sukuna:workspace")]).toEqual([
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
    sessionStorage.getItem("sukuna:workspace"),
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
  await waitFor(() => expect(document.title).toBe("(1) sukuna"));
  vi.useFakeTimers();
  f.awaitDecision("00000000000000000000000022", "p");
  f.awaitDecision("00000000000000000000000023", "q");
  await act(async () => f.hub.inbox(["00000000000000000000000022", "00000000000000000000000023"]));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  vi.useRealTimers();
  await waitFor(() => expect(document.title).toBe("(2) sukuna"));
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
  expect(screen.getByRole("button", { name: "ワークスペース" }).textContent).toBe("読書会");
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
    sessionStorage.getItem("sukuna:workspace"),
    loads() - before,
    screen.queryByRole("listbox", { name: "通知の一覧" }),
  ]).toEqual(["/", f.work, 1, null]);
  await act(async () => press(document.activeElement as HTMLElement, "<Space>u"));
  expect(screen.getByRole("listbox", { name: "通知の一覧" })).toHaveFocus();
});

async function chooseInSwitcher(text: string, kinds = 0) {
  await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  for (let count = 0; count < kinds; count++)
    await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  fireEvent.change(search, { target: { value: text } });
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
      sessionStorage.getItem("sukuna:workspace"),
      window.history.state?.sukunaDepth,
    ]).toEqual(["/", target ? f[target] : "all", 0]);
  },
);

it("（US-090）「すべてのワークスペース」の表示中にプロジェクトを選ぶと、表示先を変えずにそのプロジェクトの画面が開く", async () => {
  const f = await setup();
  await f.open("/", "all");
  await screen.findByRole("button", { name: "注文 を開閉" });
  await chooseInSwitcher("注文", 2);
  await waitFor(() => expect(window.location.pathname).toBe("/projects/q"));
  expect(sessionStorage.getItem("sukuna:workspace")).toBe("all");
});

it("（US-090）窓を開いた後に対象が別のワークスペースへ移っていたら、選んでも対象は開かず、エラーのメッセージが出る", async () => {
  const f = await setup();
  f.seedTargets();
  await f.open("/");
  await screen.findByRole("button", { name: "予約 を開閉" });
  await act(async () => press(screen.getByLabelText("一覧のボード"), "<Space>p"));
  const dialog = await screen.findByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "注文の会話" } });
  f.move("q", f.other);
  await act(async () => fireEvent.keyDown(within(dialog).getByRole("combobox"), { key: "Enter" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "! 選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。",
    ),
  );
  expect([window.location.pathname, sessionStorage.getItem("sukuna:workspace")]).toEqual([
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
  const titles = async () => {
    await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
    const dialog = await screen.findByRole("dialog", { name: "切り替える" });
    const options = await within(dialog).findAllByRole("option");
    return {
      search: within(dialog).getByRole("combobox"),
      titles: options.map((option) => option.querySelector(".flex-1")?.firstChild?.textContent),
    };
  };
  const inWork = await titles();
  await act(async () => fireEvent.keyDown(inWork.search, { key: "Tab" }));
  fireEvent.change(inWork.search, { target: { value: "個人" } });
  await act(async () => fireEvent.keyDown(inWork.search, { key: "Enter" }));
  await screen.findByText("プロジェクトはまだありません");
  const inPersonal = await titles();
  expect([inWork.titles[0], inPersonal.titles[0], new Set(inPersonal.titles.slice(1, 3))]).toEqual([
    "予約",
    "注文",
    new Set(["予約", "仕事"]),
  ]);
});

it.each([
  ["issue", "予約の issue"],
  ["プロジェクト", "予約"],
])(
  "表示先と同じワークスペースの%sが窓を開いた後に別のワークスペースへ移っていたら、今の画面のままエラーのメッセージが出る",
  async (_kind, query) => {
    const f = await setup();
    f.seedTargets();
    await f.open("/usage");
    expect(await screen.findByRole("listbox", { name: "利用量" })).toBeVisible();
    await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
    const dialog = await screen.findByRole("dialog", { name: "切り替える" });
    await within(dialog).findAllByRole("option");
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: query } });
    f.move("p", f.other);
    await act(async () =>
      fireEvent.keyDown(within(dialog).getByRole("combobox"), { key: "Enter" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "! 選んだ対象を開けませんでした。別のワークスペースに移ったか、消えています。",
      ),
    );
    expect([window.location.pathname, sessionStorage.getItem("sukuna:workspace")]).toEqual([
      "/usage",
      f.work,
    ]);
    await act(async () => press(document.activeElement as HTMLElement, "<Space>p"));
    expect(await screen.findByRole("dialog", { name: "切り替える" })).toBeVisible();
  },
);

it("表示先と同じワークスペースの対象を窓から選んだとき、開く前の所属の確かめが通信の失敗で終わっても、対象が無いとは扱わず表示先の確かめに任せる", async () => {
  const f = await setup();
  const { issue } = f.seedTargets();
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
  await chooseInSwitcher("予約の issue");
  await waitFor(() => expect(window.location.pathname).toBe("/issues/" + issue));
  expect([failed, sessionStorage.getItem("sukuna:workspace")]).toEqual([true, f.work]);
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
  await within(dialog).findAllByRole("option");
  const search = within(dialog).getByRole("combobox");
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  fireEvent.change(search, { target: { value: "別の所属" } });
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
  expect([window.location.pathname, sessionStorage.getItem("sukuna:workspace")]).toEqual([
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
  await act(async () => f.hub.inbox([], [], ["q"]));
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
      lines.indexOf("プロジェクトと issue ごとの利用量"),
    ),
  ).toEqual([
    "エージェントごとの利用量",
    "Claude Code  38  38  $1.50",
    "  会話  10  10  $1.00",
    "  サブエージェント  20  20  —",
    "  アプリの AI 呼び出し  8  8  $0.50",
    "    会話の題名  8  8  $0.50",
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
  expect(select().textContent).toBe("個人");
});

async function openField(name: RegExp) {
  const settings = await screen.findByRole("region", { name: "設定" });
  const row = await within(settings).findByRole("button", { name });
  act(() => row.focus());
  fireEvent.keyDown(row, { key: "Enter" });
}

it("sukuna のプロジェクトの選択肢には、表示中でないワークスペースのプロジェクトも出る", async () => {
  const f = await setup();
  await f.open("/settings");
  await act(async () => fireEvent.click(await screen.findByRole("tab", { name: "全体" })));
  await openField(/^sukuna のプロジェクト/);
  const menu = await screen.findByRole("menu", { name: "sukuna のプロジェクトの選択肢" });
  expect(
    within(menu)
      .getAllByRole("menuitemradio")
      .map((item) => item.textContent),
  ).toEqual(["選ばない", "予約", "注文"]);
});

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
  expect(screen.getByRole("button", { name: "ワークスペース" }).textContent).toBe("個人");
  expect(screen.queryAllByRole("alert")).toEqual([]);
});

it("同じ所属を確認中の数値欄は自動保存せず、確認が済むと元の編集位置に戻す", async () => {
  const f = await setup();
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^実装の同時実行/);
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "実装の同時実行" });
  fireEvent.change(input, { target: { value: "13" } });
  input.setSelectionRange(1, 1);
  const resume = f.pause("/api/workspaces");
  await f.change();
  expect(document.activeElement).toBe(document.body);
  await act(async () => resume());
  expect(input).toHaveFocus();
  expect([input.value, input.selectionStart]).toEqual(["13", 1]);
  expect(f.request.mock.calls.filter(([, init]) => init?.method === "PATCH")).toEqual([]);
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

it("全体設定のハーネスの入力は最後のプロジェクトが外れても値と選択範囲が残る", async () => {
  const f = await setup();
  await f.open("/settings");
  await f.connect();
  await openField(/^リポジトリ$/);
  const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "リポジトリ" });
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
  const tree = () => screen.getByRole("region", { name: "sukuna" });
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
  const tree = screen.getByRole("region", { name: "sukuna" });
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

it("別のプロジェクトが繰り返し出入りしても保存待ちの数値を再送せず、失敗を一度通知して書き直せる", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^実装の同時実行/);
  const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "実装の同時実行" });
  fireEvent.change(field(), { target: { value: "13" } });
  const save = pauseSave(f);
  press(field(), "<CR>");
  for (const destination of [f.personal, f.work, f.personal]) {
    f.move("q", destination);
    await f.change();
    if (destination === f.personal) await f.connect();
  }
  expect(field().readOnly).toBe(true);
  expect(field()).toHaveValue("13");
  press(field(), "<CR>");
  await act(async () => save.fail());
  expect(save.writes).toEqual([JSON.stringify({ implConcurrency: 13 })]);
  expect(screen.getByRole("alert").textContent).toBe("! 設定を修正してください。");
  expect(field()).toHaveValue("13");
  expect(field().readOnly).toBe(false);
  expect(field()).toHaveFocus();
});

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

it("全体設定の保存が遅れて失敗しても後から選んだ作成欄を閉じず、ハーネスの入力を残す", async () => {
  const f = await setup();
  await f.open("/settings");
  await f.connect();
  await openField(/^リポジトリ$/);
  const field = screen.getByRole("textbox", { name: "リポジトリ" });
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
    history.pushState({ sukunaDepth: 1, workspaceId: f.work }, "", "/usage");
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
  await openField(/^リポジトリ$/);
  const field = screen.getByRole("textbox", { name: "リポジトリ" });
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
  expect(screen.getByRole("textbox", { name: "リポジトリ" })).toHaveValue("x/y");
  expect(screen.getByRole("alert").textContent).toBe("! 設定を修正してください。");
});

it("同時実行の増分をまとめて保存する前に別のプロジェクトが外れても、元の値での再送を防いで失敗を通知する", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  const list = () => screen.getByRole("region", { name: "設定" });
  const row = () => within(list()).getByRole("button", { name: /^実装の同時実行/ });
  const save = pauseSave(f);
  act(() => row().focus());
  press(row(), "<C-a>");
  f.move("q", f.personal);
  await f.change();
  expect(row().closest(".pr-row")?.textContent).toBe("実装の同時実行  −6＋件まで");
  act(() => row().focus());
  press(row(), "<C-x><CR>");
  await act(async () => save.fail());
  expect(save.writes).toEqual([JSON.stringify({ implConcurrency: 6 })]);
  expect(screen.getByRole("alert").textContent).toBe("! 設定を修正してください。");
  expect(row().closest(".pr-row")?.textContent).toBe("実装の同時実行  −5＋件まで");
});

it.each(["ツリー", "設定"])("別の項目を経て登録を取り消すと%sの登録ボタンに戻る", async (scope) => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  const target = (name: string) =>
    within(screen.getByRole("region", { name: scope === "ツリー" ? "sukuna" : "設定" })).getByRole(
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
  ["/settings?project=p", "全体", "リポジトリ"],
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

it("保存中に隠した手入力の件数は、再構築後の失敗で元の表記を残し、ほかの入力を妨げない", async () => {
  const f = await setup();
  f.move("q", f.work);
  await f.open("/settings?project=p");
  await f.connect();
  await openField(/^実装の同時実行$/);
  const field = () => screen.getByRole("textbox", { name: "実装の同時実行" });
  fireEvent.change(field(), { target: { value: " １３ " } });
  const save = pauseSave(f);
  press(field(), "<CR>");
  fireEvent.click(screen.getByRole("tab", { name: "全体" }));
  f.move("q", f.personal);
  await f.change();
  await openField(/^リポジトリ$/);
  const repository = screen.getByRole("textbox", { name: "リポジトリ" });
  fireEvent.change(repository, { target: { value: "x/y" } });
  await act(async () => save.fail());
  expect(repository).toHaveFocus();
  expect(repository).toHaveValue("x/y");
  expect(screen.getByRole("alert").textContent).toBe("! 設定を修正してください。");
  press(repository, "<Esc>");
  await f.connect();
  f.move("q", f.work);
  await f.change();
  f.move("q", f.personal);
  await f.change();
  fireEvent.click(screen.getByRole("tab", { name: "予約" }));
  expect(field()).toHaveValue(" １３ ");
  expect(field()).toHaveAttribute("aria-invalid", "true");
  expect(field()).not.toHaveAttribute("readonly");
  expect(save.writes).toEqual([JSON.stringify({ implConcurrency: 13 })]);
  expect(screen.queryAllByRole("alert")).toEqual([]);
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
