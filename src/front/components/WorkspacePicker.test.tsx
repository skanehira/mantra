import { Tree } from "./tree";
import { inboxFixture } from "../lib/inbox.test-support";
import { fullMotion } from "./working-line";
import { workspaceTab } from "../lib/workspaces/store.test-support";
import { createWorkspaceApi } from "../lib/workspaces/api";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect, vi } from "vite-plus/test";
import { BufferController } from "../buffer/controller";
import { Layout } from "../buffer/Layout";
import { createWorkspaceStore, type WorkspaceDisplay } from "../lib/workspaces/store";
import { createProjectSettingsApi } from "../lib/project-settings-api";
import { attachScreenMessages } from "../shell/MessagesWindow";
import { ChooseWorkspace, registerWorkspaceControls } from "./WorkspacePicker";

import { Buffer } from "../buffer/Buffer";
import { ItemWindow } from "../items/ItemWindow";
import { Board } from "./board/Board";
const board = <Board label="一覧のボード" viewName="inbox" posKey="/:main:inbox" columns={[]} />;

function textWithoutIcons(element: Element | null | undefined) {
  if (!element) return null;
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll(".nf").forEach((icon) => icon.remove());
  return clone.textContent;
}

function pendingResult<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { resolve, reject, promise };
}

it.each(["再試行後に成功", "履歴で戻った後に失敗"])(
  "未選択画面で作成が%sしても、表示先を変えず、名前の編集と選択を再開できる",
  async (outcome) => {
    const spaces = [
      { id: "a", name: "仕事", projectIds: [] },
      { id: "b", name: "個人", projectIds: [] },
    ];
    const sending = pendingResult<(typeof spaces)[number]>();
    const create = vi.fn(() => sending.promise);
    const list = vi.fn(async () => spaces.slice());
    const retry = outcome === "再試行後に成功";
    if (retry) list.mockRejectedValueOnce(new Error("取得失敗"));
    const store = createWorkspaceStore({
      storage: { getItem: () => null, setItem: () => {} },
      display: () => {},
      api: { list, create, homeTerminal: async () => false, contains: async () => true },
    });
    await store.open("/");
    render(<ChooseWorkspace store={store} retry={() => void store.open("/")} />);
    fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
    const name = () => screen.getByRole("textbox", { name: "名前" });
    fireEvent.change(name(), { target: { value: "読書会" } });
    fireEvent.click(screen.getByRole("button", { name: "作成" }));
    if (retry) await act(async () => screen.getByRole("button", { name: "再試行" }).click());
    else await act(async () => store.open("/help"));
    fireEvent.click(screen.getByRole("button", { name: "作成" }));
    expect(create.mock.calls).toEqual([["読書会"]]);
    await act(async () => {
      if (retry) {
        const space = { id: "c", name: "読書会", projectIds: [] };
        spaces.push(space);
        sending.resolve(space);
      } else sending.reject(new Error("この名前は使用中です。"));
    });
    expect(name()).toBeEnabled();
    expect(store.snapshot().selected).toBeNull();
    fireEvent.keyDown(name(), { key: "Escape" });
    await act(async () => screen.getByRole("button", { name: "個人" }).click());
    expect(store.snapshot().selected?.name).toBe("個人");
  },
);

async function setup(beforeCreate?: () => Promise<void>) {
  const a = { id: "a", name: "仕事", projectIds: ["p"] };
  const b = { id: "b", name: "個人", projectIds: [] };
  const spaces = [a, b];
  const controller = new BufferController();
  const store = createWorkspaceStore({
    storage: { getItem: () => "a", setItem: () => {} },
    display: () => controller.closePrompt(),
    api: {
      list: async () => spaces.slice(),
      homeTerminal: async () => false,
      contains: async () => true,
      create: async (name) => {
        await beforeCreate?.();
        const space = { id: "c", name, projectIds: [] };
        spaces.push(space);
        return space;
      },
    },
  });
  await store.open("/");
  const request = vi.fn<typeof fetch>(async () =>
    Response.json({ entries: [], repository: false, status: "listed", truncated: false }),
  );
  registerWorkspaceControls(
    controller,
    store,
    createProjectSettingsApi(request),
    createWorkspaceApi(request),
  );
  const view = render(
    <Layout controller={controller} tree={<div>ツリー</div>} main={<div>一覧</div>} />,
  );
  return { store, controller, request, spaces, view };
}

it("（US-002）ワークスペースの選択と候補のアイコンは Nerd Font のグリフで描かれる", async () => {
  await setup();
  const toggle = screen.getByRole("button", { name: "ワークスペース" });
  const glyphs = (element: Element) =>
    [...element.querySelectorAll(".nf")].map((icon) => icon.textContent);
  const toggleGlyphs = glyphs(toggle);
  fireEvent.click(toggle);
  const choices = screen.getByRole("group", { name: "ワークスペースの候補" });
  const choiceGlyphs = (name: string) => glyphs(within(choices).getByRole("button", { name }));
  expect({
    toggle: toggleGlyphs,
    all: choiceGlyphs("すべてのワークスペース"),
    workspace: choiceGlyphs("仕事"),
    move: choiceGlyphs("登録済みのプロジェクトを移す"),
    remove: choiceGlyphs("このワークスペースを削除"),
  }).toEqual({
    toggle: ["\uEBD2", "\uEAB4"],
    all: ["\uEACD"],
    workspace: ["\uEBD2"],
    move: ["\uEA9C"],
    remove: ["\uEA81"],
  });
});

it("ツリーを閉じてもステータス行に現在名を残し、Space w で候補を開いて選べる", async () => {
  const { controller, store } = await setup();
  act(() => controller.toggleTree());
  expect(screen.getByRole("status").textContent).toBe("NORMAL仕事");
  const entry = controller.entries().find((row) => row.keys === "<Space>w");
  if (!entry?.to || !("action" in entry.to)) throw new Error("Space w がありません");
  const { action } = entry.to;
  await act(async () => controller.run(action));
  const current = screen.getByRole("button", { pressed: true });
  expect(current).toHaveFocus();
  fireEvent.keyDown(current, { key: "j" });
  const next = screen.getByRole("button", { name: "個人" });
  expect(next).toHaveFocus();
  await act(async () => next.click());
  expect([store.snapshot().selected?.id, controller.snapshot().treeOpen]).toEqual(["b", false]);
});
it("登録先の確定までパスを補完せず、入力後にワークスペースを作成してもパスと表示先を保つ", async () => {
  const { controller, store, request } = await setup();
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  expect(target).toHaveFocus();
  expect(screen.getByRole("status").textContent).toBe("NORMAL表示中 仕事");
  expect(screen.getByPlaceholderText("登録先を確定すると入力できます")).toBeDisabled();
  expect(request.mock.calls).toEqual([]);
  await act(async () => {
    fireEvent.keyDown(target, { key: "Tab" });
  });
  const path = screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" });
  expect(path).toHaveFocus();
  expect(screen.getByRole("button", { name: "登録する" })).toBeDisabled();
  await act(async () => controller.replacePromptText("/work/new"));
  expect(screen.getByRole("button", { name: "登録する" })).toBeEnabled();
  fireEvent.click(target);
  expect(screen.getByRole("button", { name: "登録する" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  expect(screen.getByRole("status").textContent).toBe("INSERT表示中 仕事");
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), { target: { value: "読書会" } });
  await act(async () => screen.getByRole("button", { name: "作成" }).click());
  expect(textWithoutIcons(target)).toBe("読書会");
  expect(path.value).toBe("/work/new");
  expect(store.snapshot().selected?.id).toBe("a");
  expect(screen.getByRole("status").textContent).toBe("INSERT表示中 仕事");
});

it("確認とワークスペース作成の入力を重ねず、y を入力しても取り下げない", async () => {
  const { controller } = await setup();
  const withdraw = vi.fn();
  const confirm = () =>
    controller.confirm("取り下げますか?", { window: "main", view: "inbox", line: 0 }, withdraw);
  act(() => {
    confirm();
  });
  fireEvent.click(screen.getByRole("button", { name: "ワークスペース" }));
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  const name = screen.getByRole("textbox", { name: "名前" });
  expect(controller.snapshot().confirmation).toBeNull();
  act(() => {
    confirm();
  });
  fireEvent.keyDown(name, { key: "y" });
  expect([withdraw.mock.calls, screen.getByRole("status").textContent]).toEqual([[], "INSERT仕事"]);
  fireEvent.keyDown(name, { key: "Escape" });
  expect(screen.getByRole("status").textContent).toBe("NORMAL仕事");
});
it("作成待ちに別の画面を開いたら候補のみを追加し表示先を変更しない", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { store } = await setup(() => pending);
  fireEvent.click(screen.getByRole("button", { name: "ワークスペース" }));
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), { target: { value: "読書会" } });
  fireEvent.click(screen.getByRole("button", { name: "作成" }));
  await act(async () => store.navigate("/help", () => {}));
  await act(async () => release());
  expect([store.snapshot().spaces.map((s) => s.name), store.snapshot().selected?.name]).toEqual([
    ["仕事", "個人", "読書会"],
    "仕事",
  ]);
});
it("別の所属の保存中と登録先の選び直し中は、入力を保って送信を止める", async () => {
  const { store, controller, request } = await setup();
  let fail!: (error: Error) => void;
  const pending = new Promise<string>((_, reject) => {
    fail = reject;
  });
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => fireEvent.keyDown(target, { key: "Enter" }));
  await act(async () => controller.replacePromptText("/repo"));
  const saving = store.save("a", () => pending);
  await act(async () => controller.submitPrompt("/repo"));
  expect(controller.snapshot().notice).toEqual({
    kind: "error",
    message: "登録か移動の保存中です。保存後にもう一度お試しください。",
  });
  const path = screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" });
  expect(path.value).toBe("/repo");
  await act(async () => {
    fail(new Error("移動できませんでした。"));
    await expect(saving).rejects.toThrow("移動できませんでした。");
  });
  fireEvent.click(target);
  await act(async () => controller.submitPrompt("/repo", true));
  expect([request.mock.calls.filter((args) => args[0] === "/api/projects"), path.value]).toEqual([
    [],
    "/repo",
  ]);
  fireEvent.keyDown(target, { key: "Escape" });
  expect(screen.getByRole("button", { name: "登録する" })).toBeEnabled();
});

