import { PositionStore } from "../buffer/position-store";
import { conversationActionHelp } from "../lib/conversation/keymap";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { Layout } from "../buffer/Layout";
import { BufferController } from "../buffer/controller";
import { ConversationApiError } from "../lib/conversation/api";
import { createImprovementsStore } from "../lib/improvements-api";
import { createProjectRemoval } from "../lib/projects/removal";
import { inboxFixture } from "../lib/inbox.test-support";
import { InboxApiError } from "../lib/inbox-store";
import type { ProjectsResponse } from "../../shared/inbox/schema";
import type { Route } from "../lib/routes";
import { Tree, registerInboxNavigation, registerTreeActions } from "./tree";
import { ItemWindow } from "../items/ItemWindow";
import { press } from "../items/item-window.test-support";
import { fullMotion, type Schedule } from "./working-line";
import type { Improvement, ImprovementsResponse } from "../../shared/api/improvements";
import type { ImprovementState, ImprovementView } from "../../shared/settings/improvement";
import type { ServerMessage } from "../../shared/ws";

const emptyRound: ImprovementView = {
  enabled: true,
  personalRepository: "",
  personalPaths: "",
  state: {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: null,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: null,
  },
};

const noTerminals = { open: vi.fn(), end: vi.fn() };

function terminalTree(
  terminals: { open?: () => Promise<void>; end?: () => Promise<void> },
  homeTerminals: ProjectsResponse["homeTerminals"] = [],
  options: { route?: Route; routes?: readonly Route[] } = {},
) {
  const { store, api } = inboxFixture();
  api.projects.mockResolvedValue({
    homeTerminals,
    urgent: [],
    projects: [
      {
        id: "p",
        name: "shop-api",
        colorIndex: 0,
        counts: { decision: 0, instruction: 0, working: 0 },
        conversationTotal: 1,
        conversations: [{ id: "c", title: "壁打ち", sign: "waiting", unread: false }],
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
  const stop = registerTreeActions(controller, store, { withdrawConversation: vi.fn() }, actions);
  const result = render(
    <Layout
      controller={controller}
      tree={
        <Tree
          store={store}
          route={options.route ?? { kind: "terminal", id: "t2" }}
          routes={options.routes}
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
        key: "conversation:c",
        lastActivityAt: 60000,
        id: "c",
        project: { id: "p", name: "shop-api" },
        title: "壁打ち",
        sign: "instruction",
        unread: true,
      },
    ],
    projects: [
      {
        id: "p",
        name: "shop-api",
        colorIndex: 0,
        counts: { decision: 0, instruction: 1, working: 1 },
        conversationTotal: 2,
        conversations: [
          { id: "c", title: "壁打ち", sign: "instruction", unread: true },
          { id: "w", title: "調査", sign: "working", unread: false },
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
    routes?: readonly Route[];
  } = {},
) {
  const { store, api } = inboxFixture();
  api.projects.mockImplementation(working.load ?? (async () => urgentData()));
  const navigate = vi.fn();
  const withdrawConversation = vi.fn();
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
  controller.actions.declareHelp(conversationActionHelp());
  const stop = registerTreeActions(controller, store, { withdrawConversation }, noTerminals);
  const result = render(
    <Layout
      controller={controller}
      tree={
        <Tree
          store={store}
          route={route}
          routes={working.routes}
          terminals={noTerminals}
          motion={{ subscribe: () => () => {}, snapshot: () => working.reduced ?? false }}
          schedule={working.schedule ?? (() => () => {})}
        />
      }
      main={<p>主</p>}
    />,
  );
  return { store, api, controller, navigate, withdrawConversation, stop, result };
}

function textWithoutIcons(element: Element) {
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll(".nf").forEach((icon) => icon.remove());
  return clone.textContent;
}

function treeButtons() {
  return Array.from(
    screen.getByRole("region", { name: "mantra" }).querySelectorAll("button"),
    (button) => [
      button.getAttribute("aria-label") ?? textWithoutIcons(button),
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
          colorIndex: 0,
          counts: { decision: 0, instruction: 0, working: 0 },
          conversationTotal: 1,
          conversations: [{ id: "c", title: "", sign: "working", unread: false }],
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
      ["shop-api", true],
      ["· (題名なし)", false],
      ["定期タスク", false],
      ["統計", false],
      ["設定", false],
      ["ヘルプ", false],
    ]);
    expect(screen.getByText("要対応はありません")).toBeVisible();
    expect(result.container.querySelectorAll(".cm-editor")).toHaveLength(0);
    const project = screen.getByRole("button", { name: "shop-api" });
    act(() => project.focus());
    press(project, "<CR>");
    expect(navigate.mock.calls).toEqual([["/projects/p"]]);
    api.projects.mockResolvedValue({ urgent: [], projects: [], homeTerminals: [] });
    await act(() => store.reload());
    await waitFor(() => expect(screen.getByRole("button", { name: "一覧" })).toHaveFocus());
  });

  it("（US-002）判断待ちと指示待ちの会話を要対応の下とプロジェクトの下の両方に出し、開いている会話は両方の行を地と太字で示し、プロジェクトの見出しに判断待ち・指示待ち・作業中の件数を出す", async () => {
    const tree = urgentTree({ kind: "conversation", id: "c" });
    await expandProject();
    expect(treeButtons()).toEqual([
      ["一覧", false],
      ["ツリーを検索", false],
      ["要対応 1 件", false],
      ["› 壁打ちshop-api1分前", true],
      ["shop-api を開閉", false],
      ["shop-api›1✻1", false],
      ["› 壁打ち", true],
      ["· 調査", false],
      ["定期タスク", false],
      ["統計", false],
      ["設定", false],
      ["ヘルプ", false],
    ]);
    expect(
      screen
        .getAllByRole("img", { name: "未読" })
        .map((dot) => dot.closest("button")?.classList.contains("font-bold")),
    ).toEqual([true, true]);
    expect(screen.getByTitle("作業中 1 件").textContent).toBe("✻1");
    fireEvent.click(screen.getByRole("button", { name: "ツリーを検索" }));
    const input = screen.getByRole("textbox", { name: "題名・プロジェクト名" });
    const searchMarks = (value: string) => {
      fireEvent.change(input, { target: { value } });
      return [...document.querySelectorAll("button mark")].map((mark) => mark.textContent);
    };
    expect({ 壁打ち: searchMarks("壁打ち"), shop: searchMarks("shop") }).toEqual({
      壁打ち: ["壁打ち", "壁打ち"],
      shop: ["shop", "shop"],
    });
    act(() => tree.stop());
  });

  it("（US-002）左のツリーの要対応の行は、最後の更新の時刻が 0 のとき経過の代わりに記録なしと書き、読み上げの名前にも記録なしを含める", async () => {
    const data = urgentData();
    const tree = urgentTree(
      { kind: "home" },
      { load: async () => ({ ...data, urgent: [{ ...data.urgent[0]!, lastActivityAt: 0 }] }) },
    );
    await expandProject();
    const row = await screen.findByRole("button", {
      name: "指示待ち未読会話 壁打ちshop-api記録なし",
    });
    expect(textWithoutIcons(row)).toBe("› 壁打ちshop-api記録なし");
    act(() => tree.stop());
  });

  it("（US-002）マージ承認待ちの会話の行は PR のアイコンと「マージ承認待ち」の読み上げになり、待ちの会話の行は ○ のままである", async () => {
    const data: ProjectsResponse = {
      homeTerminals: [],
      urgent: [],
      projects: [
        {
          id: "p",
          name: "shop-api",
          colorIndex: 0,
          counts: { decision: 0, instruction: 0, working: 0 },
          conversationTotal: 2,
          conversations: [
            { id: "m", title: "承認待ち", sign: "merge_approval", unread: false },
            { id: "w", title: "PR 待ち", sign: "waiting", unread: false },
          ],
          terminals: [],
        },
      ],
    };
    const tree = urgentTree({ kind: "home" }, { load: async () => data });
    await expandProject();
    const signOf = (title: string, name: string) => {
      const row = screen.getByText(title).closest("button")!;
      const sign = row.querySelector(`[role="img"][aria-label="${name}"]`)!;
      return {
        label: sign.getAttribute("aria-label"),
        icon: sign.querySelector(".nf")?.textContent ?? null,
        mark: sign.querySelector(".nf") === null ? sign.textContent : null,
      };
    };
    expect({
      merge: signOf("承認待ち", "マージ承認待ち"),
      waiting: signOf("PR 待ち", "待ち"),
    }).toEqual({
      merge: { label: "マージ承認待ち", icon: "\uEA64", mark: null },
      waiting: { label: "待ち", icon: null, mark: "○" },
    });
    act(() => tree.stop());
  });

  it("（US-002）左のツリーの会話・検索・統計・設定・ヘルプのアイコンは Nerd Font のグリフで描かれる", async () => {
    const tree = urgentTree();
    await expandProject();
    const conversation = document.querySelector<HTMLElement>(
      'button[data-focus="project:p:conversation:c"]',
    )!;
    const icon = (root: Element) => root.querySelector(".nf")?.textContent;
    expect({
      conversation: icon(conversation.querySelector('[role="img"][aria-label="会話"]')!),
      search: icon(screen.getByRole("button", { name: "ツリーを検索" })),
      stats: icon(screen.getByRole("button", { name: "統計" })),
      settings: icon(screen.getByRole("button", { name: "設定" })),
      help: icon(screen.getByRole("button", { name: "ヘルプ" })),
    }).toEqual({
      conversation: "\uEA6B",
      search: "\uEA6D",
      stats: "\uEB03",
      settings: "\uEB51",
      help: "\uEB32",
    });
    act(() => tree.stop());
  });

  it("（US-103）左のツリーの要対応とプロジェクトの下の会話の行で、結び付いた有効な定期タスクがあるときだけ吹き出しの代わりに時計のアイコンと件数の読み上げ名を出す", async () => {
    const data: ProjectsResponse = {
      homeTerminals: [],
      urgent: [
        {
          key: "conversation:c",
          lastActivityAt: 60000,
          id: "c",
          project: { id: "p", name: "shop-api" },
          title: "壁打ち",
          sign: "instruction",
          unread: true,
          scheduleTaskCount: 2,
        },
        {
          key: "conversation:one",
          lastActivityAt: 50000,
          id: "one",
          project: { id: "p", name: "shop-api" },
          title: "一件",
          sign: "instruction",
          unread: false,
          scheduleTaskCount: 1,
        },
      ],
      projects: [
        {
          id: "p",
          name: "shop-api",
          colorIndex: 0,
          counts: { decision: 0, instruction: 2, working: 1 },
          conversationTotal: 3,
          conversations: [
            { id: "c", title: "壁打ち", sign: "instruction", unread: true, scheduleTaskCount: 2 },
            { id: "one", title: "一件", sign: "instruction", unread: false, scheduleTaskCount: 1 },
            { id: "w", title: "調査", sign: "working", unread: false },
          ],
          terminals: [],
        },
      ],
    };
    const tree = urgentTree({ kind: "home" }, { load: async () => data });
    await expandProject();
    const iconOf = (focus: string, name: string) => {
      const button = document.querySelector<HTMLButtonElement>(`button[data-focus="${focus}"]`)!;
      const icon = button.querySelector<HTMLElement>(`[role="img"][aria-label="${name}"]`)!;
      const glyph = icon.querySelector<HTMLElement>(".nf")!;
      return { glyph: glyph.textContent, size: glyph.style.fontSize };
    };
    expect({
      urgent: iconOf("urgent:conversation:c", "定期タスク 2 件"),
      urgentOne: iconOf("urgent:conversation:one", "定期タスク 1 件"),
      project: iconOf("project:p:conversation:c", "定期タスク 2 件"),
      projectOne: iconOf("project:p:conversation:one", "定期タスク 1 件"),
      plain: iconOf("project:p:conversation:w", "会話"),
      urgentComment: document.querySelector(
        'button[data-focus="urgent:conversation:c"] [role="img"][aria-label="会話"]',
      ),
      projectComment: document.querySelector(
        'button[data-focus="project:p:conversation:c"] [role="img"][aria-label="会話"]',
      ),
    }).toEqual({
      urgent: { glyph: "", size: "15px" },
      urgentOne: { glyph: "", size: "15px" },
      project: { glyph: "", size: "15px" },
      projectOne: { glyph: "", size: "15px" },
      plain: { glyph: "", size: "15px" },
      urgentComment: null,
      projectComment: null,
    });
    act(() => tree.stop());
  });

  it("作業中の会話の行の記号を一覧のカードと同じ字の順で回し、見出しの件数の ✻ は回さない", async () => {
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
    expect({ frames, counts: screen.getByTitle("作業中 1 件").textContent }).toEqual({
      frames: [["·"], ["✢"], ["✳"]],
      counts: "✻1",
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
    }).toEqual({ signs: ["✻"], timers: 0 });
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
        key: "conversation:d",
        lastActivityAt: 60000,
        id: "d",
        project: { id: "p", name: "shop-api" },
        title: "追加",
        sign: "instruction",
        unread: false,
      });
      const [project] = data.projects;
      project!.counts = { decision: 0, instruction: 2, working: 1 };
      project!.conversations.push({
        id: "d",
        title: "追加",
        sign: "instruction",
        unread: false,
      });
      tree.api.projects.mockResolvedValue(data);
      await act(() => tree.store.reload());
      expect(screen.getAllByText("追加")).toHaveLength(2);
      expect(screen.getByRole("textbox", { name: "題名・プロジェクト名" })).toHaveValue("SHOP-API");
      expect(screen.getAllByText("壁打ち")[index].closest("button")).toHaveFocus();
      act(() => tree.stop());
    },
  );

  it("要対応の下の行で Enter を押すと会話を開き、dd を押すとプロジェクトの下の同じ行と同じ操作を出す", async () => {
    const tree = urgentTree();
    await screen.findAllByText("壁打ち", { exact: true });
    const view = screen.getByText("壁打ち").closest("button")!;
    act(() => view.focus());
    fireEvent.keyDown(view, { key: "Enter" });
    press(view, "dd");
    expect({
      navigate: tree.navigate.mock.calls,
      closing: tree.withdrawConversation.mock.calls,
      confirmation: tree.controller.snapshot().confirmation?.text ?? null,
    }).toEqual({
      navigate: [["/conversations/c"]],
      closing: [["c", "壁打ち", "p"]],
      confirmation: null,
    });
    act(() => tree.stop());
  });

  it("（US-068）動いているターミナルをプロジェクトの下の会話と issue の後に $ を付けて並べ、開いているターミナルの行を地と太字で示す", async () => {
    const tree = terminalTree({});
    await expandProject();
    expect(treeButtons().slice(4, 8)).toEqual([
      ["shop-api", false],
      ["○ 壁打ち", false],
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
    expect(treeButtons().slice(-5)).toEqual([
      ["ターミナル ~", false],
      ["定期タスク", false],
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
    controller.changeScreen("/elsewhere");
    await controller.run("home");
    controller.changeScreen("/elsewhere");
    await controller.command("home");
    controller.changeScreen("/elsewhere");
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
          colorIndex: 0,
          counts,
          conversationTotal: 0,
          conversations: [],
          terminals: [],
        },
        {
          id: "q",
          name: "shop-web",
          colorIndex: 1,
          counts,
          conversationTotal: 0,
          conversations: [],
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
  const urgent = await screen.findByRole("button", { name: "要対応 1 件" });
  const project = screen.getByRole("button", { name: "shop-api を開閉" });
  expect(urgent).toHaveAttribute("aria-expanded", "true");
  expect(project).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(urgent);
  fireEvent.click(project);
  press(project, "/");
  const search = screen.getByRole("textbox", { name: "題名・プロジェクト名" });
  fireEvent.change(search, { target: { value: "  壁打ち  " } });
  const matches = screen.getAllByText(
    (_, el) => !!el?.matches("[data-clip]") && el.textContent?.trim() === "壁打ち",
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
  expect(screen.getByTitle("作業中 1 件").closest("button")).toHaveFocus();
  act(() => tree.stop());
});
it("ツリーで解除した dd は使わず、割り当てた列の途中で対象を変更したら持ち越さない", async () => {
  const tree = urgentTree(undefined, { keys: true });
  const chat = (await screen.findByText("壁打ち")).closest("button")!;
  act(() => chat.focus());
  press(chat, "ddx");
  expect(tree.withdrawConversation.mock.calls).toEqual([]);
  act(() => chat.focus());
  press(chat, "xx");
  expect(tree.withdrawConversation.mock.calls).toEqual([["c", "壁打ち", "p"]]);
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
  positions.setScreen("/", { active: "tree" });
  const first = urgentTree(undefined, { positions });
  const urgent = await screen.findByRole("button", { name: "要対応 1 件" });
  fireEvent.click(urgent);
  await expandProject();
  const chat = screen.getByText("調査").closest("button")!;
  act(() => chat.focus());
  first.result.unmount();
  first.stop();
  expect(reload("b").expansion()).toEqual({ urgent: true, projects: [] });
  const next = urgentTree(undefined, { positions: reload("a") });
  expect((await screen.findByText("調査")).closest("button")).toHaveFocus();
  expect(screen.getByRole("button", { name: "要対応 1 件" })).toHaveAttribute(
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

function measureClip(
  clip: HTMLElement,
  width: number | (() => number),
  box: { button?: (() => DOMRect) | DOMRect } = {},
) {
  const button = clip.closest("button")!;
  const list = button.closest("[data-tree-list]")!;
  list.getBoundingClientRect = () => new DOMRect(0, 0, 220, 500);
  const buttonBox = box.button;
  button.getBoundingClientRect =
    typeof buttonBox === "function" ? buttonBox : () => buttonBox ?? new DOMRect(0, 60, 200, 55);
  Object.defineProperties(clip, {
    clientWidth: { value: 160, configurable: true },
    scrollWidth: {
      configurable: true,
      get: () => (typeof width === "function" ? width() : width),
    },
  });
  return button;
}

it("幅を超える題名だけをマウスで全文表示し、高さだけで切れた題名は表示しない", async () => {
  const tree = urgentTree();
  await expandProject();
  const [urgent, child] = screen.getAllByText("壁打ち");
  let urgentWidth = 160;
  const urgentButton = measureClip(urgent, () => urgentWidth);
  Object.defineProperties(urgent, {
    clientHeight: { value: 40, configurable: true },
    scrollHeight: { value: 80, configurable: true },
  });
  fireEvent.mouseOver(urgentButton);
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.mouseLeave(urgentButton);
  urgentWidth = 200;
  fireEvent.mouseOver(urgentButton);
  expect(screen.getByRole("tooltip").textContent?.trim()).toBe("壁打ち");
  fireEvent.mouseLeave(urgentButton);
  expect(screen.queryByRole("tooltip")).toBeNull();
  const childButton = measureClip(child, 180);
  fireEvent.mouseOver(childButton);
  expect(screen.getByRole("tooltip").textContent?.trim()).toBe("壁打ち");
  fireEvent.mouseLeave(childButton);
  const short = measureClip(screen.getByText("調査"), 160);
  fireEvent.mouseOver(short);
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => short.focus());
  fireEvent.mouseLeave(short);
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => tree.stop());
});

it.each([
  {
    case: "題名と所属名の両方が切れているときは題名の下に所属名を出す",
    titleWidth: 200,
    projectWidth: 180,
    main: "壁打ち",
    sub: "shop-api",
  },
  {
    case: "題名が収まり所属名だけが切れているときは所属名だけを 13px の ink で出す",
    titleWidth: 160,
    projectWidth: 180,
    main: "shop-api",
    sub: null,
  },
])("要対応の全文のカードは$case", async ({ titleWidth, projectWidth, main, sub }) => {
  const tree = urgentTree();
  const urgentTitle = await screen.findByText("壁打ち");
  const urgentButton = measureClip(urgentTitle, titleWidth);
  const projectClip = [...urgentButton.querySelectorAll<HTMLElement>("[data-clip]")].find(
    (clip) => clip !== urgentTitle,
  )!;
  measureClip(projectClip, projectWidth);
  act(() => urgentButton.focus());
  const body = screen.getByRole("tooltip").firstElementChild!;
  expect(body.textContent).toBe(main + (sub ?? ""));
  if (sub) {
    const subElement = body.querySelector("span")!;
    expect(subElement.textContent).toBe(sub);
    expect(
      ["block", "mt-1", "text-[12px]", "leading-[17px]", "text-muted"].filter((name) =>
        subElement.classList.contains(name),
      ),
    ).toEqual(["block", "mt-1", "text-[12px]", "leading-[17px]", "text-muted"]);
  } else {
    expect(body.querySelector("span")).toBeNull();
  }
  act(() => tree.stop());
});

it("要対応の所属名を全文で出すときも、検索で一致した文字に印を付ける", async () => {
  const tree = urgentTree();
  await screen.findByText("壁打ち");
  fireEvent.click(screen.getByRole("button", { name: "ツリーを検索" }));
  fireEvent.change(screen.getByRole("textbox", { name: "題名・プロジェクト名" }), {
    target: { value: "shop" },
  });
  const [urgentTitle] = screen.getAllByText("壁打ち");
  const urgentButton = measureClip(urgentTitle, 200);
  const projectClip = [...urgentButton.querySelectorAll<HTMLElement>("[data-clip]")].find(
    (clip) => clip !== urgentTitle,
  )!;
  measureClip(projectClip, 180);
  act(() => urgentButton.focus());
  const sub = screen.getByRole("tooltip").firstElementChild!.querySelector("span")!;
  expect(sub.querySelector("mark")?.textContent).toBe("shop");
  act(() => tree.stop());
});

it("全文のカードはツリーの右端から 12px 空け、ボタンの中央の高さに合わせ、三角の中心をボタンの中央に置く", async () => {
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("innerHeight", 900);
  try {
    const tree = urgentTree();
    const urgentTitle = await screen.findByText("壁打ち");
    const button = measureClip(urgentTitle, 200);
    button.closest("section")!.getBoundingClientRect = () => new DOMRect(0, 0, 240, 800);
    act(() => button.focus());
    const tooltip = screen.getByRole("tooltip");
    expect({
      left: tooltip.style.left,
      top: tooltip.style.top,
      maxWidth: tooltip.style.maxWidth,
      arrow: tooltip.querySelector<HTMLElement>("[data-tree-tip-arrow]")!.style.top,
    }).toEqual({ left: "252px", top: "57.5px", maxWidth: "288px", arrow: "22px" });
    act(() => tree.stop());
  } finally {
    height.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("フォーカスとマウスが別の項目にあるときはマウスを乗せた項目の全文を優先する", async () => {
  const tree = urgentTree();
  await expandProject();
  const [urgentTitle] = screen.getAllByText("壁打ち");
  const urgentButton = measureClip(urgentTitle, 200);
  const investigateButton = measureClip(screen.getByText("調査"), 200);
  const projectHeader = screen.getAllByText("shop-api")[1].closest("button")!;
  act(() => urgentButton.focus());
  expect(screen.getByRole("tooltip").textContent?.trim()).toBe("壁打ち");
  fireEvent.mouseOver(investigateButton);
  expect(screen.getByRole("tooltip").textContent?.trim()).toBe("調査");
  fireEvent.mouseLeave(investigateButton);
  expect(screen.getByRole("tooltip").textContent?.trim()).toBe("壁打ち");
  fireEvent.mouseOver(projectHeader);
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => tree.stop());
});

it("マウスを乗せた項目が並び替わっても、同じ位置に来た別の項目の全文は出さない", async () => {
  let data = urgentData();
  const tree = urgentTree(undefined, { load: async () => data });
  await expandProject();
  const [, projectC] = screen.getAllByText("壁打ち");
  const cButton = measureClip(projectC, 200);
  measureClip(screen.getByText("調査"), 200);
  fireEvent.mouseOver(cButton);
  expect(screen.getByRole("tooltip").textContent?.trim()).toBe("壁打ち");
  data = {
    ...data,
    projects: [
      {
        ...data.projects[0],
        conversations: [...data.projects[0].conversations].reverse(),
      },
    ],
  };
  await act(() => tree.store.reload());
  expect(screen.getByRole("tooltip").textContent?.trim()).toBe("壁打ち");
  act(() => tree.stop());
});

it("行の文字が変わって切れなくなると全文の表示を消す", async () => {
  let data = urgentData();
  const tree = urgentTree(undefined, { load: async () => data });
  const urgentTitle = await screen.findByText("壁打ち");
  let width = 200;
  const button = measureClip(urgentTitle, () => width);
  act(() => button.focus());
  expect(screen.getByRole("tooltip").textContent?.trim()).toBe("壁打ち");
  width = 160;
  data = {
    ...data,
    urgent: [{ ...data.urgent[0], title: "短い" }],
  };
  await act(() => tree.store.reload());
  expect(screen.queryByRole("tooltip")).toBeNull();
  act(() => tree.stop());
});

it("ウィンドウの幅が変わって切れなくなると全文を消し、スクロールすると行と一緒に動き、窓の外へ出たら消す", async () => {
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
  try {
    const tree = urgentTree();
    const urgentTitle = await screen.findByText("壁打ち");
    let width = 200;
    let top = 60;
    const button = measureClip(urgentTitle, () => width, {
      button: () => new DOMRect(0, top, 200, 55),
    });
    const list = button.closest("[data-tree-list]")!;
    act(() => button.focus());
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.style.top).toBe("57.5px");
    width = 160;
    fireEvent(window, new Event("resize"));
    expect(screen.queryByRole("tooltip")).toBeNull();
    width = 200;
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("tooltip").style.top).toBe("57.5px");
    top = 160;
    fireEvent.scroll(list);
    expect(screen.getByRole("tooltip").style.top).toBe("157.5px");
    top = 600;
    fireEvent.scroll(list);
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => tree.stop());
  } finally {
    height.mockRestore();
  }
});

it("ターミナル名は、通常表示と省略された全文の同じところを強調する", async () => {
  const tree = terminalTree({});
  await expandProject();
  act(() => tree.controller.focus("tree"));
  press(screen.getByRole("button", { name: "一覧" }), "/");
  fireEvent.change(screen.getByRole("textbox", { name: "題名・プロジェクト名" }), {
    target: { value: "2" },
  });
  const marks = Array.from(document.querySelectorAll<HTMLElement>("button mark"));
  expect(marks.map((m) => m.textContent)).toEqual(["2"]);
  for (const mark of marks) {
    const button = measureClip(mark.closest<HTMLElement>("[data-clip]")!, 200);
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
    api: {
      list: vi.fn(async () => ({ improvements: [], lastApply: null })),
      settings: vi.fn(async () => emptyRound),
    } as never,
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
  const itemView = (id: string, state: string, replying = false) =>
    ({
      id: `${id}-item`,
      path: "rule.md",
      state,
      conflictResolved: false,
      replying,
      rejectReason: null,
      error: null,
      range: { start: 1, end: 1 },
      loosensVerification: false,
      justification: null,
      why: "",
      cautions: [],
      diff: { path: "rule.md", status: "modified", binary: false, hunks: [] },
      comments: [],
    }) as never;
  const improvement = (id: string, state: string, items = [itemView(id, "open")]) =>
    ({
      id,
      source: "lessons",
      target: "harness",
      project: null,
      title: id,
      body: "",
      justification: null,
      repository: "owner/harness",
      repositoryPath: "/r",
      defaultBranch: "main",
      state,
      loosensVerification: false,
      createdAt: 1,
      appliedCommit: null,
      lessons: [],
      judgments: [],
      items,
    }) as unknown as Improvement;
  const view = (state: Partial<ImprovementState>): ImprovementView => ({
    enabled: true,
    personalRepository: "",
    personalPaths: "",
    state: {
      lastStartedAt: 1,
      lastFinishedAt: null,
      lastKind: "daily",
      lastFullStartedAt: 1,
      criteriaCheckedAt: null,
      retry: null,
      running: false,
      lastError: null,
      progress: null,
      ...state,
    },
  });
  async function improvementsTree(
    reduced: boolean,
    options: { route?: Route; routes?: readonly Route[] } = {},
  ) {
    const timers = manualTimers();
    const receivers = new Map<string, (message?: ServerMessage) => void>();
    const loaded: { data: ImprovementsResponse; view: ImprovementView } = {
      data: {
        improvements: [improvement("a", "open"), improvement("b", "open")],
        lastApply: null,
      },
      view: view({ running: true, progress: { step: "propose", done: 3, total: 8 } }),
    };
    const improvements = createImprovementsStore({
      api: {
        list: vi.fn(async () => loaded.data),
        settings: vi.fn(async () => loaded.view),
      },
      subscribe: (topic, receive) => {
        receivers.set(topic, receive);
        return () => receivers.delete(topic);
      },
    });
    const { store } = inboxFixture();
    await act(async () => {
      render(
        <Layout
          controller={new BufferController({})}
          tree={
            <Tree
              store={store}
              route={options.route ?? { kind: "home" }}
              routes={options.routes}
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
    const receive = async (
      topic: string,
      next: { data?: ImprovementsResponse; view?: ImprovementView },
    ) => {
      if (next.data) loaded.data = next.data;
      if (next.view) loaded.view = next.view;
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

  it("（US-089）教訓をまとめる回・反映・コメントへの返信のどれかが動いているあいだ、左のツリーの「改善案」は回る印と作業の文を出し、回ではいまの手順の終えた件数・全件数・割合も出す", async () => {
    const tree = await improvementsTree(false);
    const frames = [tree.shown()];
    tree.timers.tick();
    frames.push(tree.shown());
    await tree.receive("app", { view: view({ running: false }) });
    await tree.receive("improvements", {
      data: {
        improvements: [
          improvement("a", "applying", [itemView("a", "applying")]),
          improvement("b", "open"),
        ],
        lastApply: null,
      },
    });
    frames.push(tree.shown());
    await tree.receive("improvements", {
      data: {
        improvements: [
          improvement("a", "applying", [itemView("a", "applying")]),
          improvement("b", "open", [itemView("b", "open", true)]),
        ],
        lastApply: null,
      },
    });
    await tree.receive("improvements", {
      data: {
        improvements: [
          improvement("a", "applying", [itemView("a", "applying")]),
          improvement("b", "open", [itemView("b", "open", true)]),
        ],
        lastApply: null,
      },
    });
    await tree.receive("improvements", {
      data: {
        improvements: [improvement("b", "open", [itemView("b", "open", true)])],
        lastApply: null,
      },
    });
    frames.push(tree.shown());
    await tree.receive("improvements", {
      data: {
        improvements: [improvement("b", "open")],
        lastApply: {
          id: "r1",
          state: "failed",
          appliedCount: 0,
          failures: [],
          messages: [],
          replying: true,
          createdAt: 1,
          finishedAt: 2,
          closedAt: null,
        },
      },
    });
    frames.push(tree.shown());
    await tree.receive("improvements", {
      data: { improvements: [improvement("b", "open")], lastApply: null },
    });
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
        name: "改善案、コメントに返信しています、レビューを待つ改善案 1 件",
        text: "·改善案1コメントに返信しています",
        bar: null,
      },
      {
        name: "改善案、コメントに返信しています、レビューを待つ改善案 1 件",
        text: "·改善案1コメントに返信しています",
        bar: null,
      },
      { name: "改善案、レビューを待つ改善案 1 件", text: "\uEC1F改善案1", bar: null },
    ]);
  });

  it("動きを減らす設定のときは、「改善案」の作業中の印を ✻ で止めて回さない", async () => {
    const tree = await improvementsTree(true);
    expect([tree.shown().text, tree.timers.count()]).toEqual([
      "✻改善案2改善案を作っています3 / 8 件 · 37.50%",
      0,
    ]);
  });

  it("分割が 2 つ以上のとき、操作中の分割ウィンドウの「改善案」は題名とアイコンだけを accent にし、作業中の文と進み具合は今までの色のままにする", async () => {
    const focused = { kind: "improvements" } as Route;
    const other = { kind: "stats" } as Route;
    await improvementsTree(false, { route: focused, routes: [focused, other] });
    const link = screen.getByRole("button", { name: /^改善案/ });
    const icon = link.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    const title = link.children[0] as HTMLElement;
    const work = [...link.querySelectorAll<HTMLElement>("span")].find(
      (element) => element.textContent === "改善案を作っています",
    )!;
    const count = [...link.querySelectorAll<HTMLElement>("span")].find(
      (element) => element.textContent === "3 / 8 件 · 37.50%",
    )!;
    expect({
      label: link.getAttribute("aria-label"),
      current: link.getAttribute("aria-current"),
      open: link.hasAttribute("data-open"),
      iconAccent: icon.classList.contains("text-accent"),
      iconDoing: icon.classList.contains("text-doing"),
      titleAccent: title.classList.contains("text-accent"),
      workDoing: work.classList.contains("text-doing"),
      countMuted: count.classList.contains("text-muted"),
      bar: link
        .querySelector<HTMLElement>("[role=progressbar]")
        ?.firstElementChild?.classList.contains("bg-doing"),
    }).toEqual({
      label: "改善案、改善案を作っています、3 / 8 件 · 37.50%、レビューを待つ改善案 2 件",
      current: "page",
      open: true,
      iconAccent: true,
      iconDoing: false,
      titleAccent: true,
      workDoing: true,
      countMuted: true,
      bar: true,
    });
    expect(
      screen.getByRole("button", { name: /^統計/ }).querySelector(".sr-only")?.textContent,
    ).toBe("別の分割ウィンドウで開いています");
  });

  it("分割が 2 つ以上のとき、ほかの分割ウィンドウの「改善案」は地と太字のままにし、読み上げの名前に「別の分割ウィンドウで開いています」を含める", async () => {
    const focused = { kind: "stats" } as Route;
    const other = { kind: "improvements" } as Route;
    await improvementsTree(false, { route: focused, routes: [focused, other] });
    const link = screen.getByRole("button", { name: /^改善案/ });
    const icon = link.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    expect({
      label: link.getAttribute("aria-label"),
      current: link.getAttribute("aria-current"),
      open: link.hasAttribute("data-open"),
      iconAccent: icon.classList.contains("text-accent"),
      iconDoing: icon.classList.contains("text-doing"),
      srOnly: link.querySelector(".sr-only")?.textContent ?? null,
    }).toEqual({
      label:
        "改善案、改善案を作っています、3 / 8 件 · 37.50%、レビューを待つ改善案 2 件、別の分割ウィンドウで開いています",
      current: null,
      open: true,
      iconAccent: false,
      iconDoing: true,
      srOnly: null,
    });
  });

  it("改善案の一覧と 1 件の表示が 2 つの分割ウィンドウにあるときは、操作中の分割ウィンドウの印を優先する", async () => {
    const focused = { kind: "improvements", id: "i1" } as Route;
    const other = { kind: "improvements" } as Route;
    await improvementsTree(false, { route: focused, routes: [focused, other] });
    const link = screen.getByRole("button", { name: /^改善案/ });
    const icon = link.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    expect({
      label: link.getAttribute("aria-label"),
      current: link.getAttribute("aria-current"),
      accent: icon.classList.contains("text-accent"),
    }).toEqual({
      label: "改善案、改善案を作っています、3 / 8 件 · 37.50%、レビューを待つ改善案 2 件",
      current: "page",
      accent: true,
    });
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

it.each([
  [
    "<C-v>",
    "horizontal",
    [
      { kind: "leaf", id: "w2" },
      { kind: "leaf", id: "w1" },
    ],
    ["/conversations/c", "/"],
  ],
  [
    "<C-x>",
    "vertical",
    [
      { kind: "leaf", id: "w1" },
      { kind: "leaf", id: "w2" },
    ],
    ["/", "/conversations/c"],
  ],
] as const)(
  "（US-002）左のツリーで会話の行にフォーカスを置いて %s を押すと、%s に分割してその会話を新しい分割ウィンドウで開く",
  async (keys, direction, children, urls) => {
    const tree = urgentTree({ kind: "home" });
    await expandProject();
    const row = screen
      .getAllByRole("button")
      .find((button) => button.dataset.conversationId === "c")!;
    act(() => row.focus());
    await act(async () => press(row, keys));
    expect({
      layout: tree.controller.snapshot().layout,
      focused: tree.controller.snapshot().splitId,
      urls: tree.controller.splitWindows.splits().map((split) => split.url),
    }).toEqual({
      layout: { kind: "split", direction, ratio: 0.5, children },
      focused: "w2",
      urls,
    });
  },
);

it("（US-103）定期タスクの詳細を開いているあいだは左のツリーの「定期タスク」に現在の画面の印を付ける", async () => {
  await act(async () => {
    urgentTree({ kind: "schedule", id: "t1" });
  });
  expect(screen.getByRole("button", { name: "定期タスク" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

it("（US-103）別の分割ウィンドウに定期タスクの詳細を開いているときは読み上げ名に「別の分割ウィンドウで開いています」を含める", async () => {
  const focused = { kind: "home" } as Route;
  const other = { kind: "schedule", id: "t1" } as Route;
  await act(async () => {
    urgentTree(focused, { routes: [focused, other] });
  });
  expect(
    screen.getByRole("button", { name: "定期タスク、別の分割ウィンドウで開いています" }),
  ).toBeInTheDocument();
});

it("（US-002）左のツリーで会話の行にフォーカスを置いて Ctrl+s を押しても分割しない", async () => {
  const tree = urgentTree({ kind: "home" });
  await expandProject();
  const row = screen
    .getAllByRole("button")
    .find((button) => button.dataset.conversationId === "c")!;
  act(() => row.focus());
  await act(async () => press(row, "<C-s>"));
  expect({
    ids: tree.controller.splitWindows.ids(),
    focused: tree.controller.snapshot().splitId,
    navigate: tree.navigate.mock.calls,
  }).toEqual({ ids: ["w1"], focused: "w1", navigate: [] });
});

it("（US-002）左のツリーで会話以外の行や検索欄にフォーカスがあるときは、Ctrl+v / Ctrl+x を押しても分割も画面の移動もしない", async () => {
  const tree = urgentTree({ kind: "home" });
  await expandProject();
  const project = screen
    .getByRole("region", { name: "mantra" })
    .querySelector<HTMLButtonElement>('[data-focus="project:p"]')!;
  act(() => project.focus());
  await act(async () => press(project, "<C-v><C-x>"));
  fireEvent.click(screen.getByRole("button", { name: "ツリーを検索" }));
  const search = screen.getByRole("textbox", { name: "題名・プロジェクト名" });
  fireEvent.keyDown(search, { key: "v", ctrlKey: true });
  fireEvent.keyDown(search, { key: "x", ctrlKey: true });
  expect({
    ids: tree.controller.splitWindows.ids(),
    focused: tree.controller.snapshot().splitId,
    navigate: tree.navigate.mock.calls,
    search: (search as HTMLInputElement).value,
  }).toEqual({ ids: ["w1"], focused: "w1", navigate: [], search: "" });
});

it("（US-002）左のツリーで選んだ会話が既に別の分割ウィンドウに開いていればその分割へフォーカスを移し、操作中の分割ウィンドウにあれば何も起きない", async () => {
  const tree = urgentTree({ kind: "home" });
  await expandProject();
  const row = screen
    .getAllByRole("button")
    .find((button) => button.dataset.conversationId === "c")!;
  await act(async () => {
    await tree.controller.openInNewSplit("vertical", "/conversations/c", "none");
    tree.controller.focusSplit("w1");
  });
  await act(async () => press(row, "<C-v>"));
  const focusedOther = {
    ids: tree.controller.splitWindows.ids(),
    focused: tree.controller.snapshot().splitId,
  };
  await act(async () => press(row, "<C-x>"));
  expect({
    focusedOther,
    afterCurrent: {
      ids: tree.controller.splitWindows.ids(),
      focused: tree.controller.snapshot().splitId,
    },
  }).toEqual({
    focusedOther: { ids: ["w1", "w2"], focused: "w2" },
    afterCurrent: { ids: ["w1", "w2"], focused: "w2" },
  });
});

it("（US-002）左のツリーで選んだ会話が ?thread= 付きで分割ウィンドウに開いていても、Ctrl+v / Ctrl+x は画面・URL・履歴を変えず、別の分割ウィンドウならフォーカスだけを移す", async () => {
  const tree = urgentTree({ kind: "home" });
  await expandProject();
  const row = screen
    .getAllByRole("button")
    .find((button) => button.dataset.conversationId === "c")!;
  await act(async () => {
    await tree.controller.openInNewSplit("vertical", "/conversations/c?thread=t1", "none");
    tree.controller.focusSplit("w1");
  });
  tree.navigate.mockClear();
  await act(async () => press(row, "<C-v>"));
  const focusedOther = {
    ids: tree.controller.splitWindows.ids(),
    focused: tree.controller.snapshot().splitId,
    urls: tree.controller.splitWindows.splits().map((split) => split.url),
    navigate: tree.navigate.mock.calls,
  };
  await act(async () => press(row, "<C-x>"));
  expect({
    focusedOther,
    afterCurrent: {
      ids: tree.controller.splitWindows.ids(),
      focused: tree.controller.snapshot().splitId,
      urls: tree.controller.splitWindows.splits().map((split) => split.url),
      navigate: tree.navigate.mock.calls,
    },
  }).toEqual({
    focusedOther: {
      ids: ["w1", "w2"],
      focused: "w2",
      urls: ["/", "/conversations/c?thread=t1"],
      navigate: [],
    },
    afterCurrent: {
      ids: ["w1", "w2"],
      focused: "w2",
      urls: ["/", "/conversations/c?thread=t1"],
      navigate: [],
    },
  });
});

it("（US-002）左のツリーで Ctrl+v を押し続けたときは最初の 1 回だけを受け付ける", async () => {
  const tree = urgentTree({ kind: "home" });
  await expandProject();
  const row = screen
    .getAllByRole("button")
    .find((button) => button.dataset.conversationId === "c")!;
  act(() => row.focus());
  fireEvent.keyDown(row, { key: "v", ctrlKey: true, repeat: true });
  expect(tree.controller.splitWindows.ids()).toEqual(["w1"]);
  await act(async () => press(row, "<C-v>"));
  expect(tree.controller.splitWindows.ids()).toEqual(["w2", "w1"]);
});

it("（US-092）統計の画面が別の分割ウィンドウに開いているとき、左のツリーの「統計」を押すとその分割ウィンドウへフォーカスを移す", async () => {
  const { store } = inboxFixture();
  const navigate = vi.fn();
  const replaceViewUrl = vi.fn();
  const openStats = vi.fn();
  const controller = new BufferController({ navigate, url: "/", replaceViewUrl });
  await act(async () => {
    await controller.openInNewSplit("horizontal", "/stats", "none");
    controller.focusSplit("w1");
  });
  const home = { kind: "home" } as Route;
  const stats = { kind: "stats" } as Route;
  await act(async () => {
    render(
      <Layout
        controller={controller}
        tree={
          <Tree
            store={store}
            route={home}
            routes={[home, stats]}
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
  const link = screen.getByRole("button", { name: /^統計/ });
  navigate.mockClear();
  replaceViewUrl.mockClear();
  act(() => controller.focus("tree"));
  act(() => link.focus());
  act(() => press(link, "<CR>"));
  expect({
    opened: navigate.mock.calls.map(([url]) => url),
    replaced: replaceViewUrl.mock.calls.map(([url]) => url),
    reopened: openStats.mock.calls.length,
    focused: controller.snapshot().splitId,
    active: controller.snapshot().active,
  }).toEqual({ opened: [], replaced: ["/stats"], reopened: 0, focused: "w2", active: "main" });
});

describe("左のツリーの印 (操作中の分割ウィンドウとほかの分割ウィンドウ)", () => {
  const row = (focus: string) =>
    screen
      .getByRole("region", { name: "mantra" })
      .querySelector<HTMLButtonElement>(`button[data-focus="${focus}"]`)!;
  const clip = (button: HTMLButtonElement, text: string) =>
    [...button.querySelectorAll<HTMLElement>("[data-clip]")].find((element) =>
      element.textContent?.includes(text),
    )!;
  const otherSplitNote = "別の分割ウィンドウで開いています";

  async function bottomTree(route: Route, routes: readonly Route[]) {
    const { store } = inboxFixture();
    const controller = new BufferController({});
    const improvements = createImprovementsStore({
      api: {
        list: vi.fn(async () => ({ improvements: [], lastApply: null })),
        settings: vi.fn(async () => emptyRound),
      } as never,
      subscribe: () => () => {},
    });
    await act(async () => {
      render(
        <Layout
          controller={controller}
          tree={
            <Tree
              store={store}
              route={route}
              routes={routes}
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
    return { controller };
  }

  it("分割が 2 つ以上のとき、操作中の分割ウィンドウの会話の題名とアイコンを accent にし、ほかの分割ウィンドウの会話は地と太字のままにする", async () => {
    const c = { kind: "conversation", id: "c" } as Route;
    const w = { kind: "conversation", id: "w" } as Route;
    const tree = urgentTree(c, { routes: [c, w] });
    await expandProject();
    const urgentC = row("urgent:conversation:c");
    const projectC = row("project:p:conversation:c");
    const rowW = row("project:p:conversation:w");
    const mark = (button: HTMLButtonElement, title: string) => {
      const titleSpan = clip(button, title);
      const wrapper = titleSpan.parentElement!;
      return {
        current: button.getAttribute("aria-current"),
        open: button.hasAttribute("data-open"),
        titleAccent: titleSpan.classList.contains("text-accent"),
        iconAccent:
          wrapper.querySelector('[role="img"][aria-label="会話"] .nf') !== null &&
          wrapper.classList.contains("text-accent"),
        other: button.querySelector(".sr-only")?.textContent ?? null,
      };
    };
    expect({
      urgentC: mark(urgentC, "壁打ち"),
      projectC: mark(projectC, "壁打ち"),
      rowW: mark(rowW, "調査"),
    }).toEqual({
      urgentC: { current: "page", open: true, titleAccent: true, iconAccent: true, other: null },
      projectC: { current: "page", open: true, titleAccent: true, iconAccent: true, other: null },
      rowW: {
        current: null,
        open: true,
        titleAccent: false,
        iconAccent: false,
        other: otherSplitNote,
      },
    });
    expect(clip(urgentC, "shop-api").classList.contains("text-accent")).toBe(false);
    const unopened = row("project:p");
    expect({
      current: unopened.getAttribute("aria-current"),
      open: unopened.hasAttribute("data-open"),
      accent: clip(unopened, "shop-api").classList.contains("text-accent"),
      other: unopened.querySelector(".sr-only")?.textContent ?? null,
    }).toEqual({ current: null, open: false, accent: false, other: null });
    expect(
      screen
        .getByRole("region", { name: "mantra" })
        .firstElementChild!.className.includes(
          "[&_button[data-open]]:bg-sel [&_button[data-open]]:font-bold",
        ),
    ).toBe(true);
    act(() => tree.stop());
  });

  it("同じ会話の別の画面が 2 つの分割ウィンドウにあるときは、操作中の分割ウィンドウの印を優先する", async () => {
    const file = { kind: "conversation", id: "c", view: "file" } as Route;
    const plain = { kind: "conversation", id: "c" } as Route;
    const tree = urgentTree(file, { routes: [file, plain] });
    await expandProject();
    const rows = [row("urgent:conversation:c"), row("project:p:conversation:c")];
    expect(
      rows.map((button) => ({
        current: button.getAttribute("aria-current"),
        open: button.hasAttribute("data-open"),
        accent: clip(button, "壁打ち").classList.contains("text-accent"),
        other: button.querySelector(".sr-only")?.textContent ?? null,
      })),
    ).toEqual([
      { current: "page", open: true, accent: true, other: null },
      { current: "page", open: true, accent: true, other: null },
    ]);
    act(() => tree.stop());
  });

  it("操作中の分割ウィンドウの画面が左のツリーに並んでいない項目のときは、ほかの分割ウィンドウの会話に accent の印を付けない", async () => {
    const closed = { kind: "conversation", id: "closed" } as Route;
    const c = { kind: "conversation", id: "c" } as Route;
    const tree = urgentTree(closed, { routes: [closed, c] });
    await expandProject();
    const rows = [row("urgent:conversation:c"), row("project:p:conversation:c")];
    expect(
      rows.map((button) => ({
        current: button.getAttribute("aria-current"),
        open: button.hasAttribute("data-open"),
        accent: clip(button, "壁打ち").classList.contains("text-accent"),
        other: button.querySelector(".sr-only")?.textContent ?? null,
      })),
    ).toEqual([
      { current: null, open: true, accent: false, other: otherSplitNote },
      { current: null, open: true, accent: false, other: otherSplitNote },
    ]);
    act(() => tree.stop());
  });

  it("プロジェクトの画面が操作中の分割ウィンドウにあるときは、プロジェクト名だけを accent にし、色の四角と件数は変えない", async () => {
    const p = { kind: "project", id: "p" } as Route;
    const c = { kind: "conversation", id: "c" } as Route;
    const tree = urgentTree(p, { routes: [p, c] });
    await expandProject();
    const project = row("project:p");
    const square = project.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    const working = [...project.querySelectorAll<HTMLElement>('[role="img"]')].find(
      (element) => element.getAttribute("aria-label") === "作業中 1 件",
    )!;
    expect({
      current: project.getAttribute("aria-current"),
      open: project.hasAttribute("data-open"),
      nameAccent: clip(project, "shop-api").classList.contains("text-accent"),
      squareAccent: square.classList.contains("text-accent"),
      countAccent: working.classList.contains("text-accent"),
      other: row("project:p:conversation:c").querySelector(".sr-only")?.textContent ?? null,
    }).toEqual({
      current: "page",
      open: true,
      nameAccent: true,
      squareAccent: false,
      countAccent: false,
      other: otherSplitNote,
    });
    act(() => tree.stop());
  });

  it("ターミナルの画面が分割ウィンドウにあるときは、操作中の分割ウィンドウの $ と名前を accent にし、ほかの分割ウィンドウの名前に「別の分割ウィンドウで開いています」を含める", async () => {
    const t1 = { kind: "terminal", id: "t1" } as Route;
    const h = { kind: "terminal", id: "h" } as Route;
    const tree = terminalTree({}, [{ id: "h", name: "~" }], { route: t1, routes: [t1, h] });
    await expandProject();
    const focused = screen.getByRole("button", { name: "ターミナル try-2" });
    const other = screen.getByRole("button", {
      name: "ターミナル ~、別の分割ウィンドウで開いています",
    });
    const mark = (button: HTMLElement) => {
      const [dollar, name] = [...button.children] as HTMLElement[];
      return {
        current: button.getAttribute("aria-current"),
        open: button.hasAttribute("data-open"),
        dollarAccent: dollar!.classList.contains("text-accent"),
        dollarMuted: dollar!.classList.contains("text-muted"),
        nameAccent: name!.classList.contains("text-accent"),
        other: button.querySelector(".sr-only")?.textContent ?? null,
      };
    };
    expect({ focused: mark(focused), other: mark(other) }).toEqual({
      focused: {
        current: "page",
        open: true,
        dollarAccent: true,
        dollarMuted: false,
        nameAccent: true,
        other: null,
      },
      other: {
        current: null,
        open: true,
        dollarAccent: false,
        dollarMuted: true,
        nameAccent: false,
        other: null,
      },
    });
    const unopened = screen.getByRole("button", { name: "ターミナル main" });
    expect({
      current: unopened.getAttribute("aria-current"),
      open: unopened.hasAttribute("data-open"),
      other: unopened.querySelector(".sr-only")?.textContent ?? null,
    }).toEqual({ current: null, open: false, other: null });
    act(() => tree.stop());
  });

  it.each([
    { focused: { kind: "home" }, other: { kind: "stats" }, name: "一覧", otherName: "統計" },
    { focused: { kind: "stats" }, other: { kind: "settings" }, name: "統計", otherName: "設定" },
    { focused: { kind: "settings" }, other: { kind: "help" }, name: "設定", otherName: "ヘルプ" },
    { focused: { kind: "help" }, other: { kind: "home" }, name: "ヘルプ", otherName: "一覧" },
    {
      focused: { kind: "improvements" },
      other: { kind: "stats" },
      name: "改善案",
      otherName: "統計",
    },
  ] as const)(
    "分割が 2 つ以上のとき、$name が操作中の分割ウィンドウにあれば題名とアイコンを accent にし、ほかの $otherName は地と太字のままにする",
    async ({ focused, other, name, otherName }) => {
      const focusedRoute = focused as Route;
      const otherRoute = other as Route;
      await bottomTree(focusedRoute, [focusedRoute, otherRoute]);
      const focusedButton = screen.getByRole("button", { name });
      const otherButton = screen.getByRole("button", { name: new RegExp("^" + otherName) });
      const mark = (button: HTMLElement) => ({
        current: button.getAttribute("aria-current"),
        open: button.hasAttribute("data-open"),
        accent: button.classList.contains("text-accent"),
        other: button.querySelector(".sr-only")?.textContent ?? null,
      });
      expect({ focused: mark(focusedButton), other: mark(otherButton) }).toEqual({
        focused: { current: "page", open: true, accent: true, other: null },
        other: { current: null, open: true, accent: false, other: otherSplitNote },
      });
    },
  );

  it("分割が 1 つのときは、開いている項目を今までどおり地と太字と aria-current で示し、accent の色とほかの分割ウィンドウの文を付けない", async () => {
    const tree = urgentTree({ kind: "conversation", id: "c" });
    await expandProject();
    const rows = [row("urgent:conversation:c"), row("project:p:conversation:c")];
    expect(
      rows.map((button) => ({
        current: button.getAttribute("aria-current"),
        open: button.hasAttribute("data-open"),
        accent: clip(button, "壁打ち").classList.contains("text-accent"),
        other: button.querySelector(".sr-only")?.textContent ?? null,
      })),
    ).toEqual([
      { current: "page", open: true, accent: false, other: null },
      { current: "page", open: true, accent: false, other: null },
    ]);
    const unopened = row("project:p:conversation:w");
    expect({
      current: unopened.getAttribute("aria-current"),
      open: unopened.hasAttribute("data-open"),
      other: unopened.querySelector(".sr-only")?.textContent ?? null,
    }).toEqual({ current: null, open: false, other: null });
    act(() => tree.stop());
  });

  it("分割が 1 つのときは、統計の項目も accent にせず現在のページとして読ませる", async () => {
    const stats = { kind: "stats" } as Route;
    await bottomTree(stats, [stats]);
    const button = screen.getByRole("button", { name: "統計" });
    expect({
      current: button.getAttribute("aria-current"),
      open: button.hasAttribute("data-open"),
      accent: button.classList.contains("text-accent"),
      other: button.querySelector(".sr-only")?.textContent ?? null,
    }).toEqual({ current: "page", open: true, accent: false, other: null });
    const unopened = screen.getByRole("button", { name: "ヘルプ" });
    expect({
      current: unopened.getAttribute("aria-current"),
      open: unopened.hasAttribute("data-open"),
      accent: unopened.classList.contains("text-accent"),
      other: unopened.querySelector(".sr-only")?.textContent ?? null,
    }).toEqual({ current: null, open: false, accent: false, other: null });
  });

  it("フォーカスが左のツリー・右のウィンドウ・主のウィンドウにあるときも、操作中の分割ウィンドウの印は残る", async () => {
    const { store, api } = inboxFixture();
    api.projects.mockResolvedValue(urgentData());
    const controller = new BufferController({});
    const c = { kind: "conversation", id: "c" } as Route;
    const w = { kind: "conversation", id: "w" } as Route;
    const stop = registerTreeActions(
      controller,
      store,
      { withdrawConversation: vi.fn() },
      noTerminals,
    );
    await act(async () => {
      render(
        <Layout
          controller={controller}
          tree={
            <Tree
              store={store}
              route={c}
              routes={[c, w]}
              terminals={noTerminals}
              motion={fullMotion}
              schedule={() => () => {}}
            />
          }
          main={<ItemWindow side="main" lines={[]} onReady={() => undefined} />}
          right={<ItemWindow side="right" lines={[]} onReady={() => undefined} />}
        />,
      );
    });
    await expandProject();
    const mark = () => ({
      active: controller.snapshot().active,
      focused: {
        current: row("project:p:conversation:c").getAttribute("aria-current"),
        accent: clip(row("project:p:conversation:c"), "壁打ち").classList.contains("text-accent"),
      },
      other: {
        current: row("project:p:conversation:w").getAttribute("aria-current"),
        accent: clip(row("project:p:conversation:w"), "調査").classList.contains("text-accent"),
      },
    });
    const expected = {
      focused: { current: "page", accent: true },
      other: { current: null, accent: false },
    };
    act(() => controller.focus("tree"));
    const inTree = mark();
    act(() => controller.focus("main"));
    const inMain = mark();
    act(() => controller.focus("right"));
    const inRight = mark();
    expect({ inTree, inMain, inRight }).toEqual({
      inTree: { active: "tree", ...expected },
      inMain: { active: "main", ...expected },
      inRight: { active: "right", ...expected },
    });
    act(() => stop());
  });
});

describe("左のツリーのプロジェクトの並び替え", () => {
  const counts = { decision: 0, instruction: 0, working: 0 };
  const project = (id: string, name: string, colorIndex: number) => ({
    id,
    name,
    colorIndex,
    counts,
    conversationTotal: 1,
    conversations: [
      { id: `${id}-c`, title: `${name} の会話`, sign: "working" as const, unread: false },
    ],
    terminals: [],
  });
  const initial = {
    homeTerminals: [],
    urgent: [],
    projects: [
      project("p", "shop-api", 0),
      project("q", "notes-cli", 1),
      project("r", "booking-web", 2),
    ],
  };
  function treeFixture() {
    let current = initial;
    const tree = urgentTree({ kind: "home" }, { load: async () => current });
    tree.api.saveProjectOrder.mockImplementation(async (projectIds) => {
      const byId = new Map(current.projects.map((item) => [item.id, item]));
      current = { ...current, projects: projectIds.map((id) => byId.get(id)!) };
      return { projectIds };
    });
    return { ...tree, current: () => current };
  }
  function mockProjectRects() {
    const tree = screen.getByRole("region", { name: "mantra" });
    const list = tree.querySelector<HTMLElement>("[data-project-list]")!;
    list.getBoundingClientRect = () => new DOMRect(0, 0, 240, 300);
    const blocks = Array.from(list.querySelectorAll<HTMLElement>("[data-project-block]"));
    blocks.forEach((block, index) => {
      block.getBoundingClientRect = () => new DOMRect(0, 20 + index * 50, 240, 40);
    });
    const scroller = tree.querySelector<HTMLElement>("[data-tree-list]")!;
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 240, 800);
    return { tree, list, blocks };
  }
  const button = (id: string) =>
    screen
      .getByRole("region", { name: "mantra" })
      .querySelector<HTMLElement>(`button[data-focus="project:${id}"]`)!;
  const projectOrder = () =>
    Array.from(
      screen
        .getByRole("region", { name: "mantra" })
        .querySelectorAll("button[data-focus^='project:']"),
    )
      .map((item) => item.getAttribute("data-focus"))
      .filter((value) => /^project:[^:]+$/.test(value ?? ""));

  it("（US-002）プロジェクトの名前をドラッグして離すと、その位置に移り、色と開閉とフォーカスを保ったまま並びを保存する", async () => {
    const tree = treeFixture();
    await screen.findByRole("button", { name: "shop-api を開閉" });
    fireEvent.click(screen.getByRole("button", { name: "notes-cli を開閉" }));
    const colors = Object.fromEntries(
      ["p", "q", "r"].map((id) => [
        id,
        button(id).querySelector<HTMLElement>('span[aria-hidden="true"]')!.style.backgroundColor,
      ]),
    );
    const q = button("q");
    act(() => q.focus());
    const { tree: region, blocks } = mockProjectRects();
    const targetY = blocks[0]!.getBoundingClientRect().top + 10;
    const startX = 100;
    const startY = blocks[1]!.getBoundingClientRect().top + 20;
    fireEvent.pointerDown(q, { button: 0, clientX: startX, clientY: startY });
    fireEvent.pointerMove(window, { clientX: startX, clientY: targetY });
    expect({
      badge: region.querySelector("[data-project-drag-badge]")?.textContent,
      badgeHidden: region.querySelector("[data-project-drag-badge]")?.getAttribute("aria-hidden"),
      lineHidden: region.querySelector("[data-project-drop-line]")?.getAttribute("aria-hidden"),
      grabbing: region
        .querySelector("[data-tree-list]")
        ?.parentElement?.className.includes("cursor-grabbing"),
      dimmed: blocks[1]!.className.includes("opacity-40"),
      order: projectOrder(),
    }).toEqual({
      badge: "notes-cli",
      badgeHidden: "true",
      lineHidden: "true",
      grabbing: true,
      dimmed: true,
      order: ["project:p", "project:q", "project:r"],
    });
    fireEvent.pointerUp(window, { clientX: startX, clientY: targetY });
    fireEvent.click(button("q"));
    expect(tree.navigate.mock.calls).toEqual([]);
    await waitFor(() => expect(tree.api.saveProjectOrder).toHaveBeenCalledWith(["q", "p", "r"]));
    await waitFor(() => expect(projectOrder()).toEqual(["project:q", "project:p", "project:r"]));
    expect({
      focused: document.activeElement === button("q"),
      expanded: screen.getByText("notes-cli の会話"),
      colors: Object.fromEntries(
        ["p", "q", "r"].map((id) => [
          id,
          button(id).querySelector<HTMLElement>('span[aria-hidden="true"]')!.style.backgroundColor,
        ]),
      ),
      navigate: tree.navigate.mock.calls,
    }).toEqual({ focused: true, expanded: expect.anything(), colors, navigate: [] });
    fireEvent.click(screen.getByRole("button", { name: "notes-cli を開閉" }));
    act(() => button("q").focus());
    press(button("q"), "j");
    expect(document.activeElement).toBe(button("p"));
  });

  it("プロジェクト名を押したまま動かさずに離すと、並びは変わらずプロジェクトのボードが開く", async () => {
    const tree = treeFixture();
    await screen.findByRole("button", { name: "shop-api を開閉" });
    const { blocks } = mockProjectRects();
    const q = button("q");
    const rect = blocks[1]!.getBoundingClientRect();
    fireEvent.pointerDown(q, { button: 0, clientX: 100, clientY: rect.top + 20 });
    fireEvent.pointerMove(window, { clientX: 102, clientY: rect.top + 20 });
    fireEvent.pointerUp(window, { clientX: 102, clientY: rect.top + 20 });
    expect({
      order: projectOrder(),
      saved: tree.api.saveProjectOrder.mock.calls,
    }).toEqual({
      order: ["project:p", "project:q", "project:r"],
      saved: [],
    });
    fireEvent.click(q);
    expect(tree.navigate.mock.calls).toEqual([["/projects/q"]]);
  });

  it("プロジェクトをドラッグして離したあと、フォーカスが残るプロジェクト名で Enter を 1 回押すとボードが開く", async () => {
    const tree = treeFixture();
    await screen.findByRole("button", { name: "shop-api を開閉" });
    const { list, blocks } = mockProjectRects();
    const startY = blocks[1]!.getBoundingClientRect().top + 20;
    const targetY = blocks[0]!.getBoundingClientRect().top + 10;
    fireEvent.pointerDown(button("q"), { button: 0, clientX: 100, clientY: startY });
    fireEvent.pointerMove(window, { clientX: 100, clientY: targetY });
    fireEvent.pointerUp(window, { clientX: 100, clientY: targetY });
    fireEvent.click(list);
    await waitFor(() => expect(projectOrder()).toEqual(["project:q", "project:p", "project:r"]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).toBe(button("q"));
    act(() => press(document.activeElement as HTMLElement, "<CR>"));
    expect(tree.navigate.mock.calls).toEqual([["/projects/q"]]);
  });

  it("ドラッグ中に Esc を押したあと、同じプロジェクト名の上で pointerUp と click を送ってもボードが開かず、そのあとの Enter では開く", async () => {
    const tree = treeFixture();
    await screen.findByRole("button", { name: "shop-api を開閉" });
    const { blocks } = mockProjectRects();
    const q = button("q");
    const startY = blocks[1]!.getBoundingClientRect().top + 20;
    fireEvent.pointerDown(q, { button: 0, clientX: 100, clientY: startY });
    fireEvent.pointerMove(window, {
      clientX: 100,
      clientY: blocks[0]!.getBoundingClientRect().top + 10,
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.pointerUp(window, { clientX: 100, clientY: startY });
    fireEvent.click(q);
    expect(tree.navigate.mock.calls).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    act(() => press(document.activeElement as HTMLElement, "<CR>"));
    expect(tree.navigate.mock.calls).toEqual([["/projects/q"]]);
  });

  it("（US-002）左のツリーで検索語を入れているあいだはプロジェクトをドラッグできず、検索語を消すと元の並びのままになる", async () => {
    const tree = treeFixture();
    await screen.findByRole("button", { name: "shop-api を開閉" });
    fireEvent.click(screen.getByRole("button", { name: "ツリーを検索" }));
    const search = screen.getByRole("textbox", { name: "題名・プロジェクト名" });
    fireEvent.change(search, { target: { value: "notes" } });
    await waitFor(() => expect(projectOrder()).toEqual(["project:q"]));
    const { blocks } = mockProjectRects();
    const q = button("q");
    fireEvent.pointerDown(q, {
      button: 0,
      clientX: 100,
      clientY: blocks[0]!.getBoundingClientRect().top + 20,
    });
    fireEvent.pointerMove(window, {
      clientX: 100,
      clientY: blocks[0]!.getBoundingClientRect().top + 40,
    });
    fireEvent.pointerUp(window, {
      clientX: 100,
      clientY: blocks[0]!.getBoundingClientRect().top + 40,
    });
    expect({
      badge: screen
        .getByRole("region", { name: "mantra" })
        .querySelector("[data-project-drag-badge]"),
      saved: tree.api.saveProjectOrder.mock.calls,
    }).toEqual({ badge: null, saved: [] });
    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() => expect(projectOrder()).toEqual(["project:p", "project:q", "project:r"]));
  });

  it("（US-002）プロジェクトのドラッグ中に Esc を押すか、プロジェクトの一覧の外で離すと、並びは変わらず元の位置に戻る", async () => {
    const tree = treeFixture();
    await screen.findByRole("button", { name: "shop-api を開閉" });
    const { blocks } = mockProjectRects();
    const q = button("q");
    const rect = blocks[1]!.getBoundingClientRect();
    for (const finish of [
      () => fireEvent.keyDown(window, { key: "Escape" }),
      () => fireEvent.pointerUp(window, { clientX: 100, clientY: 1000 }),
      () => fireEvent.pointerCancel(window, { clientX: 100, clientY: rect.top }),
    ]) {
      fireEvent.pointerDown(q, { button: 0, clientX: 100, clientY: rect.top + 20 });
      fireEvent.pointerMove(window, {
        clientX: 100,
        clientY: blocks[0]!.getBoundingClientRect().top + 10,
      });
      expect(
        screen.getByRole("region", { name: "mantra" }).querySelector("[data-project-drag-badge]"),
      ).not.toBeNull();
      finish();
      expect(
        screen.getByRole("region", { name: "mantra" }).querySelector("[data-project-drag-badge]"),
      ).toBeNull();
      fireEvent.pointerUp(window, {
        clientX: 100,
        clientY: blocks[0]!.getBoundingClientRect().top + 10,
      });
      expect(projectOrder()).toEqual(["project:p", "project:q", "project:r"]);
    }
    expect(tree.api.saveProjectOrder).not.toHaveBeenCalled();
  });

  it("（US-002）プロジェクトの並び順の保存に失敗すると、最後に保存できた並びに戻り、メッセージ行にエラーを出す", async () => {
    const tree = treeFixture();
    tree.api.saveProjectOrder
      .mockRejectedValueOnce(new InboxApiError("internal", "サーバーが保存できません", 500))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await screen.findByRole("button", { name: "shop-api を開閉" });
    const { blocks } = mockProjectRects();
    const q = button("q");
    const rect = blocks[1]!.getBoundingClientRect();
    const dropY = blocks[0]!.getBoundingClientRect().top + 10;
    const drag = () => {
      fireEvent.pointerDown(q, { button: 0, clientX: 100, clientY: rect.top + 20 });
      fireEvent.pointerMove(window, { clientX: 100, clientY: dropY });
      fireEvent.pointerUp(window, { clientX: 100, clientY: dropY });
    };
    drag();
    await waitFor(() =>
      expect(screen.getByLabelText("メッセージ").textContent).toBe("! サーバーが保存できません"),
    );
    expect(projectOrder()).toEqual(["project:p", "project:q", "project:r"]);
    drag();
    await waitFor(() =>
      expect(screen.getByLabelText("メッセージ").textContent).toBe(
        "! プロジェクトの並び順を保存できませんでした。もう一度お試しください。",
      ),
    );
    expect(projectOrder()).toEqual(["project:p", "project:q", "project:r"]);
  });
  it("プロジェクトをドラッグしているあいだは、マウスを乗せたプロジェクト名の全文カードを出さない", async () => {
    treeFixture();
    await screen.findByRole("button", { name: "shop-api を開閉" });
    const name = button("q").querySelector<HTMLElement>("[data-clip]")!;
    measureClip(name, 200);
    fireEvent.mouseOver(button("q"));
    expect(screen.getByRole("tooltip").textContent?.trim()).toBe("notes-cli");
    const { blocks } = mockProjectRects();
    fireEvent.pointerDown(button("q"), {
      button: 0,
      clientX: 100,
      clientY: blocks[1]!.getBoundingClientRect().top + 20,
    });
    fireEvent.pointerMove(window, {
      clientX: 100,
      clientY: blocks[0]!.getBoundingClientRect().top + 10,
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("保存が終わるまで次のプロジェクトのドラッグを始められない", async () => {
    const tree = treeFixture();
    let finish: () => void = () => {};
    tree.api.saveProjectOrder.mockImplementationOnce(
      (projectIds) =>
        new Promise((resolve) => {
          finish = () => resolve({ projectIds });
        }),
    );
    await screen.findByRole("button", { name: "shop-api を開閉" });
    const { blocks } = mockProjectRects();
    const rect = blocks[1]!.getBoundingClientRect();
    const dropY = blocks[0]!.getBoundingClientRect().top + 10;
    fireEvent.pointerDown(button("q"), { button: 0, clientX: 100, clientY: rect.top + 20 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: dropY });
    fireEvent.pointerUp(window, { clientX: 100, clientY: dropY });
    await waitFor(() => expect(tree.api.saveProjectOrder).toHaveBeenCalledTimes(1));
    fireEvent.pointerDown(button("p"), {
      button: 0,
      clientX: 100,
      clientY: blocks[0]!.getBoundingClientRect().top + 20,
    });
    fireEvent.pointerMove(window, {
      clientX: 100,
      clientY: blocks[2]!.getBoundingClientRect().top + 10,
    });
    expect(
      screen.getByRole("region", { name: "mantra" }).querySelector("[data-project-drag-badge]"),
    ).toBeNull();
    fireEvent.pointerUp(window, {
      clientX: 100,
      clientY: blocks[2]!.getBoundingClientRect().top + 10,
    });
    expect(tree.api.saveProjectOrder).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(projectOrder()).toEqual(["project:p", "project:q", "project:r"]));
  });
});

it("コマンド行を開いたままツリーの行にフォーカスを移して Space m でツリーを閉じるとコマンド行にフォーカスが戻り、次のキーを受け付ける", async () => {
  const tree = terminalTree(noTerminals);
  let unregister = () => {};
  act(() => {
    unregister = tree.controller.registerWindow("main", {
      focus: () => {},
      lines: () => [],
      position: () => ({ line: 0, column: 0, topLine: 0 }),
      place: () => {},
      view: "main",
      name: "主",
      posKey: "main",
      url: "/",
      scrollCursor: () => {},
    });
  });
  act(() => tree.controller.openCommand());
  const command = screen.getByRole("textbox", { name: "コマンド" });
  expect(command).toHaveFocus();
  const terminal = await selectTerminal();
  expect(terminal).toHaveFocus();
  act(() => press(terminal, "<Space>m"));
  await act(async () => {});
  expect(screen.queryByRole("button", { name: "ターミナル try-2" })).toBeNull();
  expect(command).toHaveFocus();
  fireEvent.keyDown(command, { key: "Escape" });
  expect(tree.controller.snapshot().command).toBeNull();
  unregister();
  act(() => tree.stop());
});

it("コマンド行を開いてツリーの行にフォーカスを移してからコマンド行の入力欄にフォーカスすると、コマンド行のフォーカスとモードが戻る", async () => {
  const tree = terminalTree(noTerminals);
  act(() => tree.controller.openCommand());
  const command = screen.getByRole("textbox", { name: "コマンド" });
  expect(command).toHaveFocus();
  const terminal = await selectTerminal();
  expect(terminal).toHaveFocus();
  expect({
    commandFocused: tree.controller.snapshot().commandFocused,
    mode: tree.controller.snapshot().mode,
  }).toEqual({ commandFocused: false, mode: "NORMAL" });
  act(() => command.focus());
  expect({
    focused: command === document.activeElement,
    commandFocused: tree.controller.snapshot().commandFocused,
    mode: tree.controller.snapshot().mode,
  }).toEqual({ focused: true, commandFocused: true, mode: "COMMAND" });
  act(() => tree.stop());
});

it("プロジェクトの行で dd を押すと確認が出て、y でそのプロジェクトの登録が解除される", async () => {
  const { store } = inboxFixture();
  const controller = new BufferController({ notify: vi.fn() });
  const get = vi.fn(async () => ({
    id: "p",
    name: "shop-api",
    path: "/tmp/shop-api",
    defaultBranch: "main",
    agent: "claude" as const,
    apiProvider: null,
    model: null,
    modelApiProvider: null,
    resolvedAgent: "claude" as const,
    resolvedApiProvider: "default" as const,
    resolvedModel: null,
    permissionMode: "bypassPermissions" as const,
    settingsRevision: 0,
    stopTargetCount: 2,
  }));
  const remove = vi.fn(async () => ({ stoppedConversationIds: [] }));
  const workspaces = { refresh: vi.fn(async () => {}) };
  const removal = createProjectRemoval({
    controller,
    api: { get, remove },
    projects: store.projects,
    workspaces,
  });
  const stop = registerTreeActions(
    controller,
    store,
    { withdrawConversation: vi.fn() },
    { end: vi.fn() },
    removal,
  );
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
      main={<p>主</p>}
    />,
  );
  await screen.findByRole("button", { name: "shop-api を開閉" });
  const row = screen
    .getByRole("region", { name: "mantra" })
    .querySelector<HTMLButtonElement>('[data-focus="project:p"]')!;
  act(() => row.focus());
  press(row, "dd");
  await waitFor(() =>
    expect(controller.snapshot().confirmation?.text).toBe(
      "プロジェクト「shop-api」の登録を解除しますか? AI を止める会話 2 件があります。 リポジトリのファイルは消しません。",
    ),
  );
  await act(async () => controller.answer(new KeyboardEvent("keydown", { key: "y" })));
  await waitFor(() => expect(remove.mock.calls).toEqual([["p"]]));
  expect(get.mock.calls).toEqual([["p"]]);
  expect(workspaces.refresh).toHaveBeenCalledTimes(1);
  act(() => {
    stop();
    removal.dispose();
  });
});
