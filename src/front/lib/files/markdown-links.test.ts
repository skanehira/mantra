import { expect, it } from "vite-plus/test";
import { markdownLinks } from "./markdown-links";

function targets(text: string) {
  return markdownLinks(text).map(({ from, to, url }) => [text.slice(from, to), url]);
}

it("（US-077）直接書いた URL のホスト、ポート、クエリとフラグメントを保ち、対になる括弧と句読点を区別する", () => {
  const urls = [
    "https://example.com?x=1#f",
    "HTTPS://example.com/foo",
    "http://localhost:3000/path",
    "https://example.com/foo(bar)",
  ];
  expect(targets(`参照 ${urls[0]}。${urls[1]}, 「${urls[2]}」(${urls[3]}).`)).toEqual(
    urls.map((url) => [url, url]),
  );
});

it("（US-077）強調、取り消し線、表のセルを越えず、山括弧の内側も開く", () => {
  const urls = [
    "https://example.com/a",
    "https://example.com/b",
    "https://example.com/c",
    "https://example.com/d",
  ];
  expect(
    targets(`**${urls[0]}** ~~${urls[1]}~~ <${urls[2]}>\n\n|${urls[3]}|次|\n|---|---|`),
  ).toEqual(urls.map((url) => [url, url]));
});

it("（US-077）PC とスマホで名前が URL でも指定した宛先だけを使い、Web 以外・壊れた宛先・参照形式・例示は対象外にする", () => {
  const text = [
    '[https://example.com](<https://target.test> "タイトル")',
    "[メール](mailto:a@test) [https://relative.test](../file) [無効](https://bad:port) https:///",
    "[参照][ref] ![図](https://image.test) `https://code.test`",
    "```txt\nhttps://fence.test\n```",
    "",
    "    https://indent.test",
    "",
    "[ref]: https://ref.test",
  ].join("\n");
  expect(targets(text)).toEqual([
    ["https://example.com", "https://target.test"],
    ["https://target.test", "https://target.test"],
  ]);
});

it("（US-077）折りたたみの原文では節内と終了行直後のリンクを元の位置で開き、コード・画像・タグの属性は除く", () => {
  const inside = "https://inside.test";
  const after = "https://after.test";
  const text = [
    "<details>",
    "<summary>確認</summary>",
    `参照 ${inside}。`,
    "`https://code.test` ![図](https://image.test)",
    '<a href="https://attr.test">例</a>',
    "</details>",
    `[続き](${after})`,
  ].join("\n");
  expect(targets(text)).toEqual([
    [inside, inside],
    ["続き", after],
    [after, after],
  ]);
});

it("（US-077）リンク名の中でも画像の記法、コード例、強調の記号からは開かない", () => {
  const url = "https://example.com";
  expect(targets(`[![図](https://image.test)**資料**\`https://code.test\`](${url})`)).toEqual([
    ["資料", url],
    [url, url],
  ]);
});

it("（US-077）和文の句点の前で強調を閉じ、後続の画像、コードや別のリンクを区別する", () => {
  const a = "https://example.com/p";
  const b = "https://next.test/v";
  const text = `**${a}**。\`${b}\`、~~${a}~~。![図](${b})。${a}。[資料](${b})。${a}*~。`;
  expect(targets(text)).toEqual([
    [a, a],
    [a, a],
    [a, a],
    ["資料", b],
    [b, b],
    [`${a}*~`, `${a}*~`],
  ]);
  expect(markdownLinks(text, { plain: true }).map(({ url }) => url)).toEqual([a, a, a, `${a}*~`]);
});

it("（US-077）www. の直後に続くコードと画像を除外し、名前付きリンクの宛先だけを開く", () => {
  const prefix = "www.example.com/p。";
  const url = "https://next.test/v";
  const text = [`\`${url}\``, `![図](${url})`, `[${url}](../file)`, `[資料](${url})`]
    .map((part) => prefix + part)
    .join(" ");
  expect(targets(text)).toEqual([
    ["資料", url],
    [url, url],
  ]);
  expect(markdownLinks(text, { plain: true })).toEqual([]);
});

