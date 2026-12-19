import { describe, expect, it } from "vite-plus/test";
import { markdown } from "./markdown-syntax";

function spans(source: string, name: string): string[] {
  const found: string[] = [];
  markdown.parse(source).iterate({
    enter(node) {
      if (node.name === name) found.push(source.slice(node.from, node.to));
    },
  });
  return found;
}

describe("日本語の中の強調の読み方", () => {
  it("約物に接した ** の外側が日本語の文字でも、太字として読む", () => {
    expect(spans("これは**「重要」**です", "StrongEmphasis")).toEqual(["**「重要」**"]);
    expect(spans("**注意。**次の文", "StrongEmphasis")).toEqual(["**注意。**"]);
  });
});
