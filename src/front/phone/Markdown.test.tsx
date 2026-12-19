import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { diagramImageUrl } from "../lib/files/markdown-mermaid";
import { DiagramRenderer, hasWideBlock, Markdown } from "./Markdown";
import { selectionPoints } from "./quote";

afterEach(() => cleanup());

it.each([
  { label: "字下げのコード", text: "出力\n\n    $ vp i", wide: true },
  { label: "表", text: "| 列 |\n| --- |\n| 値 |", wide: true },
  { label: "画像", text: "見て ![画面](shot.png)", wide: true },
  {
    label: "強調・箇条書き・引用・文中のコードだけ",
    text: "**強調**\n- 項目\n> 引用\n`code`",
    wide: false,
  },
])("$label を含む文は、吹き出しを最大の幅に広げるかを $wide と判定する", ({ text, wide }) => {
  expect(hasWideBlock(text)).toBe(wide);
});

it.each([
  {
    label: "地の文の URL",
    text: "PR: https://example.com/pull/1",
    shown: "PR: https://example.com/pull/1",
  },
  { label: "リンクの記法", text: "[PR](https://example.com/pull/1) を見る", shown: "PR を見る" },
])("$label は、記号を隠して読める文字だけを出す", ({ text, shown }) => {
  const { container } = render(
    <Markdown text={text} imageConversation={null} onOpenImages={() => {}} />,
  );

  expect(container.textContent).toBe(shown);
});

it("Markdown の画像を押すと、同じかたまりの別の行の画像も書いた順にビューアに並べ、押した画像から出す", () => {
  const open = vi.fn();
  render(
    <Markdown
      text={"前\n![前の画面](https://a.test/1.png)\n後\n![後の画面](https://a.test/2.png)"}
      imageConversation={null}
      onOpenImages={open}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "後の画面" }));

  expect(open.mock.calls).toEqual([
    [
      [
        { url: "https://a.test/1.png", alt: "前の画面" },
        { url: "https://a.test/2.png", alt: "後の画面" },
      ],
      1,
    ],
  ]);
});

it("本文と表で URL の直後にある画像を表示し、表の画像から両方を拡大できる", () => {
  const open = vi.fn();
  const first = "https://images.example.com/a.png";
  const second = "https://images.example.com/b.png";
  const text = `https://example.com/path、![前](${first})\n\n| 確認 |\n|---|\n| www.example.com/p。![後](${second}) |`;
  render(<Markdown text={text} imageConversation={null} onOpenImages={open} />);

  fireEvent.click(screen.getByRole("button", { name: "後" }));
  expect(screen.getAllByRole("img").map((image) => image.getAttribute("src"))).toEqual([
    first,
    second,
  ]);
  expect(open.mock.calls).toEqual([
    [
      [
        { url: first, alt: "前" },
        { url: second, alt: "後" },
      ],
      1,
    ],
  ]);
});

it("読み込めなかった Markdown の画像はビューアに入れず、別の画像を押すと読み込めた画像だけを開く", () => {
  const open = vi.fn();
  render(
    <Markdown
      text={"![無い](https://a.test/gone.png) ![有る](https://a.test/ok.png)"}
      imageConversation={null}
      onOpenImages={open}
    />,
  );
  fireEvent.error(screen.getByRole("img", { name: "無い" }));

  fireEvent.click(screen.getByRole("img", { name: "無い" }));
  expect(open).toHaveBeenCalledTimes(0);
  fireEvent.click(screen.getByRole("button", { name: "有る" }));

  expect({
    missing: screen.getByRole("img", { name: "無い" }).textContent,
    calls: open.mock.calls,
  }).toEqual({
    missing: "画像が見つかりません 無い",
    calls: [[[{ url: "https://a.test/ok.png", alt: "有る" }], 0]],
  });
});

