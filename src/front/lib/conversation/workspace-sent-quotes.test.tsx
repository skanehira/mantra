import type { Quote, StockItem } from "../../../shared/stock";
import { formatStockInstructions } from "../../../shared/stock-message";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EditorView } from "@codemirror/view";
import { lineView } from "../../items/item-window.test-support";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { App } from "../../App";
import { BufferController } from "../../buffer/controller";
import { setFlash } from "../../buffer/flash";
import { createNavigation } from "../../shell/navigation";
import { ManualClock } from "../../../test/manual-clock";
import type { RealtimeSocket } from "../realtime";
import type { StockApi } from "../stock/api";
import { createConversationApi } from "./api";
import type { Snapshot } from "./types";
import { createConversationWorkspace } from "./workspace";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

const snapshot: Snapshot = {
  conversation: {
    id: "c",
    projectId: "p",
    projectName: "p",
    title: "決済",
    kind: "chat",
    apiProvider: null,
    agent: "claude",
    parentConversationId: null,
    cwd: "/p",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 2,
    lastReadSeq: 2,
    lastPosition: null,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
};
const answer = ["P012 の改善内容", "テストの実行を任せる改善です。", "• E2E の実行"];
const conversationQuote = (text: string, seq = 1): Quote => ({
  kind: "conversation",
  mode: "line",
  text,
  start: { seq, line: 0, col: 0 },
  end: { seq, line: text.split("\n").length - 1, col: 1 },
});
const fileQuote: Quote = {
  kind: "file",
  mode: "line",
  text: "await reserve(tx, id);\nawait tx.order.update(id);",
  path: "src/order/confirm.ts",
  start: { line: 5, col: 0 },
  end: { line: 6, col: 1 },
};
const sentItem = (id: string, quote: Quote, text: string, stale = false): StockItem => ({
  id,
  conversationId: "c",
  images: [],
  kind: "instruction",
  quote,
  text,
  state: "sent",
  stale,
  sentAt: 1,
  sentSeq: 2,
  thread: null,
});
const stockApi = (items: () => StockItem[]): StockApi => ({
  list: async () => items(),
  threads: async () => [],
  add: async () => {
    throw new Error("使いません");
  },
  edit: async () => {
    throw new Error("使いません");
  },
  cancel: async () => {
    throw new Error("使いません");
  },
  restore: async () => {
    throw new Error("使いません");
  },
  send: async () => ({ instructions: { count: 0, delivery: null }, questions: [] }),
  propose: async () => null,
  close: async () => ({ id: "t1", closedAt: 0 }),
  finish: async () => {
    throw new Error("使いません");
  },
});

function socket(): RealtimeSocket {
  return { onopen: null, onclose: null, onmessage: null, onerror: null, send() {}, close() {} };
}

async function openConversation(
  items: () => StockItem[],
  path = "/conversations/c",
  message = formatStockInstructions(items()),
) {
  const api = createConversationApi(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return Response.json(
      url.includes("/events")
        ? {
            events: [
              {
                seq: 1,
                createdAt: 1,
                type: "assistant_text",
                payload: { text: answer.join("\n"), parent_tool_use_id: null },
              },
              {
                seq: 2,
                createdAt: 2,
                type: "user_message",
                payload: { text: message, origin: "stock", images: [] },
              },
            ],
            hasMore: false,
            lastSeq: 2,
          }
        : structuredClone(snapshot),
    );
  });
  const clock = new ManualClock();
  const navigation = createNavigation({ kind: "home" }, () => {});
  const controller = new BufferController({ navigate: navigation.navigate });
  const realtime = socket();
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: clock.now, schedule: clock.setTimeout },
    () => realtime,
    { stock: stockApi(items) },
  );
  stops.push(workspace.start());
  realtime.onopen?.();
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        renderRight={workspace.renderRight}
        connection={workspace.connection}
      />
    </SWRConfig>,
  );
  await act(async () => controller.navigate(path));
  await waitFor(() =>
    expect(controller.windowLines("main").some((line) => line.quoteCard?.part === "head")).toBe(
      true,
    ),
  );
  const view = lineView(screen.getByRole("region", { name: "会話: 決済" }));
  return { controller, clock, realtime, view };
}

const cardLines = (controller: BufferController) =>
  controller
    .windowLines("main")
    .filter((line) => line.seq === 2 && line.kind !== "speaker")
    .map((line) => [line.text, line.quoteCard?.part ?? null]);