it("移動の保存中は登録欄を開かず、保存後に操作し直すよう知らせる", async () => {
  const { store, controller, spaces } = await setup();
  const saving = store.save("b", async () => {
    spaces[0] = { ...spaces[0], projectIds: [] };
    spaces[1] = { ...spaces[1], projectIds: ["p"] };
    return "p";
  });
  act(() => controller.options.workspace?.register());
  const { prompt, notice } = controller.snapshot();
  await act(async () => saving);
  expect([store.snapshot().selected?.id, prompt, notice]).toEqual([
    "b",
    null,
    { kind: "error", message: "登録か移動の保存中です。保存後にもう一度お試しください。" },
  ]);
});
it("別タブから同じ所属に追加されても登録先とパスを保ち、表示を切り替えたときに破棄する", async () => {
  const { store, controller, spaces, request } = await setup();
  act(() => controller.options.workspace?.register());
  fireEvent.click(screen.getByRole("button", { name: "登録先のワークスペース" }));
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  await act(async () => controller.replacePromptText("/work/new"));
  spaces[0] = { ...spaces[0], projectIds: ["p", "another"] };
  await act(async () =>
    store.receive({
      topic: "inbox",
      type: "changed",
      seq: 1,
      payload: { project_ids: ["another"] },
    }),
  );
  expect([
    textWithoutIcons(screen.getByRole("button", { name: "登録先のワークスペース" })),
    screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" }).value,
    request.mock.calls.filter(([path]) => path === "/api/projects"),
  ]).toEqual(["個人", "/work/new", []]);
  await act(async () => store.select("b"));
  expect(controller.snapshot().prompt).toBeNull();
});

it("作成の失敗直後は名前を残し、画面移動で閉じて再度 Space w を押したら候補から始める", async () => {
  const { controller } = await setup(async () => {
    throw new Error("この名前は使用中です。");
  });
  await act(async () => controller.run("workspace.select"));
  const create = () =>
    fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  create();
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), { target: { value: "読書会" } });
  await act(async () => screen.getByRole("button", { name: "作成" }).click());
  expect(screen.getByRole("alert").textContent).toBe("この名前は使用中です。");
  expect(screen.getByRole("textbox", { name: "名前" })).toHaveValue("読書会");
  act(() => {
    controller.changeScreen("/help");
  });
  await act(async () => controller.run("workspace.select"));
  expect(screen.getByRole("button", { pressed: true })).toHaveFocus();
  create();
  expect(screen.getByRole("textbox", { name: "名前" })).toHaveValue("");
  expect(screen.queryByRole("alert")).toBeNull();
});

async function reloadingForm(
  beforeCreate?: () => Promise<void>,
  main = <div>一覧</div>,
  right?: React.ReactNode,
) {
  const spaces = [
    { id: "a", name: "仕事", projectIds: ["p", "q"] },
    { id: "b", name: "個人", projectIds: [] },
  ];
  const request = vi.fn<typeof fetch>(async () =>
    Response.json({ entries: [], repository: false, status: "listed", truncated: false }),
  );
  const api = createProjectSettingsApi(request);
  let controller: BufferController;
  let controls: ReturnType<typeof registerWorkspaceControls>;
  let messages: ReturnType<typeof attachScreenMessages>;
  let ui: ReturnType<typeof render>;
  const list = vi.fn(async () => spaces.slice());
  const store = createWorkspaceStore({
    storage: { getItem: () => "a", setItem: () => {} },
    api: {
      list,
      homeTerminal: async () => false,
      contains: async () => true,
      create: async (name) => {
        await beforeCreate?.();
        const space = { id: "c", name, projectIds: [] };
        spaces.push(space);
        return space;
      },
    },
    display(next) {
      const draft = next?.sameScreen ? controls.take() : undefined;
      const history = messages?.history();
      controls?.();
      messages?.stop();
      controller?.closePrompt();
      ui?.unmount();
      if (!next) return;
      controller = new BufferController();
      messages = attachScreenMessages(controller, () => 0, next, history);
      controls = registerWorkspaceControls(
        controller,
        store,
        api,
        createWorkspaceApi(request),
        draft,
      );
      ui = render(
        <Layout controller={controller} tree={<div>ツリー</div>} main={main} right={right} />,
      );
    },
  });
  await store.open("/");
  return {
    store,
    spaces,
    list,
    request,
    controller: () => controller,
    async drop(this: void, project: string) {
      spaces[0] = {
        ...spaces[0]!,
        projectIds: spaces[0]!.projectIds.filter((id) => id !== project),
      };
      const before = controller;
      await act(async () => store.reconnect());
      expect(controller).not.toBe(before);
    },
  };
}

it.each(["失敗", "配信と競合"])(
  "作成後の候補取得が%sしても、登録先に作成した名前を表示し、その ID と入力済みのパスを送る",
  async (result) => {
    const { store, request, controller, list, spaces, drop } = await reloadingForm();
    act(() => controller().options.workspace?.register());
    const target = () => screen.getByRole("button", { name: "登録先のワークスペース" });
    fireEvent.click(target());
    await act(async () => screen.getByRole("button", { name: "個人" }).click());
    await act(async () => controller().replacePromptText("/work/new"));
    fireEvent.click(target());
    fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
    fireEvent.change(screen.getByRole("textbox", { name: "名前" }), {
      target: { value: "読書会" },
    });
    const first = pendingResult<typeof spaces>();
    if (result === "失敗") list.mockRejectedValueOnce(new Error("取得失敗"));
    else list.mockReturnValueOnce(first.promise);
    await act(async () => screen.getByRole("button", { name: "作成" }).click());
    if (result === "配信と競合") {
      const latest = pendingResult<typeof spaces>();
      list.mockReturnValueOnce(latest.promise);
      let refresh: ReturnType<typeof store.receive>;
      act(() => {
        refresh = store.receive({
          topic: "inbox",
          type: "changed",
          seq: 1,
          payload: { project_ids: [] },
        });
      });
      await act(async () => first.resolve(spaces.slice()));
      expect(textWithoutIcons(target())).toBe("読書会");
      await act(async () => {
        latest.resolve(spaces.slice());
        await refresh;
      });
    }
    expect(textWithoutIcons(target())).toBe("読書会");
    expect(store.snapshot().selected?.name).toBe("仕事");
    await drop("q");
    expect(textWithoutIcons(target())).toBe("読書会");
    await act(async () => screen.getByRole("button", { name: "登録する" }).click());
    expect(
      request.mock.calls.filter(([url]) => url === "/api/projects").map(([, init]) => init?.body),
    ).toEqual([JSON.stringify({ path: "/work/new", workspaceId: "c" })]);
  },
);

it("所属の再確認で登録先が消えたら、ボタンでもキーでもその先に登録できない", async () => {
  const { store, controller, spaces, request } = await reloadingForm();
  act(() => controller().options.workspace?.register());
  fireEvent.click(screen.getByRole("button", { name: "登録先のワークスペース" }));
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  await act(async () => controller().replacePromptText("/work/new"));
  spaces.pop();
  await act(async () => store.refresh());
  expect(screen.getByRole("button", { name: "登録する" })).toBeDisabled();
  await act(async () => controller().submitPrompt("/work/new"));
  expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toEqual([]);
});

it("同じ一覧で別のプロジェクトが外れたら登録先と未送信のパスを保ち、取り消すと復元しない", async () => {
  const { store, spaces, request, controller } = await reloadingForm();
  act(() => controller().options.workspace?.register());
  fireEvent.click(screen.getByRole("button", { name: "登録先のワークスペース" }));
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  await act(async () => controller().replacePromptText("/work/new"));
  const path = () => screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" });
  path().setSelectionRange(1, 5);
  spaces[0] = { ...spaces[0]!, projectIds: ["q"] };
  spaces[1] = { ...spaces[1]!, projectIds: ["p"] };
  await act(async () =>
    store.receive({ topic: "inbox", type: "changed", seq: 1, payload: { project_ids: ["p"] } }),
  );
  expect([
    textWithoutIcons(screen.getByRole("button", { name: "登録先のワークスペース" })),
    screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" }).value,
    request.mock.calls.filter(([path]) => path === "/api/projects"),
  ]).toEqual(["個人", "/work/new", []]);
  expect(screen.getByRole("textbox", { name: "プロジェクトのパス" })).toHaveFocus();
  expect([path().selectionStart, path().selectionEnd]).toEqual([1, 5]);
  expect(screen.getByRole("button", { name: "登録する" })).toBeEnabled();
  act(() => controller().closePrompt());
  spaces[0] = { ...spaces[0]!, projectIds: [] };
  await act(async () => store.refresh());
  expect(controller().snapshot().prompt).toBeNull();
});

it("登録の送信前後に別プロジェクトが外れても一度だけ送り、失敗の理由と入力を残す", async () => {
  const { request, controller, drop } = await reloadingForm();
  act(() => controller().options.workspace?.register());
  fireEvent.click(screen.getByRole("button", { name: "登録先のワークスペース" }));
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  await act(async () => controller().replacePromptText("/work/new"));
  let finish!: (response: Response) => void;
  request.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "登録する" }));
  await drop("p");
  expect(screen.getByRole("button", { name: "登録する" })).toBeDisabled();
  await act(async () => controller().submitPrompt("/work/new"));
  await act(async () =>
    finish(Response.json({ error: { message: "パスがありません: /work/new" } }, { status: 400 })),
  );
  await drop("q");
  expect([
    textWithoutIcons(screen.getByRole("button", { name: "登録先のワークスペース" })),
    screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" }).value,
    screen.getByRole("alert").textContent,
    request.mock.calls
      .filter(([path]) => path === "/api/projects")
      .map(([, options]) => options?.body),
  ]).toEqual([
    "個人",
    "/work/new",
    "/work/new: パスがありません: /work/new",
    [JSON.stringify({ path: "/work/new", workspaceId: "b" })],
  ]);
  expect(screen.getByRole("button", { name: "登録する" })).toBeEnabled();
});

it.each(["登録先のワークスペース", "ワークスペース"])(
  "%s で作成を送信し、送信中と失敗後に別プロジェクトが外れても再試行で作成先を選ぶ",
  async (label) => {
    let fail!: (error: Error) => void;
    const creating = vi
      .fn(async () => {})
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            fail = reject;
          }),
      );
    const { controller, drop, store } = await reloadingForm(creating);
    const register = label === "登録先のワークスペース";
    if (register) {
      act(() => controller().options.workspace?.register());
      await act(async () =>
        fireEvent.keyDown(screen.getByRole("button", { name: label }), { key: "Enter" }),
      );
      await act(async () => controller().replacePromptText("/work/new"));
    }
    fireEvent.click(screen.getByRole("button", { name: label }));
    fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
    const input = () => screen.getByRole("textbox", { name: "名前" });
    fireEvent.change(input(), { target: { value: "読書会" } });
    fireEvent.click(screen.getByRole("button", { name: "作成" }));
    await drop("p");
    expect(screen.getByRole("button", { name: "作成" })).toBeDisabled();
    if (register) expect(screen.getByRole("button", { name: "登録する" })).toBeDisabled();
    await act(async () => fail(new Error("この名前は使用中です。")));
    await drop("q");
    expect(input()).toHaveValue("読書会");
    expect(screen.getByRole("alert").textContent).toBe("この名前は使用中です。");
    fireEvent.change(input(), { target: { value: "読書会2" } });
    await act(async () => screen.getByRole("button", { name: "作成" }).click());
    expect([
      creating.mock.calls,
      textWithoutIcons(screen.getByRole("button", { name: label })),
      store.snapshot().selected?.name,
    ]).toEqual([[[], []], "読書会2", register ? "仕事" : "読書会2"]);
    if (register)
      expect(
        screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" }).value,
      ).toBe("/work/new");
  },
);

