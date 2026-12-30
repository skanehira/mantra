import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { diagramImageUrl } from "../lib/files/markdown-mermaid";
import { foldDisplay, parseFolds } from "../lib/files/markdown-fold";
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
  it("（US-077）許可した HTML のタグと属性だけを要素として描き、style と on で始まる属性を落とし、表に無いタグは文字のまま出す", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          '前 <kbd>Ctrl</kbd> <sub>下</sub> <sup>上</sup><br><a href="https://example.com" onclick="x" style="color:red" target="_blank">リンク</a> <b style="color:red" onclick="x" class="c" id="i">太</b> 後\n\n' +
          '<div align="center">中央</div>\n\n<table><tr><td>素</td></tr></table>\n\n<script>alert(2)</script>'
        }
      />,
    );

    expect({
      kbd: container.querySelector("kbd")?.textContent,
      sub: container.querySelector("sub")?.textContent,
      sup: container.querySelector("sup")?.textContent,
      br: container.querySelectorAll("br").length,
    }).toEqual({ kbd: "Ctrl", sub: "下", sup: "上", br: 1 });
    const link = container.querySelector("a")!;
    expect([
      link.getAttribute("href"),
      link.getAttribute("onclick"),
      link.getAttribute("style"),
      link.getAttribute("target"),
      link.textContent,
    ]).toEqual(["https://example.com", null, null, null, "リンク"]);
    const bold = container.querySelector("b")!;
    expect([
      bold.getAttribute("onclick"),
      bold.getAttribute("style"),
      bold.getAttribute("id"),
      bold.textContent,
    ]).toEqual([null, null, null, "太"]);
    const center = [...container.querySelectorAll("div")].find(
      (element) => element.style.textAlign === "center",
    )!;
    expect(center.textContent).toBe("中央");
    expect(container.querySelectorAll("table, script")).toHaveLength(0);
    expect(container.textContent).toContain("<table><tr><td>素</td></tr></table>");
    expect(container.textContent).toContain("<script>alert(2)</script>");
  });

  it("表では属性のない br で改行し、コードやエスケープしたタグは文字で出す", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          '前<br>後\n\n| 上<br/>下 |\n| --- |\n| **一<br>二**<br />三 |\n| `<br>` \\<br> <br title="説明"> |'
        }
      />,
    );

    expect(container.querySelector("p")?.textContent).toBe("前後");
    expect(container.querySelectorAll("p br")).toHaveLength(1);
    expect(container.querySelector("th")?.innerHTML).toBe("上<br>下");
    const [body, literal] = container.querySelectorAll("td");
    expect(body.innerHTML).toBe('<strong class="font-semibold">一<br>二</strong><br>三');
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
    expect(container.querySelector("li strong")?.className).toBe("font-semibold");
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
      undefined,
      ["後", "表"],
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
      undefined,
      ["後", "表"],
    );
  });

  it("（US-077）動画の URL は段落の下と表のセルで video を自動で繰り返し再生し、画像は img で出す", () => {
    const settled = vi.fn();
    const opened = vi.fn();
    const { container } = render(
      <MarkdownBlock
        source={
          "変更前 ![動画](/tmp/block-spin.webm) 変更後 ![画像](https://example.com/after.png)\n\n" +
          "| 画面 |\n| --- |\n| ![表動画](/tmp/cell-spin.mp4) |"
        }
        images={{ base: null, onSettled: settled, onOpen: opened, ...failureRecord() }}
      />,
    );
    const paragraph = [...container.querySelectorAll("p")].find((p) =>
      p.textContent?.startsWith("変更前"),
    )!;
    const row = paragraph.nextElementSibling!;
    const video = row.querySelector("video")!;
    const image = row.querySelector("img")!;
    const cellVideo = container.querySelector<HTMLVideoElement>("td video")!;
    const shown = {
      rowVideo: {
        src: video.getAttribute("src"),
        autoplay: video.autoplay,
        loop: video.loop,
        muted: video.muted,
        playsInline: video.playsInline,
        controls: video.controls,
      },
      rowImage: { src: image.getAttribute("src"), alt: image.alt },
      cellVideo: {
        src: cellVideo.getAttribute("src"),
        controls: cellVideo.controls,
      },
    };
    act(() => {
      fireEvent.loadedMetadata(cellVideo);
    });
    const cellLoaded = container.querySelector("td")?.textContent;
    act(() => {
      fireEvent.doubleClick(cellVideo);
    });
    const openCall = opened.mock.calls.at(-1);
    act(() => {
      fireEvent.error(video);
    });

    expect({
      shown,
      cellLoaded,
      openCall,
      rowMissing: row.textContent,
      settled: settled.mock.calls.length,
    }).toEqual({
      shown: {
        rowVideo: {
          src: `/api/local-images?path=${encodeURIComponent("/tmp/block-spin.webm")}`,
          autoplay: true,
          loop: true,
          muted: true,
          playsInline: true,
          controls: false,
        },
        rowImage: { src: "https://example.com/after.png", alt: "画像" },
        cellVideo: {
          src: `/api/local-images?path=${encodeURIComponent("/tmp/cell-spin.mp4")}`,
          controls: false,
        },
      },
      cellLoaded: "",
      openCall: [
        [
          `/api/local-images?path=${encodeURIComponent("/tmp/block-spin.webm")}`,
          "https://example.com/after.png",
          `/api/local-images?path=${encodeURIComponent("/tmp/cell-spin.mp4")}`,
        ],
        2,
        undefined,
        ["動画", "画像", "表動画"],
      ],
      rowMissing: "画像が見つかりません",
      settled: 2,
    });
  });

  it("（US-077）外部の動画の URL は読み込まず、段落の下の枠に「外部の動画は再生できません」を出し、表のセルには代わりの文を残し、画像を開くときは並べない", () => {
    const opened = vi.fn();
    const { container } = render(
      <MarkdownBlock
        source={
          "前 ![外の動画](https://example.com/spin.webm) ![画像](/tmp/after.png) 後\n\n" +
          "| 画面 |\n| --- |\n| ![外のセル動画](https://example.com/cell.mp4) |"
        }
        images={{ base: null, onSettled: () => {}, onOpen: opened, ...failureRecord() }}
      />,
    );
    const paragraph = [...container.querySelectorAll("p")].find((p) =>
      p.textContent?.startsWith("前"),
    )!;
    const row = paragraph.nextElementSibling!;
    act(() => {
      fireEvent.doubleClick(row.querySelector('img[alt="画像"]')!);
    });

    expect({
      row: row.textContent,
      media: [...container.querySelectorAll("video, img[src]")].map((element) =>
        element.getAttribute("src"),
      ),
      cell: container.querySelector("td")?.textContent,
      opened: opened.mock.calls,
    }).toEqual({
      row: "外部の動画は再生できません",
      media: [`/api/local-images?path=${encodeURIComponent("/tmp/after.png")}`],
      cell: "[画像: 外のセル動画]",
      opened: [
        [
          [`/api/local-images?path=${encodeURIComponent("/tmp/after.png")}`],
          0,
          undefined,
          ["画像"],
        ],
      ],
    });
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
      "whitespace-pre-wrap text-[2em] leading-[1.25] font-semibold [overflow-wrap:break-word] border-b border-line pb-[0.3em]",
      "whitespace-pre-wrap text-[1.5em] leading-[1.25] font-semibold [overflow-wrap:break-word] border-b border-line pb-[0.3em]",
      "whitespace-pre-wrap text-[1.25em] leading-[1.25] font-semibold [overflow-wrap:break-word]",
      "whitespace-pre-wrap text-[1em] leading-[1.25] font-semibold [overflow-wrap:break-word]",
      "whitespace-pre-wrap text-[0.875em] leading-[1.25] font-semibold [overflow-wrap:break-word]",
      "whitespace-pre-wrap text-[0.85em] leading-[1.25] font-semibold [overflow-wrap:break-word] text-muted",
    ]);
    expect(
      [...container.querySelectorAll("code")].map((code) => [
        code.parentElement?.tagName,
        code.className,
      ]),
    ).toEqual([
      ["P", "rounded-[6px] bg-ground px-[0.4em] py-[0.2em] font-mono text-[0.85em] leading-[1.5]"],
      ["H2", "rounded-[6px] bg-ground px-[0.2em] py-0 font-mono text-[1em] leading-[inherit]"],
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
    expect(container.querySelector("hr")?.className).toBe("border-t-[0.25em] border-line");
  });

  it("字下げで書いたコードも同じ箱に入れ、コードの行の間に空行を増やさない", () => {
    const { container } = render(<MarkdownBlock source={"    one\n      two"} />);

    expect(container.querySelector("pre")?.textContent).toBe("one\n  two");
    expect(container.querySelector("pre")?.className).toBe(
      "overflow-x-auto rounded-[6px] bg-ground p-[16px] font-mono text-[0.85em] leading-[1.45]",
    );
  });

  it("ボードのカードの題名のインラインコードは今までの見た目のままにする", () => {
    const { container } = render(<MarkdownInline source={"題名の **太字** と `code`"} />);

    expect(container.querySelector("code")?.className).toBe(
      "rounded bg-raised px-1 font-mono text-[12px]",
    );
    expect(container.querySelector("strong")?.className).toBe("");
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
      null,
      null,
    ]);
    expect(
      [...container.querySelectorAll("li input[type='checkbox']")].map((box) => {
        const input = box as HTMLInputElement;
        return [input.disabled, input.checked, input.style.accentColor];
      }),
    ).toEqual([
      [true, false, "var(--color-accent)"],
      [true, true, "var(--color-accent)"],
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
    expect(new Set(items.map((item) => item.className))).toEqual(new Set(["relative pl-[2em]"]));
    expect(
      new Set(
        items.map(
          (item) => item.querySelector<HTMLElement>("[data-list-marker]")?.className ?? null,
        ),
      ),
    ).toEqual(
      new Set([
        "inline-block box-border whitespace-nowrap text-right [font-size:var(--md-body-size,1em)] ml-[-2em] w-[2em] pr-[0.78125em]",
        "inline-block box-border whitespace-nowrap text-right [font-size:var(--md-body-size,1em)] ml-[-2em] w-[2em] pr-[0.71875em]",
        "inline-block box-border whitespace-nowrap text-right [font-size:var(--md-body-size,1em)] ml-[-2em] w-[2em] pr-[0.375em] before:content-[attr(data-marker)]",
        "inline-block box-border whitespace-nowrap text-left [font-size:var(--md-body-size,1em)] ml-[-2em] w-[calc(0.8em+13px)] pl-[0.6em]",
      ]),
    );
    expect(
      [...container.querySelectorAll("[data-list-marker] > span")].map((shape) => shape.className),
    ).toEqual([
      "inline-block align-middle box-border h-[0.3125em] w-[0.3125em] rounded-full bg-current",
      "inline-block align-middle box-border h-[0.4375em] w-[0.4375em] rounded-full border border-current",
      "inline-block align-middle box-border h-[0.3125em] w-[0.3125em] bg-current",
      "inline-block align-middle box-border h-[0.3125em] w-[0.3125em] bg-current",
    ]);
  });

  it("（US-077）コードブロック・表・引用・入れ子のリストで始まる項目の印は、最初のブロックの最初の行に合わせた位置と組版の箱に置く", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "- ```\n  fence\n  ```\n\n" +
          "*     code\n\n" +
          "+ | head |\n  | --- |\n  | cell |\n\n" +
          "- > quote\n\n" +
          "* - nested\n\n" +
          "+ > # quoted heading\n\n" +
          "1. ```\n   numbered\n   ```"
        }
      />,
    );
    const topItems = [...container.querySelector(":scope > div")!.children].flatMap((element) =>
      element.tagName === "UL" || element.tagName === "OL" ? [...element.children] : [],
    );
    expect(topItems.map((item) => item.firstElementChild?.className)).toEqual([
      "absolute left-0 whitespace-nowrap top-0 h-[16px] leading-[16px] font-mono",
      "absolute left-0 whitespace-nowrap top-[16px] font-mono text-[0.85em] leading-[1.45]",
      "absolute left-0 whitespace-nowrap top-[0.5px]",
      "absolute left-0 whitespace-nowrap top-0",
      "absolute left-0 whitespace-nowrap top-0",
      "absolute left-0 whitespace-nowrap top-0 text-[2em] leading-[1.25]",
      "absolute left-0 whitespace-nowrap top-0 h-[16px] leading-[16px] font-mono",
    ]);
    const bulletMarker =
      "inline-block box-border whitespace-nowrap text-right [font-size:var(--md-body-size,1em)] w-[2em] pr-[0.78125em] leading-[0]";
    expect(
      topItems.map(
        (item) => item.querySelector<HTMLElement>("[data-list-marker]")?.className ?? null,
      ),
    ).toEqual([
      bulletMarker,
      bulletMarker,
      bulletMarker,
      bulletMarker,
      bulletMarker,
      bulletMarker,
      "inline-block box-border whitespace-nowrap text-right [font-size:var(--md-body-size,1em)] w-[2em] pr-[0.375em] before:content-[attr(data-marker)] leading-[0]",
    ]);
    expect(topItems[2]!.firstElementChild?.firstElementChild?.className).toBe(
      "inline-block h-[calc(13px+1lh)] w-0 align-middle",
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

    expect(table.className).toBe("max-w-full border-collapse");
    expect(head.map((cell) => cell.className)).toEqual([
      "border border-line px-[13px] py-[6px] align-middle tabular-nums font-semibold text-center",
      "border border-line px-[13px] py-[6px] align-middle tabular-nums font-semibold text-center",
      "border border-line px-[13px] py-[6px] align-middle tabular-nums font-semibold text-center",
      "border border-line px-[13px] py-[6px] align-middle tabular-nums font-semibold text-center",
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
  const two = "calc(2 * var(--md-body-size, 1em))";
  const four = "calc(4 * var(--md-body-size, 1em))";
  it.each([
    {
      label: "箇条書きのリストの後ろ",
      source: "- 一\n- 二\n\n| a |\n| --- |\n| b |",
      marginLeft: two,
    },
    {
      label: "入れ子のリストの後ろ",
      source: "- 親\n  - 子\n\n| a |\n| --- |\n| b |",
      marginLeft: four,
    },
    {
      label: "タスクのリストの後ろ",
      source: "- [ ] 未\n\n| a |\n| --- |\n| b |",
      marginLeft: two,
    },
    {
      label: "引用の中のリストの後ろ",
      source: "> - 項目\n>\n> | a |\n> | --- |\n> | b |",
      marginLeft: two,
    },
    {
      label: "リストの項目の中の入れ子のリストの後ろ",
      source: "- 親\n  - 子\n\n  | a |\n  | --- |\n  | b |",
      marginLeft: two,
    },
    {
      label: "リストの項目の中の段落の直後",
      source: "- 手順\n\n  | a |\n  | --- |\n  | b |",
      marginLeft: "",
    },
    {
      label: "段落の直後",
      source: "段落\n\n| a |\n| --- |\n| b |",
      marginLeft: "",
    },
    {
      label: "別の引用に分かれた表",
      source: "> - 項目\n\n> | a |\n> | --- |\n> | b |",
      marginLeft: "",
    },
  ])(
    "リストの項目の直後にある表は、$label のとき字下げの分だけ左の余白を取り、最大の幅をその分狭める",
    ({ source, marginLeft }) => {
      const { container } = render(<MarkdownBlock source={source} />);
      const table = container.querySelector("table")!;

      expect({
        marginLeft: table.style.marginLeft,
        maxWidth: table.style.maxWidth,
      }).toEqual({
        marginLeft,
        maxWidth: marginLeft ? `calc(100% - ${marginLeft})` : "",
      });
    },
  );
});

describe("部品のウィンドウの Markdown の余白と見出しと文字参照と絵文字", () => {
  const margins = (element: Element) => {
    const style = (element as HTMLElement).style;
    return [style.marginTop, style.marginBottom];
  };
  const one = "calc(1 * var(--md-body-size, 1em))";
  const oneAndHalf = "calc(1.5 * var(--md-body-size, 1em))";

  it("（US-077）見出しは上に 1.5em 下に 1em、段落・引用・リスト・表・コードの囲みは下に 1em、横線は上下に 1.5em の余白を付け、最初と最後のブロックと引用の中の最初と最後のブロックには余白を付けない", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "# 見出し\n\n段落\n\n> 引用1\n>\n> 引用2\n\n---\n\n- 一\n\n- 二\n\n| a |\n| --- |\n| b |\n\n```\ncode\n```"
        }
      />,
    );
    const root = container.firstElementChild!;
    const [heading, paragraph, quote, rule, list, table, code] = [...root.children];

    expect([heading, paragraph, quote, rule, list, table, code].map(margins)).toEqual([
      ["0px", one],
      ["0px", one],
      ["0px", one],
      [oneAndHalf, oneAndHalf],
      ["0px", one],
      ["0px", one],
      ["0px", "0px"],
    ]);
    expect([...quote.querySelectorAll("p")].map(margins)).toEqual([
      ["0px", one],
      ["0px", "0px"],
    ]);
    expect(list.className).toContain("[&>li+li]:mt-[calc(1*var(--md-body-size,1em))]");
  });

  it("（US-077）入れ子のリストの上下には余白を付けず、項目の中の 2 つ目以降の段落の上と項目の間に空行があるリストの項目の間には 1em の余白を付ける", () => {
    const nested = render(<MarkdownBlock source={"- 親\n  - 子"} />);
    const nestedList = nested.container.querySelector("ul ul")!;
    expect(margins(nestedList)).toEqual(["0px", "0px"]);
    expect(nested.container.querySelector("ul")!.className).toContain("[&>li+li]:mt-[0.25em]");

    const loose = render(<MarkdownBlock source={"- 一\n\n  二\n\n- 三"} />);
    const items = [...loose.container.querySelectorAll(":scope > div > ul > li")];
    const paragraphs = [...items[0].querySelectorAll("p")];
    expect(paragraphs.map(margins)).toEqual([
      ["0px", one],
      [one, "0px"],
    ]);
    expect(loose.container.querySelector("ul")!.className).toContain(
      "[&>li+li]:mt-[calc(1*var(--md-body-size,1em))]",
    );
  });

  it("（US-077）複数行の Setext 見出しはすべての行が見出しの大きさになり、改行を保つ", () => {
    const { container } = render(<MarkdownBlock source={"一行目\n二行目\n==="} />);
    const heading = container.querySelector("h1")!;

    expect(heading.textContent).toBe("一行目\n二行目");
    expect(heading.className).toContain("whitespace-pre-wrap");
    expect(heading.className).toContain("text-[2em]");
    expect(heading.className).toContain("font-semibold");
  });

  it("（US-077）見出しの中の画像・改行・HTML・文字参照・絵文字は本文と同じに描かれる", () => {
    const { container } = render(
      <MarkdownBlock source={"# 題 &amp; :tada: <kbd>K</kbd> ![図](https://e/a.png)"} />,
    );
    const heading = container.querySelector("h1")!;

    expect(heading.textContent).toBe("題 & 🎉 K [画像: 図]");
    expect(heading.querySelector("kbd")?.textContent).toBe("K");
  });

  it("（US-077）文字参照は文字にし、一覧に無い名前は文字のまま残し、絵文字のショートコードはコードとエスケープの外だけ絵文字にする", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "前 &amp; &#39; &#x1F600; &notaname; :tada: (:tada:) :TADA: :not_emoji:\n\n`:tada:` \\:tada:"
        }
      />,
    );
    const [first, second] = container.querySelectorAll("p");

    expect(first.textContent).toBe("前 & ' 😀 &notaname; 🎉 (🎉) :TADA: :not_emoji:");
    expect(second.textContent).toBe(":tada: :tada:");
  });

  it("（US-077）HTML の img は描画せず、タグを含めて文字のまま出す", () => {
    const { container } = render(
      <MarkdownBlock source={'前 <img src="https://example.com/gone.png" alt="図"> 後'} />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe('前 <img src="https://example.com/gone.png" alt="図"> 後');
  });

  it("（US-077）対応しない開きタグはタグを含めて文字のまま残す", () => {
    const { container } = render(<MarkdownBlock source={"前 <kbd>K 後"} />);

    expect(container.querySelector("kbd")).toBeNull();
    expect(container.textContent).toBe("前 <kbd>K 後");
  });
});

