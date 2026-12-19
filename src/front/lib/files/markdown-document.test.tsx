import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { DiagramRenderer, MarkdownBody } from "../../components/MarkdownBody";
import { decodeSourceText, mapTextTokens } from "./markdown-document";

describe("原文の文字との対応", () => {
  it("文字参照は表示した 1 文字を元の &amp; の範囲に対応させる", () => {
    const source = "前 &amp; 後";
    const decoded = decodeSourceText(source);
    expect(decoded.text).toBe("前 & 後");
    expect(decoded.tokens[2]).toEqual({ text: "&", start: 2, end: 7 });
    expect(decoded.tokens.at(-1)).toEqual({ text: "後", start: 8, end: 9 });
  });

  it("バックスラッシュでエスケープした記号は記号とバックスラッシュの範囲を持つ", () => {
    const tokens = mapTextTokens("a \\* b", 0, 6, "a * b");
    expect(tokens.map((token) => [token.text, token.start, token.end])).toEqual([
      ["a", 0, 1],
      [" ", 1, 2],
      ["*", 2, 4],
      [" ", 4, 5],
      ["b", 5, 6],
    ]);
  });
});

function injectMarkdownStyles(): () => void {
  const style = document.createElement("style");
  style.textContent = readFileSync("src/front/styles/markdown.css", "utf8");
  document.head.appendChild(style);
  return () => style.remove();
}

