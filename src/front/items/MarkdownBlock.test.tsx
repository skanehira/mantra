import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { diagramImageUrl } from "../lib/files/markdown-mermaid";
import { DiagramRenderer, MarkdownBlock, MarkdownInline } from "./MarkdownBlock";

function failureRecord() {
  const failed = new Set<string>();
  return {
    failed: (url: string) => failed.has(url),
    markFailed: (url: string) => {
      failed.add(url);
    },
  };
}

describe("部品のウィンドウの Markdown のかたまり", () => {
  it("HTML のタグは文字のまま出て、要素として作られない", () => {
    const { container } = render(
      <MarkdownBlock
        source={'前 <img src="x" onerror="alert(1)"> 後\n\n<script>alert(2)</script>'}
      />,
    );

    expect(container.querySelectorAll("img, script")).toHaveLength(0);
    expect(container.textContent).toBe(
      '前 <img src="x" onerror="alert(1)"> 後<script>alert(2)</script>',
    );
  });

  it("表では属性のない br で改行し、コードやエスケープしたタグは文字で出す", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          '前<br>後\n\n| 上<br/>下 |\n| --- |\n| **一<br>二**<br />三 |\n| `<br>` \\<br> <br title="説明"> |'
        }
      />,
    );

    expect(container.querySelector("p")?.textContent).toBe("前<br>後");
    expect(container.querySelector("th")?.innerHTML).toBe("上<br>下");
    const [body, literal] = container.querySelectorAll("td");
    expect(body.innerHTML).toBe("<strong>一<br>二</strong><br>三");
    expect(literal.textContent).toBe('<br> <br> <br title="説明">');
  });

  it("見出し・箇条書き・強調・インラインコード・表は、記号を出さずにそれぞれの要素で出る", () => {
    const { container } = render(
      <MarkdownBlock
        source={"# 要約\n\n- **太字** と `code`\n\n| 列 | 値 |\n| --- | --- |\n| a | b |"}
      />,
    );

    expect(container.querySelector("h1")?.textContent).toBe("要約");
    expect(container.querySelector("li strong")?.textContent).toBe("太字");
    expect(container.querySelector("li code")?.textContent).toBe("code");
    expect([...container.querySelectorAll("th, td")].map((cell) => cell.textContent)).toEqual([
      "列",
      "値",
      "a",
      "b",
    ]);
    expect(container.textContent).toBe("要約太字 と code列値ab");
  });

  it("画像の記法は画像を読み込まずに「[画像: <代わりの文>]」と出し、`3.` から始まる番号付きのリストは「3.」から数える", () => {
    const { container } = render(
      <MarkdownBlock
        source={"![設計の  画面](docs/screen.png)\n\n3. 承認する\n4. 反映する"}
        query="画面"
      />,
    );

    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelector("p")?.textContent).toBe("[画像: 設計の 画面]");
    expect(container.querySelector("p mark")?.textContent).toBe("画面");
    expect(container.querySelector("ol")?.start).toBe(3);
    expect([...container.querySelectorAll("ol > li")].map((item) => item.textContent)).toEqual([
      "承認する",
      "反映する",
    ]);
  });

  it("リンクの外の URL・<URL>・メールのアドレス・www. のアドレスは文字のまま強調色で出し、リンク・画像・参照の定義の URL は出さない", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "PR は https://example.com/a に、詳細は <https://example.com/b> に、" +
          "連絡は a@example.com へ、www.example.com も見る。[説明](https://example.com/c) と " +
          "![図](https://example.com/d.png) です\n\n[参照]: https://example.com/e"
        }
      />,
    );

    expect(container.textContent).toBe(
      "PR は https://example.com/a に、詳細は https://example.com/b に、" +
        "連絡は a@example.com へ、www.example.com も見る。説明 と [画像: 図] です",
    );
    expect([...container.querySelectorAll(".text-accent")].map((link) => link.textContent)).toEqual(
      [
        "https://example.com/a",
        "https://example.com/b",
        "a@example.com",
        "www.example.com",
        "説明",
        "[画像: 図]",
      ],
    );
  });

  it("検索の語は、リンクの外の URL・コードの囲み・かたまり直下の HTML のブロックの文字でも sel の地で示され、HTML のタグは要素にならない", () => {
    const { container } = render(
      <MarkdownBlock
        source={"https://shop.example.com/a\n\n```\nshop code\n```\n\n<section>html shop</section>"}
        query="shop"
      />,
    );

    expect(
      [...container.querySelectorAll("mark")].map((mark) => [
        mark.parentElement?.tagName,
        mark.textContent,
      ]),
    ).toEqual([
      ["SPAN", "shop"],
      ["CODE", "shop"],
      ["DIV", "shop"],
    ]);
    expect(container.querySelectorAll("section")).toHaveLength(0);
    expect(container.textContent).toBe(
      "https://shop.example.com/ashop code<section>html shop</section>",
    );
  });

  it("（US-077）定期レポートのように部品のウィンドウで描く Markdown でも、画像を含む段落の下に画像が表示される", () => {
    const shownWhenSettled: (string | null)[] = [];
    const settled = vi.fn(() =>
      shownWhenSettled.push(document.querySelector("p + div")?.textContent ?? null),
    );
    const opened = vi.fn();
    const { container } = render(
      <MarkdownBlock
        source={
          "前置きの段落\n\n変更前 ![前](/tmp/before.png) 変更後 ![後](https://example.com/after.png)\n\n" +
          "| 画面 |\n| --- |\n| ![表](/tmp/cell.png) |"
        }
        images={{ base: null, onSettled: settled, onOpen: opened, ...failureRecord() }}
      />,
    );
    const paragraph = [...container.querySelectorAll("p")].find((p) =>
      p.textContent?.startsWith("変更前"),
    )!;
    const row = paragraph.nextElementSibling!;
    const frames = [...row.querySelectorAll("img")];

    expect(paragraph.textContent).toBe("変更前 [画像: 前] 変更後 [画像: 後]");
    expect(
      frames.map((image) => [
        image.alt,
        image.getAttribute("src"),
        image.getAttribute("referrerpolicy"),
      ]),
    ).toEqual([
      ["前", `/api/local-images?path=${encodeURIComponent("/tmp/before.png")}`, null],
      ["後", "https://example.com/after.png", "no-referrer"],
    ]);
    expect(container.querySelector("td")?.textContent).toBe("[画像: 表]");

    act(() => {
      fireEvent.error(frames[0]);
    });
    expect(row.textContent).toBe("画像が見つかりません");
    expect(shownWhenSettled).toEqual(["画像が見つかりません"]);

    const cell = container.querySelector<HTMLImageElement>("td img")!;
    act(() => {
      fireEvent.load(cell);
    });
    expect(container.querySelector("td")?.textContent).toBe("");

    act(() => {
      fireEvent.doubleClick(row.querySelector("img")!);
    });
    expect(opened).toHaveBeenCalledWith(
      [
        "https://example.com/after.png",
        `/api/local-images?path=${encodeURIComponent("/tmp/cell.png")}`,
      ],
      0,
    );

    act(() => {
      fireEvent.doubleClick(container.querySelector("td img")!);
    });
    expect(opened).toHaveBeenLastCalledWith(
      [
        "https://example.com/after.png",
        `/api/local-images?path=${encodeURIComponent("/tmp/cell.png")}`,
      ],
      1,
    );
  });

  it("読み込めなかった画像は、同じウィンドウで描き直しても読み込み直さず、別のウィンドウでは読み込む", () => {
    const source =
      "図 ![前](/tmp/gone-block.png)\n\n| 表 |\n| --- |\n| ![セル](/tmp/gone-block-cell.png) |";
    const images = { base: null, onSettled: () => {}, onOpen: () => {}, ...failureRecord() };
    const sources = (container: HTMLElement) =>
      Array.from(container.querySelectorAll("img[src]"), (image) => image.getAttribute("src"));
    const first = render(<MarkdownBlock source={source} images={images} />);
    const shown = sources(first.container);
    act(() => {
      for (const image of first.container.querySelectorAll("img")) fireEvent.error(image);
    });
    first.unmount();

    const again = render(<MarkdownBlock source={source} images={images} />);

    expect(shown).toEqual([
      `/api/local-images?path=${encodeURIComponent("/tmp/gone-block.png")}`,
      `/api/local-images?path=${encodeURIComponent("/tmp/gone-block-cell.png")}`,
    ]);
    expect({
      sources: sources(again.container),
      row: again.container.querySelector("p + div")?.textContent,
      cell: again.container.querySelector("td")?.textContent,
    }).toEqual({ sources: [], row: "画像が見つかりません", cell: "[画像: セル]" });
    again.unmount();
    const other = render(
      <MarkdownBlock source={source} images={{ ...images, ...failureRecord() }} />,
    );
    expect(sources(other.container)).toEqual(shown);
  });

  describe("Mermaid の図", () => {
    const svgs: Record<string, string> = {
      "graph TD": '<svg width="100%" viewBox="0 0 200 1000"><text>TD</text></svg>',
      "graph LR": '<svg width="100%" viewBox="0 0 300 100"><text>LR</text></svg>',
      "graph TB\n  A-->B": '<svg width="100%" viewBox="0 0 100 100"><text>TB</text></svg>',
      "graph BT\nA-->B": '<svg width="100%" viewBox="0 0 100 200"><text>BT</text></svg>',
    };
    const renderDiagram = async (code: string) => {
      const svg = svgs[code];
      if (svg === undefined) throw new Error("Parse error");
      return svg;
    };
    const show = async (source: string, opened = vi.fn(), settled = vi.fn()) => {
      const view = render(
        <DiagramRenderer value={renderDiagram}>
          <MarkdownBlock
            source={source}
            images={{
              base: null,
              onSettled: settled,
              onOpen: opened,
              windowHeight: 800,
              ...failureRecord(),
            }}
          />
        </DiagramRenderer>,
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      return view;
    };

    it("閉じたブロックはコードを出さずに図だけを出し、閉じていないブロックは図にせずにコードのまま出す", async () => {
      const { container } = await show("```mermaid\ngraph TD\n```\n\n```mermaid\ngraph LR");

      expect({
        diagrams: [...container.querySelectorAll("svg")].map((svg) => svg.textContent),
        code: [...container.querySelectorAll("pre")].map((pre) => pre.textContent),
      }).toEqual({ diagrams: ["TD"], code: ["graph LR"] });
    });

    it("図はウィンドウの高さの半分に収まるように縮めて行の高さを測り直させ、ダブルクリックするとかたまりの描き終えた図をその図からモーダルに出す", async () => {
      const opened = vi.fn();
      const settled = vi.fn();
      const { container } = await show(
        "```mermaid\ngraph TD\n```\n\n```mermaid\ngraph ??\n```\n\n```mermaid\ngraph LR\n```",
        opened,
        settled,
      );
      const [tall, wide] = container.querySelectorAll("svg");
      act(() => {
        fireEvent.doubleClick(wide);
      });

      expect({
        maxWidth: tall.style.maxWidth,
        remeasured: settled.mock.calls.length > 0,
        opened: opened.mock.calls,
      }).toEqual({
        maxWidth: "80px",
        remeasured: true,
        opened: [
          [[diagramImageUrl(svgs["graph TD"]), diagramImageUrl(svgs["graph LR"])], 1, "diagram"],
        ],
      });
    });

    it("引用の中の図とリストの項目の中の図も、ダブルクリックするとかたまりの描き終えた図をその図からモーダルに出す", async () => {
      const opened = vi.fn();
      const { container } = await show(
        "```mermaid\ngraph TD\n```\n\n> ```mermaid\n> graph TB\n>   A-->B\n> ```\n\n- item\n\n  ```mermaid\n  graph BT\n  A-->B\n  ```",
        opened,
      );
      const [, quoted, listed] = container.querySelectorAll("svg");
      act(() => {
        fireEvent.doubleClick(quoted);
      });
      act(() => {
        fireEvent.doubleClick(listed);
      });

      const urls = [svgs["graph TD"], svgs["graph TB\n  A-->B"], svgs["graph BT\nA-->B"]].map(
        diagramImageUrl,
      );
      expect(opened.mock.calls).toEqual([
        [urls, 1, "diagram"],
        [urls, 2, "diagram"],
      ]);
    });
  });
});