describe("部品のウィンドウの Markdown の折りたたみの余白と summary の見出し", () => {
  const one = "calc(1 * var(--md-body-size, 1em))";
  const margins = (element: Element) => {
    const style = (element as HTMLElement).style;
    return [style.marginTop, style.marginBottom];
  };
  const foldBlock = (source: string, open: boolean) => {
    const lines = source.split("\n");
    const folds = parseFolds(lines);
    const states = new Map(folds.map((fold) => [fold.key, open]));
    const shown = foldDisplay(lines, folds, states);
    return <MarkdownBlock source={shown.source} headings={shown.headings} states={states} />;
  };

  it("（US-077）折りたたみの前後に余白を付け、閉じたときは見出しの後ろ、開いたときは中身の最後の後ろに details の下の余白を付ける", () => {
    const source = "前\n\n<details>\n<summary>見出し</summary>\n中\n</details>\n\n後";
    const closed = render(foldBlock(source, false));
    const [before, button, after] = [...closed.container.firstElementChild!.children];
    expect([before, button, after].map(margins)).toEqual([
      ["0px", one],
      ["0px", one],
      ["0px", "0px"],
    ]);

    const opened = render(foldBlock(source, true));
    const [beforeOpen, buttonOpen, middle, afterOpen] = [
      ...opened.container.firstElementChild!.children,
    ];
    expect([beforeOpen, buttonOpen, middle, afterOpen].map(margins)).toEqual([
      ["0px", one],
      ["0px", "0px"],
      ["0px", one],
      ["0px", "0px"],
    ]);

    const last = render(
      foldBlock("<details open>\n<summary>見出し</summary>\n中\n</details>", true),
    );
    const inner = last.container.querySelector("p")!;
    expect(margins(inner)).toEqual(["0px", "0px"]);
  });

  it("（US-077）閉じタグの無い自己終了の書式はタグの文字のまま出し、後続に装飾を広げない", () => {
    const { container } = render(
      <MarkdownBlock source={'前 <b/> 後\n\n<div align="center"/>\n中央'} />,
    );
    expect(container.querySelector("p")?.textContent).toBe("前 <b/> 後");
    expect(container.textContent).toBe('前 <b/> 後<div align="center"/>中央');
    expect(container.querySelector("b")).toBeNull();
    expect(
      [...container.querySelectorAll("div")].some((div) => div.style.textAlign === "center"),
    ).toBe(false);
  });

  it("（US-077）summary の中の見出しは見出しとして行の中に並べ、下線と下の余白を付けない", () => {
    const { container } = render(
      foldBlock("<details>\n<summary><h2>題</h2></summary>\n中\n</details>\n\n後", false),
    );
    const button = container.querySelector("button")!;
    const heading = button.querySelector("h2")!;

    expect([button.textContent, button.textContent?.includes("<h2>")]).toEqual(["▸題", false]);
    expect([heading.textContent, heading.className.includes("text-[1.5em]")]).toEqual(["題", true]);
    expect(heading.className).toContain("inline");
    expect(heading.className).not.toContain("border-b");
    expect(heading.className).not.toContain("pb-[0.3em]");
    expect(button.style.marginBottom).toBe(one);
  });

  it("（US-077）summary のラベルは文字参照と許可タグと強調と絵文字をインラインとして描く", () => {
    const entity = render(
      foldBlock("<details>\n<summary><h2>A &amp; B</h2></summary>\n中\n</details>", false),
    );
    const entityHeading = entity.container.querySelector("button h2")!;
    expect(entityHeading.textContent).toBe("A & B");
    expect(entityHeading.className).toContain("inline");

    const tag = render(foldBlock("<details>\n<summary><b>太</b></summary>\n中\n</details>", false));
    const tagButton = tag.container.querySelector("button")!;
    expect([tagButton.textContent, tagButton.querySelector("b")?.textContent]).toEqual([
      "▸太",
      "太",
    ]);

    const emphasis = render(
      foldBlock("<details>\n<summary><h2>*太*</h2></summary>\n中\n</details>", false),
    );
    const emphasisHeading = emphasis.container.querySelector("button h2")!;
    expect([emphasisHeading.textContent, emphasisHeading.querySelector("em")?.textContent]).toEqual(
      ["太", "太"],
    );

    const emoji = render(
      foldBlock("<details>\n<summary><h2>:tada:</h2></summary>\n中\n</details>", false),
    );
    expect(emoji.container.querySelector("button h2")?.textContent).toBe("🎉");
  });
});

