import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ProjectSettings } from "../../shared/api/project";
import type { SwitcherResponse } from "../../shared/inbox/schema";
import { Buffer } from "../buffer/Buffer";
import { BufferController } from "../buffer/controller";
import { Layout } from "../buffer/Layout";
import { inboxFixture } from "../lib/inbox.test-support";
import { createProjectRemoval } from "../lib/projects/removal";
import { Tree } from "./tree";
import { fullMotion } from "./working-line";
import {
  registerProjectRemoval,
  removalContextProject,
  type ProjectRemovalFinderDeps,
} from "./ProjectRemovalFinder";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

const none = { decision: 0, instruction: 0, working: 0 };
const project = (
  id: string,
  name: string,
  workspaceId: string,
  colorIndex: number,
  conversationCount = 0,
) => ({
  id,
  name,
  workspaceId,
  colorIndex,
  counts: none,
  conversationCount,
});
const response: SwitcherResponse = {
  workspaces: [
    { id: "w1", name: "仕事", projectIds: ["p1", "p2"], counts: none },
    { id: "w2", name: "個人開発", projectIds: ["p3"], counts: none },
  ],
  projects: [
    project("p1", "shop-api", "w1", 0, 3),
    project("p2", "notes-cli", "w1", 1, 1),
    project("p3", "shop-web", "w2", 2, 0),
  ],
  conversations: [],
};

function details(id: string, name: string, stopTargetCount = 0): ProjectSettings {
  return {
    id,
    name,
    path: `/tmp/${id}`,
    defaultBranch: "main",
    agent: "claude",
    apiProvider: null,
    model: null,
    modelApiProvider: null,
    resolvedAgent: "claude",
    resolvedApiProvider: "default",
    resolvedModel: null,
    permissionMode: "bypassPermissions",
    settingsRevision: 0,
    stopTargetCount,
  };
}

function fakeProjects(ids: string[]) {
  let data = {
    homeTerminals: [],
    urgent: [],
    projects: ids.map((id, index) => ({
      id,
      name: id,
      colorIndex: index,
      counts: none,
      conversationTotal: 0,
      conversations: [],
      terminals: [],
    })),
  };
  const listeners = new Set<() => void>();
  const refresh = vi.fn(async () => {});
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => ({ data, error: null, loading: false, now: 0 }),
    refresh,
    set(next: string[]) {
      data = {
        ...data,
        projects: next.map((id, index) => ({
          id,
          name: id,
          colorIndex: index,
          counts: none,
          conversationTotal: 0,
          conversations: [],
          terminals: [],
        })),
      };
      listeners.forEach((listener) => listener());
    },
  };
}

type OpenOptions = {
  load?: ProjectRemovalFinderDeps["api"]["load"];
  url?: string;
  view?: string;
  get?: (id: string) => Promise<ProjectSettings>;
  remove?: (id: string) => Promise<{ stoppedConversationIds: string[] }>;
  projects?: ReturnType<typeof fakeProjects>;
  reloadOnListChange?: boolean;
};