it("初回の選択を閉じるとショートカットの案内を出さず、候補を開くボタンに戻す", async () => {
  const { store } = await setup();
  const ui = render(<ChooseWorkspace store={store} retry={vi.fn()} />);
  const button = ui.container.querySelector("button")!;
  fireEvent.keyDown(screen.getByRole("button", { name: "仕事" }), { key: "Escape" });
  expect(button).toHaveFocus();
  expect(textWithoutIcons(button.parentElement)).toBe("ワークスペース選んでください");
});

it("登録先の確定前に表示先の候補を閉じると、元の登録先に戻って確定と取り消しができる", async () => {
  const { controller } = await setup();
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  const menu = screen.getByRole("button", { name: "ワークスペース" });
  fireEvent.click(menu);
  fireEvent.keyDown(screen.getByRole("button", { pressed: true }), { key: "Escape" });
  expect(target).toHaveFocus();
  expect(screen.getByRole("status").textContent).toBe("NORMAL表示中 仕事");
  act(() => menu.focus());
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("button", { pressed: true }));
  expect(target).toHaveFocus();
  await act(async () => fireEvent.keyDown(target, { key: "Enter" }));
  const path = screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" });
  expect(path).toHaveFocus();
  fireEvent.keyDown(path, { key: "Escape" });
  expect(controller.snapshot().prompt).toBeNull();
});

it("作成欄への入力中にボードを読み終えてもフォーカスを保ち、ボードを選んだら作成をやめる", async () => {
  const { controller, view } = await setup();
  fireEvent.click(screen.getByRole("button", { name: "ワークスペース" }));
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  const name = screen.getByRole("textbox", { name: "名前" });
  expect(name).toHaveFocus();
  view.rerender(<Layout controller={controller} tree={<div>ツリー</div>} main={board} />);
  expect(name).toHaveFocus();
  const main = screen.getByLabelText("一覧のボード");
  act(() => main.focus());
  expect(screen.getByRole("button", { name: "ワークスペース", expanded: false })).toBeEnabled();
  expect(screen.getByRole("status").textContent).toBe("NORMAL仕事");
});

it("登録欄を残したまま主のウィンドウへ戻ると、そちらの確認に答えられる", async () => {
  const { controller, view } = await setup();
  view.rerender(<Layout controller={controller} tree={<div>ツリー</div>} main={board} />);
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => fireEvent.keyDown(target, { key: "Enter" }));
  const path = screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" });
  expect(path).toHaveFocus();
  const main = screen.getByLabelText("一覧のボード");
  act(() => main.focus());
  expect(main).toHaveFocus();
  const withdraw = vi.fn();
  act(() => {
    controller.confirm("取り下げますか?", controller.context("main"), withdraw);
  });
  await act(async () => fireEvent.keyDown(main, { key: "y" }));
  expect(withdraw.mock.calls).toEqual([[]]);
  expect(target).toBeEnabled();
});

it("登録先で送信中の名前を左上から重ねて送れず、成功したら登録先だけに反映する", async () => {
  const pending = pendingResult<void>();
  const send = vi.fn(() => pending.promise);
  const { controller, store } = await setup(send);
  act(() => controller.options.workspace?.register());
  const submit = (label: string, text: string) => {
    fireEvent.click(screen.getByRole("button", { name: label }));
    fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
    const input = screen
      .getAllByRole("textbox", { name: "名前" })
      .find((field) => !field.hasAttribute("disabled"))!;
    fireEvent.change(input, { target: { value: text } });
    fireEvent.submit(input.closest("form")!);
  };
  submit("登録先のワークスペース", "読書会");
  submit("ワークスペース", " 読書会 ");
  expect(send.mock.calls).toEqual([[]]);
  await act(async () => pending.resolve());
  expect(textWithoutIcons(screen.getByRole("button", { name: "登録先のワークスペース" }))).toBe(
    "読書会",
  );
  expect(store.snapshot().selected?.name).toBe("仕事");
});

it("左上の案内は表示先を選ぶキーの変更と無効化に追従する", async () => {
  const { controller } = await setup();
  let notify!: () => void;
  let disabled = false;
  controller.options.keymap = {
    subscribe: (changed) => {
      notify = changed;
      return () => {};
    },
    save: vi.fn(),
    load: async () => ({
      version: 1,
      entries: [
        { context: "normal", keys: "<Space>w", to: null },
        {
          context: "normal",
          keys: "<Space>p",
          to: disabled ? null : { action: "workspace.select" },
        },
      ],
    }),
  };
  let stop!: () => void;
  await act(async () => {
    stop = controller.start();
  });
  const label = () =>
    textWithoutIcons(screen.getByRole("button", { name: "ワークスペース" }).parentElement);
  expect(label()).toBe("ワークスペースSpace p仕事");
  disabled = true;
  await act(async () => notify());
  expect(label()).toBe("ワークスペース仕事");
  stop();
});

it("所属から別のプロジェクトが外れたら Vim の検索履歴を引き継がない", async () => {
  const { drop } = await reloadingForm(
    undefined,
    <Buffer onReady={() => {}} side="main" lines={[{ kind: "text", text: "顧客" }]} />,
  );
  const search = () => {
    const buffer = document.querySelector(".cm-content")!;
    fireEvent.keyDown(buffer, { key: "/" });
    return document.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
  };
  const input = search();
  input.value = "client-abc-123";
  fireEvent.keyUp(input, { key: "3" });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 13, which: 13 });
  const recall = () => {
    const field = search();
    fireEvent.keyDown(field, { key: "ArrowUp", keyCode: 38, which: 38 });
    fireEvent.keyUp(field, { key: "ArrowUp", keyCode: 38, which: 38 });
    return field.value;
  };
  expect(document.querySelector(".cm-vim-panel input")).toBeNull();
  await drop("q");
  expect(recall()).toBe("");
});

it("登録先の初回確定前に一覧を操作して戻っても、選んだらパスの入力に移る", async () => {
  const { controller, view } = await setup();
  view.rerender(<Layout controller={controller} tree={<div>ツリー</div>} main={board} />);
  act(() => controller.options.workspace?.register());
  act(() => screen.getByLabelText("一覧のボード").focus());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  act(() => target.focus());
  fireEvent.click(target);
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  expect(screen.getByRole("textbox", { name: "プロジェクトのパス" })).toHaveFocus();
});

it("登録ボタンへ Tab で移ったまま別のプロジェクトが外れても、登録ボタンに戻る", async () => {
  const { controller, drop } = await reloadingForm();
  act(() => controller().options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => fireEvent.keyDown(target, { key: "Enter" }));
  await act(async () => controller().replacePromptText("/work/new"));
  const submit = () => screen.getByRole("button", { name: "登録する" });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "プロジェクトのパス" }), { key: "Tab" });
  expect(submit()).toHaveFocus();
  await drop("q");
  expect(submit()).toHaveFocus();
  expect(screen.getByRole("status").textContent).toBe("NORMAL表示中 仕事");
});

it("登録先を確定した後は、表示先の選択を取り消すと直前に操作した登録先ボタンへ戻る", async () => {
  const { controller } = await setup();
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => fireEvent.keyDown(target, { key: "Enter" }));
  const menu = screen.getByRole("button", { name: "ワークスペース" });
  act(() => target.focus());
  act(() => menu.focus());
  fireEvent.click(menu);
  fireEvent.keyDown(screen.getByRole("button", { pressed: true }), { key: "Escape" });
  expect(target).toHaveFocus();
  expect(screen.getByRole("status").textContent).toBe("NORMAL表示中 仕事");
});

it("登録先を確定した後に別のプロジェクトが外れても、選び直している登録先と主のウィンドウの操作を保つ", async () => {
  const { controller, drop } = await reloadingForm(undefined, board);
  act(() => controller().options.workspace?.register());
  const target = () => screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => fireEvent.keyDown(target(), { key: "Enter" }));
  act(() => target().focus());
  await drop("q");
  expect(target()).toHaveFocus();
  act(() => controller().focus("main"));
  await drop("p");
  expect(screen.getByLabelText("一覧のボード")).toHaveFocus();
});

it("登録先で確定前に移動した候補は、再表示されても同じ候補のまま確定してパスへ移る", async () => {
  const { controller, drop, spaces } = await reloadingForm();
  act(() => controller().options.workspace?.register());
  const target = () => screen.getByRole("button", { name: "登録先のワークスペース" });
  fireEvent.keyDown(target(), { key: "ArrowDown" });
  fireEvent.keyDown(screen.getByRole("button", { pressed: true }), { key: "j" });
  spaces.splice(1, 0, { id: "c", name: "読書会", projectIds: [] });
  await drop("q");
  expect(textWithoutIcons(target())).toBe("仕事");
  const personal = screen.getByRole("button", { name: "個人" });
  expect(personal).toHaveFocus();
  await act(async () => personal.click());
  expect(textWithoutIcons(target())).toBe("個人");
  expect(screen.getByRole("textbox", { name: "プロジェクトのパス" })).toHaveFocus();
  fireEvent.click(target());
  fireEvent.keyDown(screen.getByRole("button", { pressed: true }), { key: "k" });
  spaces.splice(1, 1);
  await drop("p");
  expect(screen.getByRole("button", { name: "個人" })).toHaveFocus();
});

it("表示先の作成を開くボタンに戻り、作成欄のキャンセルも再表示後にそのまま押せる", async () => {
  const { controller, drop } = await reloadingForm();
  act(() => controller().options.workspace?.register());
  const menu = () => screen.getByRole("button", { name: "ワークスペース" });
  fireEvent.click(menu());
  fireEvent.keyDown(screen.getByRole("button", { pressed: true }), { key: "k" });
  fireEvent.keyDown(screen.getByRole("button", { name: "すべてのワークスペース" }), { key: "k" });
  await drop("q");
  const create = screen.getByRole("button", { name: "ワークスペースを作成" });
  expect(create).toHaveFocus();
  fireEvent.click(create);
  const cancel = () => screen.getByRole("button", { name: "キャンセル" });
  act(() => cancel().focus());
  await drop("p");
  expect(cancel()).toHaveFocus();
  fireEvent.click(cancel());
  expect(screen.getByRole("button", { name: "仕事" })).toHaveFocus();
});

