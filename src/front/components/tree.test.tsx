import { PositionStore } from "../buffer/position-store";
import { conversationActionHelp } from "../lib/conversation/keymap";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { Layout } from "../buffer/Layout";
import { BufferController } from "../buffer/controller";
import { ConversationApiError } from "../lib/conversation/api";
import { createImprovementsStore } from "../lib/improvements-api";
import { inboxFixture } from "../lib/inbox.test-support";
import type { ProjectsResponse } from "../../shared/inbox/schema";
import type { Route } from "../lib/routes";
import { Tree, registerInboxNavigation, registerTreeActions } from "./tree";
import { ItemWindow } from "../items/ItemWindow";
import { press } from "../items/item-window.test-support";
import { fullMotion, type Schedule } from "./working-line";
import type { ImprovementItem } from "../../shared/api/improvements";
import type { ImprovementState, ImprovementView } from "../../shared/settings/improvement";
import type { ServerMessage } from "../../shared/ws";

const noTerminals = { open: vi.fn(), end: vi.fn() };

function terminalTree(
  terminals: { open?: () => Promise<void>; end?: () => Promise<void> },
  homeTerminals: ProjectsResponse["homeTerminals"] = [],
) {
  const { store, api } = inboxFixture();
  api.projects.mockResolvedValue({
    homeTerminals,
    urgent: [],
    projects: [
      {
        id: "p",
        name: "shop-api",
        flowPaused: false,
        counts: { decision: 0, instruction: 0, working: 0 },
        conversations: [{ id: "c", title: "壁打ち", sign: "waiting", unread: false }],
        issues: [
          { id: "i", number: 42, title: "在庫", state: "ready", sign: "waiting", unread: false },
        ],
        terminals: [
          { id: "t1", worktreeId: "w", name: "try-2" },
          { id: "t2", worktreeId: null, name: "main" },
        ],
      },
    ],
  });
  const notify = vi.fn();
  const controller = new BufferController({ notify });
  const actions = {
    open: vi.fn(terminals.open ?? (async () => {})),
    end: vi.fn(terminals.end ?? (async () => {})),
  };
  const stop = registerTreeActions(
    controller,
    store,
    { closeConversation: vi.fn(), withdraw: vi.fn() },
    actions,
  );
  const result = render(
    <Layout
      controller={controller}
      tree={
        <Tree
          store={store}
          route={{ kind: "terminal", id: "t2" }}
          terminals={actions}
          motion={fullMotion}
          schedule={() => () => {}}
        />
      }
      main={<p>主</p>}
    />,
  );
  return { api, controller, notify, actions, stop, result };
}

async function expandProject() {
  const button = await screen.findByRole("button", { name: "shop-api を開閉" });
  fireEvent.click(button);
}
async function selectTerminal(name = "try-2") {
  await expandProject();
  const terminal = screen.getByRole("button", { name: "ターミナル " + name });
  act(() => terminal.focus());
  return terminal;
}

function urgentData(): ProjectsResponse {
  return {
    homeTerminals: [],
    urgent: [
      {
        key: "issue:i",
        lastActivityAt: 60000,
        kind: "issue",
        id: "i",
        project: { id: "p", name: "shop-api" },
        title: "#42 在庫",
        sign: "decision",
        unread: true,
        issue: { number: 42, state: "design_review" },
      },
      {
        key: "conversation:c",
        lastActivityAt: 60000,
        kind: "conversation",
        id: "c",
        project: { id: "p", name: "shop-api" },
        title: "会話: 壁打ち",
        sign: "instruction",
        unread: false,
        issue: null,
      },
    ],
    projects: [
      {
        id: "p",
        name: "shop-api",
        flowPaused: false,
        counts: { decision: 1, instruction: 1, working: 2 },
        conversations: [
          { id: "c", title: "壁打ち", sign: "instruction", unread: false },
          { id: "w", title: "調査", sign: "working", unread: false },
        ],
        issues: [
          {
            id: "i",
            number: 42,
            title: "在庫",
            state: "design_review",
            sign: "decision",
            unread: true,
          },
          {
            id: "j",
            number: 43,
            title: "CSV",
            state: "implementing",
            sign: "working",
            unread: false,
          },
        ],
        terminals: [],
      },
    ],
  };
}

function manualTimers() {
  const pending = new Set<() => void>();
  return {
    schedule: (fn: () => void) => {
      pending.add(fn);
      return () => pending.delete(fn);
    },
    tick: () =>
      act(() => {
        const due = [...pending];
        pending.clear();
        due.forEach((fn) => fn());
      }),
    count: () => pending.size,
  };
}

