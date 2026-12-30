import type { Quote, StockItem } from "../../../shared/stock";
import { formatStockInstructions } from "../../../shared/stock-message";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { SWRConfig } from "swr";
import { afterEach, expect, it } from "vite-plus/test";
import { App } from "../../App";
import { BufferController } from "../../buffer/controller";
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
    expect(controller.windowLines("main").some((line) => line.quoteCard !== undefined)).toBe(true),
  );
  const view = EditorView.findFromDOM(
    screen.getByRole("region", { name: "決済" }).querySelector<HTMLElement>(".cm-editor")!,
  )!;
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

it("（US-020）引用を含む指示を送ると、会話の開発者の発言で、引用した文は薄いグレーの囲みに、指示の本文は囲みの外に出る", async () => {
  const items = [
    sentItem("01", conversationQuote(answer.join("\n")), "これは対応なしでよい"),
    sentItem("02", fileQuote, "期限は設定値から読むようにして"),
  ];
  const { controller, view } = await openConversation(() => items);
  await waitFor(() =>
    expect(
      controller
        .windowLines("main")
        .some((line) => line.text === "… 残り 1 行 (Enter か zo で開く)"),
    ).toBe(true),
  );
  const bodyOutsideCard = Array.from(view.contentDOM.querySelectorAll(".cm-line")).find(
    (line) => line.textContent === "これは対応なしでよい",
  );

  expect({
    lines: cardLines(controller),
    buttons: screen.getAllByRole("button", { name: "元の箇所へ" }).length,
    bodyOutsideCard: bodyOutsideCard?.classList.contains("cm-quote-line"),
  }).toEqual({
    lines: [
      ["> P012 の改善内容", "body"],
      ["> テストの実行を任せる改善です。", "body"],
      ["… 残り 1 行 (Enter か zo で開く)", "more"],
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
    bodyOutsideCard: false,
  });
});

it("（US-020）会話の引用の囲みの中で段落と箇条書きが分かれているときも、間の余白の要素が囲みの地と左の線を引く", async () => {
  const quoted = "テスト文章\n\n* ああああ";
  const items = [sentItem("01", conversationQuote(quoted), "指示")];
  const { controller, view } = await openConversation(() => items);
  await placeOn(view, "… 残り 1 行 (Enter か zo で開く)");
  await press(view, "z");
  await press(view, "o");
  await waitFor(() =>
    expect(controller.windowLines("main").some((line) => line.quoteCard?.part === "more")).toBe(
      false,
    ),
  );
  const children = Array.from(view.contentDOM.children);
  const index = children.findIndex((child) => child.classList.contains("cm-file-margin"));
  const margin = children[index] as HTMLElement | undefined;
  const css = [...document.head.querySelectorAll("style")]
    .map((style) => style.textContent ?? "")
    .join("\n");
  const rule = (selector: string) =>
    css.match(new RegExp(`${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

  expect({
    before: children[index - 1]?.classList.contains("cm-quote-line") ?? false,
    after: children[index + 1]?.classList.contains("cm-quote-line") ?? false,
    classes: margin ? [...margin.classList] : null,
    backgroundImage: margin?.style.backgroundImage ?? null,
    fill: rule(".cm-file-quote-block::before"),
    line: rule(".cm-file-quote-block::after"),
  }).toEqual({
    before: true,
    after: true,
    classes: ["cm-file-margin", "cm-file-margin-you", "cm-file-quote-block"],
    backgroundImage: "",
    fill: expect.stringMatching(/inset:\s*0 12px[^}]*background-color:\s*var\(--color-ground\)/),
    line: expect.stringMatching(
      /left:\s*14px[^}]*width:\s*2px[^}]*background-color:\s*var\(--color-line\)/,
    ),
  });
});

it("（US-020）空行だけの引用を展開しても、ボタンを置く行は高さ 0 にせず、空行 1 行分の高さで出す", async () => {
  const items = [sentItem("01", conversationQuote("\n\n"), "直して")];
  const { controller, view } = await openConversation(() => items);
  const more = "… 残り 1 行 (Enter か zo で開く)";
  await placeOn(view, more);
  const foldedRow = screen
    .getByRole("button", { name: "元の箇所へ" })
    .closest(".cm-line")?.textContent;
  await press(view, "z");
  await press(view, "o");
  await waitFor(() =>
    expect(controller.windowLines("main").some((line) => line.quoteCard?.part === "more")).toBe(
      false,
    ),
  );
  const button = screen.getByRole("button", { name: "元の箇所へ" });
  const row = button.closest(".cm-line") as HTMLElement;
  const css = [...document.head.querySelectorAll("style")]
    .map((style) => style.textContent ?? "")
    .join("\n");

  expect({
    folded: foldedRow,
    blank: row.classList.contains("cm-file-blank"),
    act: row.classList.contains("cm-quote-act"),
    last: row.classList.contains("cm-quote-last"),
    rule: /\.cm-line\.cm-quote-line\.cm-quote-act\.cm-file-blank\s*\{[^}]*height:\s*22px[^}]*overflow:\s*visible/.test(
      css,
    ),
  }).toEqual({
    folded: `${more}元の箇所へ`,
    blank: true,
    act: true,
    last: true,
    rule: true,
  });
});

it("（US-020）引用の先頭が空行のときは、最初の文字のある引用の行に「元の箇所へ」を出す", async () => {
  const items = [sentItem("01", conversationQuote("\nテスト文章"), "直して")];
  const { controller, view } = await openConversation(() => items);
  await waitFor(() =>
    expect(controller.windowLines("main").some((line) => line.quoteCard?.part === "body")).toBe(
      true,
    ),
  );
  const button = screen.getByRole("button", { name: "元の箇所へ" });
  const row = button.closest(".cm-line");
  const index = Array.from(view.contentDOM.querySelectorAll(".cm-line")).indexOf(row as Element);

  expect({
    buttons: screen.getAllByRole("button", { name: "元の箇所へ" }).length,
    before: view.state.doc.line(index).text,
    line: view.state.doc.line(index + 1).text,
  }).toEqual({ buttons: 1, before: "> ", line: "> テスト文章" });
});

it("（US-020）引用の先頭がコードの囲みの記号の行のときは、隠れていないコードの行に「元の箇所へ」を出す", async () => {
  const items = [sentItem("01", conversationQuote("```\nconst quoted = 1;\n```"), "直して")];
  const { controller, view } = await openConversation(() => items);
  await waitFor(() =>
    expect(controller.windowLines("main").some((line) => line.text === "> const quoted = 1;")).toBe(
      true,
    ),
  );
  const button = screen.getByRole("button", { name: "元の箇所へ" });
  const row = button.closest(".cm-line");
  const index = Array.from(view.contentDOM.querySelectorAll(".cm-line")).indexOf(row as Element);

  expect({
    buttons: screen.getAllByRole("button", { name: "元の箇所へ" }).length,
    line: view.state.doc.line(index + 1).text,
    classes: [...(row as Element).classList].filter((name) => name.startsWith("cm-file-code")),
    padButton: view.contentDOM.querySelectorAll(".cm-file-code-pad .cm-quote-button").length,
  }).toEqual({
    buttons: 1,
    line: "> const quoted = 1;",
    classes: ["cm-file-code-line", "cm-file-code-last"],
    padButton: 0,
  });
});

it.each([
  ["横線の行", "---\n本文", "> 本文"],
  ["リスト記号と同じ行に始まるコードの囲みの記号の行", "- ```js\n  code\n  ```", ">   code"],
  ["コードの囲みの中のチルダの行", "```\n~~~\n```", "> ~~~"],
])(
  "（US-020）引用の先頭が%sのときは、隠れていない最初の文字のある行に「元の箇所へ」を出す",
  async (_name, quote, line) => {
    const items = [sentItem("01", conversationQuote(quote), "直して")];
    const { controller, view } = await openConversation(() => items);
    await waitFor(() =>
      expect(controller.windowLines("main").some((entry) => entry.text === line)).toBe(true),
    );
    const button = screen.getByRole("button", { name: "元の箇所へ" });
    const row = button.closest(".cm-line");
    const index = Array.from(view.contentDOM.querySelectorAll(".cm-line")).indexOf(row as Element);

    expect({
      buttons: screen.getAllByRole("button", { name: "元の箇所へ" }).length,
      line: view.state.doc.line(index + 1).text,
    }).toEqual({ buttons: 1, line });
  },
);

it("（US-020）先頭 2 行が空行で畳まれている引用の「元の箇所へ」は「… 残り n 行」の行にあり、押すと全文を開かずに元の AI の発言へ移る", async () => {
  const items = [sentItem("01", conversationQuote("\n\n\nテスト文章"), "直して")];
  const { controller } = await openConversation(() => items);
  const more = "… 残り 2 行 (Enter か zo で開く)";
  await waitFor(() =>
    expect(controller.windowLines("main").some((line) => line.text === more)).toBe(true),
  );
  const button = screen.getByRole("button", { name: "元の箇所へ" });
  const row = button.closest(".cm-line")?.textContent;

  await act(async () => {
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    fireEvent.click(button);
  });

  expect({
    row,
    moved: controller.currentLine("main")?.text,
    stillFolded: controller.windowLines("main").some((line) => line.quoteCard?.part === "more"),
  }).toEqual({ row: `${more}元の箇所へ`, moved: "P012 の改善内容", stillFolded: true });
});

it("（US-020）会話の開発者の発言で、会話から引用した文の囲みは薄いグレーの地に左の線を引き、本文を 13px の muted の文字で出し、出どころの見出しの行を出さない", async () => {
  const items = [
    sentItem("01", conversationQuote("最初の行です。\n二番目の行です。"), "直して"),
    sentItem("02", fileQuote, "ファイルも直して"),
  ];
  const { view } = await openConversation(() => items);
  const lines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"));
  const byText = (fragment: string) => {
    const found = lines.find((line) => line.textContent?.includes(fragment));
    expect(found).toBeDefined();
    return found!;
  };
  const body = byText("最初の行です。");
  const last = byText("二番目の行です。");
  const head = byText("src/order/confirm.ts");
  const leftLine = Array.from(document.querySelectorAll("style"))
    .flatMap((style) => (style.sheet ? Array.from(style.sheet.cssRules) : []))
    .map((rule) => rule as CSSStyleRule)
    .find(
      (rule) =>
        typeof rule.selectorText === "string" &&
        rule.selectorText.includes("cm-quote-line") &&
        rule.selectorText.includes("::after") &&
        rule.style.getPropertyValue("width") === "2px" &&
        rule.style.getPropertyValue("background-color") === "var(--color-line)",
    );
  const leftLineSelector = leftLine?.selectorText.replace(/::after$/, "");

  expect({
    conversationHeadRows: lines.filter(
      (line) =>
        line.classList.contains("cm-quote-head") &&
        !line.textContent?.includes("src/order/confirm.ts"),
    ).length,
    headingText: view.contentDOM.textContent?.includes("AI の発言から"),
    fill: getComputedStyle(body).getPropertyValue("--quote-fill").trim(),
    bodySize: getComputedStyle(body).getPropertyValue("--md-body-size").trim(),
    fontSize: getComputedStyle(body).fontSize,
    color: getComputedStyle(body).color,
    leftLineOnBody: leftLineSelector !== undefined && body.matches(leftLineSelector),
    leftLineOnHead: leftLineSelector === undefined || head.matches(leftLineSelector),
    first: body.classList.contains("cm-quote-first"),
    last: last.classList.contains("cm-quote-last"),
  }).toEqual({
    conversationHeadRows: 0,
    headingText: false,
    fill: "var(--color-ground)",
    bodySize: "13px",
    fontSize: "13px",
    color: "var(--color-muted)",
    leftLineOnBody: true,
    leftLineOnHead: false,
    first: true,
    last: true,
  });
});

it("（US-020）会話の引用の囲みの中のブロックの間の余白は、引用の行と同じ本文の大きさと線の位置を基準にする", async () => {
  const items = [sentItem("01", conversationQuote("# 見出し\n段落"), "直して")];
  const { view } = await openConversation(() => items);
  const margin = view.contentDOM.querySelector<HTMLElement>(".cm-file-margin")!;

  expect(margin.previousElementSibling?.classList.contains("cm-quote-line")).toBe(true);
  expect({
    bodySize: getComputedStyle(margin).getPropertyValue("--md-body-size").trim(),
    linePad: getComputedStyle(margin).getPropertyValue("--line-pad").trim(),
    height: margin.style.height,
  }).toEqual({
    bodySize: "13px",
    linePad: "calc(24px - 13px)",
    height: "calc(1 * var(--md-body-size, 1em))",
  });
});

it("（US-020）引用の囲みの見出しの行と「… 残り n 行」の行は muted の文字で出る", async () => {
  const items = [
    sentItem("01", conversationQuote("手順 1\n手順 2\n手順 3"), "直して"),
    sentItem("02", fileQuote, "ファイルも直して"),
  ];
  const { view } = await openConversation(() => items);
  const lines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"));
  const colorOf = (className: string) => {
    const found = lines.find((line) => line.classList.contains(className));
    expect(found).toBeDefined();
    return getComputedStyle(found!).color;
  };

  expect({
    head: colorOf("cm-quote-head"),
    more: colorOf("cm-quote-more"),
  }).toEqual({
    head: "var(--color-muted)",
    more: "var(--color-muted)",
  });
});

it.each([
  {
    name: "畳んでいるときも先頭の引用の行",
    quote: "手順 1\n手順 2\n手順 3",
    line: "> 手順 1",
  },
  {
    name: "畳んでいないときも先頭の引用の行",
    quote: "手順 1\n手順 2",
    line: "> 手順 1",
  },
])("（US-020）会話の引用の囲みの「元の箇所へ」は、$nameの右に出る", async ({ quote, line }) => {
  const items = [sentItem("01", conversationQuote(quote), "直して")];
  const { controller, view } = await openConversation(() => items);
  await waitFor(() =>
    expect(controller.windowLines("main").some((entry) => entry.text === line)).toBe(true),
  );
  const button = screen.getByRole("button", { name: "元の箇所へ" });
  const row = button.closest(".cm-line");
  const index = Array.from(view.contentDOM.querySelectorAll(".cm-line")).indexOf(row as Element);

  expect({
    buttons: screen.getAllByRole("button", { name: "元の箇所へ" }).length,
    line: view.state.doc.line(index + 1).text,
    paddingRight: getComputedStyle(row as Element).paddingRight,
  }).toEqual({
    buttons: 1,
    line,
    paddingRight: "112px",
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
    flashed: Array.from(
      view.contentDOM.querySelectorAll(".cm-quote-flash"),
      (line) => line.textContent,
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

it("（US-020）元の箇所へ移ったときの色付けは、カーソル行もほかの行と同じ幅で塗る", async () => {
  const items = [sentItem("01", conversationQuote(answer.join("\n")), "これは対応なしでよい")];
  const { view } = await openConversation(() => items);
  await placeOn(view, "> テストの実行を任せる改善です。");
  await press(view, "Enter");
  const active = view.contentDOM.querySelector(".cm-line.cm-activeLine");
  const css = [...document.head.querySelectorAll("style")]
    .map((style) => style.textContent ?? "")
    .join("\n");
  const flash =
    css.match(/\.cm-line\.cm-quote-flash:not\(\.cm-band-you\.cm-quote-line\)\s*\{([^}]*)\}/)?.[1] ??
    "";

  expect({
    active: active?.classList.contains("cm-quote-flash"),
    clip: /background-clip:\s*border-box\s*!important/.test(flash),
  }).toEqual({ active: true, clip: true });
});

it("（US-020）2 行を超える引用の囲みは、先頭 2 行と「残り n 行」の行で畳まれ、zo か Enter で全文が開き、zc で畳み直す", async () => {
  const quote = ["手順 1", "手順 2", "手順 3"].join("\n");
  const items = [sentItem("01", conversationQuote(quote), "夜間の処理は止めずに進めたい")];
  const { controller, view } = await openConversation(() => items);
  const quoted = () =>
    cardLines(controller).filter(([, part]) => part === "body" || part === "more");
  await placeOn(view, "… 残り 1 行 (Enter か zo で開く)");
  const folded = quoted();
  await placeOn(view, "> 手順 2");
  await press(view, "z");
  await press(view, "c");
  const closedCursor = controller.currentLine("main")?.text;
  await placeOn(view, "… 残り 1 行 (Enter か zo で開く)");
  await press(view, "z");
  await press(view, "o");
  const opened = await waitFor(() => {
    expect(quoted().some(([, part]) => part === "more")).toBe(false);
    return quoted();
  });
  await placeOn(view, "> 手順 3");
  await press(view, "z");
  await press(view, "c");
  const refolded = await waitFor(() => {
    expect(quoted().at(-1)?.[1]).toBe("more");
    return { quoted: quoted(), cursor: controller.currentLine("main")?.text };
  });
  await press(view, "Enter");

  await waitFor(() =>
    expect({
      folded,
      closedCursor,
      opened,
      refolded,
      enter: quoted(),
    }).toEqual({
      folded: [
        ["> 手順 1", "body"],
        ["> 手順 2", "body"],
        ["… 残り 1 行 (Enter か zo で開く)", "more"],
      ],
      closedCursor: "> 手順 2",
      opened: [
        ["> 手順 1", "body"],
        ["> 手順 2", "body"],
        ["> 手順 3", "body"],
      ],
      refolded: {
        quoted: [
          ["> 手順 1", "body"],
          ["> 手順 2", "body"],
          ["… 残り 1 行 (Enter か zo で開く)", "more"],
        ],
        cursor: "… 残り 1 行 (Enter か zo で開く)",
      },
      enter: [
        ["> 手順 1", "body"],
        ["> 手順 2", "body"],
        ["> 手順 3", "body"],
      ],
    }),
  );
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

it("会話の引用の囲みの「元の箇所へ」を押すと、カーソルをボタンのある行へ移してから元の AI の発言へ移り、Ctrl+o でその行へ戻る", async () => {
  const items = [
    sentItem("01", conversationQuote(answer.slice(0, 2).join("\n")), "これは対応なしでよい"),
  ];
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
    back: "> P012 の改善内容",
  });
});

it("畳んだ会話の引用の「元の箇所へ」は先頭の引用の行にあり、押すと全文を開かずに元の AI の発言へ移り、Ctrl+o でその行へ戻る", async () => {
  const items = [sentItem("01", conversationQuote(answer.join("\n")), "これは対応なしでよい")];
  const { controller, view } = await openConversation(() => items);
  const more = "… 残り 1 行 (Enter か zo で開く)";
  await placeOn(view, more);
  await placeOn(view, "これは対応なしでよい");
  const button = screen.getByRole("button", { name: "元の箇所へ" });
  const row = button.closest(".cm-line")?.textContent;
  const quoted = () =>
    cardLines(controller).filter(([, part]) => part === "body" || part === "more");

  await act(async () => {
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    fireEvent.click(button);
  });
  const moved = controller.currentLine("main")?.text;
  const stillFolded = quoted();
  await press(view, "o", { ctrlKey: true });

  expect({ row, moved, stillFolded, back: controller.currentLine("main")?.text }).toEqual({
    row: "P012 の改善内容元の箇所へ",
    moved: "P012 の改善内容",
    stillFolded: [
      ["> P012 の改善内容", "body"],
      ["> テストの実行を任せる改善です。", "body"],
      [more, "more"],
    ],
    back: "> P012 の改善内容",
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
  await act(async () => {
    placed = await controller.placeRecord("main", 2, 10, 0);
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
  const flashed = Array.from(
    view.contentDOM.querySelectorAll(".cm-quote-flash"),
    (line) => line.textContent,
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

  expect({
    quoted: classes("テストの実行を任せる改善です。"),
    body: classes("これは対応なしでよい"),
  }).toEqual({
    quoted: [true, true],
    body: [false, false],
  });
});

it("ファイルの引用の囲みの長い行は、囲みの幅で折り返し、横にはみ出さない", async () => {
  const long =
    "| 第 1 回 | ソフトウェア開発の基礎 | minigrep の仕様・実装・テスト、CI/CD 設定 | 受入条件を書き、AI の実装・設計・テストを合格基準で評価する |";
  const items = [
    sentItem(
      "01",
      {
        kind: "file",
        mode: "line",
        text: long,
        path: "docs/advanced-course-overview.md",
        start: { line: 40, col: 0 },
        end: { line: 40, col: long.length },
      },
      "表を短くして",
    ),
  ];
  const { view } = await openConversation(() => items);
  const body = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")).find(
    (line) => line.classList.contains("cm-quote-source") && line.textContent?.includes("第 1 回"),
  );
  expect(body).toBeDefined();
  const style = getComputedStyle(body!);

  expect({
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
  }).toEqual({
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  });
});