describe("部品のウィンドウの Markdown の見た目", () => {
  it("（US-077）見出し・インラインコード・コードの囲み・引用・横線が本文の大きさを基準にした規則で出る", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "# 一\n\n## 二\n\n### 三\n\n#### 四\n\n##### 五\n\n###### 六\n\n" +
          "本文の `code`\n\n## 見出しの `code`\n\n```ts\nconst a = 1;\n```\n\n" +
          "> 引用\n>\n> > 入れ子\n\n---"
        }
      />,
    );

    expect(
      [...container.querySelectorAll("h1, h2, h3, h4, h5, h6")]
        .slice(0, 6)
        .map((heading) => heading.className),
    ).toEqual([
      "text-[2em] leading-[1.25] font-bold border-b border-line pb-[0.3em]",
      "text-[1.5em] leading-[1.25] font-bold border-b border-line pb-[0.3em]",
      "text-[1.25em] leading-[1.25] font-bold",
      "text-[1em] leading-[1.25] font-bold",
      "text-[0.875em] leading-[1.25] font-bold",
      "text-[0.85em] leading-[1.25] font-bold text-muted",
    ]);
    expect(
      [...container.querySelectorAll("code")].map((code) => [
        code.parentElement?.tagName,
        code.className,
      ]),
    ).toEqual([
      ["P", "rounded-[6px] bg-ground px-[0.4em] py-[0.2em] font-mono text-[0.85em]"],
      ["H2", "rounded-[6px] bg-ground px-[0.2em] py-0 font-mono text-[1em]"],
      ["PRE", ""],
    ]);
    expect([...container.querySelectorAll("pre")].map((pre) => pre.className)).toEqual([
      "overflow-x-auto rounded-[6px] bg-ground p-[16px] font-mono text-[0.85em] leading-[1.45]",
    ]);
    expect(container.querySelector("pre")?.textContent).toBe("const a = 1;");
    expect([...container.querySelectorAll("blockquote")].map((quote) => quote.className)).toEqual([
      "border-l-[0.25em] border-line pl-[1em] text-muted",
      "border-l-[0.25em] border-line pl-[1em] text-muted",
    ]);
    expect(container.querySelector("hr")?.className).toBe("my-2 border-t-[0.25em] border-line");
  });

  it("字下げで書いたコードも同じ箱に入れ、コードの行の間に空行を増やさない", () => {
    const { container } = render(<MarkdownBlock source={"    one\n      two"} />);

    expect(container.querySelector("pre")?.textContent).toBe("one\n  two");
    expect(container.querySelector("pre")?.className).toBe(
      "overflow-x-auto rounded-[6px] bg-ground p-[16px] font-mono text-[0.85em] leading-[1.45]",
    );
  });

  it("ボードのカードの題名のインラインコードは今までの見た目のままにする", () => {
    const { container } = render(<MarkdownInline source={"題名の `code`"} />);

    expect(container.querySelector("code")?.className).toBe(
      "rounded bg-raised px-1 font-mono text-[12px]",
    );
  });

  it("（US-077）箇条書き・番号付き・タスクのリストが段の印と字下げと項目の余白を持つ", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "- 一\n  - 二\n    - 三\n      - 四\n\n" +
          "3. い\n7. ろ\n   1. は\n   9. に\n      1. ほ\n      2. へ\n\n" +
          "- [ ] 未\n- [x] 済"
        }
      />,
    );
    const lists = [...container.querySelectorAll("ul, ol")];
    const topLists = [...container.querySelector(":scope > div")!.children].filter(
      (element) => element.tagName === "UL" || element.tagName === "OL",
    );
    const items = [...container.querySelectorAll("li")];

    expect(items.map((item) => item.getAttribute("data-marker"))).toEqual([
      "•",
      "◦",
      "▪",
      "▪",
      "3.",
      "4.",
      "i.",
      "ii.",
      "a.",
      "b.",
      "☐",
      "☑",
    ]);
    expect(
      items.filter((item) => item.querySelector("ul, ol") === null).map((item) => item.textContent),
    ).toEqual(["四", "い", "は", "ほ", "へ", "未", "済"]);
    expect(
      topLists.map((list) => [list.tagName, list.getAttribute("start"), list.className]),
    ).toEqual([
      ["UL", null, "m-0 list-none p-0 [&>li+li]:mt-[0.25em]"],
      ["OL", "3", "m-0 list-none p-0 [&>li+li]:mt-[0.25em]"],
      ["UL", null, "m-0 list-none p-0 [&>li+li]:mt-[0.25em]"],
    ]);
    expect(new Set(lists.map((list) => list.className))).toEqual(
      new Set(["m-0 list-none p-0 [&>li+li]:mt-[0.25em]"]),
    );
    expect(new Set(items.map((item) => item.className))).toEqual(
      new Set([
        "relative pl-[2em] before:absolute before:right-[calc(100%_-_2em)] before:whitespace-nowrap before:pr-[0.35em] before:content-[attr(data-marker)]",
      ]),
    );
  });

  it("（US-077）表のすべてのセルに 4 辺の線と余白を付け、見出しは中央・本文は左に揃え、揃えの指定を列に当て、本文の 2 行目から 1 行おきに薄い地色を重ねる", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "| 左 | 中央 | 右 | 余り |\n" +
          "| :--- | :---: | ---: | --- |\n" +
          "| 一 | 二 | 三 |\n" +
          "| 四 | 五 | 六 | 七 |\n" +
          "| 八 | 九 | 十 | 十一 |"
        }
      />,
    );
    const table = container.querySelector("table")!;
    const head = [...container.querySelectorAll("th")];
    const rows = [...container.querySelectorAll("tbody tr")].map((row) => [
      ...row.querySelectorAll("td"),
    ]);

    expect(table.className).toBe("my-1 max-w-full border-collapse");
    expect(head.map((cell) => cell.className)).toEqual([
      "border border-line px-[13px] py-[6px] align-middle tabular-nums font-bold text-center",
      "border border-line px-[13px] py-[6px] align-middle tabular-nums font-bold text-center",
      "border border-line px-[13px] py-[6px] align-middle tabular-nums font-bold text-center",
      "border border-line px-[13px] py-[6px] align-middle tabular-nums font-bold text-center",
    ]);
    expect(head.map((cell) => [cell.textContent, cell.style.textAlign])).toEqual([
      ["左", "left"],
      ["中央", "center"],
      ["右", "right"],
      ["余り", ""],
    ]);
    expect(
      rows.map((cells) => ({
        texts: cells.map((cell) => cell.textContent),
        classes: new Set(cells.map((cell) => cell.className)),
        aligns: cells.map((cell) => cell.style.textAlign),
        stripe: cells[0].closest("tr")!.style.backgroundColor,
      })),
    ).toEqual([
      {
        texts: ["一", "二", "三", ""],
        classes: new Set([
          "border border-line px-[13px] py-[6px] align-middle tabular-nums text-left",
        ]),
        aligns: ["left", "center", "right", ""],
        stripe: "",
      },
      {
        texts: ["四", "五", "六", "七"],
        classes: new Set([
          "border border-line px-[13px] py-[6px] align-middle tabular-nums text-left",
        ]),
        aligns: ["left", "center", "right", ""],
        stripe: "color-mix(in srgb, var(--color-ink) 3.5%, transparent)",
      },
      {
        texts: ["八", "九", "十", "十一"],
        classes: new Set([
          "border border-line px-[13px] py-[6px] align-middle tabular-nums text-left",
        ]),
        aligns: ["left", "center", "right", ""],
        stripe: "",
      },
    ]);
  });
});