it("会話の本文は書き手の改行を残し、入れ子の箇条書きでも項目の文を li に出し、GitHub のコメントと同じ字下げにする", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync("src/front/styles/markdown.css", "utf8");
  document.head.appendChild(style);
  try {
    const { container } = render(
      <Markdown
        text={"一行目\n二行目\n\n- 親の項目\n  - 子の項目"}
        imageConversation={null}
        onOpenImages={() => {}}
      />,
    );
    expect(container.querySelector("p")?.textContent).toBe("一行目\n二行目");
    expect(container.querySelector("ul ul li")?.textContent).toBe("子の項目");
    expect(container.querySelector("[data-md-root]")?.className).toContain("md-comment");
    const paragraph = container.querySelector<HTMLElement>("p")!;
    const outer = container.querySelector<HTMLElement>("ul")!;
    const inner = container.querySelector<HTMLElement>("ul ul")!;
    expect({
      wrap: getComputedStyle(paragraph).whiteSpace,
      padding: getComputedStyle(outer).paddingLeft,
      nestedPadding: getComputedStyle(inner).paddingLeft,
      marker: getComputedStyle(outer).listStyleType,
    }).toEqual({
      wrap: "pre-wrap",
      padding: "28px",
      nestedPadding: "28px",
      marker: "disc",
    });
  } finally {
    style.remove();
  }
});

it("表のセルに画像の記法があれば、そのセルに書いた順で画像を出す", () => {
  const { container } = render(
    <Markdown
      text={[
        "| 画面 | 説明 |",
        "| --- | --- |",
        "| ![予約](https://a.test/1.png) | ![一覧](https://a.test/2.png) |",
        "| 取消 | ![取消](https://a.test/3.png) |",
      ].join("\n")}
      imageConversation={null}
      onOpenImages={() => {}}
    />,
  );

  expect({
    cells: screen.getAllByRole("cell").map((cell) => cell.textContent),
    images: [...container.querySelectorAll("td img")].map((image) => image.getAttribute("src")),
    strips: container.querySelectorAll('[aria-label="画像の並び"]').length,
  }).toEqual({
    cells: ["", "", "取消", ""],
    images: ["https://a.test/1.png", "https://a.test/2.png", "https://a.test/3.png"],
    strips: 0,
  });
});

const tableRows = (container: HTMLElement) =>
  [...container.querySelectorAll("tr")].map((row) =>
    [...row.cells].map((cell) => ({
      tag: cell.tagName,
      text: cell.textContent,
      align: cell.style.textAlign,
    })),
  );

it("表は見出しの列数に合わせ、寄せ方を揃え、足りないセルは空欄にし、多いセルは表示しない", () => {
  const { container } = render(
    <Markdown
      text={[
        "| 名前 | 数 | 備考 |",
        "| :-- | --: | :-: |",
        "| **在庫** | 3 |",
        "| 予約 | | 済 | 余り |",
      ].join("\n")}
      imageConversation={null}
      onOpenImages={() => {}}
    />,
  );

  const head = (text: string, align: string) => ({ tag: "TH", text, align });
  const cell = (text: string, align: string) => ({ tag: "TD", text, align });
  expect(tableRows(container)).toEqual([
    [head("名前", "left"), head("数", "right"), head("備考", "center")],
    [cell("在庫", "left"), cell("3", "right"), cell("", "center")],
    [cell("予約", "left"), cell("", "right"), cell("済", "center")],
  ]);
});

it("セル内で続けて改行しても、次の文字は引用に使う元の桁を保つ", () => {
  const row = "| 先頭<br/><br />続き |";
  const { container } = render(
    <Markdown
      text={`| 見出し |\n| --- |\n${row}`}
      imageConversation={null}
      onOpenImages={() => {}}
      quoteLine={(line) => line}
    />,
  );

  const cell = container.querySelector("td")!;
  const breaks = cell.querySelectorAll("br");
  expect(breaks).toHaveLength(2);
  expect(cell.textContent).toBe("先頭続き");
  const selection = document.createRange();
  selection.selectNodeContents(screen.getByText("続き").firstChild!);
  const continuation = {
    start: { line: 2, col: row.indexOf("続き") },
    end: { line: 2, col: row.indexOf("続き") + 2 },
  };
  expect(selectionPoints(selection, container)).toEqual(continuation);
  selection.setStart(breaks[1], 0);
  expect(selectionPoints(selection, container)).toEqual(continuation);
  selection.setStart(screen.getByText("先頭").firstChild!, 0);
  selection.setEnd(breaks[0], 0);
  expect(selectionPoints(selection, container)).toEqual({
    start: { line: 2, col: row.indexOf("先頭") },
    end: { line: 2, col: row.indexOf("<br/>") },
  });
});

