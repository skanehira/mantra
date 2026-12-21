import { describe, expect, it } from "vite-plus/test";
import {
  decodeEntities,
  pairHtmlTags,
  parseHtmlTag,
  tagTokens,
  type HtmlTagToken,
} from "./markdown-html";

const tokens = (source: string): HtmlTagToken[] =>
  tagTokens(source).map((token) => ({
    ...token,
    tag: parseHtmlTag(source.slice(token.from, token.to))!,
  }));

describe("HTML のタグの解析", () => {
  it("名前・閉じタグ・属性の値を読み、引用符の中の > で切らない", () => {
    expect(parseHtmlTag('<a href="https://example.com/?a=1>2" title="題">')).toEqual({
      name: "a",
      closing: false,
      selfClosing: false,
      attrs: { href: "https://example.com/?a=1>2", title: "題" },
    });
    expect(parseHtmlTag("</kbd>")).toEqual({
      name: "kbd",
      closing: true,
      selfClosing: false,
      attrs: {},
    });
    expect(parseHtmlTag("<br />")).toEqual({
      name: "br",
      closing: false,
      selfClosing: true,
      attrs: {},
    });
  });

  it("許可した属性だけを残し、style・on で始まる属性と描かない属性を落とす", () => {
    const [tag] = tokens('<div align="center" style="color:red" onclick="x" class="c">');
    expect(tag.tag.attrs).toEqual({
      align: "center",
      style: "color:red",
      onclick: "x",
      class: "c",
    });
    expect(
      pairHtmlTags(tokens('<div align="center" style="color:red" onclick="x" class="c">'), 100)
        .pairs[0]!.attrs,
    ).toEqual({ align: "center" });
    expect(
      pairHtmlTags(tokens('<img src="a.png" alt="図" width="120px" height="bad" style="x">'), 100)
        .pairs[0]!.attrs,
    ).toEqual({ src: "a.png", alt: "図", width: "120px" });
    expect(pairHtmlTags(tokens('<div align="justify">中央</div>'), 100).pairs[0]!.attrs).toEqual(
      {},
    );
  });

  it("文字参照を文字にし、一覧に無い名前はそのまま残す", () => {
    expect(decodeEntities("&amp;")).toBe("&");
    expect(decodeEntities("&#39;")).toBe("'");
    expect(decodeEntities("&#x1F600;")).toBe("😀");
    expect(decodeEntities("&#59;")).toBe(";");
    expect(decodeEntities("&#x3B;")).toBe(";");
    expect(decodeEntities("&semi;")).toBe(";");
    expect(decodeEntities("&notaname;")).toBe("&notaname;");
  });
});

describe("HTML のタグの組", () => {
  it("入れ子の許可したタグを組み、対応しないタグと表に無いタグは残す", () => {
    const source = "<b>太 <i>斜</i></b><kbd>開</kbd><section>素</section><u>残</u>";
    const { pairs, unpaired } = pairHtmlTags(tokens(source), source.length);

    expect(
      pairs.map((pair) => [
        pair.tag.name,
        source.slice(pair.open.from, pair.open.to),
        pair.close && source.slice(pair.close.from, pair.close.to),
      ]),
    ).toEqual([
      ["i", "<i>", "</i>"],
      ["b", "<b>", "</b>"],
      ["kbd", "<kbd>", "</kbd>"],
    ]);
    expect(unpaired.map((token) => source.slice(token.from, token.to))).toEqual([
      "<section>",
      "</section>",
      "<u>",
      "</u>",
    ]);
  });

  it("属性のない br だけを改行にし、属性の付いた br と details・summary は組にしない", () => {
    const source = '<br><br class="x"><details><summary>題</summary></details>';
    const { pairs, unpaired } = pairHtmlTags(tokens(source), source.length);

    expect(pairs.map((pair) => pair.tag.name)).toEqual(["br"]);
    expect(unpaired.map((token) => source.slice(token.from, token.to))).toEqual([
      '<br class="x">',
      "<details>",
      "<summary>",
      "</summary>",
      "</details>",
    ]);
  });

  it("閉じタグの無い p と div は、揃えの指定があるときだけブロックの終わりまで組にする", () => {
    const source = '<div align="center">中央';
    const aligned = pairHtmlTags(tokens(source), source.length);
    const plain = pairHtmlTags(tokens("<div>中央"), 10);

    expect(
      aligned.pairs.map((pair) => [pair.tag.name, pair.innerFrom, pair.innerTo, pair.attrs]),
    ).toEqual([["div", 20, source.length, { align: "center" }]]);
    expect(plain.pairs).toEqual([]);
  });

  it("閉じタグの無い自己終了の書式は組にせず、表に無いタグとして残す", () => {
    const source = '<b/><kbd/><h2/><div align="center"/>';
    const { pairs, unpaired } = pairHtmlTags(tokens(source), source.length);

    expect(pairs).toEqual([]);
    expect(unpaired.map((token) => source.slice(token.from, token.to))).toEqual([
      "<b/>",
      "<kbd/>",
      "<h2/>",
      '<div align="center"/>',
    ]);
  });
});
