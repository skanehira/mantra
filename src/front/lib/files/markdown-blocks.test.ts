import { afterEach, describe, expect, it } from "vite-plus/test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdownPreview } from "./markdown-decorations";

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
});

function open(lines: string[]): HTMLElement[] {
  const parent = document.createElement("div");
  document.body.append(parent);
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: ["カーソルの行", "", ...lines].join("\n"),
      extensions: [markdownPreview],
    }),
  });
  return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].slice(2);
}

const marker = (line: HTMLElement) => line.querySelector(".cm-file-marker")?.textContent ?? null;
const em = (line: HTMLElement, property: string) =>
  Number(
    new RegExp(`${property}:\\s*(?:calc\\(var\\(--line-pad, 0px\\) \\+ )?(-?[\\d.]+)em`).exec(
      line.getAttribute("style") ?? "",
    )?.[1] ?? 0,
  );
const declarations = (line: HTMLElement, property: string) =>
  [...(line.getAttribute("style") ?? "").matchAll(new RegExp(`${property}:\\s*([^;]+)`, "g"))].map(
    (match) => match[1].trim(),
  );

describe("リストの出し方", () => {
  it("行頭の記号を、入れ子の深さの印と、書いた番号と、タスクの印に置き換える", () => {
    const lines = open([
      "- 一",
      "  - 二",
      "    - 三",
      "      - 四",
      "1. 番号",
      "- [ ] 未",
      "- [x] 済",
    ]);

    expect(lines.map(marker)).toEqual(["•", "◦", "▪", "▪", "1.", "☐", "☑"]);
    expect(lines.map((line) => line.textContent)).toEqual([
      "•一",
      "◦二",
      "▪三",
      "▪四",
      "1.番号",
      "☐未",
      "☑済",
    ]);
  });

  it("1 段ごとに 2em 字下げし、印を右寄せし、折り返した行を文の頭に揃える", () => {
    const [parent, child] = open(["- 親", "  - 子"]);

    expect(em(parent, "padding-left")).toBe(2);
    expect(em(parent, "text-indent")).toBe(-2);
    expect(em(child, "padding-left")).toBe(4);
    expect(em(child, "text-indent")).toBe(-2);
    expect(em(child, "padding-left") + em(child, "text-indent")).toBe(em(parent, "padding-left"));
  });

  it("同じリストの隣り合う項目の間だけに 0.25em の余白を置く", () => {
    const [first, second] = open(["- 一", "- 二"]);
    expect(em(first, "padding-top")).toBe(0);
    expect(em(second, "padding-top")).toBe(0.25);
    const [only, child] = open(["- 親", "  - 子"]);
    expect(em(only, "padding-top")).toBe(0);
    expect(em(child, "padding-top")).toBe(0);
  });

  it("番号付きリストの番号を最初の番号から連番にし、2 段目をローマ数字、3 段目以降を英字にする", () => {
    const lines = open([
      "3. 一",
      "7. 二",
      "   1. 三",
      "   9. 四",
      "      1. 五",
      "      2. 六",
      "- 別",
      "  1. 七",
    ]);

    expect(lines.map(marker)).toEqual(["3.", "4.", "i.", "ii.", "a.", "b.", "•", "i."]);
  });

  it("項目の中の印の無い行は、行頭の空白を隠して項目の文の頭に揃える", () => {
    const [item, , paragraph] = open(["- 項目", "", "  続きの段落"]);

    expect(paragraph.textContent).toBe("続きの段落");
    expect(em(paragraph, "padding-left")).toBe(em(item, "padding-left"));
    expect(em(paragraph, "text-indent")).toBe(0);
  });
});

