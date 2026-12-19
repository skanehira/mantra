import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { Markdown } from "./Markdown";
import { quoteBetween, selectionPoints, type QuoteLines } from "./quote";

afterEach(() => cleanup());

function textNode(container: HTMLElement, text: string): Text {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (node.textContent === text) return node as Text;
  throw new Error(`文字列「${text}」の要素がありません`);
}

const conversation = (texts: string[]): QuoteLines => ({
  source: {
    kind: "conversation",
    positions: texts.map((_, line) => ({ seq: 7, line })),
  },
  texts,
  mode: "char",
});

it("AI の発言で、記号を隠した強調の文字を選ぶと、記号を含む元の行の桁で引用を作る", () => {
  const texts = ["期限は **30 分** です"];
  const { container } = render(
    <Markdown
      text={texts[0]}
      imageConversation={null}
      onOpenImages={() => {}}
      quoteLine={(line) => line}
    />,
  );
  const bold = textNode(container, "30 分");
  const range = document.createRange();
  range.setStart(bold, 0);
  range.setEnd(bold, 4);

  const points = selectionPoints(range, container);

  expect(quoteBetween({ lines: conversation(texts), ...points! })).toEqual({
    kind: "conversation",
    mode: "char",
    text: "30 分",
    start: { seq: 7, line: 0, col: 6 },
    end: { seq: 7, line: 0, col: 10 },
  });
});

it("AI の発言で、隠したエスケープの記号より後ろの文字を選ぶと、記号を含む元の行の桁で引用を作る", () => {
  const texts = ["a \\* b"];
  const { container } = render(
    <Markdown
      text={texts[0]}
      imageConversation={null}
      onOpenImages={() => {}}
      quoteLine={(line) => line}
    />,
  );
  const after = textNode(container, " b");
  const range = document.createRange();
  range.setStart(after, 1);
  range.setEnd(after, 2);

  const points = selectionPoints(range, container);

  expect(quoteBetween({ lines: conversation(texts), ...points! })).toEqual({
    kind: "conversation",
    mode: "char",
    text: "b",
    start: { seq: 7, line: 0, col: 5 },
    end: { seq: 7, line: 0, col: 6 },
  });
});

it("リストの項目の文字を選ぶと、印の後の文字の桁で引用を作る", () => {
  const texts = ["- 在庫を引き当てる", "- 期限で戻す"];
  const { container } = render(
    <Markdown
      text={texts.join("\n")}
      imageConversation={null}
      onOpenImages={() => {}}
      quoteLine={(line) => line}
    />,
  );
  const item = textNode(container, "在庫を引き当てる");
  const range = document.createRange();
  range.setStart(item, 0);
  range.setEnd(item, "在庫を引き当てる".length);

  const points = selectionPoints(range, container);

  expect(quoteBetween({ lines: conversation(texts), ...points! })).toEqual({
    kind: "conversation",
    mode: "char",
    text: "在庫を引き当てる",
    start: { seq: 7, line: 0, col: 2 },
    end: { seq: 7, line: 0, col: 10 },
  });
});

it("選んだ範囲の端がリストの項目の外に当たると、項目の文字の端に寄せる", () => {
  const texts = ["- 在庫を引き当てる", "- 期限で戻す"];
  const { container } = render(
    <Markdown
      text={texts.join("\n")}
      imageConversation={null}
      onOpenImages={() => {}}
      quoteLine={(line) => line}
    />,
  );
  const items = container.querySelectorAll("li");
  const range = document.createRange();
  range.setStart(items[0]!, 0);
  range.setEnd(items[1]!, 0);

  const points = selectionPoints(range, container);

  expect(quoteBetween({ lines: conversation(texts), ...points! })).toEqual({
    kind: "conversation",
    mode: "char",
    text: "在庫を引き当てる",
    start: { seq: 7, line: 0, col: 2 },
    end: { seq: 7, line: 0, col: 10 },
  });
});

it("選んだ範囲の端が位置を持たない行にあると、範囲の内側で最も近い位置を持つ行に寄せる", () => {
  const { container } = render(
    <div>
      <p>あなた · 1分前</p>
      <Markdown
        text={"引き当ての期限は 30 分です。\n延長はしません。"}
        imageConversation={null}
        onOpenImages={() => {}}
        quoteLine={(line) => line}
      />
      <p>AI · 書いています</p>
    </div>,
  );
  const range = document.createRange();
  range.setStart(textNode(container, "あなた · 1分前"), 2);
  range.setEnd(textNode(container, "AI · 書いています"), 3);

  expect(selectionPoints(range, container)).toEqual({
    start: { line: 0, col: 0 },
    end: { line: 1, col: 8 },
  });
});

it("位置を持つ行を 1 つも含まない範囲では、引用の両端を作らない", () => {
  const { container } = render(
    <div>
      <p>あなた · 1分前</p>
      <Markdown
        text="AI の発言"
        imageConversation={null}
        onOpenImages={() => {}}
        quoteLine={(line) => line}
      />
    </div>,
  );
  const range = document.createRange();
  range.selectNodeContents(textNode(container, "あなた · 1分前"));

  expect(selectionPoints(range, container)).toBeNull();
});

it("文字参照を表示した文字を選ぶと、元の &amp; の範囲で引用を作る", () => {
  const texts = ["前 &amp; 後"];
  const { container } = render(
    <Markdown
      text={texts[0]}
      imageConversation={null}
      onOpenImages={() => {}}
      quoteLine={(line) => line}
    />,
  );
  const amp = textNode(container, "&");
  const range = document.createRange();
  range.setStart(amp, 0);
  range.setEnd(amp, 1);
  const points = selectionPoints(range, container);
  const after = textNode(container, " 後");
  const afterRange = document.createRange();
  afterRange.setStart(after, 1);
  afterRange.setEnd(after, 2);
  expect({
    amp: quoteBetween({ lines: conversation(texts), ...points! }),
    after: quoteBetween({ lines: conversation(texts), ...selectionPoints(afterRange, container)! }),
  }).toEqual({
    amp: {
      kind: "conversation",
      mode: "char",
      text: "&amp;",
      start: { seq: 7, line: 0, col: 2 },
      end: { seq: 7, line: 0, col: 7 },
    },
    after: {
      kind: "conversation",
      mode: "char",
      text: "後",
      start: { seq: 7, line: 0, col: 8 },
      end: { seq: 7, line: 0, col: 9 },
    },
  });
});
