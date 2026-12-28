import { afterEach, describe, expect, it } from "vite-plus/test";
import { EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { bufferTheme } from "../../buffer/theme";
import { lineConcealed, markdownPreview } from "./markdown-decorations";
import { markdownImageBase } from "./markdown-images";
import { visibleStops } from "./markdown-stops";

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

const marker = (line: HTMLElement) => {
  const element = line.querySelector(".cm-file-marker");
  if (!element) return null;
  const bullet = [...element.querySelectorAll(".cm-file-bullet")].find((node) =>
    [...node.classList].some((name) => name.startsWith("cm-file-bullet-")),
  );
  if (bullet)
    return [...bullet.classList]
      .find((name) => name.startsWith("cm-file-bullet-"))!
      .slice("cm-file-bullet-".length);
  return element.textContent ?? "";
};
const em = (line: HTMLElement, property: string) =>
  Number(
    new RegExp(`${property}:[^;]*?(-?[\\d.]+) \\* var\\(--md-body-size, 1em\\)`).exec(
      line.getAttribute("style") ?? "",
    )?.[1] ?? 0,
  );
const declarations = (line: HTMLElement, property: string) =>
  [...(line.getAttribute("style") ?? "").matchAll(new RegExp(`${property}:\\s*([^;]+)`, "g"))].map(
    (match) => match[1].trim(),
  );

describe("リストの出し方", () => {
  it("行頭の記号を、入れ子の深さの印と、書いた番号と、押せないチェックボックスに置き換える", () => {
    const lines = open([
      "- 一",
      "  - 二",
      "    - 三",
      "      - 四",
      "1. 番号",
      "- [ ] 未",
      "- [x] 済",
    ]);

    expect(lines.map(marker)).toEqual(["disc", "circle", "square", "square", "1.", "", ""]);
    expect(lines.map((line) => line.textContent)).toEqual([
      "一",
      "二",
      "三",
      "四",
      "1.番号",
      "未",
      "済",
    ]);
    expect(
      lines.slice(-2).map((line) => {
        const box = line.querySelector<HTMLInputElement>(".cm-file-checkbox")!;
        return [box.type, box.disabled, box.checked];
      }),
    ).toEqual([
      ["checkbox", true, false],
      ["checkbox", true, true],
    ]);
  });

  it("箇条書きの印は GitHub と同じ丸と四角の形にし、タスクの印はチェックボックスを印の桁に置いて文の頭を 2em に保つ", () => {
    const bullet = open(["- 一", "  - 二", "    - 三"]);
    expect(bullet.map((line) => [...line.querySelector(".cm-file-bullet")!.classList])).toEqual([
      ["cm-file-bullet", "cm-file-bullet-disc"],
      ["cm-file-bullet", "cm-file-bullet-circle"],
      ["cm-file-bullet", "cm-file-bullet-square"],
    ]);
    const [task] = open(["- [ ] 未"]);
    const markerElement = task.querySelector(".cm-file-marker")!;
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");

    expect(markerElement.classList.contains("cm-file-task")).toBe(true);
    expect(em(task, "padding-left")).toBe(2);
    expect(em(task, "text-indent")).toBe(-2);
    expect(css).toMatch(
      /\.cm-file-marker\.cm-file-marker-bullet-disc[^{]*\{[^}]*padding-right:\s*0\.78125em/,
    );
    expect(css).toMatch(
      /\.cm-file-marker\.cm-file-marker-bullet-circle[^{]*\{[^}]*padding-right:\s*0\.71875em/,
    );
    expect(css).toMatch(
      /\.cm-file-marker\.cm-file-task[^{]*\{[^}]*width:\s*calc\(0\.8em \+ 13px\)/,
    );
    expect(css).toMatch(/\.cm-file-marker\.cm-file-task[^{]*\{[^}]*padding-left:\s*0\.6em/);
    expect(css).toMatch(/\.cm-file-checkbox[^{]*\{[^}]*margin:\s*0 0\.2em 0 0/);
    expect(css).toMatch(
      /\.cm-file-marker\.cm-file-marker-number[^{]*\{[^}]*padding-right:\s*0\.375em/,
    );
    expect(css).toMatch(/\.cm-file-bullet-cursor[^{]*\{[^}]*margin-right:\s*-0\.1em/);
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

    expect(lines.map(marker)).toEqual(["3.", "4.", "i.", "ii.", "a.", "b.", "disc", "i."]);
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

    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    expect(lines.map((line) => line.textContent)).toEqual(["- 項目", "二"]);
    expect(lines[1].querySelector(".cm-file-bullet-disc")).not.toBeNull();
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

    expect(lines.map((item) => item.textContent)).toEqual(["親", "  - 子1", "孫", "子2"]);
    expect([
      lines[0].querySelector(".cm-file-bullet-disc") !== null,
      lines[2].querySelector(".cm-file-bullet-square") !== null,
      lines[3].querySelector(".cm-file-bullet-circle") !== null,
    ]).toEqual([true, true, true]);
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
      "項目",
    ]);
    expect(quote.classList.contains("cm-file-quote")).toBe(true);
    expect(declarations(quote, "background-position")).toEqual([
      "calc(var(--line-pad, 0px) + 0 * var(--md-body-size, 1em)) 0",
    ]);
    expect(declarations(quote, "background-size")).toEqual([
      "calc(0.25 * var(--md-body-size, 1em)) 100%",
    ]);
    expect(declarations(nested, "background-position")).toEqual([
      "calc(var(--line-pad, 0px) + 0 * var(--md-body-size, 1em)) 0,calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em)) 0",
    ]);
    expect(
      declarations(nested, "background-size").map((value) => value.replace(/\s*,\s*/g, ",")),
    ).toEqual([
      "calc(0.25 * var(--md-body-size,1em)) 100%,calc(0.25 * var(--md-body-size,1em)) 100%",
    ]);
    expect([em(quote, "padding-left"), em(nested, "padding-left")]).toEqual([1.25, 2.5]);
    expect(em(list, "padding-left") + em(list, "text-indent")).toBe(em(quote, "padding-left"));
  });

  it("横線は文字を隠して 0.25em の太さの線にし、取り消し線とエスケープは記号を隠す", () => {
    const [, rule, , strike] = open(["", "---", "", "~~旧~~ と \\*印"]);

    expect(rule.textContent).toBe("");
    expect(rule.classList.contains("cm-file-rule")).toBe(true);
    expect(getComputedStyle(rule).height).toBe("0.25em");
    expect(getComputedStyle(rule).lineHeight).toBe("0.25em");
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
    const start = "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em))";

    expect(rule.textContent).toBe("");
    expect(
      ["background-image", "background-position", "background-size", "background-origin"].map(
        (property) => declarations(rule, property)[0],
      ),
    ).toEqual([
      `${line},${line}`,
      `calc(var(--line-pad, 0px) + 0 * var(--md-body-size, 1em)) 0,${start} center`,
      `calc(0.25 * var(--md-body-size, 1em)) 100%,calc(100% - ${start}) 0.25em`,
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
    const sizes = [2, 1.5, 1.25, 1, 0.875, 0.85].map(
      (ratio) => `calc(${ratio} * var(--md-body-size, 1em))`,
    );

    expect(
      lines.map((line, index) => {
        const style = styles(line);
        return {
          classes: [...line.classList].filter((name) => name.startsWith("cm-file-")),
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          lineHeight: style.lineHeight,
          paddingBottom: style.paddingBottom,
          color: style.color,
          expectedSize: sizes[index],
        };
      }),
    ).toEqual(
      sizes.map((size, index) => ({
        classes:
          index < 2
            ? ["cm-file-heading", `cm-file-heading-${index + 1}`, "cm-file-heading-border"]
            : ["cm-file-heading", `cm-file-heading-${index + 1}`],
        fontSize: size,
        fontWeight: "600",
        lineHeight: "1.25",
        paddingBottom: index < 2 ? "0.3em" : "0px",
        color: index === 5 ? "var(--color-muted)" : "rgb(0, 0, 0)",
        expectedSize: size,
      })),
    );
    const border =
      /\.cm-line\.cm-file-heading-border::after\s*\{([^}]*)\}/.exec(themeCss())?.[1] ?? "";
    expect(border).toMatch(/left:\s*calc\(var\(--line-pad, 0px\) \+ var\(--line-indent, 0em\)\)/);
    expect(border).toMatch(/right:\s*var\(--line-end, 16px\)/);
    expect(border).toMatch(/height:\s*1px/);
    expect(border).toMatch(/background-color:\s*var\(--color-line\)/);
  });

  it("見出しの下線は見出しの文字の位置から始め、引用とリストの中では字下げに合わせる", () => {
    const lines = open(["> # 引用の見出し", "", "- # 項目の見出し"]);

    expect(lines[0].getAttribute("style")).toContain(
      "--line-indent: calc(1.25 * var(--md-body-size, 1em))",
    );
    expect(lines[2].getAttribute("style")).toContain(
      "--line-indent: calc(2 * var(--md-body-size, 1em))",
    );
    expect(themeCss()).toMatch(/\.cm-line\.cm-file-heading-border\s*\{[^}]*position:\s*relative/);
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
    expect(themeCss()).toMatch(
      /\.cm-file-heading \.cm-file-inline-code \{[^}]*line-height:\s*inherit/,
    );
  });

  it("強調と下付き文字と上付き文字は GitHub と同じ太さと位置にする", () => {
    const [line] = open(["**太** <sub>下</sub> <sup>上</sup>"]);
    const strong = line.querySelector(".cm-file-strong")!;
    const sub = line.querySelector(".cm-file-sub")!;
    const sup = line.querySelector(".cm-file-sup")!;
    const style = (element: Element) => {
      const computed = getComputedStyle(element);
      return {
        lineHeight: computed.lineHeight,
        verticalAlign: computed.verticalAlign,
        position: computed.position,
        bottom: computed.bottom,
        top: computed.top,
      };
    };

    expect({
      strong: getComputedStyle(strong).fontWeight,
      sub: style(sub),
      sup: style(sup),
    }).toEqual({
      strong: "600",
      sub: {
        lineHeight: "0",
        verticalAlign: "baseline",
        position: "relative",
        bottom: "-0.25em",
        top: "auto",
      },
      sup: {
        lineHeight: "0",
        verticalAlign: "baseline",
        position: "relative",
        bottom: "auto",
        top: "-0.5em",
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
        fontSize: "calc(0.85 * var(--md-body-size, 1em))",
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
          paddingLeft: "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em))",
          boxLeft: "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em))",
          text: "",
        },
        {
          classes: ["cm-file-block", "cm-file-quote", "cm-file-code-line"],
          paddingLeft: "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em) + 16px)",
          boxLeft: "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em))",
          text: "code",
        },
        {
          classes: [
            "cm-file-block",
            "cm-file-quote",
            "cm-file-code-pad",
            "cm-file-code-pad-bottom",
          ],
          paddingLeft: "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em))",
          boxLeft: "calc(var(--line-pad, 0px) + 1.25 * var(--md-body-size, 1em))",
          text: "",
        },
      ],
      list: [
        {
          classes: ["cm-file-block", "cm-file-code-pad", "cm-file-code-pad-top"],
          paddingLeft: "calc(var(--line-pad, 0px) + 2 * var(--md-body-size, 1em))",
          boxLeft: "calc(var(--line-pad, 0px) + 2 * var(--md-body-size, 1em))",
          text: "",
        },
        {
          classes: ["cm-file-block", "cm-file-code-line"],
          paddingLeft: "calc(var(--line-pad, 0px) + 2 * var(--md-body-size, 1em) + 16px)",
          boxLeft: "calc(var(--line-pad, 0px) + 2 * var(--md-body-size, 1em))",
          text: "code2",
        },
        {
          classes: ["cm-file-block", "cm-file-code-pad", "cm-file-code-pad-bottom"],
          paddingLeft: "calc(var(--line-pad, 0px) + 2 * var(--md-body-size, 1em))",
          boxLeft: "calc(var(--line-pad, 0px) + 2 * var(--md-body-size, 1em))",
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
      paddingLeft: "calc(var(--line-pad, 0px) + 2 * var(--md-body-size, 1em) + 16px)",
      boxLeft: "calc(var(--line-pad, 0px) + 2 * var(--md-body-size, 1em))",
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
    expect(lines[0].classList.contains("cm-file-heading-border")).toBe(true);
    expect(lines[0].querySelector(".cm-file-inline-code")).not.toBeNull();
    expect(styles(lines[0]).fontSize).toBe("calc(2 * var(--md-body-size, 1em))");
    expect(themeCss()).toMatch(
      /\.cm-line\.cm-file-heading-border::after\s*\{[^}]*background-color:\s*var\(--color-line\)/,
    );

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
    expect(styles(codeLine).fontSize).toBe("calc(0.85 * var(--md-body-size, 1em))");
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
        classes: ["cm-file-heading", "cm-file-heading-1", "cm-file-heading-border"],
        fontSize: "calc(2 * var(--md-body-size, 1em))",
        fontWeight: "600",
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
        fontSize: "calc(0.85 * var(--md-body-size, 1em))",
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

describe("ブロックの間の余白", () => {
  function openView(doc: string, selection?: { anchor: number; head: number }): HTMLElement[] {
    const parent = document.createElement("div");
    document.body.append(parent);
    view = new EditorView({
      parent,
      state: EditorState.create({ doc, selection, extensions: [markdownPreview] }),
    });
    return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
  }
  const gapEm = (margin: HTMLElement) =>
    `${/calc\(([\d.]+) \* var\(--md-body-size, 1em\)\)/.exec(margin.style.height)?.[1] ?? "0"}em`;
  const gaps = () =>
    [...view!.contentDOM.querySelectorAll<HTMLElement>(".cm-file-margin")].map((margin) => {
      const previous = margin.previousElementSibling;
      return [previous?.classList.contains("cm-line") ? previous.textContent : null, gapEm(margin)];
    });

  it("見出しは上に 1.5em 下に 1em、段落は下に 1em、横線は上下に 1.5em の余白を置き、最初と最後のブロックと隣り合う余白は大きい方を残す", () => {
    openView("前\n\n# 見出し\n\n段落\n\n次の段落\n\n---\n\n終わり");

    expect(gaps()).toEqual([
      ["前", "1.5em"],
      ["見出し", "1em"],
      ["段落", "1em"],
      ["次の段落", "1.5em"],
      ["", "1.5em"],
    ]);
    expect(view!.state.doc.lines).toBe(11);
    expect(view!.contentDOM.querySelectorAll(".cm-line.cm-file-margin").length).toBe(0);
  });

  it("引用の中のブロックの間には余白を置き、最初と最後のブロックの上下には余白を置かない。引用の中の余白の要素には縦の線を引く", () => {
    const lines = openView("> 引用1\n>\n> 引用2");

    expect(lines.map((line) => line.textContent)).toEqual(["引用1", "", "引用2"]);
    expect(gaps()).toEqual([["引用1", "1em"]]);
    const margin = view!.contentDOM.querySelector<HTMLElement>(".cm-file-margin")!;
    expect({
      image: margin.style.backgroundImage,
      position: margin.style.backgroundPosition,
      size: margin.style.backgroundSize,
    }).toEqual({
      image: "linear-gradient(var(--color-line), var(--color-line))",
      position: "calc(var(--line-pad, 0px) + 0 * var(--md-body-size, 1em)) 0",
      size: "calc(0.25 * var(--md-body-size, 1em)) 100%",
    });

    openView("> # 見出し\n>\n> 段落");
    expect(gaps()).toEqual([["見出し", "1em"]]);
  });

  it("項目の中の 2 つ目以降の段落の上と、項目の間に空行があるリストの項目の間には 1em の余白を置き、入れ子のリストの上下には余白を置かない", () => {
    openView("- 一\n\n- 二");
    expect(gaps()).toEqual([["一", "1em"]]);

    openView("- 一\n\n  二");
    expect(gaps()).toEqual([["一", "1em"]]);

    openView("- 親\n  - 子");
    expect(gaps()).toEqual([]);
  });

  it("（US-077）ブロックの間の空行は高さ 0 になり、カーソルを置いても高さ 0 のまま、選択すると通常の高さで出る", () => {
    const lines = openView("前\n\n後");
    const blank = lines[1];
    expect(blank.classList.contains("cm-file-blank")).toBe(true);

    view!.dispatch({ selection: { anchor: view!.state.doc.line(2).from } });
    expect(blank.classList.contains("cm-file-blank")).toBe(true);

    view!.dispatch({
      selection: { anchor: view!.state.doc.line(1).from, head: view!.state.doc.line(3).to },
    });
    expect(blank.classList.contains("cm-file-blank")).toBe(false);
  });

  it("コードの囲みの中と HTML のブロックの中の空行は高さ 0 にしない", () => {
    const code = openView("```\na\n\nb\n```");
    expect(code[2].classList.contains("cm-file-blank")).toBe(false);
    expect(code[2].classList.contains("cm-file-code-line")).toBe(true);

    const html = openView("<pre>\na\n\nb\n</pre>");
    expect(html[2].classList.contains("cm-file-blank")).toBe(false);
  });
});

describe("見出しと HTML と文字参照と絵文字の PC のバッファでの出し方", () => {
  function openView(doc: string, selection?: { anchor: number; head: number }): HTMLElement[] {
    const parent = document.createElement("div");
    document.body.append(parent);
    view = new EditorView({
      parent,
      state: EditorState.create({ doc, selection, extensions: [markdownPreview] }),
    });
    return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
  }
  const themeCss = () =>
    [...document.head.querySelectorAll("style")].map((style) => style.textContent).join("\n");

  it("（US-077）複数行の Setext 見出しはすべての行が見出しになり、下の線は最後の行にだけ引かれ、先頭の 1 から 3 文字の空白は隠れる", () => {
    const doc = "  一行目\n二行目\n===";
    const lines = openView(doc);

    expect(lines.map((line) => line.textContent)).toEqual(["一行目", "二行目", ""]);
    expect(
      lines
        .slice(0, 2)
        .map((line) => [
          line.classList.contains("cm-file-heading-1"),
          line.classList.contains("cm-file-heading-border"),
        ]),
    ).toEqual([
      [true, false],
      [true, true],
    ]);
    expect(lines[2].classList.contains("cm-file-heading")).toBe(false);
    expect(lines[2].classList.contains("cm-file-blank")).toBe(true);
    expect(getComputedStyle(lines[2]).height).toBe("0px");
    expect(getComputedStyle(lines[0]).fontWeight).toBe("600");
    expect(getComputedStyle(lines[0]).fontSize).toBe("calc(2 * var(--md-body-size, 1em))");
    expect(themeCss()).toMatch(/\.cm-file-heading \{[^}]*font-weight:\s*600/);
    expect(themeCss()).toMatch(/\.cm-file-heading \{[^}]*overflow-wrap:\s*break-word/);

    const selected = openView(doc, { anchor: 0, head: doc.length });
    expect(selected[2].textContent).toBe("===");
    expect(selected[2].classList.contains("cm-file-blank")).toBe(false);

    const atx = openView("  # 見出し");
    expect(atx[0].textContent).toBe("見出し");
  });

  it("（US-077）見出しの中の画像・改行・HTML・文字参照・絵文字は本文と同じに描かれる", () => {
    const lines = openView("# 題 &amp; :tada: <kbd>K</kbd> ![図](https://e/a.png)");

    expect(lines[0].classList.contains("cm-file-heading-1")).toBe(true);
    expect(lines[0].textContent).toBe("題 & 🎉 K [画像: 図]");
    expect(lines[0].querySelector(".cm-file-kbd")?.textContent).toBe("K");
    expect([...lines[0].querySelectorAll(".cm-file-atom")].map((node) => node.textContent)).toEqual(
      ["&", "🎉"],
    );
  });

  it("（US-077）許可した HTML のタグを隠して中の文字に装飾を付け、style と on で始まる属性と表に無いタグは文字のまま残し、選択がかかる行ではタグを出す", () => {
    const doc = [
      '前 <kbd>K</kbd> <b style="color:red" onclick="x">太</b> <a href="https://e/a" target="_blank">リンク</a> 後',
      "",
      '<div align="center">中央</div>',
      "",
      "<h2>見出し</h2>",
      "",
      "<hr>",
      "",
      "前<br>後",
      "",
      "<table><tr><td>素</td></tr></table>",
    ].join("\n");
    const lines = openView(doc);
    const first = lines[0];
    const div = lines.find((line) => line.textContent === "中央")!;
    const heading = lines.find((line) => line.textContent === "見出し")!;
    const rule = lines.find((line) => line.classList.contains("cm-file-rule"))!;
    const breakLine = lines.find((line) => line.textContent === "前後")!;
    const table = lines.find((line) => line.textContent?.includes("<table>"))!;

    expect(first.textContent).toBe("前 K 太 リンク 後");
    expect(first.querySelector(".cm-file-kbd")?.textContent).toBe("K");
    expect(first.querySelector(".cm-file-strong")?.textContent).toBe("太");
    expect(first.querySelector(".cm-file-link")?.textContent).toBe("リンク");
    expect(first.innerHTML).not.toMatch(/color:red|onclick|target=/);
    expect(div.classList.contains("cm-file-align-center")).toBe(true);
    expect(div.classList.contains("cm-file-blank")).toBe(false);
    expect(div.textContent).toBe("中央");
    expect([
      heading.classList.contains("cm-file-heading-2"),
      heading.classList.contains("cm-file-heading-border"),
    ]).toEqual([true, true]);
    expect(rule.textContent).toBe("");
    expect(breakLine.querySelectorAll("br")).toHaveLength(1);
    expect(table.textContent).toBe("<table><tr><td>素</td></tr></table>");

    const selected = openView(doc, { anchor: 0, head: doc.length });
    expect(selected[0].textContent).toContain("<kbd>K</kbd>");
    expect(selected.find((line) => line.textContent?.includes("<div"))?.textContent).toBe(
      '<div align="center">中央</div>',
    );
  });

  it("（US-077）文字参照は文字にし、一覧に無い名前とコードの中は文字のまま残し、選択がかかる行ではソースの文字に戻す", () => {
    const doc = "A &amp; &#39; &#x1F600; &notaname;\n`&amp;`";
    const lines = openView(doc);

    expect(lines[0].textContent).toBe("A & ' 😀 &notaname;");
    expect(lines[1].textContent).toBe("&amp;");
    expect([...lines[0].querySelectorAll(".cm-file-atom")].map((node) => node.textContent)).toEqual(
      ["&", "'", "😀"],
    );

    const selected = openView(doc, { anchor: 0, head: doc.length });
    expect(selected[0].textContent).toBe("A &amp; &#39; &#x1F600; &notaname;");
    expect(selected[1].textContent).toBe("`&amp;`");
  });

  it("（US-077）絵文字のショートコードは行頭か半角の空白の後ろと 1 回絵文字にした後のものだけを絵文字にし、大文字と一覧に無い名前とコードとエスケープは文字のまま残す", () => {
    const lines = openView(
      "前 :tada: :+1:\n(:tada:)\n:TADA: :not_emoji:\n:tada:,:+1:\n`:tada:` \\:tada:",
    );

    expect(lines.map((line) => line.textContent)).toEqual([
      "前 🎉 👍",
      "(:tada:)",
      ":TADA: :not_emoji:",
      "🎉,👍",
      ":tada: :tada:",
    ]);
    const fenced = openView("```\n:tada:\n```");
    expect(fenced[1].textContent).toBe(":tada:");
    const nested = openView(
      "# 題 :tada:\n\n- 項 :tada:\n\n> 引 :tada:\n\n| :tada: |\n| --- |\n| :+1: |",
    );
    expect(nested.map((line) => line.textContent)).toContain("題 🎉");
    expect(nested.map((line) => line.textContent)).toContain("項 🎉");
    expect(nested.map((line) => line.textContent)).toContain("引 🎉");
    expect(view!.contentDOM.textContent).toContain("👍");
  });

  it("（US-077）タスクのリストのチェックボックスはテーマの強調色を使う", () => {
    const lines = openView("- [ ] 未\n- [x] 済");

    expect(
      lines.map((line) => {
        const box = line.querySelector<HTMLInputElement>(".cm-file-checkbox")!;
        return [box.disabled, box.checked];
      }),
    ).toEqual([
      [true, false],
      [true, true],
    ]);
    expect(themeCss()).toMatch(/\.cm-file-checkbox \{[^}]*accent-color:\s*var\(--color-accent\)/);
  });
});

describe("タスクと折りたたみと HTML の修正", () => {
  function openView(doc: string, extra: Extension[] = []): EditorView {
    view?.destroy();
    const parent = document.createElement("div");
    document.body.append(parent);
    view = new EditorView({
      parent,
      state: EditorState.create({ doc, extensions: [markdownPreview, ...extra] }),
    });
    return view;
  }
  const linesOf = (target: EditorView) => [
    ...target.contentDOM.querySelectorAll<HTMLElement>(".cm-line"),
  ];
  const gapsOf = (target: EditorView) =>
    [...target.contentDOM.querySelectorAll<HTMLElement>(".cm-file-margin")].map((margin) => {
      const previous = margin.previousElementSibling;
      return [
        previous?.classList.contains("cm-line") ? previous.textContent : null,
        `${/calc\(([\d.]+) \* var\(--md-body-size, 1em\)\)/.exec(margin.style.height)?.[1] ?? "0"}em`,
      ];
    });

  it("タスクの項目の印の無い行にはチェックボックスを出さない", () => {
    const continuation = openView("- [ ] 未\n  続き");
    expect(
      linesOf(continuation).map((line) => [
        line.textContent,
        line.querySelector(".cm-file-checkbox") !== null,
      ]),
    ).toEqual([
      ["未", true],
      ["続き", false],
    ]);

    const second = openView("- [ ] 未\n\n  二");
    expect(
      linesOf(second)
        .filter((line) => line.textContent !== "")
        .map((line) => [line.textContent, line.querySelector(".cm-file-checkbox") !== null]),
    ).toEqual([
      ["未", true],
      ["二", false],
    ]);

    const code = openView("- [ ] 未\n\n  ```\n  x\n  ```");
    expect(
      linesOf(code)
        .filter((line) => line.textContent === "x")
        .map((line) => line.querySelector(".cm-file-checkbox") !== null),
    ).toEqual([false]);
  });

  it("タスクの項目の 2 つ目の段落とコードの上に 1em の余白を置き、タスクの行の HTML と文字参照と絵文字を描く", () => {
    const second = openView("- [ ] 未\n\n  二");
    expect(gapsOf(second)).toEqual([["未", "1em"]]);

    const code = openView("- [ ] 未\n\n  ```\n  x\n  ```");
    expect(gapsOf(code)).toEqual([["未", "1em"]]);

    const html = openView("- [ ] <kbd>K</kbd> <b>太</b> &amp; :tada:");
    const line = linesOf(html)[0];
    expect(line.querySelector(".cm-file-kbd")?.textContent).toBe("K");
    expect(line.querySelector(".cm-file-strong")?.textContent).toBe("太");
    expect(line.textContent).toBe("K 太 & 🎉");
  });

  it("項目の中の空行が引用や表の前にあるリストでも loose と判定し、項目の間の余白を 1em にする", () => {
    const quote = openView("- 一\n\n  > 引用\n- 二");
    const quoteItem = linesOf(quote).find((line) => line.textContent?.includes("二"))!;
    expect(quoteItem.style.getPropertyValue("padding-top")).toBe("");
    expect(gapsOf(quote)).toEqual([
      ["一", "1em"],
      ["引用", "1em"],
    ]);

    const table = openView("- 一\n\n  | a |\n  | --- |\n- 二");
    const tableItem = linesOf(table).find((line) => line.textContent?.includes("二"))!;
    expect(tableItem.style.getPropertyValue("padding-top")).toBe("");
    expect(gapsOf(table).map(([, height]) => height)).toEqual(["1em", "1em"]);
  });

  it("閉じタグの無い自己終了の書式はタグの文字のまま出し、後続の行に装飾を広げない", () => {
    const v = openView('前 <b/> 後\n\n<div align="center"/>\n中央');
    const lines = linesOf(v);
    expect(lines[0].textContent).toBe("前 <b/> 後");
    expect(lines[0].querySelector(".cm-file-strong")).toBeNull();
    expect(lines[2].textContent).toBe('<div align="center"/>');
    expect(lines[2].classList.contains("cm-file-align-center")).toBe(false);
    expect(lines[3].classList.contains("cm-file-align-center")).toBe(false);
  });

  it("複数行の HTML の見出しはタグだけの行を見出しにせず、下線を最後の内容の行だけに引く", () => {
    const separated = openView("<h2>\n題\n</h2>");
    expect(
      linesOf(separated).map((line) => [
        line.classList.contains("cm-file-heading-2"),
        line.classList.contains("cm-file-heading-border"),
        line.textContent,
      ]),
    ).toEqual([
      [false, false, ""],
      [true, true, "題"],
      [false, false, ""],
    ]);

    const together = openView("<h2>題\n二行目</h2>");
    expect(
      linesOf(together).map((line) => [
        line.classList.contains("cm-file-heading-2"),
        line.classList.contains("cm-file-heading-border"),
        line.textContent,
      ]),
    ).toEqual([
      [true, false, "題"],
      [true, true, "二行目"],
    ]);
  });

  it("複数行にまたがる HTML のタグは窓の行でも隠し、カーソルをタグの文字に止めない", () => {
    const v = openView("前 <b>\ntext\n</b> 後");
    expect(visibleStops(v.state.doc.line(1).text, lineConcealed(v.state, 0))).toEqual([0, 1]);
    expect(visibleStops(v.state.doc.line(3).text, lineConcealed(v.state, 2))).toEqual([4, 5]);
  });

  it("折りたたみの前後のブロックに余白を置き、閉じたときは見出しの後ろ、開いたときは中身の最後の後ろに details の下の余白を置く", () => {
    const closed = openView("前\n\n<details>\n<summary>見出し</summary>\n中\n</details>\n\n後");
    expect(gapsOf(closed)).toEqual([
      ["前", "1em"],
      ["見出し", "1em"],
    ]);
    expect(linesOf(closed)[1].classList.contains("cm-file-blank")).toBe(true);
    const trailing = openView("前\n\n");
    expect(linesOf(trailing)[2].classList.contains("cm-file-blank")).toBe(true);

    const opened = openView(
      "前\n\n<details open>\n<summary>見出し</summary>\n\n中\n\n</details>\n\n後",
    );
    expect(gapsOf(opened)).toEqual([
      ["前", "1em"],
      ["中", "1em"],
    ]);

    const table = openView(
      "前\n\n<details open>\n<summary>見出し</summary>\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n</details>\n\n後",
    );
    expect(table.contentDOM.querySelectorAll(".cm-file-table-cell")).toHaveLength(4);
  });

  it("折りたたみの summary の中の見出しはタグを隠し、下線と下の余白を付けずに行の中に並べる", () => {
    const v = openView("<details>\n<summary><h2>題</h2></summary>\n中\n</details>");
    const buttons = [...v.contentDOM.querySelectorAll<HTMLElement>("[data-md-fold]")];

    expect(buttons.map((button) => button.textContent)).toEqual(["題"]);
    expect(buttons[0].classList.contains("cm-file-heading")).toBe(true);
    expect(buttons[0].classList.contains("cm-file-heading-2")).toBe(true);
    expect(buttons[0].classList.contains("cm-file-heading-border")).toBe(false);
    expect(v.contentDOM.querySelector(".cm-file-heading-border")).toBeNull();
    expect(buttons[0].closest(".cm-line")?.classList.contains("cm-file-heading")).toBe(false);
    expect(getComputedStyle(buttons[0]).fontSize).toBe("calc(1.5 * var(--md-body-size, 1em))");
    expect(v.contentDOM.textContent).not.toContain("<h2>");
  });

  it("折りたたみの summary のラベルは文字参照と許可タグと強調と絵文字を整え、見出しの下線と下の余白を付けない", () => {
    const entity = openView("<details>\n<summary><h2>A &amp; B</h2></summary>\n中\n</details>");
    const entityButtons = [...entity.contentDOM.querySelectorAll<HTMLElement>("[data-md-fold]")];
    expect(entityButtons.map((button) => button.textContent)).toEqual(["A & B"]);
    expect(entityButtons[0].classList.contains("cm-file-heading-2")).toBe(true);
    expect(entityButtons[0].classList.contains("cm-file-heading-border")).toBe(false);
    expect(entity.contentDOM.querySelector(".cm-file-heading-border")).toBeNull();
    expect(entityButtons[0].closest(".cm-line")?.classList.contains("cm-file-heading")).toBe(false);

    const tag = openView("<details>\n<summary><b>太</b></summary>\n中\n</details>");
    const tagButtons = [...tag.contentDOM.querySelectorAll<HTMLElement>("[data-md-fold]")];
    expect(tagButtons.map((button) => button.textContent)).toEqual(["太"]);
    expect(tagButtons[0].querySelector(".cm-file-strong")?.textContent).toBe("太");
    expect(tag.contentDOM.textContent).not.toContain("<b>");

    const emphasis = openView("<details>\n<summary><h2>*太*</h2></summary>\n中\n</details>");
    const emphasisButton = emphasis.contentDOM.querySelector<HTMLElement>("[data-md-fold]")!;
    expect(emphasisButton.textContent).toBe("太");
    expect(emphasisButton.querySelector(".cm-file-emphasis")?.textContent).toBe("太");

    const emoji = openView("<details>\n<summary><h2>:tada:</h2></summary>\n中\n</details>");
    const emojiButton = emoji.contentDOM.querySelector<HTMLElement>("[data-md-fold]")!;
    expect(emojiButton.textContent).toBe("🎉");
    expect(emojiButton.classList.contains("cm-file-heading-2")).toBe(true);
  });

  it.each([
    { label: "&amp; 結果", text: "& 結果", breaks: 0 },
    { label: "結果 &amp;", text: "結果 &", breaks: 0 },
    { label: ":tada: 完了", text: "🎉 完了", breaks: 0 },
    { label: "<br>次", text: "次", breaks: 1 },
    { label: "前<br>", text: "前", breaks: 1 },
    { label: "&amp;&lt;", text: "&<", breaks: 0 },
    { label: ":tada::tada:", text: "🎉🎉", breaks: 0 },
    { label: "<br><br>", text: "", breaks: 2 },
    { label: "<h2>&amp; 見出し</h2>", text: "& 見出し", breaks: 0, heading: 2 },
    { label: "<h2>:tada: 完了</h2>", text: "🎉 完了", breaks: 0, heading: 2 },
  ])(
    "折りたたみの summary のラベルが $label のときも、1 つのボタンがラベルの全内容を持ち、見出しの指定を引き継ぐ",
    ({ label, text, breaks, heading }) => {
      const v = openView(`<details>\n<summary>${label}</summary>\n中\n</details>`);
      const buttons = [...v.contentDOM.querySelectorAll<HTMLElement>("[data-md-fold]")];

      expect(buttons).toHaveLength(1);
      expect(buttons[0].tagName).toBe("BUTTON");
      expect(buttons[0].textContent).toBe(text);
      expect(buttons[0].querySelectorAll("br")).toHaveLength(breaks);
      expect(buttons[0].classList.contains("cm-file-heading")).toBe(heading !== undefined);
      if (heading !== undefined)
        expect(buttons[0].classList.contains(`cm-file-heading-${heading}`)).toBe(true);
      expect(v.contentDOM.textContent).not.toContain("&amp;");
    },
  );

  it("折りたたみの summary のラベルの画像は、本文と同じく画像の文字を出し、画像の記法を隠す", () => {
    const markdown = openView(
      "<details>\n<summary><h2>![alt](img.png)</h2></summary>\n中\n</details>",
      [markdownImageBase.of({ conversation: "c" })],
    );
    const markdownButton = markdown.contentDOM.querySelector<HTMLElement>("[data-md-fold]")!;
    expect(markdown.contentDOM.querySelectorAll("[data-md-fold]")).toHaveLength(1);
    expect(markdownButton.classList.contains("cm-file-heading-2")).toBe(true);
    expect(markdownButton.textContent).toBe("[画像: alt]");
    expect(markdownButton.querySelector(".cm-md-image")).toBeNull();
    expect(markdown.contentDOM.textContent).not.toContain("![alt]");

    const html = openView(
      '<details>\n<summary><img src="https://e/a.png" alt="a"></summary>\n中\n</details>',
    );
    const htmlButton = html.contentDOM.querySelector<HTMLElement>("[data-md-fold]")!;
    expect(html.contentDOM.querySelectorAll("[data-md-fold]")).toHaveLength(1);
    expect(htmlButton.textContent).toBe('<img src="https://e/a.png" alt="a">');
    expect(htmlButton.querySelector("img")).toBeNull();
  });
});

describe("リストの項目の直後にある表の字下げ", () => {
  const indents = (lines: HTMLElement[]) => lines.map((line) => em(line, "padding-left"));

  it("入れ子のリストの後ろの表は、そのリストの段の分だけ字下げする", () => {
    const lines = open(["- 親", "  - 子", "", "| a |", "| --- |", "| b |"]);
    const table = lines.slice(3);

    expect({
      indents: indents(table),
      origins: table.map((line) => declarations(line, "background-origin")[0]),
    }).toEqual({
      indents: [4, 4, 4],
      origins: ["content-box", "content-box", "content-box"],
    });
  });

  it("タスクのリストの後ろの表は 2em の字下げにする", () => {
    const lines = open(["- [ ] 未", "", "| a |", "| --- |", "| b |"]);

    expect(indents(lines.slice(2))).toEqual([2, 2, 2]);
  });

  it("引用の中のリストの後ろの表は、引用の字下げにリストの段の字下げを足す", () => {
    const lines = open(["> - 項目", ">", "> | a |", "> | --- |", "> | b |"]);
    const table = lines.slice(2);
    const left = "calc(var(--line-pad, 0px) + 3.25 * var(--md-body-size, 1em))";

    expect({
      indents: indents(table),
      ruleAtListHead: declarations(table[0], "background-position")[0].includes(`${left} top`),
    }).toEqual({
      indents: [3.25, 3.25, 3.25],
      ruleAtListHead: true,
    });
  });

  it("リストの項目の中に書いた表でも、直前の入れ子のリストの段の文の頭に揃える", () => {
    const lines = open(["- 親", "  - 子", "", "  | a |", "  | --- |", "  | b |"]);

    expect(indents(lines.slice(3))).toEqual([4, 4, 4]);
  });

  it("直前が段落の表と、別の引用に分かれた表は字下げしない", () => {
    const lines = open([
      "- 一",
      "",
      "| a |",
      "| --- |",
      "| b |",
      "",
      "段落",
      "",
      "| c |",
      "| --- |",
      "| d |",
    ]);
    const quoted = open(["> - 項目", "", "> | a |", "> | --- |", "> | b |"]);

    expect({
      afterList: indents(lines.slice(2, 5)),
      afterParagraph: indents(lines.slice(8, 11)),
      separateQuote: indents(quoted.slice(2)),
    }).toEqual({
      afterList: [2, 2, 2],
      afterParagraph: [0, 0, 0],
      separateQuote: [1.25, 1.25, 1.25],
    });
  });

  it("選択がかかる表の行は字下げを外し、ほかの行は字下げを保つ", () => {
    const doc = "- 親\n  - 子\n\n| a |\n| --- |\n| b |";
    const selected = "| b |";
    const from = doc.indexOf(selected);
    const parent = document.createElement("div");
    document.body.append(parent);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: from, head: from + selected.length },
        extensions: [markdownPreview],
      }),
    });
    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];

    expect({
      text: lines[5].textContent,
      selected: em(lines[5], "padding-left"),
      head: em(lines[3], "padding-left"),
      rule: em(lines[4], "padding-left"),
    }).toEqual({ text: "| b |", selected: 0, head: 4, rule: 4 });
  });
});

describe("ファイル表示の Markdown の折り返し", () => {
  function openFileLine(extensions: Extension[]): HTMLElement {
    view?.destroy();
    const parent = document.createElement("div");
    document.body.append(parent);
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "長い段落の行",
        extensions: [
          bufferTheme("main"),
          EditorView.decorations.of(
            Decoration.set([Decoration.line({ class: "cm-kind-code" }).range(0)]),
          ),
          ...extensions,
        ],
      }),
    });
    return view.contentDOM.querySelector<HTMLElement>(".cm-line")!;
  }

  it("（US-077）Markdown のファイルの行はウィンドウの幅で折り返し、コードのファイルの行は折り返さない", () => {
    const markdown = openFileLine([markdownPreview]);
    expect(getComputedStyle(markdown).whiteSpace).toBe("break-spaces");

    const code = openFileLine([]);
    expect(getComputedStyle(code).whiteSpace).toBe("pre");
  });
});