describe("記号を出す行", () => {
  it("（US-077）選択の終わりが次の行の頭にあり、その行の文字を 1 つも含まないときは、その行を整えたまま出す", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "- 項目\n- 二",
        selection: { anchor: 0, head: 5 },
        extensions: [markdownPreview],
      }),
    });

    expect(
      [...view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent),
    ).toEqual(["- 項目", "•二"]);
    expect(view.contentDOM.querySelector(".cm-line")!.getAttribute("style") ?? "").not.toContain(
      "padding-left",
    );
  });

  it("（US-077）入れ子のリストで 2 段目の行を選ぶと、選んだ行だけがソースになり、親・子・兄弟の行は段の字下げと印を保つ", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const doc = "- 親\n  - 子1\n    - 孫\n  - 子2";
    const line = (number: number) => {
      const lines = doc.split("\n");
      let from = 0;
      for (let index = 0; index < number - 1; index++) from += lines[index].length + 1;
      return { from, to: from + lines[number - 1].length };
    };
    const selected = line(2);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: selected.from, head: selected.to },
        extensions: [markdownPreview],
      }),
    });
    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];

    expect(lines.map((item) => item.textContent)).toEqual(["•親", "  - 子1", "▪孫", "◦子2"]);
    expect([em(lines[0], "padding-left"), em(lines[1], "padding-left")]).toEqual([2, 0]);
    expect(em(lines[0], "text-indent")).toBe(-2);
    expect([em(lines[2], "padding-left"), em(lines[2], "text-indent")]).toEqual([6, -2]);
    expect([em(lines[3], "padding-left"), em(lines[3], "text-indent")]).toEqual([4, -2]);
  });
});

describe("引用と横線と取り消し線とエスケープの出し方", () => {
  it("引用の > を隠し、深さの数だけ 0.25em の縦の線を引いて、引用の中のリストは線の右に出す", () => {
    const [quote, nested, list] = open(["> 引用", "> > 二重", "> - 項目"]);

    expect([quote.textContent, nested.textContent, list.textContent]).toEqual([
      "引用",
      "二重",
      "•項目",
    ]);
    expect(quote.classList.contains("cm-file-quote")).toBe(true);
    expect(declarations(quote, "background-position")).toEqual([
      "calc(var(--line-pad, 0px) + 0em) 0",
    ]);
    expect(declarations(quote, "background-size")).toEqual(["0.25em 100%"]);
    expect(declarations(nested, "background-position")).toEqual([
      "calc(var(--line-pad, 0px) + 0em) 0,calc(var(--line-pad, 0px) + 1.25em) 0",
    ]);
    expect(
      declarations(nested, "background-size").map((value) => value.replace(/\s*,\s*/g, ",")),
    ).toEqual(["0.25em 100%,0.25em 100%"]);
    expect([em(quote, "padding-left"), em(nested, "padding-left")]).toEqual([1.25, 2.5]);
    expect(em(list, "padding-left") + em(list, "text-indent")).toBe(em(quote, "padding-left"));
  });

  it("横線は文字を隠して 0.25em の太さの線にし、取り消し線とエスケープは記号を隠す", () => {
    const [, rule, , strike] = open(["", "---", "", "~~旧~~ と \\*印"]);

    expect(rule.textContent).toBe("");
    expect(rule.classList.contains("cm-file-rule")).toBe(true);
    expect(getComputedStyle(rule).backgroundSize).toBe("100% 0.25em");
    expect(getComputedStyle(rule).backgroundImage).toBe(
      "linear-gradient(var(--color-line), var(--color-line))",
    );
    expect(strike.textContent).toBe("旧 と *印");
    expect(strike.querySelector(".cm-file-strike")?.textContent).toBe("旧");
  });

  it("引用の中の横線は、引用の縦の線を残したまま、文の頭から 0.25em の太さの線を引く", () => {
    const [, , rule] = open(["> 引用", ">", "> ---"]);

    const line = "linear-gradient(var(--color-line), var(--color-line))";
    const start = "calc(var(--line-pad, 0px) + 1.25em)";

    expect(rule.textContent).toBe("");
    expect(
      ["background-image", "background-position", "background-size", "background-origin"].map(
        (property) => declarations(rule, property)[0],
      ),
    ).toEqual([
      `${line},${line}`,
      `calc(var(--line-pad, 0px) + 0em) 0,${start} center`,
      `0.25em 100%,calc(100% - ${start}) 0.25em`,
      "padding-box",
    ]);
  });
});

