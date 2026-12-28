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
        { url: "https://a.test/1.png", alt: "前の画面", description: "前の画面" },
        { url: "https://a.test/2.png", alt: "後の画面", description: "後の画面" },
      ],
      1,
    ],
  ]);
});

it("入れ子のリストの画像の並びは項目の文の頭にそろえ、地の文の画像の並びには字下げを付けない", () => {
  const { container } = render(
    <Markdown
      text={
        "![外の画像](https://a.test/out.png)\n\n- 親\n  - [リンク](https://example.com/) と ![入れ子の画像](https://a.test/nested.png)\n    - ![深い画像](https://a.test/deep.png)"
      }
      imageConversation={null}
      onOpenImages={() => {}}
    />,
  );
  const strips = [...container.querySelectorAll('[aria-label="画像の並び"]')];
  expect(
    strips.map((strip) => {
      const parent = strip.parentElement!;
      const indented = parent.classList.contains("flex-1");
      const prefix = indented
        ? (parent.parentElement!.querySelector(':scope > [aria-hidden="true"]')?.textContent ??
          null)
        : null;
      return { prefix, indented };
    }),
  ).toEqual([
    { prefix: null, indented: false },
    { prefix: "  • ", indented: true },
    { prefix: "    • ", indented: true },
  ]);
});

it("引用や入れ子のリストの引用の行の画像の並びは、印と空白の分だけ右に置き、引用の線を付ける", () => {
  const { container } = render(
    <Markdown
      text={
        ">  - ![引用の画像](https://a.test/q.png)\n\n> | 図 |\n> | --- |\n> | ![セル](https://a.test/c.png) |"
      }
      imageConversation={null}
      onOpenImages={() => {}}
    />,
  );
  const strips = [...container.querySelectorAll('[aria-label="画像の並び"]')];
  expect(
    strips.map((strip) => {
      const wrapper = strip.parentElement!.parentElement!;
      return {
        prefix: wrapper.querySelector(':scope > [aria-hidden="true"]')?.textContent ?? "",
        quote: wrapper.classList.contains("border-l-2"),
      };
    }),
  ).toEqual([
    { prefix: " • ", quote: true },
    { prefix: "", quote: true },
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
        { url: first, alt: "前", description: "前" },
        { url: second, alt: "後", description: "後" },
      ],
      1,
    ],
  ]);
});

it("並びで読み込めなかった Markdown の画像はビューアに入れず、その画像を押してもビューアを開かない", () => {
  const open = vi.fn();
  render(
    <Markdown
      text={"![無い](https://a.test/gone.png) ![有る](https://a.test/ok.png)"}
      imageConversation={null}
      onOpenImages={open}
    />,
  );
  fireEvent.error(screen.getByRole("img", { name: "無い" }));

  fireEvent.click(screen.getByRole("button", { name: "無い" }));
  fireEvent.click(screen.getByRole("button", { name: "有る" }));

  expect({
    missing: screen.getByRole("button", { name: "無い" }).textContent,
    calls: open.mock.calls,
  }).toEqual({
    missing: "画像が見つかりません",
    calls: [[[{ url: "https://a.test/ok.png", alt: "有る", description: "有る" }], 0]],
  });
});

it("代わりの文の前後の空白を除き、連続する空白を 1 つの半角空白にまとめた文を説明文として渡し、空なら渡さない", () => {
  const open = vi.fn();
  const { container } = render(
    <Markdown
      text={"![  変更後\tの  画面  ](https://a.test/1.png)\n![ \t ](https://a.test/2.png)"}
      imageConversation={null}
      onOpenImages={open}
    />,
  );
  const buttons = [...container.querySelectorAll("button")];

  fireEvent.click(buttons[0]);
  const withDescription = open.mock.calls;
  open.mockClear();
  fireEvent.click(buttons[1]);

  expect({ withDescription, withoutDescription: open.mock.calls }).toEqual({
    withDescription: [
      [
        [
          {
            url: "https://a.test/1.png",
            alt: "  変更後\tの  画面  ",
            description: "変更後 の 画面",
          },
          { url: "https://a.test/2.png", alt: " \t " },
        ],
        0,
      ],
    ],
    withoutDescription: [
      [
        [
          {
            url: "https://a.test/1.png",
            alt: "  変更後\tの  画面  ",
            description: "変更後 の 画面",
          },
          { url: "https://a.test/2.png", alt: " \t " },
        ],
        1,
      ],
    ],
  });
});

