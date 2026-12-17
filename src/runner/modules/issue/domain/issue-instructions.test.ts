import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { issueInstructions } from "./issue-instructions";

const read = (path: string) =>
  readFileSync(new URL(`../../../../../docs/design/features/${path}`, import.meta.url), "utf8");
const expected = read("issue.md")
  .split("### issue の扱いの追加の指示\n")[1]!
  .split("```text\n")[1]!
  .split("\n```")[0]!;
const harnessRow = (current: "ある" | "無い") =>
  read("harness.md")
    .split("\n")
    .find((line) => line.startsWith(`| ${current} | 会話の実行`))!
    .split(" | ")
    .at(-1)!
    .replace(/ \|$/, "");

it("ハーネスの版があるとき、issue の型のファイルをランタイムのディレクトリの絶対パスで指す", () => {
  const path = "/state/harness/versions/abc/codex";
  const file = harnessRow("ある")
    .replace(/^`(.*)`$/, "$1")
    .replace("<ランタイムのディレクトリ>", path);
  expect(issueInstructions({ path })).toBe(expected.replace("<issue の型のファイル>", file));
});

it("ハーネスの版が無いとき、issue の型のファイルを dev-spec のスキルのディレクトリで指す", () => {
  expect(issueInstructions(null)).toBe(
    expected.replace("<issue の型のファイル>", harnessRow("無い").replace(/^文「(.*)」$/, "$1")),
  );
});
