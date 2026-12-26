import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ConversationStatus } from "../../shared/activity/stage";
import type { InboxCard, InboxResponse } from "../../shared/inbox/schema";
import { BufferController } from "../buffer/controller";
import { Layout } from "../buffer/Layout";
import { fullMotion } from "../components/working-line";
import { board, card, inboxFixture } from "../lib/inbox.test-support";
import { press } from "../items/item-window.test-support";
import { ProjectPage } from "./project";

const work = (id: string, title: string, patch: Partial<InboxCard> = {}): InboxCard =>
  card({
    key: `conversation:${id}`,
    id,
    title,
    sign: "working",
    section: "working",
    reason: "working",
    status: "",
    stage: null,
    unread: false,
    activity: {
      stage: "reply",
      stageLabel: "応答",
      lastAction: "Read(a.ts)",
      lastActionAt: 60000,
    },
    ...patch,
  });
const closed = (id: string, title: string, patch: Partial<InboxCard> = {}): InboxCard =>
  card({
    key: `conversation:${id}`,
    id,
    title,
    sign: "done",
    section: null,
    reason: null,
    status: "",
    stage: null,
    unread: false,
    closedAt: 60000,
    ...patch,
  });
const projectBoard = (
  columns: Parameters<typeof board>[0] = {},
  totals?: NonNullable<Parameters<typeof board>[1]>["totals"],
) => board(columns, totals ? { totals } : {});