async function press(view: EditorView, key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    fireEvent.keyDown(view.contentDOM, { key, ...init });
  });
}
async function placeOn(view: EditorView, text: string) {
  const line = await waitFor(() => {
    const found = Array.from({ length: view.state.doc.lines }, (_, index) =>
      view.state.doc.line(index + 1),
    ).find((line) => line.text === text);
    expect(found).toBeDefined();
    return found!;
  });
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: line.from } });
  });
}

it("引用を含む指示を送ると、開発者の発言で、引用した文は出どころの見出しを付けた囲みに、指示の本文は囲みの外に出る", async () => {
  const items = [
    sentItem("01", conversationQuote(answer.join("\n")), "これは対応なしでよい"),
    sentItem("02", fileQuote, "期限は設定値から読むようにして"),
  ];
  const { controller } = await openConversation(() => items);

  expect({
    lines: cardLines(controller),
    buttons: screen.getAllByRole("button", { name: "元の箇所へ" }).length,
  }).toEqual({
    lines: [
      ["AI の発言から", "head"],
      ["> P012 の改善内容", "body"],
      ["> テストの実行を任せる改善です。", "body"],
      ["> • E2E の実行", "body"],
      ["", null],
      ["これは対応なしでよい", null],
      ["", null],
      ["src/order/confirm.ts 5〜6 行目", "head"],
      ["> await reserve(tx, id);", "body"],
      ["> await tx.order.update(id);", "body"],
      ["", null],
      ["期限は設定値から読むようにして", null],
    ],
    buttons: 2,
  });
});

it("囲みの引用の行で Enter を押すと、元の AI の発言へ移ってその範囲に 1.5 秒色が付き、Ctrl+o で囲みの行へ戻る", async () => {
  const items = [sentItem("01", conversationQuote(answer.join("\n")), "これは対応なしでよい")];
  const { controller, clock, view } = await openConversation(() => items);
  await placeOn(view, "> テストの実行を任せる改善です。");

  await press(view, "Enter");
  const moved = {
    cursor: controller.currentLine("main")?.text,
    notice: controller.snapshot().notice?.message,
    flashed: Array.from(view.contentDOM.querySelectorAll(".cm-quote-flash"), (line) =>
      (line.textContent ?? "").replace(/\n$/, ""),
    ),
  };
  await act(() => clock.advance(1500));
  const afterward = view.contentDOM.querySelectorAll(".cm-quote-flash").length;
  await press(view, "o", { ctrlKey: true });

  expect({ moved, afterward, back: controller.currentLine("main")?.text }).toEqual({
    moved: {
      cursor: "P012 の改善内容",
      notice: "引用した箇所へ移りました。Ctrl+o で戻ります",
      flashed: answer,
    },
    afterward: 0,
    back: "> テストの実行を任せる改善です。",
  });
});

it("12 行を超える引用の囲みは、先頭 8 行と「残り n 行」の行で畳まれ、zo か Enter で全文が開き、zc で畳み直す", async () => {
  const long = Array.from({ length: 13 }, (_, index) => `手順 ${index + 1}`).join("\n");
  const items = [sentItem("01", conversationQuote(long), "夜間の処理は止めずに進めたい")];
  const { controller, view } = await openConversation(() => items);
  const quoted = () =>
    cardLines(controller).filter(([, part]) => part === "body" || part === "more");
  await placeOn(view, "… 残り 5 行 (Enter か zo で開く)");
  const folded = quoted();
  await placeOn(view, "> 手順 2");
  await press(view, "z");
  await press(view, "c");
  const closedCursor = controller.currentLine("main")?.text;
  await placeOn(view, "… 残り 5 行 (Enter か zo で開く)");
  await press(view, "z");
  await press(view, "o");
  const opened = await waitFor(() => {
    expect(quoted()).toHaveLength(13);
    return quoted().length;
  });
  await placeOn(view, "> 手順 12");
  await press(view, "z");
  await press(view, "c");
  const refolded = await waitFor(() => {
    expect(quoted()).toHaveLength(9);
    return { count: quoted().length, cursor: controller.currentLine("main")?.text };
  });
  await press(view, "Enter");

  await waitFor(() =>
    expect({
      folded,
      closedCursor,
      opened,
      refolded,
      enter: quoted().length,
    }).toEqual({
      folded: [
        ...Array.from({ length: 8 }, (_, index) => [`> 手順 ${index + 1}`, "body"]),
        ["… 残り 5 行 (Enter か zo で開く)", "more"],
      ],
      closedCursor: "> 手順 2",
      opened: 13,
      refolded: { count: 9, cursor: "… 残り 5 行 (Enter か zo で開く)" },
      enter: 13,
    }),
  );
});

