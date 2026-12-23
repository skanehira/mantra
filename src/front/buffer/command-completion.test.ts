import { describe, expect, it } from "vite-plus/test";
import { commandCompletion } from "./command-completion";
import type { CompletionItem } from "./completion-window";

const item = (insert: string): CompletionItem => ({
  insert,
  label: insert,
  description: "列",
});
const complete = (name: string) =>
  name === "status"
    ? (query: string) => [item("pending"), item(query)].slice(0, query ? 2 : 1)
    : undefined;

describe("コマンド行の補完の規則", () => {
  it("コマンドの名前と空白のあとに 1 つ目の引数を書いているあいだだけ候補を返す", () => {
    expect(commandCompletion("status ", ":", complete)).toEqual({
      query: "",
      items: [item("pending")],
    });
    expect(commandCompletion("status p", ":", complete)).toEqual({
      query: "p",
      items: [item("pending"), item("p")],
    });
  });
  it.each([
    ["引数が無い", "status"],
    ["2 つ目の引数を書き始めた", "status pending "],
    ["空白を 2 つ置いた", "status  p"],
    ["登録に無いコマンド", "other p"],
  ] as const)("%sでは候補を返さない", (_case, input) => {
    expect(
      commandCompletion(input, ":", (name) =>
        name === "status" ? (query) => [item(query)] : undefined,
      ),
    ).toBeNull();
  });
  it.each(["/", "?"] as const)(
    "コマンド行が : で始まらない (%s) ときは候補を返さない",
    (prefix) => {
      expect(commandCompletion("status p", prefix, complete)).toBeNull();
    },
  );
});