it("登録先を選び直すときは再表示後も作成ボタンに戻り、作成するとパスの編集に戻る", async () => {
  const { controller, drop } = await reloadingForm();
  act(() => controller().options.workspace?.register());
  const target = () => screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => fireEvent.keyDown(target(), { key: "Enter" }));
  fireEvent.click(target());
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), { target: { value: "読書会" } });
  const save = () => screen.getByRole("button", { name: "作成" });
  act(() => save().focus());
  await drop("q");
  expect(save()).toHaveFocus();
  await act(async () => save().click());
  expect(textWithoutIcons(target())).toBe("読書会");
  expect(screen.getByRole("textbox", { name: "プロジェクトのパス" })).toHaveFocus();
});

it("表示先の候補を復元してから一覧を操作したら、未確定の登録先に引き戻さない", async () => {
  const { controller, drop } = await reloadingForm(undefined, board);
  act(() => controller().options.workspace?.register());
  fireEvent.click(screen.getByRole("button", { name: "ワークスペース" }));
  fireEvent.keyDown(screen.getByRole("button", { pressed: true }), { key: "j" });
  await drop("q");
  expect(screen.getByRole("button", { name: "個人" })).toHaveFocus();
  const main = screen.getByLabelText("一覧のボード");
  act(() => main.focus());
  expect(main).toHaveFocus();
});

function openMoveDialog() {
  const menu = screen.getByRole("button", { name: "ワークスペース" });
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("button", { name: "登録済みのプロジェクトを移す" }));
  return {
    menu,
    source: screen.getByRole("combobox", { name: "移動元" }),
    submit: screen.getByRole("button", { name: "ここに移す" }),
  };
}

it("選んだ移動元の候補だけを表示し、行のフォーカスと選択を分け、移動元を替えると選択を外す", async () => {
  const { request, spaces, store } = await setup();
  spaces.push({ id: "c", name: "書籍", projectIds: [] });
  await act(async () => store.refresh());
  const { menu, source, submit } = openMoveDialog();
  expect(source).toHaveFocus();
  expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual([
    "選んでください",
    "個人",
    "書籍",
  ]);
  expect([request.mock.calls, screen.queryAllByRole("radio")]).toEqual([[], []]);
  expect(submit).toBeDisabled();
  request.mockResolvedValueOnce(
    Response.json({
      projects: [
        { id: "p1", name: "shop", colorIndex: 0 },
        { id: "p2", name: "notes", colorIndex: 1 },
      ],
    }),
  );
  await act(async () => fireEvent.change(source, { target: { value: "b" } }));
  expect(screen.getByRole("group", { name: "移すプロジェクト 2 件" })).toBeVisible();
  const shop = screen.getByRole("radio", { name: "shop" });
  const notes = screen.getByRole("radio", { name: "notes" });
  act(() => shop.focus());
  expect(submit).toBeDisabled();
  fireEvent.keyDown(shop, { key: "j" });
  expect(notes).toHaveFocus();
  expect(notes).toBeChecked();
  expect(submit).toBeEnabled();
  request.mockResolvedValueOnce(Response.json({ projects: [] }));
  await act(async () => fireEvent.change(source, { target: { value: "c" } }));
  expect(source).toHaveFocus();
  expect(
    screen.getByText("移せるプロジェクトはありません。移動元を選び直してください。"),
  ).toBeVisible();
  expect(submit).toBeDisabled();
  fireEvent.keyDown(source, { key: "Escape" });
  expect(menu).toHaveFocus();
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    "/api/workspaces/b/projects",
    "/api/workspaces/c/projects",
  ]);
});

it("選び直し前の応答や閉じた後の失敗を捨て、移動元の削除を候補取得で先に知ればすぐ所属を再確認する", async () => {
  const { store, list, request, api, personal, work, other, move } = await workspaceScreen("work");
  const pending = pendingResult<Response>();
  const old = pendingResult<Response>();
  request.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error("失敗"));
  const { source } = openMoveDialog();
  fireEvent.change(source, { target: { value: personal } });
  fireEvent.change(source, { target: { value: "" } });
  await act(async () => fireEvent.change(source, { target: { value: personal } }));
  await act(async () => old.resolve(await request("/api/workspaces/" + personal + "/projects")));
  expect(screen.getByRole("alert").textContent).toBe(
    "候補を取得できませんでした。移動元を選び直してください。",
  );
  expect(screen.queryAllByRole("radio")).toEqual([]);
  request.mockReturnValueOnce(pending.promise);
  fireEvent.change(source, { target: { value: personal } });
  fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  const next = openMoveDialog();
  list.mockClear();
  move("q", work);
  await api.remove(store.snapshot().spaces.find((space) => space.id === personal)!);
  await act(async () =>
    pending.resolve(await request("/api/workspaces/" + personal + "/projects")),
  );
  expect([list.mock.calls, screen.queryByRole("alert")]).toEqual([[], null]);
  expect(next.source).toHaveFocus();
  await act(async () => fireEvent.change(next.source, { target: { value: personal } }));
  expect([list.mock.calls, store.snapshot().spaces, screen.queryByRole("dialog")]).toEqual([
    [[]],
    [
      { id: work, name: "仕事", projectIds: ["p", "q"] },
      { id: other, name: "別の所属", projectIds: [] },
    ],
    null,
  ]);
});

it("同じ画面を作り直しても移動候補を保ち、取り消すと現在名にフォーカスを戻す", async () => {
  const { drop, request } = await reloadingForm(undefined, board);
  const { source } = openMoveDialog();
  request.mockResolvedValueOnce(
    Response.json({ projects: [{ id: "item", name: "注文", colorIndex: 0 }] }),
  );
  await act(async () => fireEvent.change(source, { target: { value: "b" } }));
  fireEvent.click(screen.getByRole("radio", { name: "注文" }));
  await drop("q");
  expect(screen.getByRole("radio", { name: "注文" })).toBeChecked();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "移動元" }), { key: "Escape" });
  expect(screen.getByRole("button", { name: "ワークスペース" })).toHaveFocus();
});

