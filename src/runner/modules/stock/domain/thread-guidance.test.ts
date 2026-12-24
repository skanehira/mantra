import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { threadGuidance } from "./thread-guidance";

it("スレッドには、設計書のスレッドの AI への指示の文をそのまま渡し、開発者が始めた会話には渡さない", () => {
  const document = readFileSync(
    new URL("../../../../../docs/design/features/stock-thread.md", import.meta.url),
    "utf8",
  );
  const expected = document
    .split("### スレッドの AI への指示")[1]!
    .split("```text\n")[1]!
    .split("\n```")[0]!;
  expect([threadGuidance({ kind: "thread" }), threadGuidance({ kind: "chat" })]).toEqual([
    expected,
    "",
  ]);
});