it("引用の中の表は、引用の印の後ろから縦棒で列を数える", () => {
  const { container } = render(
    <Markdown
      text={"> | 名前 | 数 |\n> | --- | --: |\n> | 在庫 | 3 |"}
      imageConversation={null}
      onOpenImages={() => {}}
    />,
  );

  expect(tableRows(container)).toEqual([
    [
      { tag: "TH", text: "名前", align: "left" },
      { tag: "TH", text: "数", align: "right" },
    ],
    [
      { tag: "TD", text: "在庫", align: "left" },
      { tag: "TD", text: "3", align: "right" },
    ],
  ]);
});

it("リストの中の表は、リストの字下げを表の左に残し、縦棒を出さない", () => {
  const { container } = render(
    <Markdown
      text={"- 手順\n\n  | 名前 | 数 |\n  | --- | --- |\n  | 在庫 | 3 |"}
      imageConversation={null}
      onOpenImages={() => {}}
    />,
  );

  expect(container.textContent).toBe("手順名前数在庫3");
  expect(container.querySelector("ul li")).not.toBeNull();
});

it.each([
  {
    label: "見出しの行と区切りの行の両方に印があれば、優先の順で見出しの行に印を付ける",
    marks: { 0: "→", 1: "!", 3: "?" } as Record<number, string>,
    rows: ["!名前数", "在庫3", "?予約1"],
  },
  {
    label: "区切りの行だけに印があれば、見出しの行に印を付ける",
    marks: { 1: "?" } as Record<number, string>,
    rows: ["?名前数", "在庫3", "予約1"],
  },
])("表の行の引用の印: $label", ({ marks, rows }) => {
  const { container } = render(
    <Markdown
      text={"| 名前 | 数 |\n| --- | --- |\n| 在庫 | 3 |\n| 予約 | 1 |"}
      imageConversation={null}
      onOpenImages={() => {}}
      markOf={(line) => marks[line]}
    />,
  );

  expect(
    [...container.querySelectorAll("tr")].map((row) => ({
      text: row.textContent,
      mark: row.querySelector("[data-mark]")?.getAttribute("data-mark") ?? null,
    })),
  ).toEqual(
    rows.map((text) => ({
      text: text.replace(/^[!?→]/, ""),
      mark: text.startsWith("!") ? "!" : text.startsWith("?") ? "?" : null,
    })),
  );
});

const scroller = (container: HTMLElement) => container.querySelector("table")!.parentElement!;
const shadows = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-shadow]")].map((shadow) =>
    shadow.getAttribute("data-shadow"),
  );
function setScroll(
  element: HTMLElement,
  { left, content, view }: { left: number; content: number; view: number },
) {
  Object.defineProperties(element, {
    scrollLeft: { configurable: true, value: left },
    scrollWidth: { configurable: true, value: content },
    clientWidth: { configurable: true, value: view },
  });
}
const wideTable = "| 名前 | 数 | 備考 |\n| --- | --- | --- |\n| 在庫 | 3 | 引き当て済み |";

it.each([
  { label: "左端にあり、右に続きがある", left: 0, content: 600, shown: ["right"] },
  { label: "途中まで送った", left: 100, content: 600, shown: ["left", "right"] },
  { label: "右端まで送った", left: 300, content: 600, shown: ["left"] },
])("表を横に送ると、$label ときの影を付ける", ({ left, content, shown }) => {
  const { container } = render(
    <Markdown text={wideTable} imageConversation={null} onOpenImages={() => {}} />,
  );

  setScroll(scroller(container), { left, content, view: 300 });
  fireEvent.scroll(scroller(container));

  expect(shadows(container)).toEqual(shown);
});