function urgentTree(
  route: Route = { kind: "home" },
  working: {
    reduced?: boolean;
    schedule?: Schedule;
    keys?: boolean;
    positions?: PositionStore;
    load?: () => Promise<ProjectsResponse>;
    leader?: string;
  } = {},
) {
  const { store, api } = inboxFixture();
  api.projects.mockImplementation(working.load ?? (async () => urgentData()));
  const navigate = vi.fn();
  const closeConversation = vi.fn();
  const controller = new BufferController({
    navigate,
    positions: working.positions,
    keymap:
      working.keys || working.leader
        ? {
            async load() {
              return {
                version: 1,
                leader: working.leader,
                entries: [
                  { keys: "dd", context: "normal", to: null },
                  { keys: "xx", context: "normal", to: { action: "item.delete" } },
                ],
              };
            },
            subscribe: () => () => {},
            save: async () => {},
          }
        : undefined,
  });
  controller.actions.declareHelp(conversationActionHelp([]));
  const stop = registerTreeActions(
    controller,
    store,
    { closeConversation, withdraw: vi.fn() },
    noTerminals,
  );
  const result = render(
    <Layout
      controller={controller}
      tree={
        <Tree
          store={store}
          route={route}
          terminals={noTerminals}
          motion={{ subscribe: () => () => {}, snapshot: () => working.reduced ?? false }}
          schedule={working.schedule ?? (() => () => {})}
        />
      }
      main={<p>主</p>}
    />,
  );
  return { store, api, controller, navigate, closeConversation, stop, result };
}

