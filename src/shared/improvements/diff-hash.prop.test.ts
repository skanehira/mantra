import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  changedDiffPaths,
  diffHashFromDiffText,
  diffHashOfFiles,
  diffPaths,
  sameDiffTexts,
} from "./diff-hash";

const plainLine = fc.string({ minLength: 1, maxLength: 12 }).filter((text) => !text.includes("\n"));
const line = fc.oneof(
  plainLine,
  plainLine.map((text) => `++ ${text}`),
  plainLine.map((text) => `-- ${text}`),
  plainLine.map((text) => `--- ${text}`),
  plainLine.map((text) => `+++ ${text}`),
);

const fileDiff = fc.record({
  path: fc.constantFrom("a.md", "b.md", "c/d.ts"),
  added: fc.array(line, { maxLength: 5 }),
  deleted: fc.array(line, { maxLength: 5 }),
});

function toDiffText(files: { path: string; added: string[]; deleted: string[] }[]) {
  return files
    .map((file) => {
      const hunk =
        `@@ -1,${file.deleted.length} +1,${file.added.length} @@\n` +
        file.deleted.map((text) => `-${text}`).join("\n") +
        (file.deleted.length > 0 && file.added.length > 0 ? "\n" : "") +
        file.added.map((text) => `+${text}`).join("\n") +
        (file.deleted.length > 0 || file.added.length > 0 ? "\n" : "");
      return (
        `diff --git a/${file.path} b/${file.path}\n` +
        `--- a/${file.path}\n+++ b/${file.path}\n${hunk}`
      );
    })
    .join("");
}

test.prop([fc.uniqueArray(fileDiff, { selector: (file) => file.path, maxLength: 4 })])(
  "変えるファイルの組と、ファイルごとの消した行と足した行の組が同じなら diffHash は同じ",
  (files) => {
    const reversed = [...files].reverse();
    expect(diffHashOfFiles(reversed)).toBe(diffHashOfFiles(files));
    expect(diffHashFromDiffText(toDiffText(reversed))).toBe(
      diffHashFromDiffText(toDiffText(files)),
    );
    expect(diffHashFromDiffText(toDiffText(files))).toBe(diffHashOfFiles(files));
  },
);

test.prop([
  fc.uniqueArray(fileDiff, { selector: (file) => file.path, minLength: 1, maxLength: 4 }),
  line,
])("足した行が 1 行変わると diffHash は変わる", (files, extra) => {
  const before = diffHashOfFiles(files);
  const changed = files.map((file, index) =>
    index === 0 ? { ...file, added: [...file.added, extra] } : file,
  );
  expect(diffHashOfFiles(changed)).not.toBe(before);
});

test.prop([
  fc.uniqueArray(fileDiff, { selector: (file) => file.path, maxLength: 4 }),
  fc.uniqueArray(fileDiff, { selector: (file) => file.path, maxLength: 4 }),
])("同じ差分の本文どうしは同じと判定し、違う行があれば違うと判定する", (left, right) => {
  const leftText = toDiffText(left);
  const rightText = toDiffText(right);
  const same = diffHashFromDiffText(leftText) === diffHashFromDiffText(rightText);
  expect(sameDiffTexts(leftText, rightText)).toBe(same);
  expect(changedDiffPaths(leftText, rightText).length > 0).toBe(!same);
});

test("内容が ++ や -- で始まる行を含んでも、変わるパスの一覧をそのまま返す", () => {
  const left = [
    { path: "a.md", added: ["++ 足した"], deleted: ["-- 消した"] },
    { path: "b.md", added: ["同じ"], deleted: [] },
    { path: "c.md", added: ["前"], deleted: [] },
  ];
  const right = [
    { path: "a.md", added: ["++ 足した"], deleted: ["-- 消した"] },
    { path: "b.md", added: ["違う"], deleted: [] },
    { path: "d.md", added: ["後"], deleted: [] },
  ];
  expect(changedDiffPaths(toDiffText(left), toDiffText(right))).toEqual(["b.md", "c.md", "d.md"]);
  expect(diffHashFromDiffText(toDiffText(left))).toBe(diffHashOfFiles(left));
});

test("rename の差分からは元のパスと新しいパスを集め、新規作成のファイルは新しいパスだけを集める", () => {
  const renamed = [
    "diff --git a/harness/scripts/check.sh b/harness/scripts/check.mjs",
    "similarity index 100%",
    "rename from harness/scripts/check.sh",
    "rename to harness/scripts/check.mjs",
    "",
  ].join("\n");
  expect(diffPaths(renamed).sort()).toEqual([
    "harness/scripts/check.mjs",
    "harness/scripts/check.sh",
  ]);
  const renamedWithEdit = [
    "diff --git a/harness/scripts/check.sh b/harness/scripts/check.mjs",
    "similarity index 80%",
    "rename from harness/scripts/check.sh",
    "rename to harness/scripts/check.mjs",
    "--- a/harness/scripts/check.sh",
    "+++ b/harness/scripts/check.mjs",
    "@@ -1,2 +1,1 @@",
    "-old",
    " keep",
    "",
  ].join("\n");
  expect(diffPaths(renamedWithEdit).sort()).toEqual([
    "harness/scripts/check.mjs",
    "harness/scripts/check.sh",
  ]);
  const created = [
    "diff --git a/harness/scripts/new.sh b/harness/scripts/new.sh",
    "new file mode 100755",
    "--- /dev/null",
    "+++ b/harness/scripts/new.sh",
    "@@ -0,0 +1,1 @@",
    "+echo",
    "",
  ].join("\n");
  expect(diffPaths(created)).toEqual(["harness/scripts/new.sh"]);
});