describe("表の幅と列の幅", () => {
  function withStyle() {
    const style = document.createElement("style");
    style.textContent = readFileSync("src/front/styles/markdown.css", "utf8");
    document.head.appendChild(style);
    return () => style.remove();
  }

  function mockWidth(width: { value: number }) {
    return vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.firstElementChild?.classList.contains("md-table-scroll") ? width.value : 0;
    });
  }

  function columns(container: HTMLElement) {
    return [...container.querySelectorAll<HTMLElement>("table col")].map((col) =>
      Number.parseFloat(col.style.width),
    );
  }

  it("置き場所に収まるときは幅いっぱいに広げ、列の幅を内容の幅の比で分ける", () => {
    const removeStyle = withStyle();
    const spy = mockWidth({ value: 300 });
    try {
      const { container } = render(
        <Markdown
          text={"| 名前 | 数 |\n| --- | --- |\n| 在庫 | 3 |"}
          imageConversation={null}
          onOpenImages={() => {}}
        />,
      );
      const table = container.querySelector("table")!;
      const widths = columns(container);
      const first = 2.1 * 14 + 26 + 2;
      const second = 1.05 * 14 + 26 + 2;

      expect(parseFloat(table.style.width)).toBeCloseTo(300, 6);
      expect(widths[0]! + widths[1]!).toBeCloseTo(299, 6);
      expect(widths[0]).toBeCloseTo((first * 299) / (first + second), 6);
      expect(widths[1]).toBeCloseTo((second * 299) / (first + second), 6);
    } finally {
      spy.mockRestore();
      removeStyle();
    }
  });

  it("HTML の表も、セルの内容の幅と置き場所の幅から列の幅を決める", () => {
    const removeStyle = withStyle();
    const spy = mockWidth({ value: 300 });
    try {
      const { container } = render(
        <Markdown
          text={
            "<table>\n<thead>\n<tr><th>名前</th><th>数</th></tr>\n</thead>\n<tbody>\n<tr><td>在庫</td><td>3</td></tr>\n</tbody>\n</table>"
          }
          imageConversation={null}
          onOpenImages={() => {}}
        />,
      );
      const table = container.querySelector("table")!;
      const widths = columns(container);
      const first = 2.1 * 14 + 26 + 2;
      const second = 1.05 * 14 + 26 + 2;

      expect(parseFloat(table.style.width)).toBeCloseTo(300, 6);
      expect(widths[0]! + widths[1]!).toBeCloseTo(299, 6);
      expect(widths[0]).toBeCloseTo((first * 299) / (first + second), 6);
      expect(widths[1]).toBeCloseTo((second * 299) / (first + second), 6);
    } finally {
      spy.mockRestore();
      removeStyle();
    }
  });

  it("内容の幅を 16em までに収めた列の幅の合計が置き場所を超えるときは、列の幅のまま表だけを横に送れる大きさにする", () => {
    const removeStyle = withStyle();
    const spy = mockWidth({ value: 300 });
    try {
      const { container } = render(
        <Markdown
          text={`| 名前 | 説明 |\n| --- | --- |\n| 在庫 | ${"長".repeat(40)} |`}
          imageConversation={null}
          onOpenImages={() => {}}
        />,
      );
      const table = container.querySelector("table")!;
      const widths = columns(container);

      expect(parseFloat(table.style.width)).toBeCloseTo(57.4 + 252 + 1, 6);
      expect(widths[0]).toBeCloseTo(2.1 * 14 + 26 + 2, 6);
      expect(widths[1]).toBeCloseTo(16 * 14 + 26 + 2, 6);
    } finally {
      spy.mockRestore();
      removeStyle();
    }
  });

  it("置き場所の幅が変わると、列の幅と表の幅を求め直す", () => {
    const observed: Observed[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly entry: Observed;
        constructor(callback: ResizeObserverCallback) {
          this.entry = { callback, targets: [], active: true };
          observed.push(this.entry);
        }
        observe(element: Element) {
          this.entry.targets.push(element);
        }
        unobserve() {}
        disconnect() {
          this.entry.active = false;
        }
      },
    );
    const removeStyle = withStyle();
    const width = { value: 300 };
    const spy = mockWidth(width);
    try {
      const { container } = render(
        <Markdown
          text={"| 名前 | 数 |\n| --- | --- |\n| 在庫 | 3 |"}
          imageConversation={null}
          onOpenImages={() => {}}
        />,
      );
      const table = container.querySelector("table")!;
      const box = table.parentElement!.parentElement!;
      expect(parseFloat(table.style.width)).toBeCloseTo(300, 6);

      width.value = 500;
      act(() => {
        for (const entry of observed)
          if (entry.active && entry.targets.includes(box)) entry.callback([], {} as never);
      });

      expect(parseFloat(table.style.width)).toBeCloseTo(500, 6);
      expect(columns(container)[0]! + columns(container)[1]!).toBeCloseTo(499, 6);
    } finally {
      spy.mockRestore();
      removeStyle();
      vi.unstubAllGlobals();
    }
  });

  it("セルの画像を読み込めたら、画像の表示の幅で列の幅と表の幅を求め直す", () => {
    const removeStyle = withStyle();
    const spy = mockWidth({ value: 300 });
    try {
      const { container } = render(
        <Markdown
          text={
            "| 画面 | 説明 |\n| --- | --- |\n| ![設定](https://e.test/table.png) | 設定の画面 |"
          }
          imageConversation={null}
          onOpenImages={() => {}}
        />,
      );
      const table = container.querySelector("table")!;
      expect(parseFloat(table.style.width)).toBeCloseTo(300, 6);

      const image = container.querySelector<HTMLImageElement>("img")!;
      Object.defineProperty(image, "naturalWidth", { value: 1024 });
      Object.defineProperty(image, "naturalHeight", { value: 512 });
      act(() => {
        fireEvent.load(image);
      });

      expect(parseFloat(table.style.width)).toBeCloseTo(252 + 98 + 1, 6);
      expect(columns(container)).toEqual([252, 98]);
    } finally {
      spy.mockRestore();
      removeStyle();
    }
  });

  it("表に広い行を追記すると、新しいセルの内容に合わせて列の幅と表の幅を求め直す", () => {
    const removeStyle = withStyle();
    const spy = mockWidth({ value: 300 });
    try {
      const before = "| 名前 | 数 |\n| --- | --- |\n| 在庫 | 3 |";
      const after = `${before}\n| ${"長".repeat(20)} | 4 |`;
      const { container, rerender } = render(
        <Markdown text={before} imageConversation={null} onOpenImages={() => {}} />,
      );
      const first = 2.1 * 14 + 26 + 2;
      const second = 1.05 * 14 + 26 + 2;
      const beforeWidths = columns(container);
      expect(beforeWidths[0]).toBeCloseTo((first * 299) / (first + second), 6);

      rerender(<Markdown text={after} imageConversation={null} onOpenImages={() => {}} />);

      const capped = 16 * 14 + 26 + 2;
      expect(columns(container)[0]).toBeCloseTo((capped * 299) / (capped + second), 6);
      expect(columns(container)[1]).toBeCloseTo((second * 299) / (capped + second), 6);
      expect(columns(container)[0]).toBeGreaterThan(beforeWidths[0]!);
    } finally {
      spy.mockRestore();
      removeStyle();
    }
  });

  it("書体を読み込んだら、新しい書体の幅で列の幅と表の幅を求め直す", () => {
    const listeners = new Set<() => void>();
    const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
      },
    });
    let loaded = false;
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          return {
            font: "",
            measureText: (text: string) => ({ width: loaded && text === "短" ? 400 : 100 }),
          };
        }
      },
    );
    const removeStyle = withStyle();
    const spy = mockWidth({ value: 300 });
    try {
      const { container } = render(
        <Markdown
          text={"| 列 | 数 |\n| --- | --- |\n| 短 | 長い説明文 |"}
          imageConversation={null}
          onOpenImages={() => {}}
        />,
      );
      const before = columns(container);
      expect(before[0]).toBeCloseTo((299 * 42) / 84, 6);
      expect(before[1]).toBeCloseTo((299 * 42) / 84, 6);

      act(() => {
        loaded = true;
        for (const listener of listeners) listener();
      });

      expect(columns(container)[0]).toBeCloseTo((299 * 84) / 126, 6);
      expect(columns(container)[1]).toBeCloseTo((299 * 42) / 126, 6);
    } finally {
      spy.mockRestore();
      removeStyle();
      vi.unstubAllGlobals();
      if (originalFonts) Object.defineProperty(document, "fonts", originalFonts);
      else Reflect.deleteProperty(document, "fonts");
    }
  });
});

