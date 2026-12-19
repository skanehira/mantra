import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { diagramImageUrl } from "../lib/files/markdown-mermaid";
import { DiagramRenderer, MarkdownBlock, MarkdownInline } from "./MarkdownBlock";

afterEach(() => cleanup());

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
  it("許可した HTML は要素として出し、スクリプトと許可のない属性を取り除く", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          '前 <kbd>Ctrl</kbd> 後\n\n<img src="https://e.com/a.png" onerror="alert(1)"><script>alert(2)</script>'
        }
      />,
    );

    expect(container.querySelector("kbd")?.textContent).toBe("Ctrl");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")?.getAttribute("onerror")).toBeNull();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://e.com/a.png");
    expect(container.textContent).not.toContain("alert(2)");
  });

  it("表のセルでは属性のない br で改行し、コードやエスケープしたタグと属性のある br は文字で出す", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          '前<br>後\n\n| 上<br/>下 |\n| --- |\n| **一<br>二**<br />三 |\n| `<br>` \\<br> <br title="説明"> |'
        }
      />,
    );

    expect(container.querySelector("p")?.textContent).toBe("前後");
    expect(container.querySelector("th")?.textContent).toBe("上下");
    const [body, literal] = container.querySelectorAll("td");
    expect(body.querySelector("strong")?.textContent).toBe("一二");
    expect(body.textContent).toBe("一二三");
    expect(body.querySelectorAll("br")).toHaveLength(2);
    expect(literal.textContent).toBe('<br> <br> <br title="説明">');
  });

  it("カードの題名などの inline 表示は見出しを強い文字にし、リスト・引用・表・コード・Mermaid の段を作らない", () => {
    const heading = render(<MarkdownInline source="# 題名" />);
    expect(heading.container.querySelector("h1")).toBeNull();
    expect(heading.container.querySelector("strong")?.textContent).toBe("題名");
    cleanup();
    const list = render(<MarkdownInline source="- 項目" />);
    expect(list.container.querySelector("ul, li")).toBeNull();
    expect(list.container.textContent).toBe("- 項目");
    cleanup();
    const quote = render(<MarkdownInline source="> 引用" />);
    expect(quote.container.querySelector("blockquote")).toBeNull();
    expect(quote.container.textContent).toBe("> 引用");
    cleanup();
    const table = render(<MarkdownInline source="| a | b |" />);
    expect(table.container.querySelector("table")).toBeNull();
    expect(table.container.textContent).toBe("| a | b |");
    cleanup();
    const code = render(<MarkdownInline source="    const a = 1;" />);
    expect(code.container.querySelector("pre")).toBeNull();
    expect(code.container.textContent).toContain("const a = 1;");
    cleanup();
    const mermaid = render(<MarkdownInline source={"```mermaid\ngraph TD\n```"} />);
    expect(mermaid.container.querySelector("pre, svg, .md-mermaid")).toBeNull();
    expect(mermaid.container.textContent).toContain("graph TD");
    cleanup();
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

  it("画像の記法は基準が無ければ「[画像: <代わりの文>]」と出し、`3.` から始まる番号付きのリストは「3.」から数える", () => {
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

  it("直接書いた URL とリンクと参照定義を扱い、メールのアドレスや www. のアドレスはリンクにしない", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "PR は https://example.com/a に、詳細は <https://example.com/b> に、" +
          "連絡は a@example.com へ、www.example.com も見る。[説明](https://example.com/c) と " +
          "![図](https://example.com/d.png) です\n\n[参照]: https://example.com/e"
        }
      />,
    );

    expect(
      [...container.querySelectorAll('[role="link"]')].map((link) => link.textContent),
    ).toEqual(["https://example.com/a", "https://example.com/b", "説明"]);
    expect(container.textContent).toContain("連絡は a@example.com へ、www.example.com も見る。");
    expect(
      [...container.querySelectorAll('[role="link"]')].some((link) =>
        /@|www\./.test(link.textContent ?? ""),
      ),
    ).toBe(false);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://example.com/d.png");
    expect(container.textContent).not.toContain("example.com/e");
  });

  it("検索の語は、リンクの外の URL・コードの囲み・許可した HTML の文字でも sel の地で示される", () => {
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
      ["SECTION", "shop"],
    ]);
    expect(container.querySelectorAll("section")).toHaveLength(1);
  });

  it("（US-077）部品のウィンドウで描く Markdown でも、画像は書いた位置に出て、読み込みの結果で測り直し、ダブルクリックでモーダルに出す", () => {
    const shownWhenSettled: (string | null)[] = [];
    const settled = vi.fn(() => {
      shownWhenSettled.push(document.querySelector(".md-image-missing")?.textContent ?? null);
    });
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
    const frames = [...container.querySelectorAll("img")];

    expect(
      frames.map((image) => [
        image.alt,
        image.getAttribute("src"),
        image.getAttribute("referrerpolicy"),
      ]),
    ).toEqual([
      ["前", `/api/local-images?path=${encodeURIComponent("/tmp/before.png")}`, null],
      ["後", "https://example.com/after.png", "no-referrer"],
      ["表", `/api/local-images?path=${encodeURIComponent("/tmp/cell.png")}`, null],
    ]);
    expect(paragraph.querySelectorAll("img")).toHaveLength(2);

    act(() => {
      fireEvent.error(frames[0]);
    });
    expect(paragraph.querySelector(".md-image-missing")?.textContent).toBe(
      "画像が見つかりません 前",
    );
    expect(shownWhenSettled).toEqual(["画像が見つかりません 前"]);
    expect(paragraph.querySelectorAll("img")).toHaveLength(1);

    act(() => {
      fireEvent.load(frames[2]);
    });
    expect(container.querySelector("td")?.textContent).toBe("");

    act(() => {
      fireEvent.doubleClick(frames[1]);
    });
    expect(opened).toHaveBeenLastCalledWith(
      [
        "https://example.com/after.png",
        `/api/local-images?path=${encodeURIComponent("/tmp/cell.png")}`,
      ],
      0,
    );

    act(() => {
      fireEvent.doubleClick(frames[2]);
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
      blocks: [...again.container.querySelectorAll(".md-image-missing")].map(
        (item) => item.textContent,
      ),
    }).toEqual({
      sources: [],
      blocks: ["画像が見つかりません 前", "画像が見つかりません セル"],
    });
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
        diagrams: [...container.querySelectorAll(".md-mermaid img")].map((image) =>
          image.getAttribute("src"),
        ),
        code: [...container.querySelectorAll("pre")].map((pre) => pre.textContent),
      }).toEqual({ diagrams: [diagramImageUrl(svgs["graph TD"])], code: ["graph LR"] });
    });

    it("図はウィンドウの高さの半分に収まるように縮め、描き終えた図からモーダルに出す", async () => {
      const opened = vi.fn();
      const settled = vi.fn();
      const { container } = await show(
        "```mermaid\ngraph TD\n```\n\n```mermaid\ngraph ??\n```\n\n```mermaid\ngraph LR\n```",
        opened,
        settled,
      );
      const buttons = [...container.querySelectorAll(".md-mermaid-button")];
      const [tall, wide] = [...container.querySelectorAll(".md-mermaid img")] as HTMLImageElement[];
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
      expect(buttons).toHaveLength(2);
    });

    it("引用の中の図とリストの項目の中の図も、描き終えるとかたまりの図をその図からモーダルに出す", async () => {
      const opened = vi.fn();
      const { container } = await show(
        "```mermaid\ngraph TD\n```\n\n> ```mermaid\n> graph TB\n>   A-->B\n> ```\n\n- item\n\n  ```mermaid\n  graph BT\n  A-->B\n  ```",
        opened,
      );
      const buttons = [...container.querySelectorAll(".md-mermaid-button")];
      act(() => {
        fireEvent.doubleClick(buttons[1]);
      });
      act(() => {
        fireEvent.doubleClick(buttons[2]);
      });

      const urls = [svgs["graph TD"], svgs["graph TB\n  A-->B"], svgs["graph BT\nA-->B"]].map(
        diagramImageUrl,
      );
      expect(opened.mock.calls).toEqual([
        [urls, 1, "diagram"],
        [urls, 2, "diagram"],
      ]);
    });

    it("PC の図は 1 回クリックでモーダルを開かず、ダブルクリックだけで開く", async () => {
      const opened = vi.fn();
      const { container } = await show("```mermaid\ngraph TD\n```", opened);
      const button = container.querySelector<HTMLElement>(".md-mermaid-button")!;
      act(() => {
        fireEvent.click(button);
      });
      expect(opened).not.toHaveBeenCalled();
      act(() => {
        fireEvent.doubleClick(button);
      });
      expect(opened).toHaveBeenCalledTimes(1);
    });
  });
});