async function openFinder(options: OpenOptions = {}) {
  const controller = new BufferController({ navigate: vi.fn(), url: options.url ?? "/" });
  const load = vi.fn(options.load ?? (async () => response));
  const detailsById = new Map([
    ["p1", details("p1", "shop-api", 1)],
    ["p2", details("p2", "notes-cli", 2)],
    ["p3", details("p3", "shop-web", 0)],
  ]);
  const get = vi.fn(options.get ?? (async (id: string) => detailsById.get(id) ?? details(id, id)));
  const removeApi = vi.fn(
    options.remove ?? (async () => ({ stoppedConversationIds: [] as string[] })),
  );
  const projects = options.projects ?? fakeProjects(["p1", "p2", "p3"]);
  const workspaces = { refresh: vi.fn(async () => {}) };
  const removal = createProjectRemoval({
    controller,
    api: { get, remove: removeApi },
    projects,
    workspaces,
    reloadOnListChange: options.reloadOnListChange,
  });
  let receiveUpdate: (() => void) | null = null;
  const stop = registerProjectRemoval(controller, {
    api: { load },
    remove: (ids, context) => {
      const opening = controller.screenOpening();
      const interaction = controller.interactionRevision();
      const { promptId, splitId } = controller.snapshot();
      const isCurrent = () => {
        const state = controller.snapshot();
        return (
          controller.screenOpening() === opening &&
          state.active === context.window &&
          state.splitId === splitId &&
          state.mode === "NORMAL" &&
          state.promptId === promptId &&
          !state.prompt &&
          !state.commandFocused
        );
      };
      const isStillWaiting = () => isCurrent() && controller.interactionRevision() === interaction;
      void removal.start({ targets: ids, context, isCurrent, isStillWaiting });
    },
    subscribeUpdates: (receive) => {
      receiveUpdate = receive;
      return () => {};
    },
    watchResize: () => () => {},
  });
  stops.push(stop, () => removal.dispose());
  render(
    <Layout
      controller={controller}
      main={
        <Buffer
          side="main"
          viewName={options.view}
          lines={[{ kind: "text", text: "元の画面" }]}
          onReady={() => {}}
        />
      }
    />,
  );
  await act(async () => {
    await controller.run("project.remove");
  });
  const dialog = screen.getByRole("dialog", { name: "登録を解除する" });
  const search = within(dialog).getByRole<HTMLInputElement>("combobox", {
    name: "プロジェクトの名前で絞り込む",
  });
  return {
    controller,
    dialog,
    search,
    load,
    get,
    removeApi,
    projects,
    workspaces,
    removal,
    update: async (next: () => Promise<SwitcherResponse>) => {
      load.mockImplementationOnce(next);
      await act(async () => receiveUpdate?.());
    },
  };
}

function rows(dialog: HTMLElement) {
  return within(dialog)
    .queryAllByRole("option")
    .map((row) => {
      const clone = row.cloneNode(true) as Element;
      clone.querySelector('[aria-hidden="true"]')?.remove();
      return {
        text: clone.textContent,
        selected: row.getAttribute("aria-selected"),
        current: row.getAttribute("aria-current"),
        id: row.id,
        detail: row.querySelector("p")?.textContent ?? null,
      };
    });
}

it("文脈のプロジェクトを URL・左のツリー・設定のタブから決め、登録中でなければ選ばない", async () => {
  expect(
    removalContextProject(new BufferController({ url: "/projects/p1" }), {
      window: "main",
      view: "project",
      line: 0,
    }),
  ).toBe("p1");
  expect(
    removalContextProject(new BufferController({ url: "/projects/p1/files" }), {
      window: "main",
      view: "project",
      line: 0,
    }),
  ).toBe("p1");
  expect(
    removalContextProject(new BufferController({ url: "/" }), {
      window: "main",
      view: "inbox",
      line: 0,
    }),
  ).toBeNull();
  const controller = new BufferController({ url: "/settings?project=p1" });
  await controller.openInNewSplit("vertical", "/settings?project=p2", "none", "e2");
  controller.setSettingsView("w1", { tab: "project", projectId: "p1" });
  controller.setSettingsView("w2", { tab: "global", projectId: "p2" });
  controller.focusSplit("w1");
  expect(removalContextProject(controller, { window: "main", view: "settings", line: 0 })).toBe(
    "p1",
  );
  controller.focusSplit("w2");
  expect(
    removalContextProject(controller, { window: "main", view: "settings", line: 0 }),
  ).toBeNull();
  controller.setSettingsView("w2", { tab: "project", projectId: "p2" });
  expect(removalContextProject(controller, { window: "main", view: "settings", line: 0 })).toBe(
    "p2",
  );
  controller.setSettingsView("w2", { tab: "project", projectId: null });
  expect(
    removalContextProject(controller, { window: "main", view: "settings", line: 0 }),
  ).toBeNull();
});