it("ツリーを閉じ、検索の欄を閉じてボードに戻って移動を取り消すと、ボードでキーを受け付ける", async () => {
  const { controller } = await reloadingForm(undefined, board);
  const user = userEvent.setup();
  const main = screen.getByLabelText("一覧のボード");
  act(() => controller().toggleTree());
  await user.keyboard("/order");
  const search = screen.getByRole("textbox", { name: "検索" });
  await user.click(main);
  expect(search).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(main).toHaveFocus();
  await user.keyboard(" w");
  await user.click(screen.getByRole("button", { name: "登録済みのプロジェクトを移す" }));
  expect(screen.getByRole("combobox", { name: "移動元" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(main).toHaveFocus();
  await user.keyboard("/");
  expect(screen.getByRole("textbox", { name: "検索" })).toHaveValue("");
});

it("コマンド行を開いたままボードを押すとコマンド行にフォーカスが戻り、閉じてから検索に切り替えても入力できる", async () => {
  await reloadingForm(undefined, board);
  const user = userEvent.setup();
  const main = screen.getByLabelText("一覧のボード");
  await user.keyboard(":old");
  await user.click(main);
  const command = screen.getByRole("textbox", { name: "コマンド" });
  expect(command).toHaveFocus();
  expect(command).toHaveValue("old");
  await user.keyboard("{Escape}");
  await user.keyboard("?order");
  expect(screen.getByRole("textbox", { name: "検索" })).toHaveValue("order");
});

it("ツリーを閉じて右から移動を開き、画面が作り直されてから取り消すと、新しい右のウィンドウに戻る", async () => {
  const { controller, drop } = await reloadingForm(
    undefined,
    board,
    <ItemWindow
      side="right"
      name="詳細"
      lines={[{ kind: "text", text: "予約" }]}
      onReady={() => {}}
    />,
  );
  const user = userEvent.setup();
  act(() => {
    controller().toggleTree();
    controller().focus("right");
  });
  await user.keyboard(" w");
  await user.click(screen.getByRole("button", { name: "登録済みのプロジェクトを移す" }));
  await drop("q");
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(screen.getByRole("listbox", { name: "詳細" })).toHaveFocus();
});

it("移動元の所属が変われば選択を破棄し、無関係の候補更新では選択を保つ", async () => {
  const { store, spaces, request } = await setup();
  const { source, submit } = openMoveDialog();
  request.mockResolvedValueOnce(
    Response.json({ projects: [{ id: "p2", name: "shop", colorIndex: 0 }] }),
  );
  await act(async () => fireEvent.change(source, { target: { value: "b" } }));
  const row = screen.getByRole("radio", { name: "shop" });
  act(() => row.focus());
  fireEvent.click(row);
  spaces.push({ id: "c", name: "読書", projectIds: [] });
  await act(async () => store.refresh());
  expect(submit).toBeEnabled();
  spaces[1] = { ...spaces[1]!, projectIds: ["new"] };
  await act(async () => store.refresh());
  expect(source).toHaveFocus();
  expect([screen.queryAllByRole("radio"), (source as HTMLSelectElement).value]).toEqual([[], ""]);
  expect(submit).toBeDisabled();
});

async function workspaceScreen(initial: Parameters<typeof workspaceTab>[0]) {
  const tab = await workspaceTab(initial);
  const controller = new BufferController();
  registerWorkspaceControls(controller, tab.store, createProjectSettingsApi(tab.request), tab.api);
  render(<Layout controller={controller} tree={<div>ツリー</div>} main={board} />);
  return { ...tab, controller };
}

function confirmDelete() {
  fireEvent.click(screen.getByRole("button", { name: "ワークスペース" }));
  fireEvent.click(screen.getByRole("button", { name: "このワークスペースを削除" }));
  return screen.getByLabelText("操作の確認");
}

it("コマンドから削除に移ると対象を示し、取り消した後はコマンドの続きを打てる", async () => {
  const { request } = await workspaceScreen("other");
  const user = userEvent.setup();
  await user.keyboard(":hel");
  expect(screen.getByRole("textbox", { name: "コマンド" })).toHaveValue("hel");
  await user.click(screen.getByRole("button", { name: "ワークスペース" }));
  await user.click(screen.getByRole("button", { name: "このワークスペースを削除" }));
  expect(screen.getByRole("heading", { name: "「別の所属」を削除しますか?" })).toBeVisible();
  expect(screen.getByLabelText("操作の確認").textContent).toBe(
    "「別の所属」を削除しますか? 登録中のプロジェクトはありません。 (y / n)",
  );
  await user.keyboard("n:p");
  expect(screen.getByRole("textbox", { name: "コマンド" })).toHaveValue("help");
  expect(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toEqual([]);
});

it("主のウィンドウでコマンド行を開いたままツリーの「＋」から登録欄を開き、Esc で「＋」ボタンにフォーカスが戻る", async () => {
  const { view, controller } = await setup();
  const { store } = inboxFixture();
  await act(async () =>
    view.rerender(
      <Layout
        controller={controller}
        tree={
          <Tree
            store={store}
            route={{ kind: "home" }}
            motion={fullMotion}
            schedule={() => () => {}}
            terminals={{ open: async () => {} }}
          />
        }
        main={board}
      />,
    ),
  );
  act(() => controller.openCommand());
  const command = screen.getByRole("textbox", { name: "コマンド" });
  expect(command).toHaveFocus();
  const registerButton = screen.getByRole("button", { name: "プロジェクトを登録する" });
  act(() => registerButton.focus());
  expect(registerButton).toHaveFocus();
  act(() => {
    fireEvent.click(registerButton);
  });
  const target = await screen.findByRole("button", { name: "登録先のワークスペース" });
  expect(target).toHaveFocus();
  fireEvent.keyDown(target, { key: "Escape" });
  expect(registerButton).toHaveFocus();
});

it("ツリーでワークスペースの削除確認に n と答えると、主のウィンドウではなくツリーに戻る", async () => {
  const { controller } = await workspaceScreen("other");
  const workspaceButton = screen.getByRole("button", { name: "ワークスペース" });
  const treeFocus = vi.fn(() => {
    workspaceButton.focus();
  });
  act(() => {
    controller.registerWindow("tree", {
      focus: treeFocus,
      lines: () => [],
      position: () => ({ line: 0, column: 0, topLine: 0 }),
      place: () => {},
      view: "tree",
      name: "ツリー",
      posKey: "tree",
      url: "/",
      scrollCursor: () => {},
    });
  });
  act(() => controller.openCommand());
  act(() => {
    controller.focus("tree");
  });
  treeFocus.mockClear();
  act(() => workspaceButton.focus());
  fireEvent.click(workspaceButton);
  fireEvent.click(screen.getByRole("button", { name: "このワークスペースを削除" }));
  expect(screen.getByLabelText("操作の確認")).toBeVisible();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "n" });
  expect({
    active: controller.snapshot().active,
    treeFocused: treeFocus.mock.calls.length,
    confirmation: controller.snapshot().confirmation,
  }).toEqual({ active: "tree", treeFocused: 1, confirmation: null });
});

it("検索から削除に移って y で確定し、確認の後に対象へプロジェクトが移っていたら削除されずにメッセージ行に案内を出す", async () => {
  const tab = await workspaceScreen("other");
  const user = userEvent.setup();
  await user.keyboard("/shop");
  expect(screen.getByRole("textbox", { name: "検索" })).toHaveValue("shop");
  const confirmation = confirmDelete();
  expect(confirmation).toBeVisible();
  tab.move("p", tab.other);
  await user.keyboard("y");
  expect(screen.getByRole("alert").textContent).toBe(
    "! 「別の所属」には登録中のプロジェクトが 1 件あります。ほかのワークスペースへ移すか、登録を解除してから削除してください。",
  );
  expect(tab.request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
});

it("検索から登録に移ると削除中の案内が見え、検索を開き直すと入力した語が残る", async () => {
  const { controller, store } = await workspaceScreen("personal");
  const user = userEvent.setup();
  await user.keyboard("?shop");
  const pending = pendingResult<void>();
  const removal = store.remove(store.snapshot().selected!, () => pending.promise);
  act(() => controller.options.workspace?.register());
  expect(screen.getByRole("alert").textContent).toBe(
    "! ワークスペースを削除中です。削除後にもう一度お試しください。",
  );
  await user.keyboard("?");
  expect(screen.getByRole("textbox", { name: "検索" })).toHaveValue("shop");
  await act(async () => {
    pending.resolve();
    await removal;
  });
});

it("（US-001）登録中のプロジェクトがあるワークスペースは、画面から削除できず、確認を出さずに移すか登録を解除するよう案内が出る", async () => {
  const { controller, store, request, personal } = await workspaceScreen("personal");
  fireEvent.click(screen.getByRole("button", { name: "ワークスペース" }));
  fireEvent.click(screen.getByRole("button", { name: "このワークスペースを削除" }));
  expect([
    controller.snapshot().confirmation,
    screen.getByRole("alert").textContent,
    request.mock.calls.filter(([, init]) => init?.method === "DELETE"),
    store.snapshot().selected,
  ]).toEqual([
    null,
    "! 「個人」には登録中のプロジェクトが 1 件あります。ほかのワークスペースへ移すか、登録を解除してから削除してください。",
    [],
    { id: personal, name: "個人", projectIds: ["q"] },
  ]);
});

it("（US-001）空のワークスペースは名前を確認して削除でき、取り消せば何も変わらず、確認中にプロジェクトが移ってきたら確認を閉じて案内を出す", async () => {
  const tab = await workspaceScreen("other");
  const { controller, store, request, other } = tab;
  const confirmation = confirmDelete();
  expect(confirmation.textContent).toBe(
    "「別の所属」を削除しますか? 登録中のプロジェクトはありません。 (y / n)",
  );
  expect(screen.getByRole("heading", { name: "「別の所属」を削除しますか?" })).toBeVisible();
  fireEvent.keyDown(confirmation, { key: "n" });
  expect(controller.snapshot().confirmation).toBeNull();
  confirmDelete();
  tab.move("p", other);
  await act(async () => store.refresh());
  expect([
    controller.snapshot().confirmation,
    screen.getByRole("alert").textContent,
    request.mock.calls.filter(([, init]) => init?.method === "DELETE"),
  ]).toEqual([
    null,
    "! 「別の所属」には登録中のプロジェクトが 1 件あります。ほかのワークスペースへ移すか、登録を解除してから削除してください。",
    [],
  ]);
  expect(store.snapshot().selected).toEqual({ id: other, name: "別の所属", projectIds: ["p"] });
});

it("削除の確認を開く前からの y の自動反復は確認を閉じ、削除を送らない", async () => {
  const { controller, request, store, other } = await workspaceScreen("other");
  confirmDelete();
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "y", repeat: true }));
  expect([
    controller.snapshot().confirmation,
    request.mock.calls.filter(([, init]) => init?.method === "DELETE"),
    store.snapshot().selected?.id,
  ]).toEqual([null, [], other]);
});

it("空の所属の削除を y で確定すると本文なしで送り、別の所属先を自動で開かずに表示先の名前を選び直させる", async () => {
  const { request, other, store, work, personal } = await workspaceScreen("other");
  const confirmation = confirmDelete();
  expect(confirmation.textContent).toBe(
    "「別の所属」を削除しますか? 登録中のプロジェクトはありません。 (y / n)",
  );
  await act(async () => fireEvent.keyDown(confirmation, { key: "y" }));
  expect(
    request.mock.calls
      .filter(([, init]) => init?.method === "DELETE")
      .map(([url, init]) => [url, init?.method, init?.body]),
  ).toEqual([["/api/workspaces/" + other, "DELETE", undefined]]);
  expect(store.snapshot()).toEqual({
    spaces: [
      { id: work, name: "仕事", projectIds: ["p"] },
      { id: personal, name: "個人", projectIds: ["q"] },
    ],
    selected: null,
    failed: false,
    deleted: true,
  });
});

it("削除の応答とその後の所属確認を待つ間、登録を始めようとすると削除中の案内を出す", async () => {
  const { controller, store, api, list } = await workspaceScreen("other");
  const target = store.snapshot().selected!;
  const pending = pendingResult<void>();
  const checking = pendingResult<void>();
  const removal = store.remove(target, async () => {
    await api.remove(target);
    await pending.promise;
  });
  const register = () => {
    act(() => controller.options.workspace?.register());
    expect(screen.getByRole("alert").textContent).toBe(
      "! ワークスペースを削除中です。削除後にもう一度お試しください。",
    );
    expect(controller.snapshot().prompt).toBeNull();
  };
  register();
  list.mockImplementationOnce(async () => {
    await checking.promise;
    return api.list();
  });
  await act(async () => {
    controller.update({ notice: null });
    pending.resolve();
  });
  expect(store.snapshot().selected).toBeNull();
  register();
  await act(async () => {
    checking.resolve();
    await removal;
  });
});

it("表示中の所属が削除されたら候補が 1 件でも選び直しを求め、移動と削除の操作を出さない", async () => {
  const { store, spaces, view } = await setup();
  view.unmount();
  spaces.shift();
  await act(async () => store.refresh());
  render(<ChooseWorkspace store={store} retry={() => {}} />);
  expect(
    screen.getByText("表示中のワークスペースが削除されました。表示先を選び直してください。"),
  ).toBeVisible();
  expect(screen.getAllByRole("button").map((b) => textWithoutIcons(b))).toEqual([
    "選んでください",
    "すべてのワークスペース",
    "個人",
    "＋ ワークスペースを作成",
  ]);
});

it("通知のワークスペースが切り替えの途中で削除されたと分かったら、名前を選ぶ画面に削除されていることを出す", async () => {
  const { store, spaces, view } = await setup();
  view.unmount();
  spaces.splice(1, 1);
  await act(async () => store.openNotification("b", "/conversations/c", "n"));
  render(<ChooseWorkspace store={store} retry={() => {}} />);
  expect([
    screen.getByRole("alert").textContent,
    screen.queryByText("表示中のワークスペースが削除されました。表示先を選び直してください。"),
  ]).toEqual(["通知のワークスペースは削除されています。通知の一覧から開き直してください。", null]);
});

it("（US-001）ワークスペースが 1 つも無いと、閉じられない作成の欄だけが出て、作成するとその空の一覧が開く", async () => {
  const spaces: { id: string; name: string; projectIds: string[] }[] = [];
  const screens: (WorkspaceDisplay | null)[] = [];
  const store = createWorkspaceStore({
    storage: { getItem: () => null, setItem: () => {} },
    display: (screen) => screens.push(screen),
    api: {
      list: async () => spaces.slice(),
      homeTerminal: async () => false,
      contains: async () => true,
      create: async (name) => {
        const space = { id: "c", name, projectIds: [] };
        spaces.push(space);
        return space;
      },
    },
  });
  await store.open("/");
  render(<ChooseWorkspace store={store} retry={() => {}} />);
  const name = screen.getByRole("textbox", { name: "名前" });
  fireEvent.keyDown(name, { key: "Escape" });
  expect([
    screen.getByText("ワークスペースがありません。最初のワークスペースを作成してください。"),
    screen.getAllByRole("button").map((button) => textWithoutIcons(button)),
    screen.getByRole("textbox", { name: "名前" }),
  ]).toEqual([expect.anything(), ["作成"], name]);
  expect(name).toHaveFocus();
  fireEvent.change(name, { target: { value: "読書会" } });
  await act(async () => screen.getByRole("button", { name: "作成" }).click());
  expect(screens.at(-1)).toEqual({
    space: { id: "c", name: "読書会", projectIds: [] },
    url: "/",
    reset: true,
  });
});