it("引用の囲みの本文は、最後の行まで出しているときだけ下端を閉じ、カーソルと flash の行だけを sel の地にする", async () => {
  const long = Array.from({ length: 13 }, (_, index) => `手順 ${index + 1}`).join("\n");
  const items = [sentItem("01", conversationQuote(long), "夜間の処理は止めずに進めたい")];
  const { view } = await openConversation(() => items);
  const card = () => view.contentDOM.querySelector<HTMLElement>(".cm-md-group.md-quote-card")!;
  const rects = vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (
    this: HTMLElement,
  ) {
    const line = this.dataset.sourceLine;
    if (line === undefined) return [] as unknown as DOMRectList;
    const top = Number(line) * 21;
    return [
      {
        top,
        bottom: top + 21,
        height: 21,
        left: 0,
        right: 100,
        width: 100,
        x: 0,
        y: top,
        toJSON: () => ({}),
      } as DOMRect,
    ] as unknown as DOMRectList;
  });
  try {
    const folded = card().classList.contains("md-quote-end");
    await placeOn(view, "… 残り 5 行 (Enter か zo で開く)");
    await press(view, "z");
    await press(view, "o");
    await waitFor(() => expect(card().classList.contains("md-quote-end")).toBe(true));
    const opened = card().classList.contains("md-quote-end");
    let line = 0;
    for (let number = 1; number <= view.state.doc.lines; number++) {
      if (view.state.doc.line(number).text === "> 手順 2") {
        line = number - 1;
        break;
      }
    }
    await placeOn(view, "> 手順 2");
    const active = await waitFor(() => {
      const row = card().querySelector<HTMLElement>(".md-quote-active");
      expect(row).not.toBeNull();
      return { top: row!.style.top, height: row!.style.height };
    });
    act(() => {
      view.dispatch({ effects: setFlash.of({ from: line, to: line }) });
    });
    const flash = await waitFor(() => {
      const rows = Array.from(card().querySelectorAll<HTMLElement>(".md-quote-flash-row"));
      expect(rows).toHaveLength(1);
      return rows.map((row) => ({ top: row.style.top, height: row.style.height }));
    });
    act(() => {
      view.dispatch({ effects: setFlash.of(null) });
    });
    await waitFor(() => expect(card().querySelectorAll(".md-quote-flash-row")).toHaveLength(0));
    await placeOn(view, "AI の発言から");
    await waitFor(() => expect(card().querySelector(".md-quote-active")).toBeNull());
    const after = card().querySelector(".md-quote-active");

    expect({ folded, opened, active, flash, after }).toEqual({
      folded: false,
      opened: true,
      active: { top: `${line * 21}px`, height: "21px" },
      flash: [{ top: `${line * 21}px`, height: "21px" }],
      after: null,
    });
  } finally {
    rects.mockRestore();
  }
});

it("ファイルが変わった引用の囲みの見出しには「箇所が古くなっています」が出て、ファイルが戻ると消える", async () => {
  let stale = true;
  const { realtime, view } = await openConversation(() => [
    sentItem("02", fileQuote, "期限は設定値から読むようにして", stale),
  ]);
  await placeOn(view, "期限は設定値から読むようにして");
  const head = () =>
    Array.from(view.contentDOM.querySelectorAll(".cm-quote-head"), (line) => line.textContent);
  const shown = head();

  stale = false;
  await act(async () => {
    realtime.onmessage?.({
      data: JSON.stringify({
        topic: "conversation:c",
        seq: 2,
        type: "changed",
        payload: { parts: ["stock"] },
      }),
    });
  });

  await waitFor(() =>
    expect({ shown, now: head() }).toEqual({
      shown: ["src/order/confirm.ts 5〜6 行目箇所が古くなっています元の箇所へ"],
      now: ["src/order/confirm.ts 5〜6 行目元の箇所へ"],
    }),
  );
});

it("囲みの見出しの「元の箇所へ」を押すと、カーソルを見出しの行へ移してから元の AI の発言へ移り、Ctrl+o で見出しの行へ戻る", async () => {
  const items = [sentItem("01", conversationQuote(answer.join("\n")), "これは対応なしでよい")];
  const { controller, view } = await openConversation(() => items);
  await placeOn(view, "これは対応なしでよい");
  const button = screen.getByRole("button", { name: "元の箇所へ" });

  await act(async () => {
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    fireEvent.click(button);
  });
  const moved = controller.currentLine("main")?.text;
  await press(view, "o", { ctrlKey: true });

  expect({ moved, back: controller.currentLine("main")?.text }).toEqual({
    moved: "P012 の改善内容",
    back: "AI の発言から",
  });
});

