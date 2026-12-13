import { expect, it } from "vite-plus/test";
import { markdownLinks } from "./markdown-links";

function targets(text: string) {
  return markdownLinks(text).map(({ from, to, url }) => [text.slice(from, to), url]);
}

it("（US-077）直接書いた URL のホスト、ポート、クエリとフラグメントを保ち、対になる括弧と句読点を区別する", () => {
  const urls = ["https://example.com?x=1#f", "HTTPS://example.com/foo", "http://localhost:3000/path", "https://example.com/foo(bar)"];
  expect(targets(`参照 ${urls[0]}。${urls[1]}, 「${urls[2]}」(${urls[3]}).`)).toEqual(urls.map(url => [url,url]));
});

it("（US-077）強調、取り消し線、表のセルを越えず、山括弧の内側も開く", () => {
  const urls = ["https://example.com/a", "https://example.com/b", "https://example.com/c", "https://example.com/d"];
  expect(targets(`**${urls[0]}** ~~${urls[1]}~~ <${urls[2]}>\n\n|${urls[3]}|次|\n|---|---|`)).toEqual(urls.map(url => [url,url]));
});

it("（US-077）PC とスマホで名前が URL でも指定した宛先だけを使い、Web 以外・壊れた宛先・参照形式・例示は対象外にする", () => {
  const text = [
    '[https://example.com](<https://target.test> "タイトル")',
    '[メール](mailto:a@test) [https://relative.test](../file) [無効](https://bad:port) https:///',
    '[参照][ref] ![図](https://image.test) `https://code.test`',
    '```txt\nhttps://fence.test\n```',
    '', '    https://indent.test', '', '[ref]: https://ref.test',
  ].join("\n");
  expect(targets(text)).toEqual([["https://example.com", "https://target.test"], ["https://target.test","https://target.test"]]);
});