function treeButtons() {
  return Array.from(
    screen.getByRole("region", { name: "sukuna" }).querySelectorAll("button"),
    (button) => [
      button.getAttribute("aria-label") ?? button.textContent,
      button.getAttribute("aria-current") === "page",
    ],
  );
}
describe("左のツリー", () => {
  it("一覧・要対応・プロジェクト・アプリの順に並べ、開いている行を地と太字で示し、停止中を表示する", async () => {
    const { store, api } = inboxFixture();
    api.projects.mockResolvedValue({
      homeTerminals: [],
      urgent: [],
      projects: [
        {
          id: "p",
          name: "shop-api",
          flowPaused: true,
          counts: { decision: 0, instruction: 0, working: 0 },
          conversations: [{ id: "c", title: "", sign: "working", unread: false }],
          issues: [
            { id: "i", number: 42, title: "在庫", state: "ready", sign: "waiting", unread: false },
          ],
          terminals: [],
        },
      ],
    });
    const navigate = vi.fn();
    const controller = new BufferController({ navigate });
    const result = render(
      <Layout
        controller={controller}
        tree={
          <Tree
            store={store}
            route={{ kind: "project", id: "p" }}
            terminals={noTerminals}
            motion={fullMotion}
            schedule={() => () => {}}
          />
        }
        main={<p>主</p>}
      />,
    );
    await expandProject();
    expect(treeButtons()).toEqual([
      ["一覧", false],
      ["ツリーを検索", false],
      ["要対応 0 件", false],
      ["shop-api を開閉", false],
      ["shop-api(自動フロー停止中)", true],
      ["· (題名なし)", false],
      ["○#42 在庫", false],
      ["統計", false],
      ["設定", false],
      ["ヘルプ", false],
    ]);
    expect(screen.getByText("要対応はありません")).toBeVisible();
    expect(result.container.querySelectorAll(".cm-editor")).toHaveLength(0);
    const project = screen.getByRole("button", { name: /shop-api.*自動フロー停止中/ });
    act(() => project.focus());
    press(project, "<CR>");
    expect(navigate.mock.calls).toEqual([["/projects/p"]]);
    api.projects.mockResolvedValue({ urgent: [], projects: [], homeTerminals: [] });
    await act(() => store.reload());
    await waitFor(() => expect(screen.getByRole("button", { name: "一覧" })).toHaveFocus());
  });

  it("（US-002）判断待ちと指示待ちの会話と issue を要対応の下とプロジェクトの下の両方に出し、開いている issue は両方の行を地と太字で示し、プロジェクトの見出しに判断待ち・指示待ち・作業中の件数を出す", async () => {
    const tree = urgentTree({ kind: "issue", id: "i" });
    await expandProject();
    expect(treeButtons()).toEqual([
      ["一覧", false],
      ["ツリーを検索", false],
      ["要対応 2 件", false],
      ["?#42 在庫shop-api1分前", true],
      ["› 壁打ちshop-api1分前", false],
      ["shop-api を開閉", false],
      ["shop-api?1›1✻2", false],
      ["› 壁打ち", false],
      ["· 調査", false],
      ["?#42 在庫", true],
      ["·#43 CSV", false],
      ["統計", false],
      ["設定", false],
      ["ヘルプ", false],
    ]);
    expect(
      screen
        .getAllByRole("img", { name: "未読" })
        .map((dot) => dot.closest("button")?.classList.contains("font-bold")),
    ).toEqual([true, true]);
    expect(screen.getByTitle("作業中 2 件").textContent).toBe("✻2");
    fireEvent.click(screen.getByRole("button", { name: "ツリーを検索" }));
    const input = screen.getByRole("textbox", { name: "題名・プロジェクト名" });
    const searchMarks = (value: string) => {
      fireEvent.change(input, { target: { value } });
      return [...document.querySelectorAll("button mark")].map((mark) => mark.textContent);
    };
    expect({ 在庫: searchMarks("在庫"), shop: searchMarks("shop") }).toEqual({
      在庫: ["在庫", "在庫"],
      shop: ["shop", "shop", "shop"],
    });
    act(() => tree.stop());
  });

  it("作業中の会話と issue の行の記号を一覧のカードと同じ字の順で回し、見出しの件数の ✻ は回さない", async () => {
    const timers = manualTimers();
    const tree = urgentTree({ kind: "home" }, { schedule: timers.schedule });
    await expandProject();
    const signs = () =>
      screen.getAllByRole("img", { name: "作業中" }).map((sign) => sign.textContent);
    const frames = [signs()];
    timers.tick();
    frames.push(signs());
    timers.tick();
    frames.push(signs());
    expect({ frames, counts: screen.getByTitle("作業中 2 件").textContent }).toEqual({
      frames: [
        ["·", "·"],
        ["✢", "✢"],
        ["✳", "✳"],
      ],
      counts: "✻2",
    });
    act(() => tree.stop());
  });

  it("動きを減らす設定のときは、作業中の行の記号を ✻ で止めて回さない", async () => {
    const timers = manualTimers();
    const tree = urgentTree({ kind: "home" }, { reduced: true, schedule: timers.schedule });
    await expandProject();
    expect({
      signs: screen.getAllByRole("img", { name: "作業中" }).map((sign) => sign.textContent),
      timers: timers.count(),
    }).toEqual({ signs: ["✻", "✻"], timers: 0 });
    act(() => tree.stop());
  });

  it.each([
    { side: "要対応の下", index: 0 },
    { side: "プロジェクトの下", index: 1 },
  ])(
    "$side の会話を絞り込んでから読み直すと項目が増えても同じボタンを操作できる",
    async ({ index }) => {
      const tree = urgentTree();
      await expandProject();
      fireEvent.click(screen.getByRole("button", { name: "ツリーを検索" }));
      fireEvent.change(screen.getByRole("textbox", { name: "題名・プロジェクト名" }), {
        target: { value: "SHOP-API" },
      });
      const original = screen.getAllByText("壁打ち")[index].closest("button")!;
      act(() => original.focus());
      const data = urgentData();
      data.urgent.unshift({
        key: "issue:j",
        lastActivityAt: 60000,
        kind: "issue",
        id: "j",
        project: { id: "p", name: "shop-api" },
        title: "#43 CSV",
        sign: "decision",
        unread: false,
        issue: { number: 43, state: "implementing" },
      });
      const [project] = data.projects;
      project!.counts = { decision: 2, instruction: 1, working: 1 };
      project!.issues[1]!.sign = "decision";
      tree.api.projects.mockResolvedValue(data);
      await act(() => tree.store.reload());
      expect(screen.getAllByText("#43 CSV")).toHaveLength(2);
      expect(screen.getByRole("textbox", { name: "題名・プロジェクト名" })).toHaveValue("SHOP-API");
      expect(screen.getAllByText("壁打ち")[index].closest("button")).toHaveFocus();
      act(() => tree.stop());
    },
  );

  it.each([
    {
      text: "壁打ち",
      url: "/conversations/c",
      closing: [["c", "壁打ち", "p"]],
      confirmation: null,
    },
    {
      text: "#42 在庫",
      url: "/issues/i",
      closing: [],
      confirmation: "#42 在庫 を取り下げて閉じますか?",
    },
  ])(
    "要対応の下の行 $text で Enter を押すと $url を開き、dd を押すとプロジェクトの下の同じ行と同じ操作を出す",
    async ({ text, url, closing, confirmation }) => {
      const tree = urgentTree();
      await screen.findAllByText("#42 在庫", { exact: true });
      const view = screen.getByText(text).closest("button")!;
      act(() => view.focus());
      fireEvent.keyDown(view, { key: "Enter" });
      press(view, "dd");
      expect({
        navigate: tree.navigate.mock.calls,
        closing: tree.closeConversation.mock.calls,
        confirmation: tree.controller.snapshot().confirmation?.text ?? null,
      }).toEqual({ navigate: [[url]], closing, confirmation });
      act(() => tree.stop());
    },
  );

  it("スレッドが判断を待つ完了の issue の要対応の行で dd を押すと、取り下げの確認を出さずに閉じていることを知らせる", async () => {
    const { store, api } = inboxFixture();
    api.projects.mockResolvedValue({
      homeTerminals: [],
      urgent: [
        {
          key: "issue:d",
          lastActivityAt: 60000,
          kind: "issue",
          id: "d",
          project: { id: "p", name: "shop-api" },
          title: "#9 通知メール",
          sign: "decision",
          unread: false,
          issue: { number: 9, state: "done" },
        },
      ],
      projects: [
        {
          id: "p",
          name: "shop-api",
          flowPaused: false,
          counts: { decision: 1, instruction: 0, working: 0 },
          conversations: [],
          issues: [],
          terminals: [],
        },
      ],
    });
    const notify = vi.fn();
    const withdraw = vi.fn();
    const controller = new BufferController({ notify });
    const stop = registerTreeActions(
      controller,
      store,
      { closeConversation: vi.fn(), withdraw },
      noTerminals,
    );
    render(
      <Layout
        controller={controller}
        tree={
          <Tree
            store={store}
            route={{ kind: "home" }}
            terminals={noTerminals}
            motion={fullMotion}
            schedule={() => () => {}}
          />
        }
        main={<p>主</p>}
      />,
    );
    await screen.findByText("#9 通知メール", { exact: true });
    const view = screen.getByText("#9 通知メール").closest("button")!;
    act(() => view.focus());
    expect(controller.windowPosition("tree")?.id).toBe("urgent:issue:d");
    press(view, "dd");
    await waitFor(() =>
      expect(notify.mock.calls).toEqual([
        ["#9 は閉じています。スレッドに答えるか、スレッドを終えると一覧から外れます", "error"],
      ]),
    );
    expect({
      confirmation: controller.snapshot().confirmation,
      withdraw: withdraw.mock.calls,
    }).toEqual({ confirmation: null, withdraw: [] });
    act(() => stop());
  });

  it("（US-068）動いているターミナルをプロジェクトの下の会話と issue の後に $ を付けて並べ、開いているターミナルの行を地と太字で示す", async () => {
    const tree = terminalTree({});
    await expandProject();
    expect(treeButtons().slice(4, 9)).toEqual([
      ["shop-api", false],
      ["○ 壁打ち", false],
      ["○#42 在庫", false],
      ["ターミナル try-2", false],
      ["ターミナル main", true],
    ]);
    act(() => tree.stop());
  });

  it("（US-068）ホームのディレクトリのターミナルが動いていると、プロジェクトの後に ホーム の見出しを出してその下に並べる", async () => {
    const tree = terminalTree({}, [{ id: "h", name: "~" }]);
    await expandProject();
    const home = screen.getByText("ホーム");
    expect(home.previousElementSibling?.textContent?.endsWith("$main")).toBe(true);
    expect(home.nextElementSibling?.textContent).toBe("$~");
    expect(treeButtons().slice(-4)).toEqual([
      ["ターミナル ~", false],
      ["統計", false],
      ["設定", false],
      ["ヘルプ", false],
    ]);
    act(() => tree.stop());
  });

  it("（US-068）ホームのディレクトリのターミナルの行で Enter を押すと、開く口にプロジェクトも worktree も渡さない", async () => {
    const tree = terminalTree({}, [{ id: "h", name: "~" }]);
    const view = await selectTerminal("~");
    fireEvent.keyDown(view, { key: "Enter" });
    await waitFor(() =>
      expect(tree.actions.open.mock.calls).toEqual([
        [{ projectId: null, projectName: null, worktreeId: null }, expect.any(Function)],
      ]),
    );
    act(() => tree.stop());
  });

  it("（US-068）ホームのディレクトリのターミナルの行で dd を押して y で答えると、そのターミナルを終える", async () => {
    const tree = terminalTree({}, [{ id: "h", name: "~" }]);
    const view = await selectTerminal("~");
    press(view, "dd");
    expect(tree.controller.snapshot().confirmation?.text).toBe(
      "ターミナル: ~ を終了しますか? 動いているコマンドも止まります",
    );
    await act(async () => tree.controller.answer(new KeyboardEvent("keydown", { key: "y" })));
    await waitFor(() => expect(tree.actions.end.mock.calls).toEqual([["h"]]));
    act(() => tree.stop());
  });

  it("（US-068）ターミナルの行で Enter を押すと、開く口にプロジェクトと worktree を渡す", async () => {
    const tree = terminalTree({});
    const view = await selectTerminal();
    fireEvent.keyDown(view, { key: "Enter" });
    await waitFor(() =>
      expect(tree.actions.open.mock.calls).toEqual([
        [{ projectId: "p", projectName: "shop-api", worktreeId: "w" }, expect.any(Function)],
      ]),
    );
    act(() => tree.stop());
  });

  it("ターミナルの行で Enter を押して作業ディレクトリが無ければ、エラーのメッセージを出してツリーを読み直す", async () => {
    const tree = terminalTree({
      open: async () => {
        throw new ConversationApiError(404, "not_found", "worktree がありません");
      },
    });
    const view = await selectTerminal();
    const loaded = tree.api.projects.mock.calls.length;
    fireEvent.keyDown(view, { key: "Enter" });
    await waitFor(() =>
      expect(tree.notify.mock.calls).toEqual([["worktree がありません", "error"]]),
    );
    expect(tree.api.projects.mock.calls.length).toBe(loaded + 1);
    act(() => tree.stop());
  });

  it("（US-068）ターミナルの行で dd を押して y で答えると、そのターミナルを終え、終了を知らせてツリーを読み直す", async () => {
    const tree = terminalTree({});
    const view = await selectTerminal();
    press(view, "dd");
    expect(tree.controller.snapshot().confirmation?.text).toBe(
      "ターミナル: try-2 を終了しますか? 動いているコマンドも止まります",
    );
    const loaded = tree.api.projects.mock.calls.length;
    await act(async () => tree.controller.answer(new KeyboardEvent("keydown", { key: "y" })));
    await waitFor(() =>
      expect(tree.notify.mock.calls).toEqual([["ターミナル: try-2 を終了しました", "info"]]),
    );
    expect({
      ended: tree.actions.end.mock.calls,
      reloaded: tree.api.projects.mock.calls.length - loaded,
    }).toEqual({ ended: [["t1"]], reloaded: 1 });
    act(() => tree.stop());
  });

  it.each([
    { status: 404, message: "ターミナルがありません", reloaded: 1 },
    { status: 500, message: "端末の終了を確認できませんでした。", reloaded: 0 },
  ])(
    "ターミナルを終える API が $status を返すと、エラーのメッセージを出し、読み直しは $reloaded 回",
    async ({ status, message, reloaded }) => {
      const tree = terminalTree({
        end: async () => {
          throw new ConversationApiError(status, "error", message);
        },
      });
      const view = await selectTerminal();
      press(view, "dd");
      const loaded = tree.api.projects.mock.calls.length;
      await act(async () => tree.controller.answer(new KeyboardEvent("keydown", { key: "y" })));
      await waitFor(() => expect(tree.notify.mock.calls).toEqual([[message, "error"]]));
      expect(tree.api.projects.mock.calls.length - loaded).toBe(reloaded);
      act(() => tree.stop());
    },
  );

  it("Space h・home・lsで一覧へ移り、projectは前方一致が一つのときだけ開く", async () => {
    const { store, api } = inboxFixture();
    const navigate = vi.fn();
    const notify = vi.fn();
    const controller = new BufferController({ navigate, notify });
    const unregister = registerInboxNavigation(controller, store);
    await controller.run("home");
    await controller.command("home");
    await controller.command("ls");
    await controller.command("project shop");
    api.projects.mockResolvedValue({ urgent: [], projects: [], homeTerminals: [] });
    await controller.command("project absent");
    const counts = { decision: 0, instruction: 0, working: 0 };
    api.projects.mockResolvedValue({
      homeTerminals: [],
      urgent: [],
      projects: [
        {
          id: "p",
          name: "shop-api",
          flowPaused: false,
          counts,
          conversations: [],
          issues: [],
          terminals: [],
        },
        {
          id: "q",
          name: "shop-web",
          flowPaused: false,
          counts,
          conversations: [],
          issues: [],
          terminals: [],
        },
      ],
    });
    await controller.command("project shop");
    expect(navigate.mock.calls).toEqual([["/"], ["/"], ["/"], ["/projects/p"]]);
    expect(notify.mock.calls).toEqual([
      ["プロジェクトが見つかりません", "info"],
      ["複数あります", "info"],
    ]);
    unregister();
  });
});

