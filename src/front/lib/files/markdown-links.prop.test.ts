import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { linkAt, markdownLinks } from "./markdown-links";

const word = fc
  .array(fc.constantFrom("A", "ガ", "🗂"), { minLength: 1, maxLength: 12 })
  .map((chars) => chars.join(""));

test.prop([
  fc.constantFrom(
    ["*", "a*b"],
    ["**", "a*b"],
    ["_", "file_name"],
    ["__", "file_name"],
    ["~~", "~user"],
  ),
  fc.constantFrom(
    "?filter[date]=1#f",
    "?arr[foo][bar]&x=1",
    "?ref=[x][]#f",
    "#ref[x][y]%3D1",
    "?group[https://next.test/v][other]=value",
    "#group[user][https://next.test/v][other]&x=1",
    "[foo][bar]/doc?q=1",
  ),
  fc.boolean(),
])(
  "（US-077）強調と同じ記号を含む URL でも、パス、クエリ、フラグメントの角括弧を保つ",
  ([mark, path], tail, plain) => {
    const before = `${mark}見出し${mark} `;
    const url = `http://[::1]:5180/${path}${tail}`;
    expect(markdownLinks(`${before}${url}。`, { plain })).toEqual([
      { from: before.length, to: before.length + url.length, url },
    ]);
  },
);

test.prop([word, word, word, word, word])(
  "（US-024）同じ行の各リンクは名前と URL の先頭から最後の文字でだけ開き、括弧、空白と前後の文では開かない",
  (before, first, middle, second, after) => {
    const a = "https://a.test";
    const b = "https://b.test";
    const text = `${before} [${first}](${a})${middle}[${second}](${b}) ${after}`;
    const links = markdownLinks(text);
    const expected = Array<string | undefined>(text.length).fill(undefined);
    const assign = (index: number, name: string, url: string) => {
      expected.fill(url, index + 1, index + 1 + name.length);
      const start = index + name.length + 3;
      expected.fill(url, start, start + url.length);
    };
    assign(text.indexOf("["), first, a);
    assign(text.lastIndexOf("["), second, b);
    expect(Array.from({ length: text.length }, (_, pos) => linkAt(links, pos)?.url)).toEqual(
      expected,
    );
  },
);