function fixture(data: InboxResponse = projectBoard()) {
  const f = inboxFixture();
  f.api.inbox.mockResolvedValue(data);
  const navigate = vi.fn();
  const notify = vi.fn();
  const controller = new BufferController({ navigate, notify });
  const closeConversation = vi.fn();
  const deleteConversation = vi.fn(async () => {});
  const setStatus = vi.fn(async (_id: string, _status: ConversationStatus) => ({}));
  const startConversation = vi.fn(async (_projectId: string, _worktree: boolean) => ({
    conversation: { id: "c9" },
  }));
  const result = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Layout
        controller={controller}
        main={
          <ProjectPage
            store={f.store}
            id="p"
            controller={controller}
            rows={{ closeConversation, deleteConversation, setStatus }}
            startConversation={startConversation}
            motion={fullMotion}
            schedule={() => () => {}}
          />
        }
      />
    </SWRConfig>,
  );
  const boardElement = () => screen.getByRole("listbox", { name: "shop-apiのボード" });
  return {
    ...f,
    ...result,
    boardElement,
    cardKeys: () => controller.windowLines("main").map((line) => line.id),
    controller,
    navigate,
    notify,
    closeConversation,
    deleteConversation,
    setStatus,
    startConversation,
  };
}
function cardOf(title: string): HTMLElement {
  return screen.getByText(title, { exact: true }).closest<HTMLElement>('[role="option"]')!;
}
function placeCursor(title: string) {
  fireEvent.mouseDown(cardOf(title));
}
function columnOf(name: string) {
  return screen.getByRole("group", { name });
}
beforeEach(() => window.sessionStorage.clear());
describe("プロジェクトのボード", () => {
  it("回数を打ちかけてカードをダブルクリックすると、そのカードを開く", async () => {
    const { boardElement, navigate } = fixture(
      projectBoard({
        reply: [work("a", "項目 1"), work("b", "項目 2")],
      }),
    );
    await screen.findByText("項目 2");
    press(boardElement(), "9");
    placeCursor("項目 2");
    fireEvent.doubleClick(cardOf("項目 2"));
    expect(navigate.mock.calls).toEqual([["/conversations/b?tail=1"]]);
  });

  it("（US-003）8 つのカラムを出し、カードにプロジェクト名を出さない", async () => {
    fixture(
      projectBoard({
        urgent: [
          card({
            key: "conversation:s",
            id: "s",
            title: "項目 2",
            sign: "decision",
            section: "decision",
            reason: "question",
            status: "設計の承認",
            stage: "設計",
            lastActivityAt: 60000,
          }),
        ],
      }),
    );
    await screen.findByText("項目 2", { exact: true });
    expect({
      columns: screen
        .getAllByRole("group")
        .map((column) => within(column).getAllByText(/./)[0]?.textContent),
      urgent: within(columnOf("要対応")).getByRole("option").textContent,
    }).toEqual({
      columns: ["要対応", "応答", "設計", "実装", "マージ承認", "PR", "ペンディング", "完了"],
      urgent: "●項目 2?設計の承認判断待ち 設計1分前",
    });
  });

  it("完了の残りを「ほか N 件を表示する」の Enter で読み込んで展開する", async () => {
    const done = Array.from({ length: 11 }, (_, i) => closed(`d${i}`, `項目 ${i + 1}`));
    const { api, controller, boardElement, cardKeys } = fixture(
      projectBoard({ done: done.slice(0, 10) }, { done: 11 }),
    );
    await screen.findByText("ほか 1 件を表示する", { exact: true });
    expect(within(columnOf("完了")).getByText("11")).toBeInTheDocument();
    api.inbox.mockResolvedValue(projectBoard({ done }));
    placeCursor("ほか 1 件を表示する");
    press(boardElement(), "<CR>");
    await screen.findByText("項目 11", { exact: true });
    expect({
      cards: cardKeys().filter((key) => key?.startsWith("conversation:")).length,
      query: api.inbox.mock.calls.at(-1),
      cursor: controller.currentLine()?.id,
    }).toEqual({
      cards: 11,
      query: [{ project: "p", closed: true }],
      cursor: "conversation:d10",
    });
  });

  it("何も無いときは、どのカラムも空のまま応答のカラムに「会話を始める」だけを出し、404 では一覧に戻れる", async () => {
    const { store, api } = fixture();
    await screen.findByText("＋ 会話を始める", { exact: true });
    expect({
      reply: within(columnOf("応答"))
        .getAllByRole("option")
        .map((o) => o.textContent),
      empty: within(columnOf("設計")).getByText("設計はありません").textContent,
    }).toEqual({ reply: ["＋ 会話を始める"], empty: "設計はありません" });
    const { InboxApiError } = await import("../lib/inbox-store");
    api.inbox.mockRejectedValue(
      new InboxApiError("not_found", "プロジェクトが見つかりません。読み直してください。"),
    );
    await act(() => store.reload());
    expect(screen.getByRole("alert").textContent).toBe(
      "プロジェクトが見つかりません。読み直してください。",
    );
    expect(screen.getByRole("button", { name: "一覧へ戻る" })).toBeEnabled();
  });

  it("応答のカラムの最後の「会話を始める」の Enter で、プロジェクトのディレクトリの会話を始めて開き、メッセージは出さない", async () => {
    const { boardElement, navigate, notify, startConversation } = fixture(
      projectBoard({ reply: [work("w", "作業")] }),
    );
    await screen.findByText("＋ 会話を始める", { exact: true });
    expect(within(columnOf("応答")).getAllByRole("option").at(-1)?.textContent).toBe(
      "＋ 会話を始める",
    );
    placeCursor("＋ 会話を始める");
    press(boardElement(), "<CR>");
    await waitFor(() => expect(navigate.mock.calls).toHaveLength(1));
    expect({
      start: startConversation.mock.calls,
      navigate: navigate.mock.calls,
      notify: notify.mock.calls,
    }).toEqual({
      start: [["p", false]],
      navigate: [["/conversations/c9"]],
      notify: [],
    });
  });

  it("会話を始められなかったときは、画面を移らずにエラーのお知らせを出す", async () => {
    const { boardElement, navigate, notify, startConversation } = fixture();
    startConversation.mockRejectedValue(new Error("プロジェクトのディレクトリが見つかりません"));
    await screen.findByText("＋ 会話を始める", { exact: true });
    placeCursor("＋ 会話を始める");
    press(boardElement(), "<CR>");
    await waitFor(() => expect(notify.mock.calls).toHaveLength(1));
    expect({ navigate: navigate.mock.calls, notify: notify.mock.calls }).toEqual({
      navigate: [],
      notify: [["プロジェクトのディレクトリが見つかりません", "error"]],
    });
  });

  it("カーソルを「会話を始める」のカードに置いたまま、会話が増えた内容で読み直しても、カーソルはそのカードに残る", async () => {
    const { api, store, controller } = fixture(projectBoard({ design: [work("i", "依頼")] }));
    await screen.findByText("＋ 会話を始める", { exact: true });
    placeCursor("＋ 会話を始める");
    api.inbox.mockResolvedValue(
      projectBoard({
        design: [work("i", "依頼")],
        reply: [work("w", "作業")],
      }),
    );
    await act(() => store.reload());
    await screen.findByText("作業", { exact: true });
    expect(controller.currentLine()?.id).toBe("start");
  });

  it("「ほか N 件を表示する」と「会話を始める」のカードの dd は何もしない", async () => {
    const done = Array.from({ length: 10 }, (_, i) => closed(`d${i}`, `項目 ${i + 1}`));
    const { boardElement, notify, closeConversation } = fixture(
      projectBoard({ done }, { done: 11 }),
    );
    await screen.findByText("ほか 1 件を表示する", { exact: true });
    for (const title of ["ほか 1 件を表示する", "＋ 会話を始める"]) {
      placeCursor(title);
      press(boardElement(), "dd");
    }
    expect({
      confirm: screen.queryByLabelText("操作の確認"),
      notify: notify.mock.calls,
      closing: closeConversation.mock.calls,
      cursor: screen.getByRole("option", { selected: true }).textContent,
    }).toEqual({ confirm: null, notify: [], closing: [], cursor: "＋ 会話を始める" });
  });

  it("完了のカラムの閉じた会話のカードの dd は、確認に答えてから削除し、閉じる操作は呼ばない", async () => {
    const { boardElement, notify, closeConversation, deleteConversation } = fixture(
      projectBoard({ done: [closed("d1", "済んだ件")] }),
    );
    await screen.findByText("済んだ件", { exact: true });
    placeCursor("済んだ件");
    press(boardElement(), "dd");
    await waitFor(() =>
      expect(screen.getByLabelText("操作の確認")).toHaveTextContent(
        "「済んだ件」とそのスレッドを削除しますか? 取り消せません",
      ),
    );
    press(boardElement(), "y");
    await waitFor(() => expect(deleteConversation.mock.calls).toEqual([["d1"]]));
    expect(closeConversation.mock.calls).toEqual([]);
    expect(notify.mock.calls).toEqual([]);
  });

  it("完了のカラムの閉じていない完了の会話のカードの dd は、確認を出して閉じる", async () => {
    const done = closed("d1", "済んだ件", {
      closedAt: null,
      doneAt: 1000,
    });
    const { boardElement, notify, closeConversation } = fixture(projectBoard({ done: [done] }));
    await screen.findByText("済んだ件", { exact: true });
    placeCursor("済んだ件");
    press(boardElement(), "dd");
    await waitFor(() => expect(closeConversation.mock.calls).toEqual([["d1", "済んだ件", "p"]]));
    expect(notify.mock.calls).toEqual([]);
  });
});

