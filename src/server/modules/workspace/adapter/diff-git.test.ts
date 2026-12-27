import { describe, expect, it } from "vite-plus/test";
import { ScriptedGit } from "../../../../test/scripted-git";
import { createDiffGit } from "../../../../shared/workspace/git-cli";
import diffs from "./diff-git-diffs.json";

const readDiff = async (stdout: string) => {
  const git = new ScriptedGit([{ match: /diff --patch-with-raw/, stdout }]);
  const files = await createDiffGit(git).diff("/repo", "base", "head");
  return { files, args: git.calls[0]!.args };
};

describe("差分の git のアダプタ", () => {
  it("利用者の diff の設定に左右されない差分を、基準から先頭まで頼む", async () => {
    const { args } = await readDiff("");
    expect(args).toEqual([
      "-c",
      "diff.suppressBlankEmpty=false",
      "diff",
      "--patch-with-raw",
      "-z",
      "--find-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--no-relative",
      "--submodule=short",
      "--no-indent-heuristic",
      "--output-indicator-new=+",
      "--output-indicator-old=-",
      "--output-indicator-context= ",
      "base",
      "head",
      "--",
    ]);
  });

  it("コミットが無く git が失敗すると差分を返さない", async () => {
    const git = new ScriptedGit([
      { match: /diff --patch-with-raw/, stderr: "fatal: bad object head", exitCode: 128 },
    ]);
    expect(await createDiffGit(git).diff("/repo", "base", "head")).toBeNull();
  });

  it("改行を含む改名とバイナリを1件ずつ返す", async () => {
    expect((await readDiff(diffs.renameAndBinary)).files).toEqual([
      { path: "binary.bin", status: "added", binary: true, hunks: [] },
      { path: "設計\nの改名.md", status: "renamed", binary: false, hunks: [] },
    ]);
  });

  it("diffの設定にかかわらず空の共通行と元の行番号を返す", async () => {
    expect((await readDiff(diffs.blankContext)).files?.[0]?.hunks[0]?.lines).toEqual([
      { kind: "ctx", oldNo: 1, newNo: 1, text: "first" },
      { kind: "ctx", oldNo: 2, newNo: 2, text: "" },
      { kind: "del", oldNo: 3, newNo: null, text: "old" },
      { kind: "add", oldNo: null, newNo: 3, text: "new" },
      { kind: "ctx", oldNo: 4, newNo: 4, text: "" },
      { kind: "ctx", oldNo: 5, newNo: 5, text: "last" },
    ]);
  });

  it("Gitが引用しないUnicodeの区切り記号を含むパスをそのまま返す", async () => {
    expect((await readDiff(diffs.unicodeSeparator)).files).toEqual([
      {
        path: "設計 資料.md",
        status: "added",
        binary: false,
        hunks: [
          {
            oldStart: 0,
            newStart: 1,
            oldLines: 0,
            newLines: 1,
            lines: [{ kind: "add", oldNo: null, newNo: 1, text: "sample" }],
          },
        ],
      },
    ]);
  });

  it("ファイルの種類の変更を1ファイルにまとめ、削除と追加の両方を返す", async () => {
    expect((await readDiff(diffs.typeChange)).files).toEqual([
      expect.objectContaining({
        path: "design.md",
        status: "modified",
        binary: false,
        hunks: [
          {
            oldStart: 1,
            oldLines: 3,
            newStart: 0,
            newLines: 0,
            lines: [
              { kind: "del", oldNo: 1, newNo: null, text: "first" },
              { kind: "del", oldNo: 2, newNo: null, text: "old" },
              { kind: "del", oldNo: 3, newNo: null, text: "last" },
            ],
          },
          {
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 1,
            lines: [{ kind: "add", oldNo: null, newNo: 1, text: "target.md" }],
          },
        ],
      }),
    ]);
  });
});

describe("ファイル全体の git のアダプタ", () => {
  const fileOf = async (stdout: string, path = "a.md") => {
    const git = new ScriptedGit([{ match: /-U1000000/, stdout }]);
    const file = await createDiffGit(git).file("/repo", "base", "head", path);
    return { file, args: git.calls[0]!.args };
  };
  it("2 つのコミットの間のファイル全体の行を、削除した行を元の位置に差し込んで返す", async () => {
    const stdout = [
      "diff --git a/a.md b/a.md",
      "index 1..2 100644",
      "--- a/a.md",
      "+++ b/a.md",
      "@@ -1,3 +1,3 @@",
      " # 規約",
      "-古い行",
      "+新しい行",
      " そのまま",
      "",
    ].join("\n");
    const { file, args } = await fileOf(stdout);
    expect(file).toEqual({
      path: "a.md",
      status: "modified",
      binary: false,
      lines: [
        { kind: "ctx", lineNo: 1, text: "# 規約" },
        { kind: "del", lineNo: 2, text: "古い行" },
        { kind: "add", lineNo: 2, text: "新しい行" },
        { kind: "ctx", lineNo: 3, text: "そのまま" },
      ],
    });
    expect(args).toContain("-U1000000");
    expect(args.slice(-2)).toEqual(["--", "a.md"]);
  });
  it("削除したファイルとバイナリのファイルを印で返す", async () => {
    const deleted = [
      "diff --git a/a.md b/a.md",
      "deleted file mode 100644",
      "--- a/a.md",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-一行目",
      "-二行目",
      "",
    ].join("\n");
    expect((await fileOf(deleted)).file).toEqual({
      path: "a.md",
      status: "deleted",
      binary: false,
      lines: [
        { kind: "del", lineNo: 1, text: "一行目" },
        { kind: "del", lineNo: 2, text: "二行目" },
      ],
    });
    const binary = "diff --git a/a.bin b/a.bin\nBinary files a/a.bin and b/a.bin differ\n";
    expect((await fileOf(binary, "a.bin")).file).toEqual({
      path: "a.bin",
      status: "modified",
      binary: true,
      lines: [],
    });
  });
  it("git が失敗するとファイル全体を返さない", async () => {
    const git = new ScriptedGit([
      { match: /-U1000000/, stderr: "fatal: bad object head", exitCode: 128 },
    ]);
    expect(await createDiffGit(git).file("/repo", "base", "head", "a.md")).toBeNull();
  });
});
