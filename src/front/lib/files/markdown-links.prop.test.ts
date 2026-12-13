import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { linkAt, markdownLinks } from "./markdown-links";

const word = fc.array(fc.constantFrom("A", "ガ", "🗂"), { minLength: 1, maxLength: 12 }).map(chars => chars.join(""));

test.prop([word, word, word, word, word])("（US-024）同じ行の各リンクは名前と URL の先頭から最後の文字でだけ開き、括弧、空白と前後の文では開かない", (before, first, middle, second, after) => {
  const a = "https://a.test";
  const b = "https://b.test";
  const text = `${before} [${first}](${a})${middle}[${second}](${b}) ${after}`;
  const links = markdownLinks(text);
  const expected = Array<string | undefined>(text.length).fill(undefined);
  const assign = (index: number, name: string, url: string) => {
    expected.fill(url, index+1, index+1+name.length);
    const start = index + name.length + 3;
    expected.fill(url, start, start + url.length);
  };
  assign(text.indexOf("["), first, a);
  assign(text.lastIndexOf("["), second, b);
  expect(Array.from({ length: text.length }, (_, pos) => linkAt(links,pos)?.url)).toEqual(expected);
});
