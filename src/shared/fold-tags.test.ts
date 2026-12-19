import { expect, it } from "vite-plus/test";
import { stripFoldTags } from "./fold-tags";

it("折りたたみのタグだけを除き、コードの囲みの中にあるタグの文字は残す", () => {
  const text = [
    "<details>",
    "<summary>結果</summary>",
    "中身",
    "```html",
    "<details>",
    "<summary>例</summary>",
    "</details>",
    "```",
    "</details>",
    "後",
    "",
  ].join("\n");
  expect(stripFoldTags(text)).toBe(
    "結果\n中身\n```html\n<details>\n<summary>例</summary>\n</details>\n```\n後\n",
  );
});

it("同じ行の見出しのタグは除いて見出しの文字を残し、空の見出しは空行にする", () => {
  expect(stripFoldTags("<details><summary>題</summary>\n</details>")).toBe("題");
  expect(
    stripFoldTags(
      ["前", "<details>", "<summary></summary>", "中身", "</details>", "後"].join("\n"),
    ),
  ).toBe("前\n\n中身\n後");
});

it("コード例、文中の例、字下げしたコード、不正や未完のタグは文字のまま残す", () => {
  const text = [
    "例: <details> タグの使い方",
    "`<details>`",
    "    <details>",
    "<details>",
    '<details class="x">',
    "</details>",
    "",
  ].join("\n");
  expect(stripFoldTags(text)).toBe(text);
});

it("引用やリストの中のコードの囲みを越えてタグを消さない", () => {
  const quoted = ["> ```", "> <details>", "> </details>", "> ```", ""].join("\n");
  expect(stripFoldTags(quoted)).toBe(quoted);
  const listed = ["- 項目", "    ```", "    <details>", "    </details>", "    ```", ""].join("\n");
  expect(stripFoldTags(listed)).toBe(listed);
});