it("Markdown の動画の画像は並びで video を自動で繰り返し再生し、画像は img で出し、読み込めない動画は「画像が見つかりません」を出す", () => {
  const open = vi.fn();
  const videoUrl = `/api/local-images?path=${encodeURIComponent("/tmp/spin.webm")}`;
  const { container } = render(
    <Markdown
      text={"![動画](/tmp/spin.webm) ![画像](https://a.test/a.png)"}
      imageConversation={null}
      onOpenImages={open}
    />,
  );
  const strip = container.querySelector('[aria-label="画像の並び"]')!;
  const video = strip.querySelector("video")!;
  const shown = {
    video: {
      src: video.getAttribute("src"),
      autoplay: video.autoplay,
      loop: video.loop,
      muted: video.muted,
      playsInline: video.playsInline,
      controls: video.controls,
      loading: video.getAttribute("loading"),
    },
    image: {
      src: strip.querySelector("img")?.getAttribute("src"),
      loading: strip.querySelector("img")?.getAttribute("loading"),
    },
    width: video.closest("button")!.style.width,
  };
  Object.defineProperty(video, "videoWidth", { value: 320 });
  Object.defineProperty(video, "videoHeight", { value: 160 });
  fireEvent.loadedMetadata(video);
  const width = video.closest("button")!.style.width;
  fireEvent.click(screen.getByRole("button", { name: "動画" }));
  const opened = open.mock.calls;
  fireEvent.error(video);

  expect({
    shown,
    width,
    opened,
    missing: screen.getByRole("button", { name: "動画" }).textContent,
  }).toEqual({
    shown: {
      video: {
        src: videoUrl,
        autoplay: true,
        loop: true,
        muted: true,
        playsInline: true,
        controls: false,
        loading: null,
      },
      image: { src: "https://a.test/a.png", loading: "lazy" },
      width: "6rem",
    },
    width: "20rem",
    opened: [
      [
        [
          { url: videoUrl, alt: "動画", description: "動画" },
          { url: "https://a.test/a.png", alt: "画像", description: "画像" },
        ],
        0,
      ],
    ],
    missing: "画像が見つかりません",
  });
});

it("外部の動画の URL は並びで再生せず「外部の動画は再生できません」を出し、押してもビューアを開かない", () => {
  const open = vi.fn();
  const { container } = render(
    <Markdown
      text={"![外の動画](https://a.test/spin.webm) ![画像](https://a.test/a.png)"}
      imageConversation={null}
      onOpenImages={open}
    />,
  );
  const strip = container.querySelector('[aria-label="画像の並び"]')!;
  fireEvent.click(screen.getByRole("button", { name: "外の動画" }));

  expect({
    frame: screen.getByRole("button", { name: "外の動画" }).textContent,
    videos: [...strip.querySelectorAll("video")].map((video) => video.getAttribute("src")),
    images: [...strip.querySelectorAll("img")].map((image) => image.getAttribute("src")),
    opened: open.mock.calls,
  }).toEqual({
    frame: "外部の動画は再生できません",
    videos: [],
    images: ["https://a.test/a.png"],
    opened: [],
  });
});

it("吹き出しの中では、インラインコードと表の見出しのセルの地を吹き出しと区別する ground にし、吹き出しの外では raised のままにする", () => {
  const text = "`code`\n\n| 見出し |\n| --- |\n| 値 |";
  const bubble = render(
    <Markdown text={text} bubble imageConversation={null} onOpenImages={() => {}} />,
  ).container;
  const plain = render(
    <Markdown text={text} imageConversation={null} onOpenImages={() => {}} />,
  ).container;
  const look = (root: HTMLElement) => ({
    inline: [...root.querySelectorAll("span.font-mono")].map((span) => span.className),
    head: [...root.querySelectorAll("th")].map((cell) => cell.className),
  });
  expect({ bubble: look(bubble), plain: look(plain) }).toEqual({
    bubble: {
      inline: ["rounded bg-ground px-0.5 font-mono text-[13px]"],
      head: ["border border-line px-2 py-1 align-top bg-ground font-bold"],
    },
    plain: {
      inline: ["rounded bg-raised px-0.5 font-mono text-[13px]"],
      head: ["border border-line px-2 py-1 align-top bg-raised font-bold"],
    },
  });
});