it("（US-077）IPv6 ホストとクエリの角括弧を残し、壊れたホストと参照形式は開かない", () => {
  const host = "http://[::1]:5180";
  const query = "HTTPS://localhost/path?arr[foo]=bar&filter[date][start]=1#f";
  const text = `${host}。${query}。[https://ref.test][ref] http://[::1 http://[::1]:bad\n\n[ref]: https://other.test`;
  expect(targets(text)).toEqual([
    [host, host],
    [query, query],
  ]);
});

it("（US-077）スキーム全体が HTTP または HTTPS のときだけ開き、クエリに含まれる URL を保つ", () => {
  const url = "HTTPS://example.com/p?next=https://next.test/v";
  expect(
    targets(`git+https://example.com/p other.http://host test-https://a xhttp://b 日本語${url}`),
  ).toEqual([[url, url]]);
});

it("（US-077）和文の山括弧と引用符で区切り、全角の括弧は URL 内で対になるものだけを残す", () => {
  const url = "https://example.com/［項目］｛a｝〔b〕";
  const ends = Array.from("］｝〉》〕〗〙〛＞»›");
  expect(targets(ends.map((end) => `〈${url}${end}次`).join(" "))).toEqual(
    ends.map(() => [url, url]),
  );
});

it("（US-077）半角のかぎ括弧、全角の引用符や山括弧で囲まれた URL は閉じ記号の前で終わる", () => {
  const url = "https://example.com/p";
  const pairs = ["｢｣", "＂＂", "＇＇", "〝〟", "﹁﹂", "｟｠", "〈〉", "❮❯", "⟪⟫"];
  const text = pairs.map(([left, right]) => `📖${left}${url}${right}次`).join(" ");
  expect(targets(text)).toEqual(pairs.map(() => [url, url]));
});

it("（US-077）URL の途中の引用符と山括弧は区切り、入れ子の括弧では内側から対を取る", () => {
  const url = "https://example.com/p｟⦉a⦊｠⦍b⦐";
  expect(targets(`${url}＂注＂ ${url}⟨注⟩ ${url}⌋次 ${url}（a]次`)).toEqual([
    [url, url],
    [url, url],
    [url, url],
    [`${url}（a`, `${url}（a`],
  ]);
});

it("（US-077）URL 中の対になる記号や角括弧を保ち、URL がリンク名なら指定された宛先を使う", () => {
  const url = "https://example.com/p*art*~?arr[foo]=bar#f";
  const target = "https://next.test/v";
  expect(targets(`${url}。[${url}](${target})`)).toEqual([
    [url, url],
    [url, target],
    [target, target],
  ]);
  expect(
    markdownLinks(url, { mode: "pc" }).map(({ from, to, url: resolved, kind }) => ({
      text: url.slice(from, to),
      url: resolved,
      kind,
    })),
  ).toEqual([{ text: url, url, kind: "direct" }]);
});

it("（US-077）連続した角括弧を含む URL は、リンク名なら指定先だけ、原文ならクエリの末尾までを開く", () => {
  const url = "https://example.com/p?flag[foo][bar]&x=1";
  const target = "https://next.test/v";
  const text = `${url}。[${url}](${target}) [${url}](../file) [${url}][ref]\n\n[ref]: ${target}`;
  expect(targets(text)).toEqual([
    [url, url],
    [url, target],
    [target, target],
  ]);
  expect(markdownLinks(text, { plain: true })).toEqual([{ from: 0, to: url.length, url }]);
});

it("（US-077）対になる括弧を含むクエリの直後でも、画像や独立したリンク名を URL に含めない", () => {
  const url = "https://example.com/p?arr[foo](bar)#f";
  const target = "https://next.test/v";
  expect(targets(`${url}![図](${target}) ${url}[資料](${target})`)).toEqual([
    [url, url],
    [url, url],
    ["資料", target],
    [target, target],
  ]);
});

