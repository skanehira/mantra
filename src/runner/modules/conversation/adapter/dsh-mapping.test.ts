import { expect, it } from "vite-plus/test";
import { mapTool } from "./dsh-mapping";

it.each([
  ["read", { file_path: "README", offset: 4 }, { name: "Read", input: { file_path: "README" } }],
  [
    "grep",
    { pattern: "TODO", path: "src", glob: "*.ts" },
    { name: "Grep", input: { pattern: "TODO", path: "src" } },
  ],
  ["glob", { pattern: "*.ts", path: "." }, { name: "Glob", input: { pattern: "*.ts" } }],
  ["apply_patch", { patch: "diff" }, { name: "apply_patch", input: { patch: "diff" } }],
] as const)("dsh の %s を会話に記録する名前と引数に写す", (name, input, expected) => {
  expect(mapTool(name, input)).toEqual(expected);
});