it("表のセルに画像の記法があれば、セルに画像の文字を残し、画像は表のすぐ下の 1 つの並びに、上の行から行の中では左のセルから順に並べる", () => {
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
    strips: [...container.querySelectorAll('[aria-label="画像の並び"]')].map((strip) => ({
      afterTable: strip.previousElementSibling?.querySelector("table") != null,
      images: [...strip.querySelectorAll("img")].map((image) => image.getAttribute("src")),
    })),
  }).toEqual({
    cells: ["[画像: 予約] ", "[画像: 一覧] ", "取消", "[画像: 取消] "],
    strips: [
      {
        afterTable: true,
        images: ["https://a.test/1.png", "https://a.test/2.png", "https://a.test/3.png"],
      },
    ],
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

it("表は区切りの行と縦棒を出さずに、区切りの行の寄せ方で列を揃え、足りないセルを空のセルで埋め、多いセルは列を足して出す", () => {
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
    [head("名前", "left"), head("数", "right"), head("備考", "center"), head("", "left")],
    [cell("在庫", "left"), cell("3", "right"), cell("", "center"), cell("", "left")],
    [cell("予約", "left"), cell("", "right"), cell("済", "center"), cell("余り", "left")],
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

  expect(container.textContent).toBe("• 手順  名前数在庫3");
});

it.each([
  {
    label: "見出しの行と区切りの行の両方に印があれば、優先の順で上の印を見出しの行に出す",
    marks: { 0: "→", 1: "!", 3: "?" } as Record<number, string>,
    rows: ["!名前数", "在庫3", "?予約1"],
  },
  {
    label: "区切りの行だけに印があれば、見出しの行に出す",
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

  expect([...container.querySelectorAll("tr")].map((row) => row.textContent)).toEqual(rows);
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
        "Mermaid の図を描けませんでした: Parse error",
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
      frame: screen.getByRole("button", { name: "図 1 / 1" }).parentElement!.textContent,
    }).toEqual({
      lines: [
        ["10", "前"],
        ["14", "後"],
        ["15", ""],
        ["16", "graph LR"],
      ],
      frame: "?",
    });
  });
});