describe("見出しとコードの見た目", () => {
  function openDoc(doc: string, selection?: { anchor: number; head: number }): HTMLElement[] {
    const parent = document.createElement("div");
    document.body.append(parent);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection,
        extensions: [markdownPreview],
      }),
    });
    return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
  }
  const styles = (element: Element) => {
    const style = getComputedStyle(element);
    return {
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      lineHeight: style.lineHeight,
      padding: style.padding,
      paddingTop: style.paddingTop,
      paddingBottom: style.paddingBottom,
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
      borderBottomWidth: style.borderBottomWidth,
      borderBottomColor: style.borderBottomColor,
      borderRadius: style.borderRadius,
      backgroundColor: style.backgroundColor,
      fontFamily: style.fontFamily,
      color: style.color,
    };
  };
  const themeCss = () =>
    [...document.head.querySelectorAll("style")].map((style) => style.textContent).join("\n");

  it("（US-077）見出しは段階ごとの大きさと太さになり、1 段目と 2 段目に下線が引かれる", () => {
    const lines = open(["# 一", "## 二", "### 三", "#### 四", "##### 五", "###### 六"]);
    const sizes = ["2em", "1.5em", "1.25em", "1em", "0.875em", "0.85em"];

    expect(
      lines.map((line, index) => {
        const style = styles(line);
        return {
          classes: [...line.classList].filter((name) => name.startsWith("cm-file-")),
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          lineHeight: style.lineHeight,
          paddingBottom: style.paddingBottom,
          bordered:
            style.borderBottomWidth === "1px" && style.borderBottomColor === "var(--color-line)",
          color: style.color,
          expectedSize: sizes[index],
        };
      }),
    ).toEqual(
      sizes.map((size, index) => ({
        classes: ["cm-file-heading", `cm-file-heading-${index + 1}`],
        fontSize: size,
        fontWeight: "700",
        lineHeight: "1.25",
        paddingBottom: index < 2 ? "0.3em" : "0px",
        bordered: index < 2,
        color: index === 5 ? "var(--color-muted)" : "rgb(0, 0, 0)",
        expectedSize: size,
      })),
    );
  });

  it("（US-077）インラインコードは 85% の等幅に地色と余白と角丸を付け、見出しの中では大きさを見出しに合わせる", () => {
    const [body, heading] = open(["本文の `code` です", "# 見出しの `code`"]);
    const bodyCode = body.querySelector(".cm-file-inline-code")!;
    const headingCode = heading.querySelector(".cm-file-inline-code")!;

    expect({
      body: styles(bodyCode),
      heading: styles(headingCode),
    }).toMatchObject({
      body: {
        fontSize: "85%",
        fontFamily: "var(--font-mono)",
        padding: "0.2em 0.4em",
        borderRadius: "6px",
        backgroundColor: "var(--color-ground)",
      },
      heading: {
        fontSize: "1em",
        padding: "0px 0.2em",
      },
    });
  });

  it("（US-077）コードの囲みは薄い地色の角の丸い箱になり、コードは本文より小さい等幅で行を 16px 空ける", () => {
    const [top, code, bottom] = open(["```ts", "const a = 1;", "```"]);
    const css = themeCss();

    expect({
      top: {
        classes: [...top.classList].filter((name) => name.startsWith("cm-file-")),
        lineHeight: styles(top).lineHeight,
      },
      code: {
        classes: [...code.classList].filter((name) => name.startsWith("cm-file-")),
        fontFamily: styles(code).fontFamily,
        fontSize: styles(code).fontSize,
        lineHeight: styles(code).lineHeight,
        paddingLeft: styles(code).paddingLeft,
        paddingRight: styles(code).paddingRight,
      },
      bottom: [...bottom.classList].filter((name) => name.startsWith("cm-file-")),
      css: {
        box: /\.cm-file-code-line::before[^{]*\{[^}]*background-color:\s*var\(--color-ground\)/.test(
          css,
        ),
        radius: /\.cm-file-code-pad-top::before[^{]*\{[^}]*border-top-left-radius:\s*6px/.test(css),
      },
    }).toEqual({
      top: {
        classes: ["cm-file-code-pad", "cm-file-code-pad-top"],
        lineHeight: "16px",
      },
      code: {
        classes: ["cm-file-code-line"],
        fontFamily: "var(--font-mono)",
        fontSize: "85%",
        lineHeight: "1.45",
        paddingLeft: "calc(var(--line-pad, 0px) + 16px)",
        paddingRight: "calc(var(--line-end, 16px) + 16px)",
      },
      bottom: ["cm-file-code-pad", "cm-file-code-pad-bottom"],
      css: { box: true, radius: true },
    });
  });

  it("（US-077）字下げで書いたコードは行頭の空白を隠し、最初と最後の行に箱の上下の余白と角を付ける", () => {
    const [first, second] = open(["    code", "      deeper"]);
    const css = themeCss();

    expect({
      texts: [first.textContent, second.textContent],
      classes: [first.className, second.className].map((name) =>
        name.split(" ").filter((part) => part.startsWith("cm-file-")),
      ),
      paddingTop: styles(first).paddingTop,
      paddingBottom: styles(second).paddingBottom,
      radius: /\.cm-file-code-first::before[^{]*\{[^}]*border-top-left-radius:\s*6px/.test(css),
    }).toEqual({
      texts: ["code", "  deeper"],
      classes: [
        ["cm-file-code-line", "cm-file-code-first"],
        ["cm-file-code-line", "cm-file-code-last"],
      ],
      paddingTop: "16px",
      paddingBottom: "16px",
      radius: true,
    });
    expect(styles(first).paddingBottom).toBe("0");
    expect(styles(second).paddingTop).toBe("0");
  });

  it("（US-077）引用やリストの中のコードの囲みは、引用の線とリストの字下げの右に箱を置く", () => {
    const lines = open(["> ```", "> code", "> ```", "", "- item", "", "  ```", "  code2", "  ```"]);
    const quoteLines = lines.slice(0, 3);
    const listLines = lines.slice(6, 9);

    expect({
      quote: quoteLines.map((line) => ({
        classes: [...line.classList].filter((name) => name.startsWith("cm-file-")),
        paddingLeft: declarations(line, "padding-left")[0],
        boxLeft: declarations(line, "--code-box-left")[0],
        text: line.textContent,
      })),
      list: listLines.map((line) => ({
        classes: [...line.classList].filter((name) => name.startsWith("cm-file-")),
        paddingLeft: declarations(line, "padding-left")[0],
        boxLeft: declarations(line, "--code-box-left")[0],
        text: line.textContent,
      })),
    }).toEqual({
      quote: [
        {
          classes: ["cm-file-block", "cm-file-quote", "cm-file-code-pad", "cm-file-code-pad-top"],
          paddingLeft: "calc(var(--line-pad, 0px) + 1.25em)",
          boxLeft: "calc(var(--line-pad, 0px) + 1.25em)",
          text: "",
        },
        {
          classes: ["cm-file-block", "cm-file-quote", "cm-file-code-line"],
          paddingLeft: "calc(var(--line-pad, 0px) + 1.25em + 16px)",
          boxLeft: "calc(var(--line-pad, 0px) + 1.25em)",
          text: "code",
        },
        {
          classes: [
            "cm-file-block",
            "cm-file-quote",
            "cm-file-code-pad",
            "cm-file-code-pad-bottom",
          ],
          paddingLeft: "calc(var(--line-pad, 0px) + 1.25em)",
          boxLeft: "calc(var(--line-pad, 0px) + 1.25em)",
          text: "",
        },
      ],
      list: [
        {
          classes: ["cm-file-block", "cm-file-code-pad", "cm-file-code-pad-top"],
          paddingLeft: "calc(var(--line-pad, 0px) + 2em)",
          boxLeft: "calc(var(--line-pad, 0px) + 2em)",
          text: "",
        },
        {
          classes: ["cm-file-block", "cm-file-code-line"],
          paddingLeft: "calc(var(--line-pad, 0px) + 2em + 16px)",
          boxLeft: "calc(var(--line-pad, 0px) + 2em)",
          text: "code2",
        },
        {
          classes: ["cm-file-block", "cm-file-code-pad", "cm-file-code-pad-bottom"],
          paddingLeft: "calc(var(--line-pad, 0px) + 2em)",
          boxLeft: "calc(var(--line-pad, 0px) + 2em)",
          text: "",
        },
      ],
    });
  });

  it("（US-077）リストの項目の中の字下げで書いたコードの行も、行頭の空白を隠して項目の文の頭に揃える", () => {
    const lines = open(["- item", "", "      indented"]);
    const code = lines[2];

    expect({
      text: code.textContent,
      classes: [...code.classList].filter((name) => name.startsWith("cm-file-")),
      paddingLeft: declarations(code, "padding-left")[0],
      boxLeft: declarations(code, "--code-box-left")[0],
    }).toEqual({
      text: "indented",
      classes: ["cm-file-block", "cm-file-code-line", "cm-file-code-first", "cm-file-code-last"],
      paddingLeft: "calc(var(--line-pad, 0px) + 2em + 16px)",
      boxLeft: "calc(var(--line-pad, 0px) + 2em)",
    });
  });

  it("（US-077）選択がかかる行でも見出しとインラインコードの見た目を残し、コードの行は箱の余白と角を外して等幅と地色を残す", () => {
    const headingText = "# 見出しの `code`";
    const lines = openDoc(`${headingText}\n本文の \`code\`\n\`\`\`\nconst a = 1;\n\`\`\``, {
      anchor: 0,
      head: headingText.length,
    });

    expect(lines[0].textContent).toBe(headingText);
    expect(lines[0].classList.contains("cm-file-heading-1")).toBe(true);
    expect(lines[0].querySelector(".cm-file-inline-code")).not.toBeNull();
    expect(styles(lines[0]).fontSize).toBe("2em");
    expect(styles(lines[0]).borderBottomWidth).toBe("1px");
    expect(styles(lines[0]).borderBottomColor).toBe("var(--color-line)");

    const [bodyCode] = openDoc("本文の `code`", { anchor: 0, head: "本文の `code`".length });
    expect(bodyCode.querySelector(".cm-file-inline-code")!.textContent).toBe("`code`");
    expect(styles(bodyCode.querySelector(".cm-file-inline-code")!).fontSize).toBe("85%");

    const codeText = "const a = 1;";
    const codeDoc = `\`\`\`\n${codeText}\n\`\`\``;
    const codeStart = codeDoc.indexOf(codeText);
    const codeLines = openDoc(codeDoc, { anchor: codeStart, head: codeStart + codeText.length });
    const codeLine = codeLines[1];
    expect(codeLine.textContent).toBe(codeText);
    expect(codeLine.classList.contains("cm-file-code-line")).toBe(true);
    expect(codeLine.classList.contains("cm-file-code-revealed")).toBe(true);
    expect(codeLine.classList.contains("cm-file-code-first")).toBe(false);
    expect(styles(codeLine).fontFamily).toBe("var(--font-mono)");
    expect(styles(codeLine).fontSize).toBe("85%");
    expect(styles(codeLine).paddingLeft).toBe("0px");
    expect(themeCss()).toMatch(
      /\.cm-file-code-line::before[^{]*\{[^}]*background-color:\s*var\(--color-ground\)/,
    );
    expect(themeCss()).toMatch(
      /\.cm-file-code-line\.cm-file-code-revealed[^{]*\{[^}]*padding-right:\s*var\(--line-end, 16px\)/,
    );
  });

  it("（US-077）Markdown を選択すると、選択がかかる行はソースになり、表・引用・区切り線・リスト・コードの箱の装飾が外れ、見出しとインラインコードとコードの行の見た目は残る", () => {
    const doc =
      "# 見出し `code`\n" +
      "本文の `code`\n\n" +
      "- 一\n- 二\n\n" +
      "> 引用\n\n" +
      "---\n\n" +
      "| 列 |\n| --- |\n| 値 |\n\n" +
      "```\nconst a = 1;\n```";
    const lines = openDoc(doc, { anchor: 0, head: doc.length });
    const find = (value: string) => lines.find((line) => line.textContent === value)!;
    const heading = find("# 見出し `code`");
    const paragraph = find("本文の `code`");
    const firstItem = find("- 一");
    const secondItem = find("- 二");
    const quote = find("> 引用");
    const rule = find("---");
    const delimiter = find("| --- |");
    const row = find("| 値 |");
    const fence = lines.find((line) => line.textContent === "```")!;
    const code = find("const a = 1;");

    expect({
      heading: {
        classes: [...heading.classList].filter((name) => name.startsWith("cm-file-")),
        fontSize: styles(heading).fontSize,
        fontWeight: styles(heading).fontWeight,
        borderBottomWidth: styles(heading).borderBottomWidth,
        inlineCode: {
          text: heading.querySelector(".cm-file-inline-code")?.textContent,
          fontSize: styles(heading.querySelector(".cm-file-inline-code")!).fontSize,
          padding: styles(heading.querySelector(".cm-file-inline-code")!).padding,
          backgroundColor: styles(heading.querySelector(".cm-file-inline-code")!).backgroundColor,
        },
      },
      paragraphCode: {
        text: paragraph.querySelector(".cm-file-inline-code")?.textContent,
        fontSize: styles(paragraph.querySelector(".cm-file-inline-code")!).fontSize,
        fontFamily: styles(paragraph.querySelector(".cm-file-inline-code")!).fontFamily,
        borderRadius: styles(paragraph.querySelector(".cm-file-inline-code")!).borderRadius,
      },
      list: [firstItem, secondItem].map((line) => ({
        text: line.textContent,
        classes: [...line.classList].filter((name) => name.startsWith("cm-file-")),
        style: line.getAttribute("style"),
        markers: line.querySelectorAll(".cm-file-marker").length,
      })),
      quote: {
        text: quote.textContent,
        classes: [...quote.classList].filter((name) => name.startsWith("cm-file-")),
        background: quote.getAttribute("style"),
      },
      rule: {
        text: rule.textContent,
        classes: [...rule.classList].filter((name) => name.startsWith("cm-file-")),
      },
      table: {
        cells: row.querySelectorAll(".cm-file-table-cell").length,
        rowText: row.textContent,
        delimiterClasses: [...delimiter.classList].filter((name) => name.startsWith("cm-file-")),
        delimiterBackground: delimiter.getAttribute("style"),
      },
      code: {
        fence: fence.textContent,
        fenceClasses: [...fence.classList].filter((name) => name.startsWith("cm-file-")),
        text: code.textContent,
        classes: [...code.classList].filter((name) => name.startsWith("cm-file-")),
        fontSize: styles(code).fontSize,
        fontFamily: styles(code).fontFamily,
        lineHeight: styles(code).lineHeight,
        box: /\.cm-file-code-line::before[^{]*\{[^}]*background-color:\s*var\(--color-ground\)/.test(
          themeCss(),
        ),
      },
    }).toMatchObject({
      heading: {
        classes: ["cm-file-heading", "cm-file-heading-1"],
        fontSize: "2em",
        fontWeight: "700",
        borderBottomWidth: "1px",
        inlineCode: {
          text: "`code`",
          fontSize: "1em",
          padding: "0px 0.2em",
          backgroundColor: "var(--color-ground)",
        },
      },
      paragraphCode: {
        text: "`code`",
        fontSize: "85%",
        fontFamily: "var(--font-mono)",
        borderRadius: "6px",
      },
      list: [
        { text: "- 一", classes: [], style: null, markers: 0 },
        { text: "- 二", classes: [], style: null, markers: 0 },
      ],
      quote: { text: "> 引用", classes: [], background: null },
      rule: { text: "---", classes: [] },
      table: {
        cells: 0,
        rowText: "| 値 |",
        delimiterClasses: [],
        delimiterBackground: null,
      },
      code: {
        fence: "```",
        fenceClasses: [],
        text: "const a = 1;",
        classes: ["cm-file-code-line", "cm-file-code-revealed"],
        fontSize: "85%",
        fontFamily: "var(--font-mono)",
        lineHeight: "1.45",
        box: true,
      },
    });
    expect(fence).toBeDefined();
  });

  it("（US-077）コードの囲みの記号の行を選ぶと記号がそのまま見え、箱の地の色と余白を外す", () => {
    const doc = "```ts\nconst a = 1;\n```";
    const lines = openDoc(doc, { anchor: 0, head: 5 });

    expect(lines[0].textContent).toBe("```ts");
    expect(lines[0].classList.contains("cm-file-code-pad")).toBe(false);
    expect(lines[0].classList.contains("cm-file-code-line")).toBe(false);
    expect(lines[1].classList.contains("cm-file-code-line")).toBe(true);
    expect(lines[1].textContent).toBe("const a = 1;");
    expect(lines[2].classList.contains("cm-file-code-pad-bottom")).toBe(true);
  });
});