type Observed = { callback: ResizeObserverCallback; targets: Element[]; active: boolean };

it.each([
  { label: "表の大きさ", target: (element: HTMLElement) => element.querySelector("table")! },
  { label: "置き場所の幅", target: (element: HTMLElement) => element },
])(
  "書きかけに表の行が届き、$label が変わると、横に送った位置を保ったまま影を付け直す",
  ({ target }) => {
    const observed: Observed[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly entry: Observed;
        constructor(callback: ResizeObserverCallback) {
          this.entry = { callback, targets: [], active: true };
          observed.push(this.entry);
        }
        observe(element: Element) {
          this.entry.targets.push(element);
        }
        unobserve() {}
        disconnect() {
          this.entry.active = false;
        }
      },
    );
    try {
      const props = { imageConversation: null, onOpenImages: () => {} };
      const { container, rerender } = render(<Markdown text={wideTable} {...props} />);
      const before = scroller(container);
      setScroll(before, { left: 100, content: 600, view: 300 });
      fireEvent.scroll(before);

      rerender(<Markdown text={`${wideTable}\n| 予約 | 1 |`} {...props} />);
      setScroll(scroller(container), { left: 100, content: 400, view: 300 });
      const resized = target(scroller(container));
      act(() => {
        for (const entry of observed)
          if (entry.active && entry.targets.includes(resized)) entry.callback([], {} as never);
      });

      expect({ same: scroller(container) === before, shown: shadows(container) }).toEqual({
        same: true,
        shown: ["left"],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

describe("Mermaid の図", () => {
  const svgs: Record<string, string> = {
    "graph TD": '<svg viewBox="0 0 200 100"><text>TD</text></svg>',
    "graph LR": '<svg viewBox="0 0 300 100"><text>LR</text></svg>',
  };
  const drawing = () => {
    const waiting = new Map<string, () => void>();
    const draw = (code: string) =>
      new Promise<string>((resolve, reject) => {
        waiting.set(code, () =>
          svgs[code] === undefined ? reject(new Error("Parse error")) : resolve(svgs[code]),
        );
      });
    const finish = async (code: string) => {
      await act(async () => waiting.get(code)!());
    };
    return { draw, finish };
  };
  const show = (
    text: string,
    draw: (code: string) => Promise<string>,
    props: Partial<Parameters<typeof Markdown>[0]> = {},
  ) =>
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <DiagramRenderer value={draw}>
          <Markdown text={text} imageConversation={null} onOpenImages={() => {}} {...props} />
        </DiagramRenderer>
      </SWRConfig>,
    );
  const shown = (container: HTMLElement) =>
    [...container.firstElementChild!.children].map((child) =>
      child.querySelector("img")
        ? `[${child.querySelector("button")?.getAttribute("aria-label")}: ${child.querySelector("img")!.getAttribute("src")}]`
        : child.textContent,
    );

  it("描いているあいだは枠に「Mermaid の図を描いています」を出し、押せるボタンにしない", () => {
    const { draw } = drawing();
    const { container } = show("```mermaid\ngraph TD\n```", draw);

    expect({
      shown: shown(container),
      buttons: screen.queryAllByRole("button").length,
    }).toEqual({ shown: ["Mermaid の図を描いています"], buttons: 0 });
  });

  it("描けない図は枠に理由を出してボタンにせず、図を押すと、同じかたまりの描き終えた図だけをソースの順にビューアに並べて押した図から出す", async () => {
    const { draw, finish } = drawing();
    const open = vi.fn();
    const { container } = show(
      "```mermaid\ngraph TD\n```\n```mermaid\ngraph ??\n```\n```mermaid\ngraph LR\n```",
      draw,
      { onOpenImages: open },
    );
    await finish("graph TD");
    await finish("graph ??");
    await finish("graph LR");

    fireEvent.click(screen.getByRole("button", { name: "図 2 / 2" }));

    const urls = [diagramImageUrl(svgs["graph TD"]), diagramImageUrl(svgs["graph LR"])];
    expect({ shown: shown(container), opened: open.mock.calls }).toEqual({
      shown: [
        `[図 1 / 2: ${urls[0]}]`,
        "Mermaid の図を描けませんでした: Parse errorgraph ??",
        `[図 2 / 2: ${urls[1]}]`,
      ],
      opened: [
        [
          [
            { url: urls[0], alt: "図 1 / 2" },
            { url: urls[1], alt: "図 2 / 2" },
          ],
          1,
          "diagram",
        ],
      ],
    });
  });

  it("同じかたまりの図の一部だけを描き終えたら、残りの図を待たずに、その図だけを描き終えた図の数で名付けたボタンにし、押すとその図だけをビューアに出す", async () => {
    const { draw, finish } = drawing();
    const open = vi.fn();
    const { container } = show("```mermaid\ngraph TD\n```\n```mermaid\ngraph LR\n```", draw, {
      onOpenImages: open,
    });
    await finish("graph TD");

    fireEvent.click(screen.getByRole("button", { name: "図 1 / 1" }));

    const url = diagramImageUrl(svgs["graph TD"]);
    expect({ shown: shown(container), opened: open.mock.calls }).toEqual({
      shown: [`[図 1 / 1: ${url}]`, "Mermaid の図を描いています"],
      opened: [[[{ url, alt: "図 1 / 1" }], 0, "diagram"]],
    });
  });

  it("同じかたまりの図の一部だけを描き終えたら、書きかけで図が増えても、その図だけを描き終えた図の数で名付けたボタンにし、押すとその図だけをビューアに出す", async () => {
    const { draw, finish } = drawing();
    const open = vi.fn();
    const twoBlocks = "```mermaid\ngraph TD\n```\n```mermaid\ngraph LR\n```";
    const { container, rerender } = show(twoBlocks, draw, { onOpenImages: open });
    await finish("graph TD");
    rerender(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <DiagramRenderer value={draw}>
          <Markdown
            text={`${twoBlocks}\n\`\`\`mermaid\ngraph ZZ\n\`\`\``}
            imageConversation={null}
            onOpenImages={open}
          />
        </DiagramRenderer>
      </SWRConfig>,
    );

    fireEvent.click(screen.getByRole("button", { name: "図 1 / 1" }));

    const url = diagramImageUrl(svgs["graph TD"]);
    expect({ shown: shown(container), opened: open.mock.calls }).toEqual({
      shown: [`[図 1 / 1: ${url}]`, "Mermaid の図を描いています", "Mermaid の図を描いています"],
      opened: [[[{ url, alt: "図 1 / 1" }], 0, "diagram"]],
    });
  });

  it("閉じたブロックは開きから閉じのフェンスまでの行を図の枠に替え、替えた行も行の数え方に残して、後ろの行と閉じていないブロックのコードの行を元の行の位置で引用に使い、替えた行の最初の印を枠の左に出す", async () => {
    const { draw, finish } = drawing();
    const marks: Record<number, string> = { 2: "?", 3: "!" };
    const { container } = show("前\n```mermaid\ngraph TD\n```\n後\n~~~mermaid\ngraph LR", draw, {
      quoteLine: (line) => line + 10,
      markOf: (line) => marks[line],
    });
    await finish("graph TD");

    expect({
      lines: [...container.querySelectorAll("[data-quote-line]")].map((line) => [
        line.getAttribute("data-quote-line"),
        line.textContent,
      ]),
      frame: [
        screen.getByRole("button", { name: "図 1 / 1" }).parentElement!.textContent,
        screen.getByRole("button", { name: "図 1 / 1" }).parentElement!.getAttribute("data-mark"),
      ],
    }).toEqual({
      lines: [
        ["10", "前"],
        ["11", ""],
        ["14", "後"],
        ["16", "graph LR"],
      ],
      frame: ["", "?"],
    });
  });
});
