import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import type { StockItem } from "../../../shared/stock";
import {
  StockBand,
  StockItemBody,
  StockItemHead,
  StockItemMore,
  StockItemQuote,
  StockItemStale,
} from "./stock-item-parts";

afterEach(cleanup);

const item = (changes: Partial<StockItem> = {}): StockItem => ({
  id: "01STOCK",
  conversationId: "c1",
  kind: "instruction",
  text: "期限は設定値から読むようにして",
  images: [],
  quote: {
    kind: "file",
    mode: "line",
    text: "const a = 1;\nconst b = 2;",
    path: "src/order/confirm.ts",
    start: { line: 5, col: 0 },
    end: { line: 7, col: 52 },
  },
  state: "stocked",
  stale: false,
  sentAt: null,
  sentSeq: null,
  thread: null,
  ...changes,
});

it("1 段目は、印と語を ink で、右端に位置を出す", () => {
  const { container } = render(<StockItemHead item={item()} />);
  const pill = container.querySelector<HTMLElement>('[aria-hidden="true"]')!;
  expect(pill.textContent).toBe("!");
  expect(pill.style.color).toBe("var(--color-ink)");
  expect(pill.style.background).toBe("var(--color-raised)");
  expect(container.textContent).toBe("!指示src/order/confirm.ts:5");
});

it("1 段目は、カーソルのある件の指示の印の四角の地を line の色にする", () => {
  const { container, rerender } = render(<StockItemHead item={item()} cursor />);
  expect(container.querySelector<HTMLElement>('[aria-hidden="true"]')!.style.background).toBe(
    "var(--color-line)",
  );
  rerender(<StockItemHead item={item({ kind: "question" })} cursor />);
  expect(container.querySelector<HTMLElement>('[aria-hidden="true"]')!.style.background).toBe(
    "color-mix(in srgb, var(--color-accent) 11%, transparent)",
  );
});

it("1 段目は、質問の印と語を accent で、位置を「会話」とする", () => {
  const { container } = render(
    <StockItemHead
      item={item({
        kind: "question",
        quote: {
          kind: "conversation",
          mode: "line",
          text: "確認したいことがあります。",
          start: { seq: 1, line: 0, col: 0 },
          end: { seq: 1, line: 0, col: 13 },
        },
      })}
    />,
  );
  const pill = container.querySelector<HTMLElement>('[aria-hidden="true"]')!;
  expect(pill.textContent).toBe("?");
  expect(pill.style.color).toBe("var(--color-accent)");
  expect(container.textContent).toBe("?質問会話");
});

it("3 段目は行頭の Markdown の記号を除いた本文の抜粋をインラインの Markdown で描き、2 行に切る", () => {
  const { container } = render(
    <StockItemBody item={item({ text: "```ts\n- **太字**と`コード`\n続き" })} />,
  );
  const body = container.querySelector("p")!;
  expect(body.textContent).toBe("太字とコード");
  expect(body.querySelector("strong")?.textContent).toBe("太字");
  expect(body.querySelector("code")?.textContent).toBe("コード");
  expect(body.className).toContain("line-clamp-2");
  expect(body.className).toContain("font-medium");
  expect(body.className).toContain("text-[13px]");
});

it("本文の抜粋に使える行が無いときは「（本文なし）」を muted で出す", () => {
  const { container } = render(<StockItemBody item={item({ text: "```\n```" })} />);
  expect(container.textContent).toBe("（本文なし）");
  expect(container.querySelector("span")!.className).toContain("text-muted");
});

it("2 段目は引用の先頭 1 行を、左に線を付けて muted の 12px で出す", () => {
  const { container } = render(<StockItemQuote item={item()} />);
  const quote = container.querySelector("p")!;
  expect(quote.textContent).toBe("const a = 1;");
  expect(quote.className).toContain("border-l-2");
  expect(quote.className).toContain("text-muted");
  expect(quote.className).toContain("truncate");
});

it("続きの案内は残りの行の数を出し、12px の muted で出す", () => {
  const { container } = render(<StockItemMore count={3} />);
  expect(container.textContent).toBe("… 残り 3 行 (Enter で開く)");
  expect(container.querySelector("p")!.className).toContain("text-muted");
});

it("古い引用の注意は待ちの色 (wait) で出す", () => {
  const { container } = render(<StockItemStale />);
  expect(container.textContent).toBe("箇所が古くなっています (保存した引用の文を出しています)");
  expect(container.querySelector("p")!.className).toContain("text-wait");
});

it("内訳の帯は、件数と質問・指示の件数を accent と ink の文字で並べる", () => {
  const { container } = render(<StockBand stockSize={3} questions={1} />);
  expect(container.textContent).toBe("ストック 3 件? 質問 1! 指示 2");
  const counts = [...container.querySelectorAll("span")].filter((span) =>
    /^(?:\? 質問|! 指示) \d+$/.test(span.textContent ?? ""),
  );
  expect(counts.map((span) => [span.textContent, span.className])).toEqual([
    ["? 質問 1", expect.stringContaining("text-accent")],
    ["! 指示 2", expect.stringContaining("text-ink")],
  ]);
});