const longQuote = Array.from({ length: 13 }, (_, index) => `手順 ${index + 1}`).join("\n");
const foldedLineQuote: Quote = {
  kind: "conversation",
  mode: "line",
  text: "> 手順 11",
  start: { seq: 2, line: 10, col: 0 },
  end: { seq: 2, line: 10, col: 7 },
};

it("畳んだ引用の中の行へ移るときは、その引用を開いてから行に置く", async () => {
  const items = [sentItem("01", conversationQuote(longQuote), "夜間の処理は止めずに進めたい")];
  const { controller } = await openConversation(() => items);
  await waitFor(() =>
    expect(controller.windowLines("main").some((line) => line.quoteCard?.part === "more")).toBe(
      true,
    ),
  );

  let placed = false;
  act(() => {
    placed = controller.placeRecord("main", 2, 10, 0);
  });

  expect({ placed, cursor: controller.currentLine("main")?.text }).toEqual({
    placed: true,
    cursor: "> 手順 11",
  });
});

it("印が畳んだ引用の中にだけあるとき、]c は止まらずに「この画面の印は、畳んだ行の中にあります」と知らせる", async () => {
  const stocked: StockItem = {
    ...sentItem("02", foldedLineQuote, "この手順を外して"),
    state: "stocked",
    sentAt: null,
    sentSeq: null,
  };
  const sent = sentItem("01", conversationQuote(longQuote, 99), "夜間の処理は止めずに進めたい");
  const { controller, view } = await openConversation(() => [sent, stocked]);
  await placeOn(view, "P012 の改善内容");

  await press(view, "]");
  await press(view, "c");

  expect({
    notice: controller.snapshot().notice?.message,
    cursor: controller.currentLine("main")?.text,
  }).toEqual({ notice: "この画面の印は、畳んだ行の中にあります", cursor: "P012 の改善内容" });
});

it("ほかの画面から引用した箇所の会話を開くと、引用の始まりから終わりまでの行に 1.5 秒色が付く", async () => {
  const items = [sentItem("01", conversationQuote(answer.join("\n")), "これは対応なしでよい")];
  const { clock, view } = await openConversation(
    () => items,
    "/conversations/c?seq=1&quoteLine=0&quoteColumn=0&quoteEndSeq=1&quoteEndLine=2",
  );
  const flashed = Array.from(view.contentDOM.querySelectorAll(".cm-quote-flash"), (line) =>
    (line.textContent ?? "").replace(/\n$/, ""),
  );

  await act(() => clock.advance(1500));

  expect({
    flashed,
    afterward: view.contentDOM.querySelectorAll(".cm-quote-flash").length,
  }).toEqual({
    flashed: answer,
    afterward: 0,
  });
});

it("ターミナルの引用の囲みは、位置の行を見出しにして「元の箇所へ」を出さず、引用の行は「> 」を隠して出し、Enter では移る先が無いと知らせる", async () => {
  const items = [
    sentItem("03", { kind: "terminal", mode: "line", text: "npm test" }, "落ちた理由を調べて"),
  ];
  const { controller, view } = await openConversation(() => items);
  await placeOn(view, "> npm test");
  await placeOn(view, "落ちた理由を調べて");
  const card = Array.from(view.contentDOM.querySelectorAll(".cm-quote-line"), (line) => [
    line.textContent,
    line.querySelector("button")?.textContent ?? null,
  ]);
  await placeOn(view, "> npm test");

  await press(view, "Enter");

  expect({ card, notice: controller.snapshot().notice?.message }).toEqual({
    card: [
      ["ターミナルの出力から", null],
      ["npm test", null],
    ],
    notice: "ターミナルの出力の引用は、移る先がありません",
  });
});

it("空行の無い古い形で送った発言でも、囲みの後ろの行は引用の続きにならず、囲みの外の地の文として出る", async () => {
  const items = [sentItem("01", conversationQuote(answer.join("\n")), "これは対応なしでよい")];
  const { view } = await openConversation(
    () => items,
    "/conversations/c",
    [...answer.map((line) => `> ${line}`), "これは対応なしでよい"].join("\n"),
  );
  await placeOn(view, "P012 の改善内容");
  const classes = (text: string) => {
    const line = Array.from(view.contentDOM.querySelectorAll(".cm-line")).findLast(
      (element) => element.textContent === text,
    )!;
    return [line.classList.contains("cm-quote-line"), line.classList.contains("cm-file-quote")];
  };

  expect({ quoted: classes("• E2E の実行"), body: classes("これは対応なしでよい") }).toEqual({
    quoted: [true, true],
    body: [false, false],
  });
});