it.each([
  { label: "登録先のワークスペース", refresh: "成功" },
  { label: "ワークスペース", refresh: "失敗" },
  { label: "登録先のワークスペース", refresh: "配信の一覧が逆順で失敗" },
])(
  "$label の作成応答前に削除された所属先は選ばない（応答後の再取得は$refresh）",
  async ({ label, refresh }) => {
    const { controller, store, request, requestApi, api, deliver, work, list, selection } =
      await workspaceScreen("work");
    const register = label === "登録先のワークスペース";
    const target = () => screen.getByRole("button", { name: label });
    if (register) {
      act(() => controller.options.workspace?.register());
      await act(async () => fireEvent.keyDown(target(), { key: "Enter" }));
      await act(async () => controller.replacePromptText("/work/new"));
    }
    fireEvent.click(target());
    fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
    fireEvent.change(screen.getByRole("textbox", { name: "名前" }), {
      target: { value: "読書会" },
    });
    const pending = pendingResult<void>();
    request.mockImplementationOnce(async (url, init) => {
      const response = await requestApi(url, init);
      await pending.promise;
      return response;
    });
    await act(async () => screen.getByRole("button", { name: "作成" }).click());
    const reversed = refresh === "配信の一覧が逆順で失敗";
    const first = pendingResult<Awaited<ReturnType<typeof api.list>>>();
    if (reversed) list.mockReturnValueOnce(first.promise);
    let checking: ReturnType<typeof deliver>;
    await act(async () => {
      checking = deliver();
      if (!reversed) await checking;
    });
    const spaces = reversed ? await api.list() : store.snapshot().spaces;
    const created = spaces.find((space) => space.name === "読書会")!;
    await api.remove(created);
    await act(async () => deliver());
    if (reversed) {
      await act(async () => {
        first.resolve(spaces);
        await checking;
      });
      expect(store.snapshot().spaces).toEqual(spaces.filter(({ id }) => id !== created.id));
    }
    if (refresh !== "成功") list.mockRejectedValueOnce(new Error("取得失敗"));
    await act(async () => pending.resolve());
    expect([selection(), store.snapshot().selected?.id]).toEqual([work, work]);
    if (refresh !== "成功")
      expect(screen.getByRole("alert").textContent).toBe(
        "! 作成したワークスペースを確認できませんでした。選び直してから、もう一度お試しください。",
      );
    if (register) {
      expect(screen.getByPlaceholderText("登録先を確定すると入力できます")).toBeDisabled();
      expect(screen.getByRole("button", { name: "登録する" })).toBeDisabled();
      await act(async () => controller.submitPrompt("/work/new"));
      expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toEqual([]);
      await act(async () => fireEvent.keyDown(target(), { key: "Enter" }));
      expect(
        screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" }).value,
      ).toBe("/work/new");
    }
    expect(
      request.mock.calls.filter(
        ([url, init]) => url === "/api/workspaces" && init?.method === "POST",
      ),
    ).toHaveLength(1);
  },
);

it("表示先を選ぶ前に作成した名前が消えたら、再試行で作成を繰り返さず最新の候補を表示する", async () => {
  const { api, request, list } = await workspaceTab("work");
  const store = createWorkspaceStore({
    storage: { getItem: () => null, setItem: () => {} },
    display: () => {},
    api: {
      ...api,
      list,
      async create(name) {
        const created = await api.create(name);
        await api.remove(created);
        return created;
      },
    },
  });
  await store.open("/");
  render(<ChooseWorkspace store={store} retry={() => void store.open("/")} />);
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), { target: { value: "読書会" } });
  await act(async () => screen.getByRole("button", { name: "作成" }).click());
  expect(screen.getByRole("alert").textContent).toBe(
    "作成したワークスペースを確認できませんでした。選び直してから、もう一度お試しください。再試行",
  );
  request.mockClear();
  await act(async () => screen.getByRole("button", { name: "再試行" }).click());
  expect(request.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    ["/api/workspaces", "GET"],
  ]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "仕事" })).toBeVisible();
});

it("空の登録先が別タブで削除されたら選び直すまで入力を止め、パスを戻す", async () => {
  const { controller, store, request, api, other, deliver, list } = await workspaceScreen("work");
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  fireEvent.click(target);
  await act(async () => screen.getByRole("button", { name: "別の所属" }).click());
  await act(async () => controller.replacePromptText("/work/new"));
  await api.remove(store.snapshot().spaces.find((space) => space.id === other)!);
  const pending = pendingResult<void>();
  list.mockImplementationOnce(async () => {
    await pending.promise;
    return api.list();
  });
  let checking: ReturnType<typeof deliver>;
  act(() => {
    checking = deliver();
  });
  const submit = screen.getByRole("button", { name: "登録する" });
  expect(submit).toBeDisabled();
  await act(async () => controller.submitPrompt("/work/new"));
  await act(async () => {
    pending.resolve();
    await checking;
  });
  expect(screen.getByPlaceholderText("登録先を確定すると入力できます")).toBeDisabled();
  expect(target).toHaveFocus();
  await act(async () => fireEvent.keyDown(target, { key: "Enter" }));
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" }).value).toBe(
    "/work/new",
  );
  expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toEqual([]);
});

it("移動を確定したときだけ選択した移動元を指定し、競合なら所属を再確認してエラーを出す", async () => {
  const { list, request } = await reloadingForm();
  const { source, submit } = openMoveDialog();
  request
    .mockResolvedValueOnce(
      Response.json({ projects: [{ id: "item", name: "shop", colorIndex: 0 }] }),
    )
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: "conflict", message: "所属が変わりました。" } },
        { status: 409 },
      ),
    );
  await act(async () => fireEvent.change(source, { target: { value: "b" } }));
  const radio = screen.getByRole("radio", { name: "shop" });
  fireEvent.keyDown(radio, { key: "Enter" });
  expect(radio).toBeChecked();
  expect(request).toHaveBeenCalledTimes(1);
  list.mockClear();
  await act(async () => submit.click());
  expect([request.mock.calls[1], list.mock.calls]).toEqual([
    [
      "/api/projects/item",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: '{"workspaceId":"a","expectedWorkspaceId":"b"}',
      },
    ],
    [[]],
  ]);
  expect(screen.getByRole("alert").textContent).toBe("! 所属が変わりました。");
});

it("登録欄を開いたままでも左上で削除を確認でき、取り消すとパスを保つ", async () => {
  const { controller, spaces, store } = await setup();
  spaces[0] = { ...spaces[0]!, projectIds: [] };
  await act(async () => store.refresh());
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => fireEvent.keyDown(target, { key: "Enter" }));
  await act(async () => controller.replacePromptText("/work/new"));
  const menu = screen.getByRole("button", { name: "ワークスペース" });
  act(() => menu.focus());
  fireEvent.click(menu);
  fireEvent.click(screen.getByRole("button", { name: "このワークスペースを削除" }));
  const confirm = screen.getByLabelText("操作の確認");
  fireEvent.keyDown(confirm, { key: "Escape" });
  const path = screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" });
  expect(path.value).toBe("/work/new");
  expect(path).toHaveFocus();
});

it("登録のパスは複数行で入力でき、IME変換中のEnterでは登録も補完もしない", async () => {
  const { controller, request } = await setup();
  act(() => controller.options.workspace?.register());
  await act(async () =>
    fireEvent.keyDown(screen.getByRole("button", { name: "登録先のワークスペース" }), {
      key: "Enter",
    }),
  );
  const path = screen.getByRole("textbox", { name: "プロジェクトのパス" });
  fireEvent.change(path, { target: { value: "j k / test\npath" } });
  fireEvent.keyDown(path, { key: "Enter", isComposing: true });
  expect(path).toHaveValue("j k / test\npath");
  expect(request.mock.calls.filter((args) => args[0] === "/api/projects")).toEqual([]);
  fireEvent.keyDown(path, { key: "Escape" });
  expect(controller.snapshot().prompt).toBeNull();
});

it("ツリーのボタンで Space w の選択を取り消すと元の操作先を保ち、ワークスペースからも下へ移れる", async () => {
  const { view, controller } = await setup();
  const { store } = inboxFixture();
  await act(async () =>
    view.rerender(
      <Layout
        controller={controller}
        tree={
          <Tree
            store={store}
            route={{ kind: "home" }}
            motion={fullMotion}
            schedule={() => () => {}}
            terminals={{ open: async () => {} }}
          />
        }
        main={board}
      />,
    ),
  );
  const settings = screen.getByRole("button", { name: "設定" });
  act(() => settings.focus());
  fireEvent.keyDown(settings, { key: " " });
  expect(screen.getByLabelText("続けて押せるキー")).toHaveTextContent("ワークスペースを選ぶ");
  fireEvent.keyDown(settings, { key: "w" });
  const chosen = screen.getByRole("button", { pressed: true });
  expect(chosen).toHaveFocus();
  fireEvent.keyDown(chosen, { key: "Escape" });
  expect(settings).toHaveFocus();
  const home = screen.getByRole("button", { name: "一覧" });
  act(() => home.focus());
  fireEvent.keyDown(home, { key: "Tab", shiftKey: true });
  const workspace = screen.getByRole("button", { name: "ワークスペース" });
  expect(workspace).toHaveFocus();
  fireEvent.keyDown(workspace, { key: "Enter" });
  fireEvent.keyDown(screen.getByRole("button", { pressed: true }), { key: "Escape" });
  expect(workspace).toHaveFocus();
  fireEvent.keyDown(workspace, { key: "w", ctrlKey: true });
  fireEvent.keyDown(workspace, { key: "l" });
  const main = screen.getByLabelText("一覧のボード");
  expect(main).toHaveFocus();
  fireEvent.keyDown(main, { key: "w", ctrlKey: true });
  fireEvent.keyDown(main, { key: "h" });
  expect(workspace).toHaveFocus();
  fireEvent.keyDown(workspace, { key: "j" });
  expect(home).toHaveFocus();
});

it("補完を閉じたまま所属の再確認を終え、入力を変えて候補を入れると案内とモードが操作先に従う", async () => {
  const { controller, request, drop } = await reloadingForm();
  request.mockImplementation(async () =>
    Response.json({
      entries: [{ name: "shop", repository: true }],
      repository: false,
      status: "listed",
      truncated: false,
    }),
  );
  act(() => controller().options.workspace?.register());
  await act(async () =>
    fireEvent.keyDown(screen.getByRole("button", { name: "登録先のワークスペース" }), {
      key: "Enter",
    }),
  );
  const path = () => screen.getByRole<HTMLInputElement>("textbox", { name: "プロジェクトのパス" });
  await act(async () => fireEvent.change(path(), { target: { value: "~/s" } }));
  expect(screen.getByRole("option")).toBeVisible();
  expect(screen.getByText("Esc 候補を閉じる")).toBeVisible();
  fireEvent.keyDown(path(), { key: "Escape" });
  expect(screen.queryByRole("option")).toBeNull();
  await drop("q");
  expect(path()).toHaveFocus();
  expect(path()).toHaveValue("~/s");
  expect(screen.queryByRole("option")).toBeNull();
  await act(async () => fireEvent.change(path(), { target: { value: "~/sh" } }));
  fireEvent.keyDown(path(), { key: "Enter" });
  expect(path()).toHaveValue("~/shop/");
  expect(screen.getByText("Enter 登録する Shift+Enter 改行 Esc キャンセル")).toBeVisible();
  fireEvent.keyDown(path(), { key: "Tab" });
  const submit = screen.getByRole("button", { name: "登録する" });
  expect(submit).toHaveFocus();
  expect(screen.getByRole("status").textContent).toBe("NORMAL表示中 仕事");
  fireEvent.keyDown(submit, { key: "Tab", shiftKey: true });
  expect(path()).toHaveFocus();
  expect(screen.getByRole("status").textContent).toBe("INSERT表示中 仕事");
});

