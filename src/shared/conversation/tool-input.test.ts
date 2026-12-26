import { expect, it } from "vite-plus/test";
import { compactToolInput } from "./tool-input";

it("Bash は 1 行目と説明だけを残し、裏で動かすときは全文を残す", () => {
  expect(
    compactToolInput("Bash", {
      command: "npm run build\nnpm run test",
      description: "ビルドとテスト",
      timeout: 120000,
    }),
  ).toEqual({ command: "npm run build", description: "ビルドとテスト" });
  expect(
    compactToolInput("Bash", {
      command: "npm run build\nnpm run test",
      description: "裏で動かす",
      run_in_background: true,
    }),
  ).toEqual({
    command: "npm run build\nnpm run test",
    description: "裏で動かす",
    run_in_background: true,
  });
});

it("Edit と Write は file_path だけを残す", () => {
  expect(
    compactToolInput("Edit", {
      file_path: "/p/a.ts",
      old_string: "old",
      new_string: "new",
      replace_all: false,
    }),
  ).toEqual({ file_path: "/p/a.ts" });
  expect(compactToolInput("Write", { file_path: "/p/b.ts", content: "created" })).toEqual({
    file_path: "/p/b.ts",
  });
});

it("そのほかのツールの入力は変えない", () => {
  const input = { file_path: "/p/a.ts", offset: 1, limit: 20 };
  expect(compactToolInput("Read", input)).toBe(input);
  expect(compactToolInput("Agent", { description: "調べる", prompt: "本文" })).toEqual({
    description: "調べる",
    prompt: "本文",
  });
  expect(compactToolInput("Bash", { description: "コマンドなし" })).toEqual({
    description: "コマンドなし",
  });
});