describe("部品のウィンドウの Markdown の画像の並び", () => {
  it("入れ子のリストと引用の中では段落の文の頭にそろえ、地の文では左に余白を取る", () => {
    const { container } = render(
      <MarkdownBlock
        source={
          "前\n\n![外の画像](https://a.test/out.png)\n\n- 親\n  - [リンク](https://example.com/) と ![入れ子の画像](https://a.test/in.png)\n\n> ![引用の画像](https://a.test/quote.png)"
        }
      />,
    );
    const rows = [...container.querySelectorAll<HTMLElement>("div")].filter((element) =>
      element.className.includes("overflow-x-auto overflow-y-hidden pt-1 pb-2"),
    );
    expect(
      rows.map((row) => (row.className.split(" ").includes("pl-0") ? "pl-0" : "pl-4")),
    ).toEqual(["pl-4", "pl-0", "pl-0"]);
  });

  it("タスクのリストの項目の画像の並びは、チェックボックスの右にそろえる", () => {
    const { container } = render(
      <MarkdownBlock source={"- [ ] 未 ![タスクの画像](https://a.test/task.png)"} />,
    );
    const row = [...container.querySelectorAll<HTMLElement>("div")].find((element) =>
      element.className.includes("overflow-x-auto overflow-y-hidden pt-1 pb-2"),
    )!;
    expect({
      className: row.className.split(" ").filter((name) => name === "pl-0" || name === "pl-4"),
      position: row.style.position,
      left: row.style.left,
    }).toEqual({ className: ["pl-0"], position: "relative", left: "calc(13px - 1.2em)" });
  });
});