it("（US-077）IPv6 の直後に角括弧を含むリンク名があっても、ホストとリンク名を区別する", () => {
  const host = "http://[::1]";
  const label = "https://example.com/p?flag[foo][bar]";
  const target = "https://next.test/v";
  expect(targets(`${host}[${label}](${target})`)).toEqual([
    [host, host],
    [label, target],
    [target, target],
  ]);
});

it("（US-077）クエリやフラグメントの直後に相対リンクが続くとき、表示名の URL も開かない", () => {
  const query = "https://example.com/p?x=1";
  const fragment = "https://example.com/p#anchor";
  const text = [
    `${query}[資料](guide.md)`,
    `${fragment}[参照 https://next.test/v](<docs/guide.md> "例 (前編")`,
    "www.example.com/p?group[https://next.test/v][other]=value[参照 https://next.test/v](#見出し)",
  ].join(" ");
  expect(targets(text)).toEqual([
    [query, query],
    [fragment, fragment],
  ]);
  expect(markdownLinks(text, { plain: true }).map(({ url }) => url)).toEqual([query, fragment]);
});

it("（US-077）URL に接する参照形式のリンクは別の行の定義と照合し、名前にも宛先にもリンクを付けない", () => {
  const url = "https://example.com/p?x=1";
  const name = "https://next.test/v";
  const target = "https://target.test/doc";
  const text = [
    `${url}[資料][id] ${url}[参照 ${name}][] ${url}[${name}]`,
    "",
    `[ID]: ${target}`,
    `[参照 ${name}]: ${target}`,
    `[${name}]: ${target}`,
  ].join("\n");
  expect(targets(text)).toEqual([
    [url, url],
    [url, url],
    [url, url],
  ]);
});

it("（US-077）角括弧の中が URL でも配列のクエリを末尾まで保ち、リンク名なら外側の宛先を開く", () => {
  const url = "https://example.com/p?group[https://next.test/v][other]=value";
  const target = "https://target.test/doc";
  const text = `${url}[${url}](${target}) [${url}](guide.md) ![図](${target})`;
  expect(targets(text)).toEqual([
    [url, url],
    [url, target],
    [target, target],
  ]);
  expect(markdownLinks(text, { plain: true })).toEqual([{ from: 0, to: url.length, url }]);
});

it("（US-077）リンク名の URL に角括弧と丸括弧が連続しても、外側のリンク先だけを開く", () => {
  const name = "https://example.com/p?ref=x[foo](y)";
  const target = "https://target.test/doc";
  const text = `[${name}](${target}) [${name}](guide.md)`;
  expect(targets(text)).toEqual([
    [name, target],
    [target, target],
  ]);
  expect(markdownLinks(text, { plain: true })).toEqual([]);
});

it("（US-077）配列の途中のキーと同名の参照定義があっても、クエリを残して後続の参照だけを除く", () => {
  const url = "https://example.com/p?group[user][id][key]=value";
  const text = `${url}[資料][id]\n\n[id]: https://target.test/doc`;
  expect(targets(text)).toEqual([[url, url]]);
});

it("（US-077）前の文に閉じていない角括弧があっても直後のリンク名を URL に含めない", () => {
  const url = "https://example.com/p?x=1";
  expect(targets(`[ 未完 ${url}[参照 https://next.test/v](guide.md)`)).toEqual([[url, url]]);
});

