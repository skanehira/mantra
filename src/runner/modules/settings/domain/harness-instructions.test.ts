import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { harnessInstructions } from "./harness-instructions";

const section = readFileSync(
  new URL("../../../../../docs/design/features/harness.md", import.meta.url),
  "utf8",
)
  .split("### ハーネスの追加の指示\n")[1]!
  .split("\n### ")[0]!;
const block = section.split("```text\n")[1]!.split("\n```")[0]!;

it("ハーネスがあるときの追加の指示は、プラグインの名前の付いたスキルを使わせる設計書の文と一致する", () => {
  expect(harnessInstructions({ name: "harness" })).toBe(block);
});

it("ハーネスが無いときは追加の指示を渡さない", () => {
  expect(harnessInstructions(null)).toBe("");
});