it("左のツリーのプロジェクトの行にフォーカスしているときは、そのプロジェクトを選んで開く", async () => {
  const { store } = inboxFixture();
  const controller = new BufferController({ navigate: vi.fn(), url: "/" });
  let receiveUpdate: (() => void) | null = null;
  const stop = registerProjectRemoval(controller, {
    api: {
      load: async () => ({
        ...response,
        workspaces: [{ id: "w1", name: "仕事", projectIds: ["p"], counts: none }],
        projects: [project("p", "shop-api", "w1", 0, 1)],
      }),
    },
    remove: vi.fn(),
    subscribeUpdates: (receive) => {
      receiveUpdate = receive;
      return () => {};
    },
    watchResize: () => () => {},
  });
  stops.push(stop);
  render(
    <Layout
      controller={controller}
      tree={
        <Tree
          store={store}
          route={{ kind: "home" }}
          terminals={{ open: async () => {} }}
          motion={fullMotion}
          schedule={() => () => {}}
        />
      }
      main={<Buffer side="main" lines={[{ kind: "text", text: "主" }]} onReady={() => {}} />}
    />,
  );
  await screen.findByRole("button", { name: "shop-api を開閉" });
  const row = screen
    .getByRole("region", { name: "mantra" })
    .querySelector<HTMLButtonElement>('[data-focus="project:p"]')!;
  act(() => row.focus());
  await act(async () => {
    await controller.run("project.remove");
  });
  const dialog = screen.getByRole("dialog", { name: "登録を解除する" });
  await within(dialog).findByRole("option");
  expect(rows(dialog)).toEqual([
    {
      text: "shop-api仕事会話 1 件",
      selected: "true",
      current: "true",
      id: rows(dialog)[0]!.id,
      detail: "会話 1 件",
    },
  ]);
  expect(receiveUpdate).not.toBeNull();
});

it("解除の窓は候補を保存順に並べ、文脈のプロジェクトに印とカーソルを置き、Tab と Ctrl+i で印を切り替え、Enter で確認へ進み、Esc で閉じる", async () => {
  const f = await openFinder({ url: "/projects/p2", view: "project" });
  expect(f.search).toHaveFocus();
  expect(within(f.dialog).getByRole("listbox", { name: "候補" })).toHaveAttribute(
    "aria-multiselectable",
    "true",
  );
  await within(f.dialog).findAllByRole("option");
  expect(
    rows(f.dialog).map(({ text, selected, current, detail }) => ({
      text,
      selected,
      current,
      detail,
    })),
  ).toEqual([
    { text: "shop-api仕事", selected: "false", current: null, detail: null },
    { text: "notes-cli仕事会話 1 件", selected: "true", current: "true", detail: "会話 1 件" },
    { text: "shop-web個人開発", selected: "false", current: null, detail: null },
  ]);
  expect(f.search.getAttribute("aria-activedescendant")).toBe(rows(f.dialog)[1]!.id);
  expect(within(f.dialog).getByText("選んだ 1 件")).toBeVisible();
  await act(async () => fireEvent.keyDown(f.search, { key: "ArrowDown" }));
  expect(rows(f.dialog)[2]!.current).toBe("true");
  expect(f.search.getAttribute("aria-activedescendant")).toBe(rows(f.dialog)[2]!.id);
  await act(async () => fireEvent.keyDown(f.search, { key: "Tab" }));
  expect(rows(f.dialog)[2]!.selected).toBe("true");
  expect(within(f.dialog).getByText("選んだ 2 件")).toBeVisible();
  await act(async () => fireEvent.keyDown(f.search, { key: "i", ctrlKey: true }));
  expect(rows(f.dialog)[2]!.selected).toBe("false");
  await act(async () => fireEvent.keyDown(f.search, { key: "i", ctrlKey: true }));
  expect(rows(f.dialog)[2]!.selected).toBe("true");
  await act(async () => fireEvent.keyDown(f.search, { key: "Tab", shiftKey: true }));
  expect(f.search).toHaveFocus();
  await act(async () => fireEvent.keyDown(f.search, { key: "i", ctrlKey: true, shiftKey: true }));
  expect(f.search).toHaveFocus();
  expect(rows(f.dialog)[2]!.selected).toBe("true");
  await act(async () => fireEvent.keyDown(f.search, { key: "Enter" }));
  expect(screen.queryByRole("dialog", { name: "登録を解除する" })).toBeNull();
  await waitFor(() => expect(f.get.mock.calls.map(([id]) => id)).toEqual(["p2", "p3"]));
  expect(f.controller.snapshot().confirmation?.text).toBe(
    "選んだ 2 件のプロジェクトの登録を解除しますか? AI を止める会話 2 件があります。 リポジトリのファイルは消しません。",
  );
  await act(async () => {
    expect(f.controller.answer(new KeyboardEvent("keydown", { key: "n" }))).toBe(true);
  });
  await act(async () => {
    await f.controller.run("project.remove");
  });
  const reopened = screen.getByRole("dialog", { name: "登録を解除する" });
  await act(async () =>
    fireEvent.keyDown(within(reopened).getByRole("combobox"), { key: "Escape" }),
  );
  expect(screen.queryByRole("dialog", { name: "登録を解除する" })).toBeNull();
});

