import { describe, expect, it } from "vite-plus/test";
import { shrinkToolInput } from "./tool-input";

describe("ツールの実行の入力の縮小", () => {
  it.each([
    [
      "Bash は1行目と説明だけを残す",
      "Bash",
      { command: "echo a\necho b", description: "調べる", run_in_background: false, timeout: 1000 },
      { command: "echo a", description: "調べる" },
    ],
    [
      "Bash の裏で動かす指定は全文と指定を残す",
      "Bash",
      { command: "echo a\necho b", description: "調べる", run_in_background: true, timeout: 1000 },
      { command: "echo a\necho b", description: "調べる", run_in_background: true },
    ],
    [
      "Bash の CRLF のコマンドは1行目だけを残す",
      "Bash",
      { command: "echo a\r\necho b" },
      { command: "echo a" },
    ],
    [
      "Bash の先頭が空行のコマンドは空文字を残す",
      "Bash",
      { command: "\necho b", description: "調べる" },
      { command: "", description: "調べる" },
    ],
    [
      "Edit はファイルのパスだけを残す",
      "Edit",
      { file_path: "/work/a.ts", old_string: "a", new_string: "b" },
      { file_path: "/work/a.ts" },
    ],
    [
      "Write はファイルのパスだけを残す",
      "Write",
      { file_path: "/work/a.ts", content: "hello" },
      { file_path: "/work/a.ts" },
    ],
    [
      "上以外のツールは入力をそのまま残す",
      "Read",
      { file_path: "/work/a.ts", offset: 10 },
      { file_path: "/work/a.ts", offset: 10 },
    ],
  ])("%s", (_title, name, input, expected) => {
    expect(shrinkToolInput(name, input)).toEqual(expected);
  });
});
