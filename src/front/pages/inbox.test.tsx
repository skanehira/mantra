import { createWorkspaceApi } from "../lib/workspaces/api";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { InboxCard } from "../../shared/inbox/schema";
import { BufferController } from "../buffer/controller";
import { Layout } from "../buffer/Layout";
import { Frame } from "../buffer/Frame";
import { Buffer } from "../buffer/Buffer";
import { registerBoardActions } from "../components/board/Board";
import { fullMotion } from "../components/working-line";
import { board, card, inboxFixture } from "../lib/inbox.test-support";
import { InboxApiError } from "../lib/inbox-store";
import { press } from "../items/item-window.test-support";
import { registerWorkspaceControls } from "../components/WorkspacePicker";
import { createProjectSettingsApi } from "../lib/project-settings-api";
import { createWorkspaceStore } from "../lib/workspaces/store";
import { InboxPage } from "./inbox";

const disposals: (() => void)[] = [];
afterEach(() => {
  cleanup();
  disposals.splice(0).forEach((dispose) => dispose());
});

function mount(
  fixture = inboxFixture(),
  spies = { navigate: vi.fn(), notify: vi.fn() },
  controller = new BufferController(spies),
) {
  const { navigate, notify } = spies;
  disposals.push(registerBoardActions(controller, ["inbox"]));
  const closeConversation = vi.fn();
  const deleteConversation = vi.fn(async () => {});
  const mergeConversation = vi.fn();
  const result = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Layout
        controller={controller}
        tree={controller.options.workspace ? <div>ツリー</div> : undefined}
        main={
          <InboxPage
            store={fixture.store}
            controller={controller}
            rows={{ closeConversation, deleteConversation, mergeConversation }}
            motion={fullMotion}
            schedule={() => () => {}}
          />
        }
      />
    </SWRConfig>,
  );
  const boardElement = () => screen.getByRole("listbox", { name: "一覧のボード" });
  return {
    ...fixture,
    ...result,
    spies,
    controller,
    navigate,
    notify,
    closeConversation,
    deleteConversation,
    mergeConversation,
    boardElement,
  };
}
const cardOf = (title: string) =>
  screen.getByText(title, { exact: true }).closest<HTMLElement>('[role="option"]')!;
const working = (patch: Partial<InboxCard>) =>
  card({
    key: "conversation:work",
    id: "work",
    title: "作業",
    sign: "working",
    section: "working",
    reason: "working",
    status: "",
    stage: null,
    unread: false,
    workTime: { workTimeMs: 120_000, growingSince: null },
    activity: {
      stage: "reply",
      stageLabel: "応答",
      lastAction: "Read(src/app.ts)",
      lastActionAt: 60000,
    },
    ...patch,
  });
const implementing = working({
  key: "conversation:i",
  id: "i",
  title: "注文 CSV",
  progress: 37.5,
  tree: { task: "レビューと修正", startedAt: 0 },
  activity: {
    stage: "implement",
    stageLabel: "実装",
    lastAction: "Bash(npm test)",
    lastActionAt: 60000,
  },
});