describe("リストの項目の直後にある表の字下げ", () => {
  const tableWrapper = (container: HTMLElement) =>
    container.querySelector("table")!.parentElement!.parentElement!.parentElement!;
  const indentSpacer = (container: HTMLElement) =>
    tableWrapper(container).querySelector<HTMLElement>(':scope > [aria-hidden="true"]');

  it.each([
    {
      label: "箇条書きのリストの後ろ",
      source: "- 手順\n- 次\n\n| a |\n| --- |\n| b |",
      indent: "• ",
      quote: false,
    },
    {
      label: "番号付きのリストの後ろ",
      source: "10. 手順\n\n| a |\n| --- |\n| b |",
      indent: "10. ",
      quote: false,
    },
    {
      label: "タスクのリストの後ろ",
      source: "- [ ] 未\n\n| a |\n| --- |\n| b |",
      indent: "• ☐ ",
      quote: false,
    },
    {
      label: "入れ子のリストの後ろ",
      source: "- 親\n  - 子\n\n| a |\n| --- |\n| b |",
      indent: "  • ",
      quote: false,
    },
    {
      label: "リストの項目の中の入れ子のリストの後ろ",
      source: "- 親\n  - 子\n\n  | a |\n  | --- |\n  | b |",
      indent: "  • ",
      quote: false,
    },
    {
      label: "引用の中のリストの後ろ",
      source: "> - 項目\n>\n> | a |\n> | --- |\n> | b |",
      indent: "• ",
      quote: true,
    },
    {
      label: "深い入れ子のリストの後ろ",
      source: "- 一\n  - 二\n    - 三\n\n| a |\n| --- |\n| b |",
      indent: "    • ",
      quote: false,
    },
  ])(
    "リストの項目の直後にある表は、$label のとき「$indent」の幅だけ字下げし、半分を超える分を抑える",
    ({ source, indent, quote }) => {
      const { container } = render(
        <Markdown text={source} imageConversation={null} onOpenImages={() => {}} />,
      );
      const wrapper = tableWrapper(container);
      const spacer = indentSpacer(container)!;

      expect({
        indent: spacer.textContent,
        maxWidth: spacer.style.maxWidth,
        overflow: spacer.style.overflow,
        quote: wrapper.classList.contains("border-l-2"),
      }).toEqual({
        indent,
        maxWidth: "50%",
        overflow: "hidden",
        quote,
      });
    },
  );

  it.each([
    {
      label: "別の引用に分かれた表",
      source: "> - 項目\n\n> | a |\n> | --- |\n> | b |",
      prefix: "",
      quote: true,
    },
    {
      label: "段落の直後にある表",
      source: "段落\n\n| a |\n| --- |\n| b |",
      prefix: null,
      quote: false,
    },
  ])("$label は字下げしない", ({ source, prefix, quote }) => {
    const { container } = render(
      <Markdown text={source} imageConversation={null} onOpenImages={() => {}} />,
    );
    const wrapper = tableWrapper(container);
    const first = wrapper.firstElementChild;

    expect({
      spacer: indentSpacer(container),
      prefix: first?.tagName === "SPAN" ? first.textContent : null,
      quote: wrapper.classList.contains("border-l-2"),
    }).toEqual({
      spacer: null,
      prefix,
      quote,
    });
  });

  it("表のすぐ下の画像の並びも、表と同じ字下げにそろえる", () => {
    const table = "- 手順\n\n| 画面 |\n| --- |\n| ![予約](https://a.test/1.png) |";
    const quoted = "> - 手順\n>\n> | 画面 |\n> | --- |\n> | ![予約](https://a.test/2.png) |";
    const stripSpacer = (container: HTMLElement) => {
      const strip = container.querySelector('[aria-label="画像の並び"]')!;
      const wrapper = strip.parentElement!.parentElement!;
      return {
        indent: wrapper.querySelector<HTMLElement>(':scope > [aria-hidden="true"]')?.textContent,
        maxWidth: wrapper.querySelector<HTMLElement>(':scope > [aria-hidden="true"]')?.style
          .maxWidth,
        quote: wrapper.classList.contains("border-l-2"),
      };
    };

    const plain = render(
      <Markdown text={table} imageConversation={null} onOpenImages={() => {}} />,
    );
    const quote = render(
      <Markdown text={quoted} imageConversation={null} onOpenImages={() => {}} />,
    );

    expect({
      plain: {
        table: indentSpacer(plain.container)?.textContent,
        strip: stripSpacer(plain.container),
      },
      quote: {
        table: indentSpacer(quote.container)?.textContent,
        strip: stripSpacer(quote.container),
      },
    }).toEqual({
      plain: {
        table: "• ",
        strip: { indent: "• ", maxWidth: "50%", quote: false },
      },
      quote: {
        table: "• ",
        strip: { indent: "• ", maxWidth: "50%", quote: true },
      },
    });
  });
});

it("（US-077）スマホの Markdown は見出し・HTML・文字参照・絵文字・タスクの印を今のまま出し、画像は行に「[画像: <代わりの文>]」の文字を残して行の下に並べる", () => {
  const { container } = render(
    <Markdown
      text={
        "# 見出し\n\n前 <kbd>K</kbd> &amp; :tada:\n\n- [ ] 未\n- [x] 済\n\n前 ![図](https://a.test/x.png) 後"
      }
      imageConversation={null}
      onOpenImages={() => {}}
    />,
  );
  const heading = [...container.querySelectorAll("div")].find(
    (element) => element.textContent === "見出し",
  )!;

  expect({
    heading: heading.className,
    text: container.textContent,
    kbd: container.querySelectorAll("kbd").length,
    images: screen.getAllByRole("img").map((image) => image.getAttribute("src")),
  }).toEqual({
    heading: "relative min-h-[1em] whitespace-pre-wrap break-words text-[17px] font-bold",
    text: "見出し前 <kbd>K</kbd> &amp; :tada:• ☐ 未• ☑ 済前 [画像: 図]  後",
    kbd: 0,
    images: ["https://a.test/x.png"],
  });
});