it.each(["登録先のワークスペース", "ワークスペース"])(
  "所属の再確認で %s の作成中の文字選択を戻す",
  async (name) => {
    const { controller, drop } = await reloadingForm();
    if (name === "登録先のワークスペース") act(() => controller().options.workspace?.register());
    fireEvent.click(screen.getByRole("button", { name }));
    fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
    const box = () => screen.getByRole<HTMLInputElement>("textbox", { name: "名前" });
    fireEvent.change(box(), { target: { value: "book club" } });
    box().setSelectionRange(1, 4);
    await drop("q");
    expect(box()).toHaveFocus();
    expect(box()).toHaveValue("book club");
    expect([box().selectionStart, box().selectionEnd]).toEqual([1, 4]);
  },
);

it("左上の候補の先頭で「すべてのワークスペース」を選ぶと、チェックを付けて移動と削除を出さず、作成したら新しい空の一覧に切り替える", async () => {
  const { store } = await setup();
  const toggle = screen.getByRole("button", { name: "ワークスペース" });
  fireEvent.click(toggle);
  const choices = screen.getByRole("group", { name: "ワークスペースの候補" });
  expect(
    within(choices)
      .getAllByRole("button")
      .map((button) => textWithoutIcons(button)),
  ).toEqual([
    "すべてのワークスペース",
    "仕事✓",
    "個人",
    "＋ ワークスペースを作成",
    "登録済みのプロジェクトを移す",
    "このワークスペースを削除",
  ]);
  await act(async () =>
    within(choices).getByRole("button", { name: "すべてのワークスペース" }).click(),
  );
  expect([store.snapshot().selected, textWithoutIcons(toggle)]).toEqual([
    { id: "all", name: "すべてのワークスペース", projectIds: ["p"] },
    "すべてのワークスペース",
  ]);
  fireEvent.click(toggle);
  expect(
    within(screen.getByRole("group", { name: "ワークスペースの候補" }))
      .getAllByRole("button")
      .map((button) => [textWithoutIcons(button), button.getAttribute("aria-pressed")]),
  ).toEqual([
    ["すべてのワークスペース✓", "true"],
    ["仕事", "false"],
    ["個人", "false"],
    ["＋ ワークスペースを作成", null],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), { target: { value: "読書会" } });
  await act(async () => screen.getByRole("button", { name: "作成" }).click());
  expect(store.snapshot().selected).toEqual({ id: "c", name: "読書会", projectIds: [] });
});

it("「すべてのワークスペース」という名前は作成欄で送る前に使用中として断り、入力を残す", async () => {
  const create = vi.fn();
  const store = createWorkspaceStore({
    storage: { getItem: () => null, setItem: () => {} },
    display: () => {},
    api: {
      list: async () => [
        { id: "a", name: "仕事", projectIds: [] },
        { id: "b", name: "個人", projectIds: [] },
      ],
      create,
      homeTerminal: async () => false,
      contains: async () => true,
    },
  });
  await store.open("/");
  render(<ChooseWorkspace store={store} retry={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "ワークスペースを作成" }));
  fireEvent.change(screen.getByRole("textbox", { name: "名前" }), {
    target: { value: " すべてのワークスペース " },
  });
  await act(async () => screen.getByRole("button", { name: "作成" }).click());
  expect([
    screen.getByRole("alert").textContent,
    screen.getByRole<HTMLInputElement>("textbox", { name: "名前" }).value,
    create.mock.calls,
  ]).toEqual(["この名前は使用中です。", " すべてのワークスペース ", []]);
});

it("保存した選択のない新しいタブでは「すべて」を選ばずに候補の先頭に置き、フォーカスは最初のワークスペースに置き、選ぶと全プロジェクトを表示する", async () => {
  const screens: (WorkspaceDisplay | null)[] = [];
  const store = createWorkspaceStore({
    storage: { getItem: () => null, setItem: () => {} },
    display: (next) => screens.push(next),
    api: {
      list: async () => [
        { id: "a", name: "仕事", projectIds: ["p"] },
        { id: "b", name: "個人", projectIds: ["q"] },
      ],
      create: async () => ({ id: "c", name: "読書会", projectIds: [] }),
      homeTerminal: async () => false,
      contains: async () => true,
    },
  });
  await store.open("/");
  render(<ChooseWorkspace store={store} retry={() => {}} />);
  expect(screen.getByRole("button", { name: "仕事" })).toHaveFocus();
  expect([
    screens,
    screen.getAllByRole("button").map((button) => textWithoutIcons(button)),
  ]).toEqual([
    [null],
    ["選んでください", "すべてのワークスペース", "仕事", "個人", "＋ ワークスペースを作成"],
  ]);
  await act(async () => screen.getByRole("button", { name: "すべてのワークスペース" }).click());
  expect(screens).toEqual([
    null,
    {
      space: { id: "all", name: "すべてのワークスペース", projectIds: ["p", "q"] },
      url: "/",
      reset: true,
    },
  ]);
});

it("「すべて」の表示中に登録欄を開くと登録先を空で始め、選んだ先に登録しても表示先を変えずにそのプロジェクトの画面を開く", async () => {
  const spaces = [
    { id: "a", name: "仕事", projectIds: ["p"] },
    { id: "b", name: "個人", projectIds: new Array<string>() },
  ];
  const screens: (WorkspaceDisplay | null)[] = [];
  const store = createWorkspaceStore({
    storage: { getItem: () => "all", setItem: () => {} },
    display: (next) => screens.push(next),
    api: {
      list: async () => spaces.map((space) => ({ ...space, projectIds: [...space.projectIds] })),
      create: async () => ({ id: "c", name: "読書会", projectIds: [] }),
      homeTerminal: async () => false,
      contains: async () => true,
    },
  });
  await store.open("/");
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (url === "/api/projects" && init?.method === "POST") {
      spaces[1]!.projectIds.push("new");
      const project = { id: "new", name: "new", path: "/work/new" };
      return Response.json({
        project: { ...project, usesGithub: false, defaultBranch: "main" },
        restored: false,
        notes: [],
      });
    }
    return Response.json({ entries: [], repository: false, status: "listed", truncated: false });
  });
  const controller = new BufferController();
  registerWorkspaceControls(
    controller,
    store,
    createProjectSettingsApi(request),
    createWorkspaceApi(request),
  );
  render(<Layout controller={controller} tree={<div>ツリー</div>} main={<div>一覧</div>} />);
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  fireEvent.keyDown(target, { key: "Tab" });
  expect([
    target.getAttribute("aria-expanded"),
    textWithoutIcons(target),
    screen.getByPlaceholderText("登録先を確定すると入力できます").closest("label")?.textContent,
  ]).toEqual([
    "false",
    "選んでください",
    "プロジェクトのパス Git リポジトリかディレクトリEnter 登録先を選ぶ　Esc キャンセル",
  ]);
  expect(target).toHaveFocus();
  fireEvent.keyDown(target, { key: "Enter" });
  expect([
    within(screen.getByRole("group", { name: "ワークスペースの候補" }))
      .getAllByRole("button")
      .map((button) => [textWithoutIcons(button), button.getAttribute("aria-pressed")]),
    screen.getByPlaceholderText("登録先を確定すると入力できます").closest("label")?.textContent,
  ]).toEqual([
    [
      ["仕事", "false"],
      ["個人", "false"],
      ["＋ ワークスペースを作成", null],
    ],
    "プロジェクトのパス Git リポジトリかディレクトリ",
  ]);
  await act(async () => screen.getByRole("button", { name: "個人" }).click());
  await act(async () => controller.replacePromptText("/work/new"));
  await act(async () => screen.getByRole("button", { name: "登録する" }).click());
  expect([
    request.mock.calls.filter(([url]) => url === "/api/projects").map(([, init]) => init?.body),
    store.snapshot().selected?.id,
    screens.at(-1),
  ]).toEqual([
    [JSON.stringify({ path: "/work/new", workspaceId: "b" })],
    "all",
    {
      space: { id: "all", name: "すべてのワークスペース", projectIds: ["p", "new"] },
      url: "/projects/new",
      reset: true,
    },
  ]);
});

it("空の一覧の移動ボタンは、ワークスペースの表示中だけ出し、「すべて」の表示中は出さない", async () => {
  const { controller, store } = await setup();
  const { container } = render(<>{controller.options.workspace?.moveButton}</>);
  expect(textWithoutIcons(container)).toBe("登録済みのプロジェクトを移す");
  await act(async () => store.select("all"));
  expect(textWithoutIcons(container)).toBe("");
});

async function registrationForm(
  respond: (path: string, init?: RequestInit) => Response | Promise<Response>,
  candidates: Record<string, { name: string; repository: boolean }[]> = {},
) {
  const spaces = [
    { id: "a", name: "仕事", projectIds: [] as string[] },
    { id: "b", name: "個人", projectIds: [] as string[] },
  ];
  const screens: (WorkspaceDisplay | null)[] = [];
  const store = createWorkspaceStore({
    storage: { getItem: () => "a", setItem: () => {} },
    display: (next) => screens.push(next),
    api: {
      list: async () => spaces.map((space) => ({ ...space, projectIds: [...space.projectIds] })),
      homeTerminal: async () => false,
      contains: async () => true,
      create: async () => ({ id: "c", name: "読書会", projectIds: [] }),
    },
  });
  await store.open("/");
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (url === "/api/projects" && init?.method === "POST") {
      const body = JSON.parse(init.body as string) as { path: string };
      return respond(body.path, init);
    }
    if (typeof url === "string" && url.startsWith("/api/path-candidates?")) {
      const directory = new URLSearchParams(url.split("?")[1]).get("directory") ?? "";
      return Response.json({
        entries: candidates[directory] ?? [],
        repository: false,
        status: "listed",
        truncated: false,
      });
    }
    return Response.json({ entries: [], repository: false, status: "listed", truncated: false });
  });
  const controller = new BufferController();
  registerWorkspaceControls(
    controller,
    store,
    createProjectSettingsApi(request),
    createWorkspaceApi(request),
  );
  render(<Layout controller={controller} tree={<div>ツリー</div>} main={<div>一覧</div>} />);
  act(() => controller.options.workspace?.register());
  const target = screen.getByRole("button", { name: "登録先のワークスペース" });
  await act(async () => fireEvent.keyDown(target, { key: "Enter" }));
  const path = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "プロジェクトのパス" });
  return { store, controller, request, spaces, screens, target, path };
}

