import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { compile } from "tailwindcss";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Markdown } from "./Markdown";
import { appServices, openPhone } from "./app.test-support";
import { assistantText, conversationFixture, snapshot, tapLink } from "./phone.test-support";

afterEach(() => {
  cleanup();
  document.getSelection()?.removeAllRanges();
  Reflect.deleteProperty(document, "elementFromPoint");
  vi.restoreAllMocks();
});

const url = "https://example.com/guide";
const guide = `[操作ガイド](${url})`;

it("（US-081）スレッドの送った回答の原文の URL と AI の表の隣り合うリンクから正しいページを開く", async () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  const sent =
    "Q1: **参照** https://example.com?x=1#f。 `https://code.test` ![図](https://image.test)";
  const fixture = conversationFixture(snapshot({ id: "t1", kind: "thread" }), [
    {
      type: "answer",
      payload: {
        request_id: "q",
        answers: { "0": { choices: [], text: sent.slice("Q1: ".length) } },
        as_message: false,
      },
      seq: 1,
      createdAt: 1000,
    } as never,
    assistantText(2, `| 資料 |\n|---|\n| ${guide}[FAQ](https://example.com/faq) |`),
  ]);
  const { services } = appServices("/conversations/c1?thread=t1", {}, fixture);
  await openPhone(services);
  const direct = await screen.findByRole("link", { name: "https://example.com?x=1#f" });
  expect(direct.closest("p")?.textContent).toBe(sent);
  tapLink(direct);
  const cell = within(screen.getByRole("cell"));
  tapLink(cell.getByRole("link", { name: "FAQ" }));
  tapLink(cell.getByRole("link", { name: "操作ガイド" }));
  expect(opened.mock.calls).toEqual(
    ["https://example.com?x=1#f", "https://example.com/faq", url].map((href) => [
      href,
      "_blank",
      "noopener,noreferrer",
    ]),
  );
});

function fileApp() {
  const content = `# 資料\n参照 ${guide} と http://localhost:3000/path\n\`\`\`\nhttps://code.test\n\`\`\``;
  return appServices("/conversations/c1/file?path=README.md", {
    files: () => ({
      list: vi.fn(),
      content: async (_id, path) => ({ path, kind: "text", size: content.length, content }),
    }),
  });
}

it("（US-081）Markdown ファイルの原文と行番号を保ち、名前と URL のどちらをタップしても同じページを開く", async () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  await openPhone(fileApp().services);
  const main = within(screen.getByRole("main"));
  const name = await main.findByRole("link", { name: "操作ガイド" });
  expect(name.closest("[data-line-number]")?.textContent).toBe(
    `2参照 ${guide} と http://localhost:3000/path`,
  );
  for (const link of main.getAllByRole("link")) tapLink(link);
  expect(opened.mock.calls).toEqual(
    [url, url, "http://localhost:3000/path"].map((href) => [href, "_blank", "noopener,noreferrer"]),
  );
});

it.each([
  {
    label: "確定した AI の表",
    prepare: () =>
      appServices(
        "/conversations/c1",
        {},
        conversationFixture(snapshot(), [assistantText(1, `| 資料 |\n|---|\n| ${guide} |`)]),
      ),
    quote: {
      kind: "conversation",
      start: { seq: 1, line: 2, col: 5 },
      end: { seq: 1, line: 2, col: 8 },
    },
  },
  {
    label: "会話から開いた Markdown ファイル",
    prepare: fileApp,
    quote: {
      kind: "file",
      path: "README.md",
      start: { line: 2, col: 6 },
      end: { line: 2, col: 9 },
    },
  },
])(
  "（US-081）$label でリンク名の途中から選ぶと原文の行と桁で引用できる",
  async ({ prepare, quote }) => {
    const { services, conversation } = prepare();
    await openPhone(services);
    const name = await screen.findByRole("link", { name: "操作ガイド" });
    const range = document.createRange();
    const label = within(name).getByText("操作ガイド").firstChild!;
    range.setStart(label, 2);
    range.setEnd(label, 5);
    document.getSelection()!.addRange(range);
    fireEvent.click(await screen.findByRole("button", { name: "質問" }));
    fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
      target: { value: "最新版ですか?" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
    });
    expect(conversation.stockApi.add.mock.calls).toEqual([
      [
        "c1",
        {
          kind: "question",
          text: "最新版ですか?",
          quote: { ...quote, text: "ガイド", mode: "char" },
        },
      ],
    ]);
  },
);

function body(text: string) {
  return <Markdown text={text} imageConversation={null} onOpenImages={() => {}} />;
}