describe("MarkdownBody の表示", () => {
  it("日本語のかぎ括弧を含む強調を太字で表示する", () => {
    const { container } = render(<MarkdownBody source="これは**「重要」**です" />);
    expect(container.querySelector("strong")?.textContent).toBe("「重要」");
    expect(container.textContent).toBe("これは「重要」です");
  });

  it("許可した HTML と文字参照を表示し、スクリプトと許可のない属性を取り除く", () => {
    const { container } = render(
      <MarkdownBody
        source={
          '前 <kbd>Ctrl</kbd> &amp; <a href="https://e.com" onclick="x()">先</a><script>bad()</script><img src="https://e.com/a.png" onerror="x()"> 後'
        }
      />,
    );
    expect(container.querySelector("kbd")?.textContent).toBe("Ctrl");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("span[role=link]")?.getAttribute("onclick")).toBeNull();
    expect(container.querySelector("img")?.getAttribute("onerror")).toBeNull();
    expect(container.querySelector("span[role=link]")?.getAttribute("data-md-link")).toBe(
      "https://e.com",
    );
    expect(container.querySelector("kbd")?.getAttribute("data-source-start")).toBe("2");
  });

  it("許可しない埋め込みやフォーム、任意の属性を取り除き、本文は残す", () => {
    const { container } = render(
      <MarkdownBody
        source={
          '前 <iframe src="https://e.test/embed"></iframe><form><input name="x"></form>' +
          '<style>body{color:red}</style><span id="bad" class="keep" style="color:red" onclick="x()">本文</span>後'
        }
      />,
    );
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("form")).toBeNull();
    expect(container.querySelector("style")).toBeNull();
    expect(container.textContent).toContain("本文");
    const span = [...container.querySelectorAll("span")].find(
      (node) => node.textContent === "本文",
    );
    expect(span?.id).not.toBe("bad");
    expect(span?.getAttribute("style")).toBeNull();
    expect(span?.getAttribute("onclick")).toBeNull();
  });

  it("HTML の表のセルの結合は許可せず、列の幅を各セルの内容に合わせる", () => {
    const removeStyle = injectMarkdownStyles();
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.firstElementChild?.classList.contains("md-table-scroll") ? 300 : 0;
      });
    try {
      const { container } = render(
        <MarkdownBody
          source={
            "<table><tbody>" +
            '<tr><td colspan="2">A</td><td>B</td></tr>' +
            '<tr><td rowspan="2">C</td><td>D</td><td>E</td></tr>' +
            "<tr><td>F</td><td>とても長い備考の文章です</td></tr>" +
            "</tbody></table>"
          }
        />,
      );
      const cells = [...container.querySelectorAll<HTMLTableCellElement>("td")];
      const columns = [...container.querySelectorAll<HTMLElement>("table col")].map((col) =>
        Number.parseFloat(col.style.width),
      );
      const needs = [0.6 * 14 + 28, 12 * 14 + 28, 0.6 * 14 + 28];
      const total = needs.reduce((sum, value) => sum + value, 0);

      expect(cells.map((cell) => [cell.colSpan, cell.rowSpan])).toEqual([
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
      ]);
      expect(parseFloat(container.querySelector("table")!.style.width)).toBeCloseTo(300, 6);
      columns.forEach((column, index) => {
        expect(column).toBeCloseTo((needs[index]! * 299) / total, 6);
      });
    } finally {
      width.mockRestore();
      removeStyle();
    }
  });

  it("会話の箇条書きは入れ子でも項目の文を li に出し、記号の文字を混ぜず GitHub のコメントと同じ字下げと印にする", () => {
    const remove = injectMarkdownStyles();
    try {
      const { container } = render(
        <MarkdownBody variant="comment" source={"- 親の項目\n  - 子の項目\n- 次の項目"} />,
      );
      expect(
        [...container.querySelectorAll("ul > li > ul > li")].map((node) => node.textContent),
      ).toEqual(["子の項目"]);
      expect(container.querySelector("ul ul")?.closest("li")?.textContent).toContain("親の項目");
      expect(container.textContent).not.toContain("•");
      const outer = container.querySelector<HTMLElement>("ul")!;
      const inner = container.querySelector<HTMLElement>("ul ul")!;
      const item = container.querySelector<HTMLElement>("ul li")!;
      expect({
        padding: getComputedStyle(outer).paddingLeft,
        nestedPadding: getComputedStyle(inner).paddingLeft,
        marker: getComputedStyle(outer).listStyleType,
        wrap: getComputedStyle(item).whiteSpace,
      }).toEqual({
        padding: "28px",
        nestedPadding: "28px",
        marker: "disc",
        wrap: "pre-wrap",
      });
    } finally {
      remove();
    }
  });

  it("エスケープや文字参照で書いた記号は強調や取り消し線の区切りにせず、記号を文字として残す", () => {
    const { container } = render(
      <MarkdownBody source={"\\*a\\* \\_b\\_ \\~\\~c\\~\\~ &#42;d&#42; foo\\_bar\\_baz"} />,
    );
    expect(container.querySelector("em")).toBeNull();
    expect(container.querySelector("del")).toBeNull();
    expect(container.querySelector("p")?.textContent).toBe("*a* _b_ ~~c~~ *d* foo_bar_baz");
  });

  it("通常の記号とエスケープした記号の直後の強調は表示する", () => {
    const { container } = render(<MarkdownBody source={"**太字** *斜体* ~~旧~~ \\***後**"} />);
    expect([...container.querySelectorAll("strong")].map((node) => node.textContent)).toEqual([
      "太字",
      "後",
    ]);
    expect(container.querySelector("em")?.textContent).toBe("斜体");
    expect(container.querySelector("del")?.textContent).toBe("旧");
  });

  it("単語の中の `_` は強調の区切りにせず、行頭や約物に接する `_` は強調にする", () => {
    const { container } = render(
      <MarkdownBody
        source={"a_b_c snake_case_name foo__bar__baz\n\n__太字__\n\n_「重要」_\n\n**「太字」**"}
      />,
    );
    const paragraphs = [...container.querySelectorAll("p")].map((node) => node.textContent);
    expect(paragraphs.slice(0, 1)).toEqual(["a_b_c snake_case_name foo__bar__baz"]);
    expect([...container.querySelectorAll("strong")].map((node) => node.textContent)).toEqual([
      "太字",
      "「太字」",
    ]);
    expect(container.querySelector("em")?.textContent).toBe("「重要」");
  });

  it("インライン要素の境目にある改行を捨てず、前後の文字をつなげない", () => {
    const { container } = render(<MarkdownBody source={"**a**\n**b**\n\n`c`\n`d`"} />);
    expect([...container.querySelectorAll("p")].map((node) => node.textContent)).toEqual([
      "a\nb",
      "c\nd",
    ]);
  });

  it("画像を書いた位置に表示し、表のセルの中でも前後の文字と同じ順で出す", () => {
    const { container } = render(
      <MarkdownBody
        source={
          "前 ![図](https://e.com/a.png) 後\n\n| 列 |\n| --- |\n| 中 ![図](https://e.com/b.png) 後 |"
        }
      />,
    );
    const images = screen.getAllByRole("button", { name: "図" });
    expect(images[0].querySelector("img")?.getAttribute("src")).toBe("https://e.com/a.png");
    expect(container.querySelector("p")?.textContent).toBe("前  後");
    expect(container.querySelector("td")?.querySelector("img")?.getAttribute("src")).toBe(
      "https://e.com/b.png",
    );
  });

  it("参照形式の画像は同じ本文の定義があれば表示し、定義がなければ記法のまま残す", () => {
    const { container } = render(
      <MarkdownBody source={"![図][id]\n\n[id]: https://e.com/a.png\n\n![無い][none]"} />,
    );
    expect(container.querySelectorAll("img")).toHaveLength(1);
    expect(container.textContent).toContain("![無い][none]");
  });

  it("未完の Mermaid はコードのまま、閉じたブロックは描画の案内を出す", () => {
    const { container } = render(
      <MarkdownBody source={"```mermaid\ngraph TD\n```\n\n~~~mermaid\ngraph LR"} />,
    );
    expect(container.textContent).toContain("Mermaid の図を描いています");
    expect(container.querySelector("pre")?.textContent).toBe("graph LR");
  });

  it("不正な details タグは文字として残し、コード例のタグもそのまま読める", () => {
    const { container } = render(
      <MarkdownBody source={"<details>\n中身\n\n```\n<details>code</details>\n```"} />,
    );
    expect(container.textContent).toContain("<details>");
    expect(container.textContent).toContain("中身");
  });

  it("コードの囲みは言語に応じてキーワードや文字列の色を付け、原文の位置を保ち、言語の指定を残す", () => {
    const source = '```ts\nconst a = 1;\nconst b = "x";\n```\n\n```ja\n本文\n```';
    const { container } = render(<MarkdownBody source={source} />);
    const first = container.querySelector("pre code")!;
    expect(first.textContent).toBe('const a = 1;\nconst b = "x";');
    const keyword = first.querySelector(".pl-k");
    expect(keyword?.textContent).toBe("const");
    expect(Number((keyword as HTMLElement).dataset.sourceStart)).toBe(source.indexOf("const"));
    expect(first.querySelector(".pl-c1")?.textContent).toBe("1");
    expect(first.querySelector(".pl-s")?.textContent).toBe('"x"');
    const japanese = container.querySelectorAll("pre code")[1]!;
    expect(japanese.className).toContain("language-ja");
    expect(japanese.querySelector(".pl-k")).toBeNull();
  });

  it("インラインのコードは言語の色を付けない", () => {
    const { container } = render(<MarkdownBody source={"`const a = 1`"} />);
    expect(container.querySelector("code")?.textContent).toBe("const a = 1");
    expect(container.querySelector(".pl-k")).toBeNull();
  });

  it("段落内の通常の改行はコメントでは残し、文書ではつなぐ", () => {
    const remove = injectMarkdownStyles();
    try {
      const comment = render(<MarkdownBody source={"一行目\n二行目"} variant="comment" />);
      expect(comment.container.querySelector("p")?.textContent).toBe("一行目\n二行目");
      expect(getComputedStyle(comment.container.querySelector<HTMLElement>("p")!).whiteSpace).toBe(
        "pre-wrap",
      );
      cleanup();
      const documentBody = render(
        <MarkdownBody source={"一行目\n二行目\n\n- 項目"} variant="document" />,
      );
      expect(documentBody.container.querySelector("p")?.getAttribute("data-source-start")).toBe(
        "0",
      );
      expect(documentBody.container.querySelector("p")?.textContent).toBe("一行目\n二行目");
      expect(["", "normal"]).toContain(
        getComputedStyle(documentBody.container.querySelector<HTMLElement>("p")!).whiteSpace,
      );
      expect(["", "normal"]).toContain(
        getComputedStyle(documentBody.container.querySelector<HTMLElement>("[data-md-root]")!)
          .whiteSpace,
      );
      const list = documentBody.container.querySelector<HTMLElement>("ul")!;
      expect({
        padding: getComputedStyle(list).paddingLeft,
        marker: getComputedStyle(list).listStyleType,
      }).toEqual({ padding: "32px", marker: "disc" });
    } finally {
      remove();
    }
  });

  it("明示した改行は br として残す", () => {
    const { container } = render(
      <MarkdownBody source={"一行目  \n二行目\n\n三行目\\\n四行目\n\n五<br>六"} />,
    );
    expect(container.querySelectorAll("br")).toHaveLength(3);
  });

  it("折りたたみは閉じた節の中身を出さず、開くと出す", () => {
    cleanup();
    const source = "前\n<details>\n<summary>結果</summary>\n中身\n</details>\n後";
    const closed = render(
      <MarkdownBody
        source={source}
        folds={[
          { key: "k", start: 1, heading: 2, end: 4, initial: false, label: "結果", column: 9 },
        ]}
        foldStates={new Map()}
      />,
    );
    expect(screen.getByRole("button", { name: "結果" })).toHaveAttribute("aria-expanded", "false");
    expect(closed.container.textContent).not.toContain("中身");
    cleanup();
    const open = render(
      <MarkdownBody
        source={source}
        folds={[
          { key: "k", start: 1, heading: 2, end: 4, initial: false, label: "結果", column: 9 },
        ]}
        foldStates={new Map([["k", true]])}
      />,
    );
    expect(open.container.textContent).toContain("中身");
    cleanup();
  });

  it("見出し・引用・コード・表・リンク・取り消し線・タスク・番号付きリストを整えて表示する", () => {
    cleanup();
    const { container } = render(
      <MarkdownBody
        source={
          "## 見出し\n\n> 引用\n\n```ts\nconst a = 1;\n```\n\n| 列 |\n| --- |\n| 値 |\n\n" +
          "[リンク](https://example.com) ~~旧~~\n\n- [x] 済み\n- [ ] 未\n\n3. 三番目\n4. 四番目"
        }
      />,
    );
    const checks = [...container.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect({
      heading: container.querySelector("h2")?.textContent,
      quote: container.querySelector("blockquote")?.textContent?.trim(),
      code: container.querySelector("pre code")?.textContent,
      cell: container.querySelector("td")?.textContent,
      link: container.querySelector('[role="link"]')?.textContent,
      strike: container.querySelector("del")?.textContent,
      checks: checks.map((input) => ({
        checked: input.checked,
        disabled: input.disabled,
      })),
      start: container.querySelector("ol")?.getAttribute("start"),
      items: [...container.querySelectorAll("ol > li")].map((item) => item.textContent),
    }).toEqual({
      heading: "見出し",
      quote: "引用",
      code: "const a = 1;",
      cell: "値",
      link: "リンク",
      strike: "旧",
      checks: [
        { checked: true, disabled: true },
        { checked: false, disabled: true },
      ],
      start: "3",
      items: ["三番目", "四番目"],
    });
  });

  it("番号付きの項目は原文の番号が同じでも先頭から順に振る", () => {
    const { container } = render(<MarkdownBody source={"1. 最初\n1. 次\n1. 最後"} />);
    const list = container.querySelector("ol")!;
    expect(["1", null]).toContain(list.getAttribute("start"));
    expect([...list.querySelectorAll(":scope > li")].map((item) => item.textContent)).toEqual([
      "最初",
      "次",
      "最後",
    ]);
    expect(container.textContent).not.toMatch(/[0-9]\./);
  });

  it("PC のバッファでは強調と取り消し線の記号を表示し、囲まれた文字にだけ書体を当て、リンクの原文の中の記号もリンク色で残す", () => {
    const { container } = render(
      <MarkdownBody
        source={
          "前の**太字**と *斜体* と _斜体下線_ と __太字下線__ と ~~旧~~ と ***両方*** と **前 *中* 後** と [**リンク**](https://e.com/x) です"
        }
        linkMode="raw"
      />,
    );
    expect(container.textContent).toBe(
      "前の**太字**と *斜体* と _斜体下線_ と __太字下線__ と ~~旧~~ と ***両方*** と **前 *中* 後** と [**リンク**](https://e.com/x) です",
    );
    expect([...container.querySelectorAll("strong")].map((node) => node.textContent)).toEqual([
      "太字",
      "太字下線",
      "両方",
      "前 ",
      "中",
      " 後",
      "リンク",
    ]);
    expect(container.querySelector("del")?.textContent).toBe("旧");
    expect([...container.querySelectorAll("em")].map((node) => node.textContent)).toEqual([
      "斜体",
      "斜体下線",
      "両方",
      "中",
    ]);
    const markers = [...container.querySelectorAll("[data-source-start]")].filter(
      (node) =>
        node.textContent === "**" &&
        node.closest("strong") === null &&
        node.closest("em") === null &&
        node.closest("del") === null,
    );
    expect(markers.length).toBeGreaterThan(0);
    expect(container.querySelector(".md-link-raw strong")?.textContent).toBe("リンク");
    expect(container.querySelector(".md-link-raw")?.textContent).toBe(
      "[**リンク**](https://e.com/x)",
    );
  });

  it("PC のバッファの表のセルでも強調と取り消し線の記号を原文のまま表示し、囲まれた文字にだけ書体を当てる", () => {
    const { container } = render(
      <MarkdownBody source={"| 列 |\n| --- |\n| **太字** と ~~旧~~ |"} linkMode="raw" />,
    );
    const cell = container.querySelector("td")!;
    expect(cell.textContent).toBe("**太字** と ~~旧~~");
    expect(cell.querySelector("strong")?.textContent).toBe("太字");
    expect(cell.querySelector("del")?.textContent).toBe("旧");
  });

  it("PC のバッファでは強調の中に書いたインライン HTML の要素の中に文字が入る", () => {
    const { container } = render(
      <MarkdownBody
        source={'**<kbd>Ctrl</kbd>** と **<a href="https://e.com">link</a>**'}
        linkMode="raw"
      />,
    );
    expect(container.textContent).toBe("**Ctrl** と **link**");
    expect([...container.querySelectorAll("strong")].map((node) => node.textContent)).toEqual([
      "Ctrl",
      "link",
    ]);
    expect(container.querySelector("kbd")?.textContent).toBe("Ctrl");
    expect(container.querySelector("kbd strong")?.textContent).toBe("Ctrl");
    expect(container.querySelector("kbd")?.getAttribute("data-source-start")).toBe("2");
    expect(container.querySelector("kbd")?.getAttribute("data-source-end")).toBe("17");
    const htmlLink = container.querySelector('[data-md-link="https://e.com"]');
    expect(htmlLink?.textContent).toBe("link");
    expect(htmlLink?.querySelector("strong")?.textContent).toBe("link");
  });

  it("PC のバッファでは強調の中のインライン HTML に強調を入れ子にしても、文字がインライン HTML の要素の中に入る", () => {
    const { container } = render(
      <MarkdownBody
        source={'**<kbd>*Ctrl*</kbd>** と **<a href="https://e.com">*link*</a>**'}
        linkMode="raw"
      />,
    );
    expect(container.textContent).toBe("***Ctrl*** と ***link***");
    expect(container.querySelector("kbd")?.textContent).toBe("*Ctrl*");
    expect(container.querySelector("kbd strong")?.textContent).toBe("Ctrl");
    expect(container.querySelector("kbd em")?.textContent).toBe("Ctrl");
    const htmlLinks = container.querySelectorAll('[data-md-link="https://e.com"]');
    expect(htmlLinks.length).toBe(1);
    expect(htmlLinks[0]?.textContent).toBe("*link*");
    expect(htmlLinks[0]?.querySelector("strong")?.textContent).toBe("link");
    expect(htmlLinks[0]?.querySelector("em")?.textContent).toBe("link");
  });

  it("PC のバッファではない表示では強調と取り消し線の記号を隠し、囲まれた文字にだけ書体を当てる", () => {
    const { container } = render(
      <MarkdownBody source={"前の**太字**と ~~旧~~ と ***両方*** です"} />,
    );
    expect(container.textContent).toBe("前の太字と 旧 と 両方 です");
    expect(container.querySelector("del")?.textContent).toBe("旧");
  });

  it("PC のバッファでは Markdown と参照のリンクを原文のままリンク色で描き、HTML の a はリンク名だけを下線付きで描く", () => {
    const source =
      '[操作](https://e.com/guide "題") [資料][id] [無い][none] <a href="https://e.com/html">例</a> <https://e.com/auto> https://e.com/direct\n\n[id]: https://e.com/doc';
    const { container } = render(<MarkdownBody source={source} linkMode="raw" />);
    expect(
      Array.from(container.querySelectorAll(".md-link-raw"), (node) => node.textContent),
    ).toEqual(['[操作](https://e.com/guide "題")', "[資料][id]"]);
    expect(container.textContent).toContain("[無い][none]");
    const html = container.querySelector<HTMLElement>('[data-md-link="https://e.com/html"]')!;
    expect(html.textContent).toBe("例");
    expect(html.classList.contains("underline")).toBe(true);
    expect(
      Array.from(container.querySelectorAll("[data-md-link]"), (node) =>
        node.getAttribute("data-md-link"),
      ),
    ).toEqual(["https://e.com/html", "https://e.com/auto", "https://e.com/direct"]);
    expect(container.querySelector(".md-link-raw")?.classList.contains("underline")).toBe(false);
  });

  it("空の本文には空の段を追加しない", () => {
    cleanup();
    const { container } = render(<MarkdownBody source="" />);
    expect(container.querySelector("[data-md-root]")?.childElementCount).toBe(0);
  });

  it("描けない Mermaid の図は理由と原文を出し、前後の本文は読める", async () => {
    cleanup();
    const failing = async () => {
      throw new Error("Parse error");
    };
    const { container, findByText } = render(
      <DiagramRenderer value={failing}>
        <MarkdownBody source={"前\n\n```mermaid\ngraph ??\n```\n\n後"} />
      </DiagramRenderer>,
    );
    expect(container.textContent).toContain("前");
    expect(container.textContent).toContain("後");
    expect(await findByText("Mermaid の図を描けませんでした: Parse error")).toBeTruthy();
    expect(container.textContent).toContain("graph ??");
  });
});