it("登録の欄に 2 行のパスを書いて Enter を押すと、まとめて登録して最後に登録したプロジェクトの画面を開く", async () => {
  const { request, spaces, screens, controller, path } = await registrationForm((value) => {
    const id = value === "/one" ? "p1" : "p2";
    spaces[0]!.projectIds.push(id);
    return Response.json({
      project: { id, name: value.slice(1), path: value, defaultBranch: "main" },
      restored: false,
      notes: [value === "/one" ? "GitHub を使いません" : "既定ブランチは main"],
    });
  });
  await act(async () => fireEvent.change(path, { target: { value: "/one\n/two" } }));
  await act(async () => fireEvent.keyDown(path, { key: "Enter" }));
  await waitFor(() =>
    expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toHaveLength(2),
  );
  await waitFor(() => expect(controller.snapshot().prompt).toBeNull());
  expect(
    request.mock.calls
      .filter(([url]) => url === "/api/projects")
      .map(([, init]) => JSON.parse(init?.body as string)),
  ).toEqual([
    { path: "/one", workspaceId: "a" },
    { path: "/two", workspaceId: "a" },
  ]);
  expect(screens.at(-1)).toEqual({
    space: { id: "a", name: "仕事", projectIds: ["p1", "p2"] },
    url: "/projects/p2",
    reset: true,
    note: {
      projectId: "p2",
      text: "/one: GitHub を使いません / /two: 既定ブランチは main",
    },
  });
});

it("解除したプロジェクトを同じパスで登録し直すと、そのプロジェクトの画面を開く", async () => {
  const { request, spaces, screens, controller, path } = await registrationForm((value) => {
    spaces[0]!.projectIds.push("p1");
    return Response.json({
      project: { id: "p1", name: "one", path: value, defaultBranch: "main" },
      restored: true,
      notes: [],
    });
  });
  await act(async () => fireEvent.change(path, { target: { value: "/one" } }));
  await act(async () => fireEvent.keyDown(path, { key: "Enter" }));
  await waitFor(() =>
    expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toHaveLength(1),
  );
  await waitFor(() => expect(controller.snapshot().prompt).toBeNull());
  expect(screens.at(-1)).toEqual({
    space: { id: "a", name: "仕事", projectIds: ["p1"] },
    url: "/projects/p1",
    reset: true,
  });
});

it("複数のパスのうち一部が登録できないと、登録できた行だけを消し、できなかった行と理由を欄に残す", async () => {
  const { request, controller, path } = await registrationForm((value) => {
    if (value === "/one")
      return Response.json({
        project: { id: "p1", name: "one", path: value, defaultBranch: "main" },
        restored: false,
        notes: [],
      });
    return Response.json(
      { error: { code: "conflict", message: "このパスはすでに登録されています。" } },
      { status: 409 },
    );
  });
  await act(async () => fireEvent.change(path, { target: { value: "/one\n/two" } }));
  await act(async () => fireEvent.keyDown(path, { key: "Enter" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("/two: このパスはすでに登録されています。"),
  );
  expect(path).toHaveValue("/two");
  expect(controller.snapshot().prompt).not.toBeNull();
  expect(screen.getByRole("button", { name: "登録する" })).toBeEnabled();
  expect(
    request.mock.calls
      .filter(([url]) => url === "/api/projects")
      .map(([, init]) => JSON.parse(init?.body as string).path),
  ).toEqual(["/one", "/two"]);
});

it("複数のパスのうち途中の行が登録できなくても、後ろの行の登録を続け、できなかった行だけを残す", async () => {
  const { request, controller, path } = await registrationForm((value) => {
    if (value === "/two")
      return Response.json(
        { error: { code: "conflict", message: "このパスはすでに登録されています。" } },
        { status: 409 },
      );
    return Response.json({
      project: { id: value.slice(1), name: value.slice(1), path: value, defaultBranch: "main" },
      restored: false,
      notes: [],
    });
  });
  await act(async () => fireEvent.change(path, { target: { value: "/one\n/two\n/three" } }));
  await act(async () => fireEvent.keyDown(path, { key: "Enter" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("/two: このパスはすでに登録されています。"),
  );
  expect(path).toHaveValue("/two");
  expect(controller.snapshot().prompt).not.toBeNull();
  expect(
    request.mock.calls
      .filter(([url]) => url === "/api/projects")
      .map(([, init]) => JSON.parse(init?.body as string).path),
  ).toEqual(["/one", "/two", "/three"]);
});

it("2 行以上のパスでは、カーソルのある行に候補を出し、選ぶとその行だけを置き換える", async () => {
  const { request, path } = await registrationForm(
    (value) =>
      Response.json({
        project: { id: "p1", name: "new", path: value, defaultBranch: "main" },
        restored: false,
        notes: [],
      }),
    {
      "~/src/": [
        { name: "shop-api", repository: true },
        { name: "shop-notes", repository: false },
      ],
      "~/src/shop-notes/": [{ name: "drafts", repository: true }],
    },
  );
  const value = "~/src/other/\n~/src/sh";
  await act(async () => fireEvent.change(path, { target: { value } }));
  path.setSelectionRange(value.length, value.length);
  await act(async () => fireEvent.select(path));
  const list = await screen.findByRole("listbox", { name: "補完の候補の一覧" });
  expect(
    within(list)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["~/src/shop-api/Git リポジトリ", "~/src/shop-notes/"]);
  await act(async () => fireEvent.keyDown(path, { key: "ArrowDown" }));
  await act(async () => fireEvent.keyDown(path, { key: "Enter" }));
  expect(path).toHaveValue("~/src/other/\n~/src/shop-notes/");
  await waitFor(() =>
    expect(
      within(screen.getByRole("listbox", { name: "補完の候補の一覧" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["~/src/shop-notes/drafts/Git リポジトリ"]),
  );
  await act(async () => fireEvent.keyDown(path, { key: "Enter" }));
  expect(path).toHaveValue("~/src/other/\n~/src/shop-notes/drafts/");
  expect(screen.queryByLabelText("補完の候補")).toBeNull();
  expect(
    request.mock.calls
      .map(([url]) => url)
      .filter((url) => typeof url === "string" && url.startsWith("/api/path-candidates")),
  ).toEqual([
    `/api/path-candidates?directory=${encodeURIComponent("~/")}`,
    `/api/path-candidates?directory=${encodeURIComponent("~/src/")}`,
    `/api/path-candidates?directory=${encodeURIComponent("~/src/shop-notes/")}`,
  ]);
});

it("登録のパス欄で Shift+Enter は改行を入れ、候補も確定せず登録もしない", async () => {
  const user = userEvent.setup();
  const { request, controller, path } = await registrationForm(
    (value) =>
      Response.json({
        project: { id: "p1", name: "new", path: value, defaultBranch: "main" },
        restored: false,
        notes: [],
      }),
    { "~/src/": [{ name: "shop-api", repository: true }] },
  );
  path.focus();
  await user.type(path, "~/src/");
  await screen.findByRole("listbox", { name: "補完の候補の一覧" });
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  expect(path).toHaveValue("~/src/\n");
  expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toEqual([]);
  expect(controller.snapshot().prompt).not.toBeNull();
  await user.type(path, "/two");
  expect(path).toHaveValue("~/src/\n/two");
});

it("Enter を候補を入れるキーから外したときは、候補が開いていても Enter で登録する", async () => {
  const { request, controller, path } = await registrationForm(
    (value) =>
      Response.json({
        project: { id: "p1", name: "new", path: value, defaultBranch: "main" },
        restored: false,
        notes: [],
      }),
    { "~/src/": [{ name: "shop-api", repository: true }] },
  );
  controller.options.keymap = {
    load: async () => ({
      version: 1,
      entries: [{ context: "prompt-completion", keys: "<CR>", to: null }],
    }),
    subscribe: () => () => {},
    save: async () => {},
  };
  let stop!: () => void;
  await act(async () => {
    stop = controller.start();
  });
  await act(async () => fireEvent.change(path, { target: { value: "~/src/" } }));
  await screen.findByRole("listbox", { name: "補完の候補の一覧" });
  await act(async () => fireEvent.keyDown(path, { key: "Enter" }));
  await waitFor(() =>
    expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toHaveLength(1),
  );
  expect(
    JSON.parse(request.mock.calls.find(([url]) => url === "/api/projects")![1]?.body as string),
  ).toEqual({ path: "~/src/", workspaceId: "a" });
  stop();
});

it("送信中に Enter を押しても、登録の要求は行の数だけしか送らない", async () => {
  const pending = [pendingResult<Response>(), pendingResult<Response>()];
  let sent = 0;
  const { request, path } = await registrationForm(() => {
    const next = pending[sent]!;
    sent += 1;
    return next.promise;
  });
  await act(async () => fireEvent.change(path, { target: { value: "/one\n/two" } }));
  await act(async () => {
    fireEvent.keyDown(path, { key: "Enter" });
    fireEvent.keyDown(path, { key: "Enter" });
  });
  await waitFor(() =>
    expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toHaveLength(1),
  );
  expect(path).toBeDisabled();
  await act(async () => {
    pending[0]!.resolve(
      Response.json({
        project: { id: "p1", name: "one", path: "/one", defaultBranch: "main" },
        restored: false,
        notes: [],
      }),
    );
  });
  await waitFor(() =>
    expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toHaveLength(2),
  );
  await act(async () => {
    pending[1]!.resolve(
      Response.json({
        project: { id: "p2", name: "two", path: "/two", defaultBranch: "main" },
        restored: false,
        notes: [],
      }),
    );
  });
  await waitFor(() =>
    expect(request.mock.calls.filter(([url]) => url === "/api/projects")).toHaveLength(2),
  );
  expect(
    request.mock.calls
      .filter(([url]) => url === "/api/projects")
      .map(([, init]) => JSON.parse(init?.body as string).path),
  ).toEqual(["/one", "/two"]);
});

it("登録の欄を開いているあいだに登録の動作を呼んでも、開き直さず書きかけのパスを保つ", async () => {
  const { controller } = await setup();
  act(() => controller.options.workspace?.register());
  await act(async () =>
    fireEvent.keyDown(screen.getByRole("button", { name: "登録先のワークスペース" }), {
      key: "Enter",
    }),
  );
  const path = screen.getByRole("textbox", { name: "プロジェクトのパス" });
  await act(async () => controller.replacePromptText("/work/new"));
  const promptId = controller.snapshot().promptId;
  act(() => controller.options.workspace?.register());
  expect(controller.snapshot().promptId).toBe(promptId);
  expect(path).toHaveValue("/work/new");
  expect(screen.getByRole("button", { name: "登録先のワークスペース" })).toBeVisible();
});