it("（US-081）長押しの境界の 500 ms で取り消し、499 ms なら一つだけ開く", () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  render(body(guide));
  const link = screen.getByRole("link");
  for (const duration of [500, 499]) {
    const down = createEvent.pointerDown(link);
    const up = createEvent.pointerUp(link);
    Object.defineProperty(up, "timeStamp", { value: down.timeStamp + duration });
    fireEvent(link, down);
    fireEvent(link, up);
    fireEvent.click(link, { detail: 1 });
    expect(opened.mock.calls.length).toBe(duration === 500 ? 0 : 1);
  }
});

it.each([
  { reason: "スクロール", cancel: (link: HTMLElement) => fireEvent.pointerCancel(link) },
  { reason: "メニューの表示", cancel: (link: HTMLElement) => fireEvent.contextMenu(link) },
  {
    reason: "文字選択",
    cancel: (link: HTMLElement) => document.getSelection()!.selectAllChildren(link),
  },
])("（US-081）リンク上からの $reason の後にクリックが届いても開かない", ({ cancel }) => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  render(body(guide));
  const link = screen.getByRole("link");
  fireEvent.pointerDown(link);
  cancel(link);
  fireEvent.pointerUp(link);
  document.getSelection()!.removeAllRanges();
  fireEvent.click(link, { detail: 1 });
  expect(opened.mock.calls).toEqual([]);
});

it("（US-081）文字選択をタップで解除してもページは開かない", () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  render(body(guide));
  const link = screen.getByRole("link");
  document.getSelection()!.selectAllChildren(link);
  fireEvent.pointerDown(link);
  document.getSelection()!.removeAllRanges();
  fireEvent.pointerUp(link);
  fireEvent.click(link, { detail: 1 });
  expect(opened.mock.calls).toEqual([]);
});

it("（US-081）発言の更新で指の下のリンク先が変わったら開かない", () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  const { rerender } = render(body(guide));
  fireEvent.pointerDown(screen.getByRole("link"));
  rerender(body(guide.replace("/guide", "/faq")));
  const updated = screen.getByRole("link");
  fireEvent.pointerUp(updated);
  fireEvent.click(updated, { detail: 1 });
  expect(opened.mock.calls).toEqual([]);
});

it("（US-081）表で IPv6 とクエリの角括弧も表示し、続くリンク名では別のページを開く", () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  const ipv6 = "http://[::1]:5180/p?arr[foo][https://next.test/v][other]=bar";
  render(body(`| 資料 |\n|---|\n| ${ipv6}${guide}。${url}。 |`));
  const cell = within(screen.getByRole("cell"));
  tapLink(cell.getByRole("link", { name: ipv6 }));
  tapLink(cell.getByRole("link", { name: "操作ガイド" }));
  expect(opened.mock.calls).toEqual(
    [ipv6, url].map((href) => [href, "_blank", "noopener,noreferrer"]),
  );
});

function slide(from: HTMLElement, over: Element | null, to: Element | null) {
  let under = over;
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => under });
  const touch = { pointerId: 3, pointerType: "touch" };
  fireEvent.pointerDown(from, touch);
  fireEvent.pointerMove(from, touch);
  under = to;
  fireEvent.pointerUp(from, touch);
  fireEvent.click(from, { detail: 1 });
}

it("（US-081）同じリンク名の太字部分まで指を動かして離すと一つだけ開く", () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  render(body(`[参照**先**](${url})`));
  const end = screen.getByText("先");
  slide(screen.getByText("参照"), end, end);
  expect(opened.mock.calls).toEqual([[url, "_blank", "noopener,noreferrer"]]);
});

it("（US-081）表の中で同じ宛先の別のリンクへ動いて戻っても開かない", () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  render(body(`| 資料 |\n|---|\n| [先](${url})[後](${url}) |`));
  const first = screen.getByText("先");
  slide(first, screen.getByText("後"), first);
  expect(opened.mock.calls).toEqual([]);
});

it("（US-081）ファイルのリンクを画面外で離したときは開かない", async () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  await openPhone(fileApp().services);
  const name = await screen.findByRole("link", { name: "操作ガイド" });
  slide(name, name, null);
  expect(opened.mock.calls).toEqual([]);
});

it("（US-081）リンクは下線を残し、取り消した文字だけに取り消し線も付ける", async () => {
  const utilities = await compile("@tailwind utilities;");
  const { container } = render(
    <>
      <style>{utilities.build(["line-through", "underline"])}</style>
      {body(`[参照~~先~~](${url})\n\n| 資料 |\n|---|\n| ~~${url}~~ |`)}
    </>,
  );
  const decorations = (text: string) => {
    const lines: string[] = [];
    for (
      let node: HTMLElement | null = screen.getByText(text);
      node && node !== container;
      node = node.parentElement
    ) {
      const line = getComputedStyle(node).textDecorationLine;
      if (line && line !== "none") lines.push(line);
    }
    return lines;
  };
  expect(["参照", "先", url].map(decorations)).toEqual([
    ["underline"],
    ["line-through", "underline"],
    ["line-through", "underline"],
  ]);
});