it("印が 0 件のときは Enter を押しても窓は閉じず確認も出ず、行のクリックでカーソルと印が移る", async () => {
  const f = await openFinder();
  await within(f.dialog).findAllByRole("option");
  expect(rows(f.dialog)[0]!.current).toBe("true");
  expect(within(f.dialog).getByText("選んだ 0 件")).toBeVisible();
  await act(async () => fireEvent.keyDown(f.search, { key: "Enter" }));
  expect(screen.getByRole("dialog", { name: "登録を解除する" })).toBeVisible();
  expect(f.get).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(within(f.dialog).getAllByRole("option")[2]!));
  expect(rows(f.dialog)[2]).toMatchObject({ selected: "true", current: "true" });
  await act(async () => fireEvent.click(within(f.dialog).getAllByRole("option")[2]!));
  expect(rows(f.dialog)[2]).toMatchObject({ selected: "false", current: "true" });
});

it("候補が 0 件・絞り込みで 0 件・読み込みの失敗と再試行・更新の失敗を表示する", async () => {
  const empty = await openFinder({
    load: async () => ({ ...response, projects: [] }),
  });
  await within(empty.dialog).findByText("登録中のプロジェクトはありません");
  await act(async () => fireEvent.keyDown(empty.search, { key: "Escape" }));

  const filtering = await openFinder();
  await within(filtering.dialog).findAllByRole("option");
  await act(async () => fireEvent.change(filtering.search, { target: { value: "zzz" } }));
  expect(within(filtering.dialog).getByText("一致するプロジェクトはありません")).toBeVisible();
  await act(async () => fireEvent.change(filtering.search, { target: { value: "notes" } }));
  expect(rows(filtering.dialog).map((row) => row.text)).toEqual(["notes-cli仕事会話 1 件"]);
  await act(async () => fireEvent.keyDown(filtering.search, { key: "Escape" }));

  const failing = await openFinder({
    load: async () => {
      throw new Error("つながりません");
    },
  });
  await within(failing.dialog).findByText("候補を取得できませんでした");
  failing.load.mockImplementationOnce(async () => response);
  await act(async () =>
    fireEvent.click(within(failing.dialog).getByRole("button", { name: "再試行" })),
  );
  await within(failing.dialog).findAllByRole("option");
  await failing.update(async () => {
    throw new Error("つながりません");
  });
  expect(within(failing.dialog).getByText("候補を更新できませんでした")).toBeVisible();
  expect(within(failing.dialog).getAllByRole("option")).toHaveLength(3);
  await act(async () => fireEvent.keyDown(failing.search, { key: "Escape" }));

  const retrying = await openFinder({
    load: async () => {
      throw new Error("つながりません");
    },
  });
  await within(retrying.dialog).findByText("候補を取得できませんでした");
  retrying.load.mockImplementationOnce(async () => response);
  await act(async () => fireEvent.keyDown(retrying.search, { key: "Enter" }));
  expect(await within(retrying.dialog).findAllByRole("option")).toHaveLength(3);
  expect(retrying.load).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText("操作の確認")).toBeNull();
});