it("要対応を畳んだままプロジェクトを展開しても、検索をやめると両方の開閉が戻る", async () => {
  const tree = urgentTree();
  const urgent = await screen.findByRole("button", { name: "要対応 2 件" });
  const project = screen.getByRole("button", { name: "shop-api を開閉" });
  expect(urgent).toHaveAttribute("aria-expanded", "true");
  expect(project).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(urgent);
  fireEvent.click(project);
  press(project, "/");
  const search = screen.getByRole("textbox", { name: "題名・プロジェクト名" });
  fireEvent.change(search, { target: { value: "  在庫  " } });
  const matches = screen.getAllByText(
    (_, el) => !!el?.matches("[data-clip]") && el.textContent === "#42 在庫",
  );
  expect(matches).toHaveLength(2);
  fireEvent.keyDown(search, { key: "Enter" });
  expect(matches[0].closest("button")).toHaveFocus();
  press(document.activeElement as HTMLElement, "h");
  expect(urgent).toHaveFocus();
  press(urgent, "<Esc>");
  expect(urgent).toHaveAttribute("aria-expanded", "false");
  expect(project).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "ツリーを検索" })).toHaveFocus();
  act(() => tree.stop());
});

it("ツリーを開き直すと展開したプロジェクトと子のボタンを戻し、子が消えたら親に戻る", async () => {
  const tree = urgentTree();
  await expandProject();
  const chat = screen.getByText("調査").closest("button")!;
  act(() => chat.focus());
  press(chat, "<Space>m");
  await act(async () => tree.controller.toggleTree());
  await screen.findByText("調査");
  act(() => tree.controller.focus("tree"));
  expect(screen.getByText("調査").closest("button")).toHaveFocus();
  const data = urgentData();
  data.projects[0].conversations.pop();
  tree.api.projects.mockResolvedValue(data);
  await act(() => tree.store.reload());
  expect(screen.getByTitle("作業中 2 件").closest("button")).toHaveFocus();
  act(() => tree.stop());
});
it("ツリーで解除した dd は使わず、割り当てた列の途中で対象を変更したら持ち越さない", async () => {
  const tree = urgentTree(undefined, { keys: true });
  const chat = (await screen.findByText("壁打ち")).closest("button")!;
  const issue = screen.getByText("#42 在庫").closest("button")!;
  act(() => chat.focus());
  press(chat, "ddx");
  expect(tree.closeConversation.mock.calls).toEqual([]);
  act(() => issue.focus());
  press(issue, "x");
  expect(tree.controller.snapshot().confirmation).toBeNull();
  act(() => chat.focus());
  press(chat, "xx");
  expect(tree.closeConversation.mock.calls).toEqual([["c", "壁打ち", "p"]]);
  act(() => tree.stop());
});