describe("プロジェクトのボードのカードをまとめて移す", () => {
  const statusLine = () => screen.getAllByRole("status").at(-1)?.textContent ?? "";
  const markOf = (title: string) => within(cardOf(title)).queryByText("マーク", { exact: true });
  const targetColumns = () =>
    screen
      .getAllByRole("group")
      .flatMap((column) =>
        within(column).queryByText("移動先", { exact: true })
          ? [column.getAttribute("aria-label")]
          : [],
      );

  it("（US-024）m でマークし、移動先を選んで Enter でまとめて移し、マークと移動先を消す", async () => {
    const { boardElement, setStatus, navigate, notify } = fixture(
      projectBoard({
        reply: [work("a", "一枚目"), work("b", "二枚目")],
        design: [work("d", "設計の会話")],
      }),
    );
    await screen.findByText("一枚目", { exact: true });
    placeCursor("一枚目");
    press(boardElement(), "m");
    press(boardElement(), "j");
    press(boardElement(), "m");
    expect({
      status: statusLine(),
      first: markOf("一枚目")?.textContent,
      second: markOf("二枚目")?.textContent,
    }).toEqual({ status: "NORMALマーク 2 件", first: "マーク", second: "マーク" });

    press(boardElement(), "l");
    expect(targetColumns()).toEqual(["設計"]);
    press(boardElement(), "<CR>");
    await waitFor(() =>
      expect(setStatus.mock.calls).toEqual([
        ["a", "design"],
        ["b", "design"],
      ]),
    );
    await waitFor(() => expect(statusLine()).toBe("NORMAL"));
    expect({
      navigate: navigate.mock.calls,
      notify: notify.mock.calls,
      target: targetColumns(),
      mark: markOf("一枚目"),
    }).toEqual({ navigate: [], notify: [], target: [], mark: null });
  });

  it("会話でないカードで m を押しても何も起きない", async () => {
    const { boardElement, notify } = fixture(projectBoard({ reply: [work("a", "作業")] }));
    await screen.findByText("＋ 会話を始める", { exact: true });
    placeCursor("＋ 会話を始める");
    press(boardElement(), "m");
    expect({ status: statusLine(), notify: notify.mock.calls, target: targetColumns() }).toEqual({
      status: "NORMAL",
      notify: [],
      target: [],
    });
  });

  it("（US-024）読み直しで別のカラムへ移ったカードのマークを外し、全部外れたらマークと移動先を消す", async () => {
    const { api, store, boardElement } = fixture(
      projectBoard({
        reply: [work("a", "一枚目")],
        design: [work("d", "設計の会話")],
      }),
    );
    await screen.findByText("一枚目", { exact: true });
    placeCursor("一枚目");
    press(boardElement(), "m");
    press(boardElement(), "l");
    expect(statusLine()).toBe("NORMALマーク 1 件 → 設計");

    api.inbox.mockResolvedValue(projectBoard({ design: [work("a", "一枚目")] }));
    await act(() => store.reload());
    await waitFor(() =>
      expect({
        status: statusLine(),
        target: targetColumns(),
        mark: screen.queryByText("マーク", { exact: true }),
      }).toEqual({ status: "NORMAL", target: [], mark: null }),
    );
  });
});

describe("プロジェクトのボードのカラムの並び替え", () => {
  const labels = () =>
    screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"));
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

  it("カラムの見出しをドラッグして離すと、そのカラムが離した位置に移り、並びを保存する", async () => {
    const initial = projectBoard({ urgent: [card()] });
    const { api, boardElement } = fixture(initial);
    await screen.findByText("予約 API の壁打ち", { exact: true });
    let current = initial;
    api.saveBoardColumns.mockImplementation(async (columns) => {
      current = {
        columns: columns.map((name) => current.columns.find((column) => column.name === name)!),
      };
      return { columns };
    });
    api.inbox.mockImplementation(async () => current);
    const columns = mockBoardRects(boardElement());
    const reply = columns[1]!.getBoundingClientRect();
    const design = columns[2]!.getBoundingClientRect();
    const header = columns[2]!.querySelector<HTMLElement>("[data-column-head]")!;
    fireEvent.pointerDown(header, { button: 0, clientX: design.left + 90, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: reply.left + reply.width / 4, clientY: 100 });
    fireEvent.pointerUp(window, { clientX: reply.left + reply.width / 4, clientY: 100 });
    await waitFor(() =>
      expect(api.saveBoardColumns).toHaveBeenCalledWith([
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
  });
});