it("配信で候補を読み直すと無くなった印を外し、カーソルの行が残れば保ち、検索語を変えても印を保つ", async () => {
  const f = await openFinder({ url: "/projects/p2" });
  await within(f.dialog).findAllByRole("option");
  await act(async () => fireEvent.change(f.search, { target: { value: "shop" } }));
  expect(rows(f.dialog).map(({ text, selected }) => [text, selected])).toEqual([
    ["shop-api仕事会話 3 件", "false"],
    ["shop-web個人開発", "false"],
  ]);
  await act(async () => fireEvent.keyDown(f.search, { key: "Tab" }));
  expect(within(f.dialog).getByText("選んだ 2 件")).toBeVisible();
  await act(async () => fireEvent.change(f.search, { target: { value: "" } }));
  expect(within(f.dialog).getByText("選んだ 2 件")).toBeVisible();
  await f.update(async () => ({
    ...response,
    projects: response.projects.filter((item) => item.id !== "p2"),
  }));
  expect(rows(f.dialog).map(({ text, selected, current }) => [text, selected, current])).toEqual([
    ["shop-api仕事会話 3 件", "true", "true"],
    ["shop-web個人開発", "false", null],
  ]);
  expect(within(f.dialog).getByText("選んだ 1 件")).toBeVisible();
  await act(async () => fireEvent.keyDown(f.search, { key: "ArrowDown" }));
  await f.update(async () => ({
    ...response,
    projects: response.projects.filter((item) => item.id !== "p3"),
  }));
  expect(rows(f.dialog).map(({ current }) => current)).toEqual(["true", null]);
});

it("1 件のときは名前と止まる会話の件数を確認に出し、y で保存順に解除して一覧を読み直す", async () => {
  const f = await openFinder({ url: "/projects/p2" });
  await within(f.dialog).findAllByRole("option");
  await act(async () => fireEvent.keyDown(f.search, { key: "Enter" }));
  await waitFor(() =>
    expect(screen.getByLabelText("操作の確認").textContent).toBe(
      "プロジェクト「notes-cli」の登録を解除しますか? AI を止める会話 2 件があります。 リポジトリのファイルは消しません。 (y / n)",
    ),
  );
  await act(async () => {
    expect(f.controller.answer(new KeyboardEvent("keydown", { key: "y" }))).toBe(true);
  });
  await waitFor(() => expect(f.removeApi.mock.calls).toEqual([["p2"]]));
  expect(f.projects.refresh).toHaveBeenCalledTimes(1);
  expect(f.workspaces.refresh).toHaveBeenCalledTimes(1);
  expect(f.controller.snapshot().notice).toBeNull();
});

it("複数のときは選んだ件数と止まる会話の合計を確認に出し、y で保存順に解除し、途中で失敗したら残りを送らず解除できた分を残す", async () => {
  const f = await openFinder();
  await within(f.dialog).findAllByRole("option");
  await act(async () => fireEvent.keyDown(f.search, { key: "Tab" }));
  await act(async () => fireEvent.keyDown(f.search, { key: "ArrowDown" }));
  await act(async () => fireEvent.keyDown(f.search, { key: "ArrowDown" }));
  await act(async () => fireEvent.keyDown(f.search, { key: "Tab" }));
  await act(async () => fireEvent.keyDown(f.search, { key: "Enter" }));
  await waitFor(() =>
    expect(screen.getByLabelText("操作の確認").textContent).toBe(
      "選んだ 2 件のプロジェクトの登録を解除しますか? AI を止める会話 1 件があります。 リポジトリのファイルは消しません。 (y / n)",
    ),
  );
  expect(f.get.mock.calls.map(([id]) => id)).toEqual(["p1", "p3"]);
  f.removeApi.mockImplementationOnce(async () => ({ stoppedConversationIds: [] }));
  f.removeApi.mockImplementationOnce(async () => {
    throw new Error("解除できませんでした");
  });
  await act(async () => {
    expect(f.controller.answer(new KeyboardEvent("keydown", { key: "y" }))).toBe(true);
  });
  await waitFor(() => expect(f.removeApi.mock.calls).toEqual([["p1"], ["p3"]]));
  await waitFor(() => expect(f.controller.snapshot().notice?.message).toBe("解除できませんでした"));
  expect(f.projects.refresh).toHaveBeenCalled();
  expect(f.workspaces.refresh).toHaveBeenCalled();
});