it("（US-077）PC の範囲は Markdown のリンクを [ から ) まで、参照形式をリンク全体にし、HTML の a はリンク名だけにする", () => {
  const text = [
    '前 [操作ガイド](https://e.com/guide "題") 後',
    '参照 [資料][id] と [無い][none] と <a href="https://e.com/html">リンク名</a> と <https://e.com/auto> と https://e.com/direct。',
    "",
    "[id]: https://e.com/doc",
  ].join("\n");
  expect(
    markdownLinks(text, { mode: "pc" }).map(({ from, to, url, kind, underline }) => ({
      text: text.slice(from, to),
      url,
      kind,
      underline,
    })),
  ).toEqual([
    {
      text: '[操作ガイド](https://e.com/guide "題")',
      url: "https://e.com/guide",
      kind: "markdown",
      underline: false,
    },
    {
      text: "[資料][id]",
      url: "https://e.com/doc",
      kind: "reference",
      underline: false,
    },
    {
      text: "リンク名",
      url: "https://e.com/html",
      kind: "html",
      underline: true,
    },
    {
      text: "https://e.com/auto",
      url: "https://e.com/auto",
      kind: "autolink",
      underline: true,
    },
    {
      text: "https://e.com/direct",
      url: "https://e.com/direct",
      kind: "direct",
      underline: true,
    },
  ]);
});

it("（US-077）定義の無い参照形式や開けない href の HTML は PC でもリンクにしない", () => {
  expect(markdownLinks("[資料][なし]", { mode: "pc" })).toEqual([]);
  expect(markdownLinks('<a href="mailto:a@test">宛先</a>', { mode: "pc" })).toEqual([]);
  expect(markdownLinks('<a href="guide.md">相対</a>', { mode: "pc" })).toEqual([]);
});

it("（US-077）回答の行の PC の範囲はコード・リンク・画像の中を除いた直接書いた URL だけを返す", () => {
  const url = "https://e.com/direct";
  const text = `[参照 ${url}](https://e.com/link) \`${url}\` ![図](${url}) ${url}。`;
  expect(
    markdownLinks(text, { plain: true, mode: "pc" }).map(({ from, to, url, kind, underline }) => ({
      text: text.slice(from, to),
      url,
      kind,
      underline,
    })),
  ).toEqual([{ text: url, url, kind: "direct", underline: true }]);
});

it("（US-077）PC でも強調・取り消し線の閉じ記号と表のセルの区切りを越えて直接 URL を取り込まない", () => {
  const text = "**https://e.com/a** ~~https://e.com/b~~\n\n| https://e.com/c | 次 |\n| --- | --- |";
  expect(
    markdownLinks(text, { mode: "pc" }).map(({ from, to, url, kind }) => ({
      text: text.slice(from, to),
      url,
      kind,
    })),
  ).toEqual([
    { text: "https://e.com/a", url: "https://e.com/a", kind: "direct" },
    { text: "https://e.com/b", url: "https://e.com/b", kind: "direct" },
    { text: "https://e.com/c", url: "https://e.com/c", kind: "direct" },
  ]);
});

it("（US-077）PC でも省略参照形式は同じ本文の定義と照合して開く", () => {
  const text = "[資料][] と [無い][]\n\n[資料]: https://e.com/doc";
  expect(
    markdownLinks(text, { mode: "pc" }).map(({ from, to, url, kind }) => ({
      text: text.slice(from, to),
      url,
      kind,
    })),
  ).toEqual([{ text: "[資料][]", url: "https://e.com/doc", kind: "reference" }]);
});

it("（US-077）PC でも href が開けない HTML の a のリンク名にある URL は直接 URL として開かない", () => {
  expect(markdownLinks('<a href="guide.md">https://e.com/x</a>', { mode: "pc" })).toEqual([]);
  expect(markdownLinks('<a href="mailto:a@b">https://e.com/x</a>', { mode: "pc" })).toEqual([]);
  expect(markdownLinks("<a>https://e.com/x</a>", { mode: "pc" })).toEqual([]);
  const text = 'https://e.com/out <a href="guide.md">https://e.com/x</a> https://e.com/after';
  expect(
    markdownLinks(text, { mode: "pc" }).map(({ from, to, url, kind }) => ({
      text: text.slice(from, to),
      url,
      kind,
    })),
  ).toEqual([
    { text: "https://e.com/out", url: "https://e.com/out", kind: "direct" },
    { text: "https://e.com/after", url: "https://e.com/after", kind: "direct" },
  ]);
});