it("タブ内で同じワークスペースを読み直すと要対応とプロジェクトの開閉と子の操作先を戻す", async () => {
  const storage = new Map<string, string>();
  const reload = (id: string, revision = 0) =>
    new PositionStore(
      {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => {
          storage.set(key, value);
        },
      },
      undefined,
      { id, revision, reset: false },
    );
  const positions = reload("a");
  const first = urgentTree(undefined, { positions });
  const urgent = await screen.findByRole("button", { name: "要対応 2 件" });
  fireEvent.click(urgent);
  await expandProject();
  const chat = screen.getByText("調査").closest("button")!;
  act(() => chat.focus());
  first.result.unmount();
  first.stop();
  expect(reload("b").expansion()).toEqual({ urgent: true, projects: [] });
  const next = urgentTree(undefined, { positions: reload("a") });
  expect((await screen.findByText("調査")).closest("button")).toHaveFocus();
  expect(screen.getByRole("button", { name: "要対応 2 件" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  act(() => next.stop());
  expect(reload("a", 1).expansion()).toEqual({ urgent: false, projects: ["p"] });
});

it("プレフィックスが / のときツリーでは Tab で検索を選び、/ m で閉じる", async () => {
  const tree = urgentTree(undefined, { leader: "/" });
  await screen.findByText("壁打ち");
  act(() => tree.controller.focus("tree"));
  const home = screen.getByRole("button", { name: "一覧" });
  press(home, "<Tab>");
  const search = screen.getByRole("button", { name: "ツリーを検索" });
  expect(search).toHaveFocus();
  press(search, "<CR>");
  const input = screen.getByRole("textbox", { name: "題名・プロジェクト名" });
  expect(input).toHaveFocus();
  press(input, "<Esc>");
  press(search, "/");
  expect(screen.getByLabelText("続けて押せるキー")).toHaveTextContent("ツリーを開く・閉じる");
  press(search, "m");
  expect(tree.controller.snapshot().treeOpen).toBe(false);
  act(() => tree.stop());
});

it("初回取得に失敗しても検索欄へ移り、閉じると虫眼鏡に戻れる", async () => {
  const tree = urgentTree(undefined, {
    load: async () => {
      throw new Error("取得失敗");
    },
  });
  await screen.findByRole("alert");
  const search = screen.getByRole("button", { name: "ツリーを検索" });
  act(() => search.focus());
  fireEvent.click(search);
  const input = screen.getByRole("textbox", { name: "題名・プロジェクト名" });
  expect(input).toHaveFocus();
  fireEvent.keyDown(input, { key: "[", ctrlKey: true });
  expect(search).toHaveFocus();
  press(search, "/");
  const close = screen.getByRole("button", { name: "検索を閉じる" });
  act(() => close.focus());
  fireEvent.click(close);
  expect(search).toHaveFocus();
  act(() => tree.stop());
});

function measureTitle(clip: HTMLElement, size: { height?: number; width?: number }) {
  const button = clip.closest("button")!;
  const list = button.closest("[data-tree-list]")!;
  list.getBoundingClientRect = () => new DOMRect(0, 0, 220, 500);
  button.getBoundingClientRect = () => new DOMRect(0, 60, 200, 55);
  Object.defineProperties(clip, {
    clientHeight: { value: 40 },
    scrollHeight: { value: size.height ?? 40 },
    clientWidth: { value: 160 },
    scrollWidth: { value: size.width ?? 160 },
  });
  return button;
}

it("ツリーを操作していない間も、要対応で2行を超える題名と配下で幅を超える題名だけをマウスで全文表示する", async () => {
  const tree = urgentTree();
  await expandProject();
  const [urgent, child] = screen.getAllByText("#42 在庫");
  const short = measureTitle(screen.getByText("調査"), {});
  for (const button of [
    measureTitle(urgent, { height: 60 }),
    measureTitle(child, { width: 180 }),
  ]) {
    fireEvent.mouseOver(button);
    expect(screen.getByRole("tooltip").textContent).toBe("#42 在庫");
    fireEvent.mouseLeave(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
  }
  fireEvent.mouseOver(short);
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => short.focus());
  fireEvent.mouseLeave(short);
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => tree.stop());
});

it("issue の番号とターミナル名は、通常表示と省略された全文の同じところを強調する", async () => {
  const tree = terminalTree({});
  await expandProject();
  act(() => tree.controller.focus("tree"));
  press(screen.getByRole("button", { name: "一覧" }), "/");
  fireEvent.change(screen.getByRole("textbox", { name: "題名・プロジェクト名" }), {
    target: { value: " 2 " },
  });
  const marks = Array.from(document.querySelectorAll<HTMLElement>("button mark"));
  expect(marks.map((m) => m.textContent)).toEqual(["2", "2"]);
  for (const mark of marks) {
    const button = measureTitle(mark.closest<HTMLElement>("[data-clip]")!, { width: 200 });
    act(() => button.focus());
    expect(screen.getByRole("tooltip").querySelector("mark")?.textContent).toBe("2");
  }
  act(() => tree.stop());
});

it("ツリーの「改善案」を押すと、改善案の画面を開き、操作中のウィンドウを主のウィンドウにする", async () => {
  const { store } = inboxFixture();
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  const improvements = createImprovementsStore({
    api: { list: vi.fn(async () => []), detail: vi.fn() },
    subscribe: () => () => {},
  });
  await act(async () => {
    render(
      <Layout
        controller={controller}
        tree={
          <Tree
            store={store}
            route={{ kind: "home" }}
            terminals={noTerminals}
            improvements={improvements}
            motion={fullMotion}
            schedule={() => () => {}}
          />
        }
        main={<ItemWindow side="main" lines={[]} onReady={() => undefined} />}
      />,
    );
  });
  const link = screen.getByRole("button", { name: "改善案" });
  act(() => controller.focus("tree"));
  act(() => link.focus());
  await act(async () => fireEvent.click(link));
  expect([navigate.mock.calls.map(([url]) => url), controller.snapshot().active]).toEqual([
    ["/improvements"],
    "main",
  ]);
});

describe("左のツリーの「改善案」の作業中の表示", () => {
  const item = (id: string, state: ImprovementItem["state"], regenerating = false) => ({
    id,
    kind: "add" as const,
    target: "harness" as const,
    project: null,
    title: id,
    repository: "owner/harness",
    defaultBranch: "main",
    headCommit: `${id}-head`,
    lessonStatement: "教訓",
    stage: null,
    evidenceCount: 2,
    loosensVerification: false,
    state,
    error: null,
    revertError: null,
    regenerating,
    createdAt: 1,
  });
  const view = (state: Partial<ImprovementState>): ImprovementView => ({
    enabled: true,
    provider: "claude",
    providerSaved: false,
    personalRepository: "",
    personalPaths: "",
    sukunaProject: null,
    state: {
      lastStartedAt: 1,
      lastFinishedAt: null,
      lastKind: "daily",
      lastFullStartedAt: 1,
      running: false,
      lastError: null,
      progress: null,
      ...state,
    },
  });
  async function improvementsTree(reduced: boolean) {
    const timers = manualTimers();
    const receivers = new Map<string, (message?: ServerMessage) => void>();
    const loaded = {
      items: [item("a", "open"), item("b", "open")],
      view: view({ running: true, progress: { step: "propose", done: 3, total: 8 } }),
    };
    const improvements = createImprovementsStore({
      api: { list: vi.fn(async () => loaded.items), detail: vi.fn() },
      subscribe: (topic, receive) => {
        receivers.set(topic, receive);
        return () => receivers.delete(topic);
      },
      settings: async () => loaded.view,
    });
    const { store } = inboxFixture();
    await act(async () => {
      render(
        <Layout
          controller={new BufferController({})}
          tree={
            <Tree
              store={store}
              route={{ kind: "home" }}
              terminals={noTerminals}
              improvements={improvements}
              motion={{ subscribe: () => () => {}, snapshot: () => reduced }}
              schedule={timers.schedule}
            />
          }
          main={<p>主</p>}
        />,
      );
    });
    const link = () => screen.getByRole("button", { name: /^改善案/ });
    const shown = () => ({
      name: link().getAttribute("aria-label"),
      text: link().textContent,
      bar: link().querySelector("[role=progressbar]")?.getAttribute("aria-valuenow") ?? null,
    });
    const receive = async (topic: string, next: Partial<typeof loaded>) => {
      Object.assign(loaded, next);
      await act(async () =>
        receivers.get(topic)!({
          topic,
          seq: 1,
          type: "settings_changed",
          payload: {},
        } as ServerMessage),
      );
    };
    return { timers, shown, receive };
  }

  it("（US-089）教訓をまとめる回・反映・作り直しのどれかが動いているあいだ、左のツリーの「改善案」は回る印と作業の文を出し、回ではいまの手順の終えた件数・全件数・割合も出す", async () => {
    const tree = await improvementsTree(false);
    const frames = [tree.shown()];
    tree.timers.tick();
    frames.push(tree.shown());
    await tree.receive("app", { view: view({ running: false }) });
    await tree.receive("improvements", { items: [item("a", "applying"), item("b", "open", true)] });
    frames.push(tree.shown());
    await tree.receive("improvements", { items: [item("b", "open", true)] });
    frames.push(tree.shown());
    await tree.receive("improvements", { items: [item("b", "open")] });
    frames.push(tree.shown());
    expect(frames).toEqual([
      {
        name: "改善案、改善案を作っています、3 / 8 件 · 37.50%、レビューを待つ改善案 2 件",
        text: "·改善案2改善案を作っています3 / 8 件 · 37.50%",
        bar: "37.5",
      },
      {
        name: "改善案、改善案を作っています、3 / 8 件 · 37.50%、レビューを待つ改善案 2 件",
        text: "✢改善案2改善案を作っています3 / 8 件 · 37.50%",
        bar: "37.5",
      },
      {
        name: "改善案、反映しています、レビューを待つ改善案 1 件",
        text: "·改善案1反映しています",
        bar: null,
      },
      {
        name: "改善案、作り直しています、レビューを待つ改善案 1 件",
        text: "·改善案1作り直しています",
        bar: null,
      },
      { name: "改善案、レビューを待つ改善案 1 件", text: "改善案1", bar: null },
    ]);
  });

  it("動きを減らす設定のときは、「改善案」の作業中の印を ✻ で止めて回さない", async () => {
    const tree = await improvementsTree(true);
    expect([tree.shown().text, tree.timers.count()]).toEqual([
      "✻改善案2改善案を作っています3 / 8 件 · 37.50%",
      0,
    ]);
  });
});

it.each([
  {
    name: "統計の画面の外",
    route: { kind: "home" } as Route,
    expected: { opened: ["/stats"], reopened: 0, active: "main" },
  },
  {
    name: "統計の画面",
    route: { kind: "stats" } as Route,
    expected: { opened: [], reopened: 1, active: "main" },
  },
])(
  "（US-092）$name で左のツリーの「統計」で Enter を押すと、統計の画面を開くか開き直し、主のウィンドウを操作先にする",
  async ({ route, expected }) => {
    const { store } = inboxFixture();
    const navigate = vi.fn();
    const openStats = vi.fn();
    const controller = new BufferController({ navigate });
    await act(async () => {
      render(
        <Layout
          controller={controller}
          tree={
            <Tree
              store={store}
              route={route}
              terminals={noTerminals}
              openStats={openStats}
              motion={fullMotion}
              schedule={() => () => {}}
            />
          }
          main={<ItemWindow side="main" lines={[]} onReady={() => undefined} />}
        />,
      );
    });
    const link = screen.getByRole("button", { name: "統計" });
    act(() => controller.focus("tree"));
    act(() => link.focus());
    act(() => press(link, "<CR>"));
    expect({
      opened: navigate.mock.calls.map(([url]) => url),
      reopened: openStats.mock.calls.length,
      active: controller.snapshot().active,
    }).toEqual(expected);
  },
);