describe("一覧のボード", () => {
  it("（US-002）どのカードにも題名とプロジェクト名を出し、要対応のカードには記号と段階と最後の更新からの経過を出す", async () => {
    mount(inboxFixture(board({ urgent: [card()], reply: [working({})] })));
    await screen.findByText("予約 API の壁打ち", { exact: true });
    expect({
      urgent: cardOf("予約 API の壁打ち").textContent,
      reply: cardOf("作業").textContent,
      unread: within(cardOf("予約 API の壁打ち")).getByLabelText("未読").textContent,
      sign: within(cardOf("予約 API の壁打ち")).getByRole("img").getAttribute("aria-label"),
    }).toEqual({
      urgent: "●予約 API の壁打ちshop-api?質問 1 件: 期限は?判断待ち 応答1分前",
      reply: "作業shop-api·応答 2分 · Read(src/app.ts)",
      unread: "●",
      sign: "判断待ち",
    });
  });

  it("（US-002）要対応が 1 件も無いときは、要対応のカラムに「要対応はありません」を出す", async () => {
    mount(inboxFixture(board({ reply: [working({})] })));
    await screen.findByText("作業", { exact: true });
    expect(
      within(screen.getByRole("group", { name: "要対応" })).getByText(/はありません$/).textContent,
    ).toBe("要対応はありません");
  });

  it("カードの題名にインラインコードと強調を表示する", async () => {
    const title = "`:resume` で**会話**を探す";
    mount(inboxFixture(board({ implement: [{ ...implementing, title }] })));
    const option = await screen.findByRole("option", { name: /^:resume で会話を探す/ });

    expect(within(option).getByRole("code").textContent).toBe(":resume");
    expect(within(option).getByRole("strong").textContent).toBe("会話");
    expect(option.textContent).toContain(":resume で会話を探す");
  });

  it("（US-078）実装中のカードに、文・進捗の行・進捗の棒の順で欄を出し、その下に最後にしたことを出す", async () => {
    mount(inboxFixture(board({ implement: [implementing] })));
    await screen.findByText("注文 CSV", { exact: true });
    const value = cardOf("注文 CSV");
    expect({
      text: value.textContent,
      bar: within(value).getByRole("progressbar").getAttribute("aria-valuenow"),
    }).toEqual({
      text: "注文 CSVshop-api·レビューと修正37.50% · 2分Bash(npm test)",
      bar: "37.5",
    });
  });

  it("（US-078）裏の作業を待つ実装中のカードは、補足の内訳を muted で出す", async () => {
    const status = "裏の作業を待っています: サブエージェント 1 体";
    mount(
      inboxFixture(
        board({
          implement: [{ ...implementing, reason: "background_waiting", status }],
        }),
      ),
    );

    const foot = await screen.findByText(status, { exact: true });

    expect({
      muted: foot.parentElement?.classList.contains("text-muted"),
      wait: foot.classList.contains("text-wait"),
    }).toEqual({ muted: true, wait: false });
  });

  it("スレッドの回答があるカードは、状況の前に件数を付ける", async () => {
    mount(inboxFixture(board({ urgent: [card({ threadAnswers: 2 })] })));
    await screen.findByText("スレッドの回答 2 件 · 質問 1 件: 期限は?", { exact: true });
  });

  it("状況の文は折り返さず、カードの幅を超える分を…で切る", async () => {
    const status = "長い状況の文".repeat(30);
    mount(inboxFixture(board({ urgent: [card({ status })] })));
    const cell = await screen.findByText(status, { exact: true });
    const style = getComputedStyle(cell);
    expect({
      whiteSpace: style.whiteSpace,
      overflow: style.overflow,
      textOverflow: style.textOverflow,
    }).toEqual({ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" });
  });

  it.each([
    ["（US-002）要対応の会話のカード", "urgent", card(), "/conversations/c"],
    ["（US-078）作業中の会話のカード", "reply", working({}), "/conversations/work?tail=1"],
    ["（US-078）実装中の会話のカード", "implement", implementing, "/conversations/i?tail=1"],
    [
      "（US-002）完了の閉じた会話のカード",
      "done",
      card({ sign: "done", section: null, reason: null, closedAt: 0 }),
      "/conversations/c",
    ],
  ] as const)("%s で Enter を押すと、その画面を開く", async (_, column, value, url) => {
    const { navigate, boardElement } = mount(inboxFixture(board({ [column]: [value] })));
    await screen.findByText(value.title, { exact: true });
    fireEvent.mouseDown(cardOf(value.title));
    press(boardElement(), "<CR>");
    expect(navigate.mock.calls).toEqual([[url]]);
  });

  it("h・l と回数と 0 で、カードの無いカラムを飛ばしてカラムを移る", async () => {
    const { boardElement, controller } = mount(
      inboxFixture(
        board({
          urgent: [card(), card({ key: "conversation:d", id: "d", title: "二枚目" })],
          design: [working({ key: "conversation:p", id: "p", title: "精査" })],
          done: [working({ key: "conversation:x", id: "x", title: "完了" })],
        }),
      ),
    );
    await screen.findByText("二枚目", { exact: true });
    fireEvent.mouseDown(cardOf("二枚目"));
    const visited: (string | undefined)[] = [];
    for (const keys of ["l", "h", "9l", "0"]) {
      press(boardElement(), keys);
      await waitFor(() => expect(controller.snapshot().number).toBe(""));
      visited.push(controller.currentLine()?.id);
    }
    expect(visited).toEqual([
      "conversation:p",
      "conversation:c",
      "conversation:x",
      "conversation:c",
    ]);
  });

  it("（US-002）読み直しでカーソルのカードが別のカラムへ移ると、ボードを開き直さずに、カーソルがそのカードについて行く", async () => {
    const next = card({ key: "conversation:next", id: "next", title: "次" });
    const { store, api, controller, boardElement } = mount(
      inboxFixture(board({ urgent: [next, card()] })),
    );
    await screen.findByText("予約 API の壁打ち", { exact: true });
    fireEvent.mouseDown(cardOf("予約 API の壁打ち"));
    const before = boardElement();
    api.inbox.mockResolvedValue(
      board({ urgent: [next], reply: [working({ key: "conversation:c" })] }),
    );
    await act(() => store.reload());
    await waitFor(() =>
      expect(
        screen
          .getByRole("option", { selected: true })
          .closest("[data-column]")
          ?.getAttribute("data-column"),
      ).toBe("reply"),
    );
    expect({ cursor: controller.currentLine()?.id, same: boardElement() === before }).toEqual({
      cursor: "conversation:c",
      same: true,
    });
  });

  it("V・v・Ctrl+v は範囲を選ばず、カーソルはカードの単位で動く", async () => {
    const next = card({ key: "conversation:next", id: "next", title: "次" });
    const { boardElement, controller } = mount(inboxFixture(board({ urgent: [card(), next] })));
    await screen.findByText("次", { exact: true });
    fireEvent.mouseDown(cardOf("予約 API の壁打ち"));
    press(boardElement(), "V");
    press(boardElement(), "v");
    press(boardElement(), "<C-v>");
    press(boardElement(), "j");
    expect({
      mode: controller.snapshot().mode,
      cursor: controller.currentLine()?.id,
      range: controller.context().selectedLines,
    }).toEqual({ mode: "NORMAL", cursor: "conversation:next", range: undefined });
  });

  const next = card({ key: "conversation:next", id: "next", title: "次" });
  const added = card({ key: "conversation:new", id: "new", title: "新" });
  it.each([
    ["前に置いていたカードの識別子へカーソルを戻す", [added, card(), next], "conversation:next"],
    [
      "前に置いていたカードが無くなっていれば、同じ位置に詰めたカードへ置く",
      [added, card()],
      "conversation:c",
    ],
  ] as const)("別の画面から戻ると、%s", async (_, after, expected) => {
    const fixture = inboxFixture(board({ urgent: [card(), next] }));
    const first = mount(fixture);
    await screen.findByText("次", { exact: true });
    fireEvent.mouseDown(cardOf("次"));
    disposals.push(fixture.store.inbox.subscribe(() => {}));
    first.unmount();
    fixture.api.inbox.mockResolvedValue(board({ urgent: [...after] }));
    await act(() => fixture.store.reload());
    const again = mount(fixture, first.spies, first.controller);
    await screen.findByText("新", { exact: true });
    expect(again.controller.currentLine()?.id).toBe(expected);
  });

  it("yy でカーソルのカードの題名・状況の文・補足を改行でつないでコピーする", async () => {
    const { boardElement, controller } = mount();
    const copied: string[] = [];
    controller.options.clipboard = {
      secure: true,
      write: async (text) => {
        copied.push(text);
      },
      fallback: () => false,
      notify: () => {},
    };
    await screen.findByText("予約 API の壁打ち", { exact: true });
    fireEvent.mouseDown(cardOf("予約 API の壁打ち"));
    press(boardElement(), "yy");
    await waitFor(() =>
      expect(copied).toEqual(["予約 API の壁打ち\n質問 1 件: 期限は?\n判断待ち 応答 1分前"]),
    );
  });

  it("（US-002）取得に失敗しても最後のボードと再読み込みを出し、つながると新しいボードへ入れ替える", async () => {
    const { api, store } = mount();
    await screen.findByText("予約 API の壁打ち", { exact: true });
    api.inbox.mockRejectedValueOnce(new Error("サーバーにつながりません。"));
    await act(() => store.reload());
    expect(screen.getByRole("alert").textContent).toBe("サーバーにつながりません。");
    expect(screen.getByText("予約 API の壁打ち", { exact: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再読み込み" })).toBeEnabled();
    api.inbox.mockResolvedValue(board({ urgent: [card({ title: "再接続後" })] }));
    await act(() => store.reload());
    await screen.findByText("再接続後", { exact: true });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("プロジェクトが無いときは、ボードを出さずに登録を案内する", async () => {
    const { api, store } = mount();
    await screen.findByText("予約 API の壁打ち", { exact: true });
    api.projects.mockResolvedValue({ urgent: [], projects: [], homeTerminals: [] });
    await act(() => store.reload());
    await screen.findByText("プロジェクトはまだありません", {
      exact: true,
    });
    expect(screen.getByRole("button", { name: "プロジェクトを登録する" })).toBeEnabled();
    expect(screen.queryByRole("listbox", { name: "一覧のボード" })).toBeNull();
  });
});

describe("一覧のボードのマージ承認", () => {
  it("マージ承認のカードで m を押すと、その会話のマージを頼む", async () => {
    const f = mount(
      inboxFixture(
        board({
          merge: [
            card({
              key: "conversation:m",
              id: "m",
              title: "注文 CSV を直す",
              sign: "waiting",
              section: null,
              reason: null,
              status: "",
              stageLabel: "マージ承認",
              stageChangedAt: 0,
            }),
          ],
        }),
      ),
    );
    await screen.findByText("注文 CSV を直す", { exact: true });
    press(f.boardElement(), "m");
    expect(f.mergeConversation).toHaveBeenCalledWith("m", "注文 CSV を直す", "p");
  });

  it("マージ承認でないカードで m を押しても、マージを頼まない", async () => {
    const f = mount(
      inboxFixture(
        board({
          reply: [
            card({
              key: "conversation:r",
              id: "r",
              title: "普通の会話",
              sign: "waiting",
              section: null,
              reason: null,
              status: "",
            }),
          ],
        }),
      ),
    );
    await screen.findByText("普通の会話", { exact: true });
    press(f.boardElement(), "m");
    expect(f.mergeConversation).not.toHaveBeenCalled();
  });
});

describe("一覧のボードの dd", () => {
  const closed = (patch: Partial<InboxCard>) =>
    card({
      key: "conversation:d8",
      id: "d8",
      title: "通知メール",
      sign: "done",
      section: null,
      reason: null,
      status: "",
      closedAt: 1,
      ...patch,
    });

  it("（US-002）完了のカラムの閉じた会話のカードの dd は、確認に答えてから削除し、閉じる操作は呼ばない", async () => {
    const { boardElement, notify, closeConversation, deleteConversation } = mount(
      inboxFixture(
        board({
          done: [card({ sign: "done", section: null, reason: null, stage: null, closedAt: 0 })],
        }),
      ),
    );
    await screen.findByText("予約 API の壁打ち", { exact: true });
    fireEvent.mouseDown(cardOf("予約 API の壁打ち"));
    press(boardElement(), "dd");
    await waitFor(() =>
      expect(screen.getByLabelText("操作の確認")).toHaveTextContent(
        "「予約 API の壁打ち」とそのスレッドを削除しますか? 取り消せません",
      ),
    );
    press(boardElement(), "n");
    expect(deleteConversation.mock.calls).toEqual([]);
    press(boardElement(), "dd");
    press(boardElement(), "y");
    await waitFor(() => expect(deleteConversation.mock.calls).toEqual([["c"]]));
    expect(closeConversation.mock.calls).toEqual([]);
    expect(notify.mock.calls).toEqual([]);
  });

  it("完了のカラムの閉じていない完了の会話のカードの dd は、確認を出して閉じる", async () => {
    const { boardElement, notify, closeConversation } = mount(
      inboxFixture(
        board({
          done: [
            card({
              sign: "done",
              section: null,
              reason: null,
              status: "",
              closedAt: null,
              doneAt: 1000,
            }),
          ],
        }),
      ),
    );
    await screen.findByText("予約 API の壁打ち", { exact: true });
    fireEvent.mouseDown(cardOf("予約 API の壁打ち"));
    press(boardElement(), "dd");
    await waitFor(() =>
      expect(closeConversation.mock.calls).toEqual([["c", "予約 API の壁打ち", "p"]]),
    );
    expect(notify.mock.calls).toEqual([]);
  });

  it("完了の残りを「ほか N 件を表示する」の Enter で読み込んで展開する", async () => {
    const done = Array.from({ length: 11 }, (_, i) =>
      closed({
        key: `conversation:d${i}`,
        id: `d${i}`,
        title: `項目 ${i + 1}`,
        closedAt: 100 - i,
      }),
    );
    const fixture = inboxFixture(board({ done: done.slice(0, 10) }, { totals: { done: 11 } }));
    const { boardElement, api } = mount(fixture);
    await screen.findByText("ほか 1 件を表示する", { exact: true });
    api.inbox.mockResolvedValue(board({ done }));
    fireEvent.mouseDown(cardOf("ほか 1 件を表示する"));
    press(boardElement(), "<CR>");
    await screen.findByText("項目 11", { exact: true });
    expect(api.inbox.mock.calls.at(-1)).toEqual([{ closed: true }]);
  });
});

it("空の一覧でツリーを閉じて Space w を押し、選択を取り消してから改めて切り替える", async () => {
  const empty = { id: "a", name: "個人", projectIds: [] };
  const workspaces = createWorkspaceStore({
    storage: { getItem: () => "a", setItem: () => {} },
    display: () => {},
    api: {
      list: async () => [empty, { id: "b", name: "本", projectIds: ["p"] }],
      create: async () => empty,
      contains: async () => false,
      homeTerminal: async () => false,
    },
  });
  await workspaces.open("/");
  const controller = new BufferController();
  disposals.push(
    registerWorkspaceControls(
      controller,
      workspaces,
      createProjectSettingsApi(vi.fn()),
      createWorkspaceApi(vi.fn()),
    ),
  );
  const fixture = inboxFixture();
  fixture.api.projects.mockResolvedValue({ projects: [], urgent: [], homeTerminals: [] });
  disposals.push(() => fixture.store.dispose());
  mount(fixture, undefined, controller);
  await screen.findByText("プロジェクトはまだありません");
  const key = async (key: string) =>
    act(async () => fireEvent.keyDown(document.activeElement!, { key }));
  await key(" ");
  await key("m");
  expect(controller.snapshot().treeOpen).toBe(false);
  await key(" ");
  await key("w");
  expect(screen.getByRole("button", { name: "個人" })).toHaveFocus();
  await key("Escape");
  await key(" ");
  await key("w");
  await key("j");
  const next = screen.getByRole("button", { name: "本" });
  expect(next).toHaveFocus();
  await act(async () => next.click());
  expect([workspaces.snapshot().selected?.id, controller.snapshot().treeOpen]).toEqual([
    "b",
    false,
  ]);
});

it("空の一覧から登録済みのプロジェクトを移す画面を開き、キャンセルすると元のボタンへ戻る", async () => {
  const initial = { id: "a", name: "個人", projectIds: [] };
  const store = createWorkspaceStore({
    storage: { getItem: () => "a", setItem: () => {} },
    display: () => {},
    api: {
      list: async () => [initial, { id: "b", name: "読書", projectIds: ["p"] }],
      create: async () => initial,
      contains: async () => false,
      homeTerminal: async () => false,
    },
  });
  await store.open("/");
  const controller = new BufferController();
  disposals.push(
    registerWorkspaceControls(
      controller,
      store,
      createProjectSettingsApi(vi.fn()),
      createWorkspaceApi(vi.fn()),
    ),
  );
  const fixture = inboxFixture();
  fixture.api.projects.mockResolvedValue({ projects: [], urgent: [], homeTerminals: [] });
  disposals.push(() => fixture.store.dispose());
  mount(fixture, undefined, controller);
  const move = await screen.findByRole("button", { name: "登録済みのプロジェクトを移す" });
  act(() => controller.openCommand());
  expect(screen.getByRole("textbox", { name: "コマンド" })).toHaveFocus();
  fireEvent.click(move);
  expect(screen.getByRole("combobox", { name: "移動元" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(move).toHaveFocus();
});

it("背景の分割ウィンドウのボードは自分の分割にウィンドウを登録し、操作中の分割の active と mode を変えず、背景のカードを押すとその分割と主のウィンドウへ移る", async () => {
  const fixture = inboxFixture(board({ reply: [working({})] }));
  const controller = new BufferController({ url: "/a" });
  await controller.openInNewSplit("vertical", "/b", "none");
  controller.focusSplit("w1");
  const rows = { closeConversation: vi.fn(), deleteConversation: vi.fn(async () => {}) };
  disposals.push(registerBoardActions(controller, ["inbox"]));
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) =>
          id === "w1" ? (
            <Frame title="操作中の画面" side="main">
              <Buffer
                side="main"
                viewName="conversation"
                lines={[{ kind: "text", text: "本文" }]}
                onReady={() => {}}
              />
            </Frame>
          ) : (
            <InboxPage
              store={fixture.store}
              controller={controller}
              rows={rows}
              motion={fullMotion}
              schedule={() => () => {}}
            />
          )
        }
      />
    </SWRConfig>,
  );
  await screen.findByText("作業", { exact: true });
  const w1 = document.querySelector<HTMLElement>('[data-split-window="w1"]')!;
  const w2 = document.querySelector<HTMLElement>('[data-split-window="w2"]')!;
  const boardElement = screen.getByRole("listbox", { name: "一覧のボード" });
  act(() => controller.focus("main"));
  const focused = {
    inW1: w1.contains(document.activeElement),
    inW2: w2.contains(document.activeElement),
  };
  act(() => controller.update({ active: "main", mode: "VISUAL" }));
  act(() => boardElement.focus());
  await act(async () => {
    await fixture.store.reload();
  });
  const afterBackground = {
    split: controller.snapshot().splitId,
    active: controller.snapshot().active,
    mode: controller.snapshot().mode,
  };
  const card = screen.getByText("作業", { exact: true }).closest<HTMLElement>('[role="option"]')!;
  const backgroundOutline = card.className.includes("outline-accent");
  act(() => {
    fireEvent.mouseDown(card);
  });
  expect({
    focused,
    afterBackground,
    backgroundOutline,
    afterCard: {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      boardFocused: document.activeElement === boardElement,
      outline: card.className.includes("outline-accent"),
    },
  }).toEqual({
    focused: { inW1: true, inW2: false },
    afterBackground: { split: "w1", active: "main", mode: "VISUAL" },
    backgroundOutline: false,
    afterCard: {
      split: "w2",
      active: "main",
      boardFocused: true,
      outline: true,
    },
  });
});

describe("一覧のボードのカラムの並び替え", () => {
  const labels = () =>
    screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"));
  const defaultLabels = [
    "要対応",
    "応答",
    "設計",
    "実装",
    "マージ承認",
    "PR",
    "ペンディング",
    "完了",
  ];
  function mockBoardRects(host: HTMLElement) {
    host.getBoundingClientRect = () => new DOMRect(0, 0, 1600, 600);
    const columns = Array.from(host.querySelectorAll<HTMLElement>("[data-column]"));
    columns.forEach((column, index) => {
      column.getBoundingClientRect = () => new DOMRect(index * 190, 0, 180, 400);
    });
    const row = host.querySelector<HTMLElement>("[data-board-row]")!;
    row.getBoundingClientRect = () => new DOMRect(0, 0, 1520, 420);
    return columns;
  }
  it("（US-002）カラムの見出しをドラッグして離すと、そのカラムが離した位置に移り、同じ会話のカードにカーソルが付いていく", async () => {
    const initial = board({ urgent: [card()], reply: [working({})] });
    const fixture = inboxFixture(initial);
    let current = initial;
    fixture.api.saveBoardColumns.mockImplementation(async (columns) => {
      current = {
        columns: columns.map((name) => current.columns.find((column) => column.name === name)!),
      };
      return { columns };
    });
    fixture.api.inbox.mockImplementation(async () => current);
    const { boardElement, controller } = mount(fixture);
    await screen.findByText("予約 API の壁打ち", { exact: true });
    fireEvent.mouseDown(cardOf("予約 API の壁打ち"));
    const columns = mockBoardRects(boardElement());
    const reply = columns[1]!.getBoundingClientRect();
    const design = columns[2]!.getBoundingClientRect();
    const header = columns[2]!.querySelector<HTMLElement>("[data-column-head]")!;
    fireEvent.pointerDown(header, { button: 0, clientX: design.left + 90, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: reply.left + reply.width / 4, clientY: 100 });
    expect({
      badge: boardElement().querySelector("[data-column-drag-badge]")?.textContent,
      badgeHidden: boardElement()
        .querySelector("[data-column-drag-badge]")
        ?.getAttribute("aria-hidden"),
      lineHidden: boardElement()
        .querySelector("[data-column-drop-line]")
        ?.getAttribute("aria-hidden"),
      grabbing: boardElement().className.includes("cursor-grabbing"),
      order: labels(),
    }).toEqual({
      badge: "設計0",
      badgeHidden: "true",
      lineHidden: "true",
      grabbing: true,
      order: defaultLabels,
    });
    fireEvent.pointerUp(window, { clientX: reply.left + reply.width / 4, clientY: 100 });
    await waitFor(() =>
      expect(fixture.api.saveBoardColumns).toHaveBeenCalledWith([
        "urgent",
        "design",
        "reply",
        "implement",
        "merge",
        "pr",
        "pending",
        "done",
      ]),
    );
    await waitFor(() =>
      expect(labels()).toEqual([
        "要対応",
        "設計",
        "応答",
        "実装",
        "マージ承認",
        "PR",
        "ペンディング",
        "完了",
      ]),
    );
    expect(controller.currentLine()?.id).toBe("conversation:c");
    expect(screen.getByRole("option", { selected: true }).textContent).toContain(
      "予約 API の壁打ち",
    );
  });

  it("カラムの見出しを押したまま動かさずに離すと、並びは変わらず保存もしない", async () => {
    const fixture = inboxFixture(board({ urgent: [card()] }));
    const { boardElement } = mount(fixture);
    await screen.findByText("予約 API の壁打ち", { exact: true });
    const columns = mockBoardRects(boardElement());
    const rect = columns[2]!.getBoundingClientRect();
    const header = columns[2]!.querySelector<HTMLElement>("[data-column-head]")!;
    fireEvent.pointerDown(header, { button: 0, clientX: rect.left + 90, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: rect.left + 92, clientY: 100 });
    fireEvent.pointerUp(window, { clientX: rect.left + 92, clientY: 100 });
    expect({
      order: labels(),
      saved: fixture.api.saveBoardColumns.mock.calls,
      badge: boardElement().querySelector("[data-column-drag-badge]"),
    }).toEqual({ order: defaultLabels, saved: [], badge: null });
  });

  it("（US-002）カラムのドラッグ中に Esc を押すか、ボードの外で離すと、並びは変わらず元の位置に戻る", async () => {
    const fixture = inboxFixture(board({ urgent: [card()] }));
    const { boardElement } = mount(fixture);
    await screen.findByText("予約 API の壁打ち", { exact: true });
    const columns = mockBoardRects(boardElement());
    const targetX = columns[1]!.getBoundingClientRect().left + 45;
    const startX = columns[2]!.getBoundingClientRect().left + 90;
    const header = columns[2]!.querySelector<HTMLElement>("[data-column-head]")!;
    for (const finish of [
      () => fireEvent.pointerUp(window, { clientX: 2000, clientY: 100 }),
      () => fireEvent.keyDown(window, { key: "Escape" }),
      () => fireEvent.pointerCancel(window, { clientX: targetX, clientY: 100 }),
    ]) {
      fireEvent.pointerDown(header, { button: 0, clientX: startX, clientY: 100 });
      fireEvent.pointerMove(window, { clientX: targetX, clientY: 100 });
      expect(boardElement().querySelector("[data-column-drag-badge]")).not.toBeNull();
      finish();
      expect(boardElement().querySelector("[data-column-drag-badge]")).toBeNull();
      fireEvent.pointerUp(window, { clientX: targetX, clientY: 100 });
      expect(labels()).toEqual(defaultLabels);
    }
    expect(fixture.api.saveBoardColumns).not.toHaveBeenCalled();
  });

  it("（US-002）カラムの並び順の保存に失敗すると、最後に保存できた並びに戻り、メッセージ行にエラーを出す", async () => {
    const fixture = inboxFixture(board({ urgent: [card()] }));
    fixture.api.saveBoardColumns
      .mockRejectedValueOnce(new InboxApiError("internal", "サーバーが保存できません", 500))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { boardElement } = mount(fixture);
    await screen.findByText("予約 API の壁打ち", { exact: true });
    const columns = mockBoardRects(boardElement());
    const targetX = columns[1]!.getBoundingClientRect().left + 45;
    const header = columns[2]!.querySelector<HTMLElement>("[data-column-head]")!;
    const startX = columns[2]!.getBoundingClientRect().left + 90;
    fireEvent.pointerDown(header, { button: 0, clientX: startX, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: targetX, clientY: 100 });
    fireEvent.pointerUp(window, { clientX: targetX, clientY: 100 });
    await waitFor(() =>
      expect(screen.getByLabelText("メッセージ").textContent).toBe("! サーバーが保存できません"),
    );
    expect(labels()).toEqual(defaultLabels);
    fireEvent.pointerDown(header, { button: 0, clientX: startX, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: targetX, clientY: 100 });
    fireEvent.pointerUp(window, { clientX: targetX, clientY: 100 });
    await waitFor(() =>
      expect(screen.getByLabelText("メッセージ").textContent).toBe(
        "! カラムの並び順を保存できませんでした。もう一度お試しください。",
      ),
    );
    expect(labels()).toEqual(defaultLabels);
  });

  it("保存が終わるまで次のカラムのドラッグを始められない", async () => {
    const fixture = inboxFixture(board({ urgent: [card()] }));
    let finish: (columns: typeof defaultLabels) => void = () => {};
    fixture.api.saveBoardColumns.mockImplementationOnce(
      (columns) =>
        new Promise((resolve) => {
          finish = () => resolve({ columns });
        }),
    );
    const { boardElement } = mount(fixture);
    await screen.findByText("予約 API の壁打ち", { exact: true });
    const columns = mockBoardRects(boardElement());
    const reply = columns[1]!.getBoundingClientRect();
    const design = columns[2]!.getBoundingClientRect();
    const header = columns[2]!.querySelector<HTMLElement>("[data-column-head]")!;
    fireEvent.pointerDown(header, { button: 0, clientX: design.left + 90, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: reply.left + 45, clientY: 100 });
    fireEvent.pointerUp(window, { clientX: reply.left + 45, clientY: 100 });
    await waitFor(() => expect(fixture.api.saveBoardColumns).toHaveBeenCalledTimes(1));
    const current = mockBoardRects(boardElement());
    const second = current[0]!.querySelector<HTMLElement>("[data-column-head]")!;
    fireEvent.pointerDown(second, { button: 0, clientX: 90, clientY: 100 });
    fireEvent.pointerMove(window, {
      clientX: current[1]!.getBoundingClientRect().left + 135,
      clientY: 100,
    });
    expect(boardElement().querySelector("[data-column-drag-badge]")).toBeNull();
    fireEvent.pointerUp(window, {
      clientX: current[1]!.getBoundingClientRect().left + 135,
      clientY: 100,
    });
    expect(fixture.api.saveBoardColumns).toHaveBeenCalledTimes(1);
    finish(defaultLabels);
    await act(async () => {
      await Promise.resolve();
    });
  });

  it("別の分割ウィンドウが操作先のときにカラムの見出しを押すと、ボードの分割に操作先とフォーカスが移る", async () => {
    const fixture = inboxFixture(board({ urgent: [card()] }));
    const controller = new BufferController({ url: "/a" });
    await controller.openInNewSplit("vertical", "/b", "none");
    controller.focusSplit("w1");
    const rows = { closeConversation: vi.fn(), deleteConversation: vi.fn(async () => {}) };
    disposals.push(registerBoardActions(controller, ["inbox"]));
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <Layout
          controller={controller}
          main={null}
          renderSplit={(id) =>
            id === "w1" ? (
              <Frame title="操作中の画面" side="main">
                <Buffer
                  side="main"
                  viewName="conversation"
                  lines={[{ kind: "text", text: "本文" }]}
                  onReady={() => {}}
                />
              </Frame>
            ) : (
              <InboxPage
                store={fixture.store}
                controller={controller}
                rows={rows}
                motion={fullMotion}
                schedule={() => () => {}}
              />
            )
          }
        />
      </SWRConfig>,
    );
    await screen.findByText("予約 API の壁打ち", { exact: true });
    const w1 = document.querySelector<HTMLElement>('[data-split-window="w1"]')!;
    const boardElement = screen.getByRole("listbox", { name: "一覧のボード" });
    act(() => controller.focus("main"));
    const before = {
      inW1: w1.contains(document.activeElement),
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
    };
    const columns = mockBoardRects(boardElement);
    const header = columns[2]!.querySelector<HTMLElement>("[data-column-head]")!;
    fireEvent.pointerDown(header, { button: 0, clientX: 90, clientY: 100 });
    expect({
      before,
      after: {
        boardFocused: document.activeElement === boardElement,
        split: controller.snapshot().splitId,
        active: controller.snapshot().active,
        mode: controller.snapshot().mode,
      },
    }).toEqual({
      before: { inW1: true, split: "w1", active: "main" },
      after: { boardFocused: true, split: "w2", active: "main", mode: "NORMAL" },
    });
    fireEvent.pointerUp(window, { clientX: 90, clientY: 100 });
  });
});