it("Enter を続けて押しても件数は対象ごとに 1 回だけ読み、件数を待つ間に別の操作を始めたら確認を出さない", async () => {
  let release!: (value: ProjectSettings) => void;
  const pending = new Promise<ProjectSettings>((resolve) => {
    release = resolve;
  });
  const get = vi.fn(() => pending);
  const f = await openFinder({ url: "/projects/p1", get });
  await within(f.dialog).findAllByRole("option");
  await act(async () => {
    fireEvent.keyDown(f.search, { key: "Enter" });
    fireEvent.keyDown(f.search, { key: "Enter", repeat: true });
  });
  expect(get.mock.calls).toEqual([["p1"]]);
  await act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "j" });
  });
  await act(async () => release(details("p1", "shop-api", 1)));
  expect(screen.queryByLabelText("操作の確認")).toBeNull();
  expect(f.controller.snapshot().confirmation).toBeNull();
});

it("件数を読めなかったときは理由を出して確認を出さず、確認中に対象の一覧が変わったら確認を閉じて一覧を読み直す", async () => {
  const failing = await openFinder({
    url: "/projects/p1",
    get: async () => {
      throw new Error("プロジェクトの設定を読み込めませんでした");
    },
  });
  await within(failing.dialog).findAllByRole("option");
  await act(async () => fireEvent.keyDown(failing.search, { key: "Enter" }));
  await waitFor(() =>
    expect(failing.controller.snapshot().notice?.message).toBe(
      "プロジェクトの設定を読み込めませんでした",
    ),
  );
  expect(failing.controller.snapshot().confirmation).toBeNull();

  const changing = await openFinder({
    url: "/projects/p1",
    reloadOnListChange: true,
  });
  await within(changing.dialog).findAllByRole("option");
  await act(async () => fireEvent.keyDown(changing.search, { key: "Enter" }));
  await waitFor(() => expect(screen.getByLabelText("操作の確認")).toBeVisible());
  changing.projects.refresh.mockClear();
  changing.workspaces.refresh.mockClear();
  await act(async () => changing.projects.set(["p2", "p3"]));
  expect(screen.queryByLabelText("操作の確認")).toBeNull();
  await waitFor(() => expect(changing.projects.refresh).toHaveBeenCalledTimes(1));
  expect(changing.workspaces.refresh).toHaveBeenCalledTimes(1);
});

it("確認の y を押し続けても解除の要求は 1 回だけ送る", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const remove = vi.fn(async () => {
    await pending;
    return { stoppedConversationIds: [] };
  });
  const f = await openFinder({ url: "/projects/p1", remove });
  await within(f.dialog).findAllByRole("option");
  await act(async () => fireEvent.keyDown(f.search, { key: "Enter" }));
  await waitFor(() => expect(screen.getByLabelText("操作の確認")).toBeVisible());
  await act(async () => {
    expect(f.controller.answer(new KeyboardEvent("keydown", { key: "y" }))).toBe(true);
  });
  await act(async () => {
    expect(f.controller.answer(new KeyboardEvent("keydown", { key: "y" }))).toBe(false);
    expect(f.controller.answer(new KeyboardEvent("keydown", { key: "y", repeat: true }))).toBe(
      false,
    );
  });
  await act(async () => release());
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
});
