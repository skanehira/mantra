import { expect, it } from "vite-plus/test";
import {
  contentDiffLines,
  fileViewFromItem,
  itemLines,
  merge3,
  proposedContent,
  splitLines,
} from "./diff-content";
import { diffHashFromItems } from "./item-diff";

it("空のファイル・改行だけのファイル・CRLF のファイルの行数と表示を変えない", () => {
  expect(splitLines("")).toEqual([]);
  expect(splitLines("\n")).toEqual([""]);
  expect(splitLines("\n\n")).toEqual(["", ""]);
  expect(splitLines("a\r\nb\r\n")).toEqual(["a\r", "b\r"]);
  expect(fileViewFromItem({ path: "a.md", before: null, after: "" })).toEqual({
    path: "a.md",
    binary: false,
    tooLarge: false,
    lines: [],
  });
  expect(fileViewFromItem({ path: "a.md", before: null, after: "\n" })).toEqual({
    path: "a.md",
    binary: false,
    tooLarge: false,
    lines: [{ kind: "add", lineNo: 1, text: "" }],
  });
  expect(fileViewFromItem({ path: "a.md", before: null, after: "a\r\nb\r\n" }).lines).toEqual([
    { kind: "add", lineNo: 1, text: "a\r" },
    { kind: "add", lineNo: 2, text: "b\r" },
  ]);
});

it("末尾の改行だけが違うファイルの差分は、最終行を消して足した行として出す", () => {
  expect(contentDiffLines("a\nb", "a\nb\n")).toEqual([
    { kind: "ctx", oldNo: 1, newNo: 1, text: "a" },
    { kind: "del", oldNo: 2, newNo: null, text: "b" },
    { kind: "add", oldNo: null, newNo: 2, text: "b" },
  ]);
  expect(contentDiffLines("a\nb\n", "a\nb")).toEqual([
    { kind: "ctx", oldNo: 1, newNo: 1, text: "a" },
    { kind: "del", oldNo: 2, newNo: null, text: "b" },
    { kind: "add", oldNo: null, newNo: 2, text: "b" },
  ]);
});

it("末尾に改行の無いファイルの 3-way マージは、改行の無い最終行に続く行を連結せず衝突にする", () => {
  expect(merge3("a\nb", "a\nX\nb", "a\nb\nc\n")).toEqual({
    content: "a\n<<<<<<< ours\nX\nb\n=======\nb\nc\n>>>>>>> theirs\n",
    conflicted: true,
  });
  expect(merge3("a", "a\n", "a\nb\n")).toEqual({
    content: "<<<<<<< ours\na\n=======\na\nb\n>>>>>>> theirs\n",
    conflicted: true,
  });
});

it("末尾に改行の無いファイルでも、衝突しない 3-way マージは末尾の改行の無さを保つ", () => {
  expect(merge3("a\nb\nc", "a\nX\nb\nc", "a\nb\nY\nc")).toEqual({
    content: "a\nX\nb\nY\nc",
    conflicted: false,
  });
});

it("末尾の改行だけの変更も、itemLines と diffHashFromItems で別の差分として扱う", () => {
  expect(itemLines({ path: "a.md", before: "a\nb", after: "a\nb\n" })).toEqual({
    added: ["b\n"],
    deleted: ["b"],
  });
  expect(itemLines({ path: "a.md", before: null, after: "a\nb" })).toEqual({
    added: ["a\n", "b"],
    deleted: [],
  });
  const addedNewline = diffHashFromItems([{ path: "a.md", before: "a\nb", after: "a\nb\n" }]);
  const removedNewline = diffHashFromItems([{ path: "a.md", before: "a\nb\n", after: "a\nb" }]);
  const unchanged = diffHashFromItems([{ path: "a.md", before: "a\nb", after: "a\nb" }]);
  expect(new Set([addedNewline, removedNewline, unchanged]).size).toBe(3);
});

it("提案の内容は、ファイルが無かったときは変更後の内容で、削除のときは空にする", () => {
  expect(proposedContent({ path: "a.md", before: null, after: "new\n" }, null)).toBe("new\n");
  expect(proposedContent({ path: "a.md", before: null, after: "new\n" }, "other\n")).toBe("new\n");
  expect(proposedContent({ path: "a.md", before: "old\n", after: null }, "old\n")).toBeNull();
  expect(proposedContent({ path: "a.md", before: "old\n", after: null }, "other\n")).toBeNull();
});

it("提案の内容は、衝突が無ければ当て直す先の変更と提案の変更を合わせる", () => {
  expect(
    proposedContent({ path: "a.md", before: "a\nb\nc\n", after: "A\na\nb\nc\n" }, "a\nb\nc\ne\n"),
  ).toBe("A\na\nb\nc\ne\n");
  expect(proposedContent({ path: "a.md", before: "a\nb\n", after: "a\nB\n" }, "a\nb\n")).toBe(
    "a\nB\n",
  );
  expect(proposedContent({ path: "a.md", before: "a\nb\n", after: "a\nb\nc\n" }, "a\nb\n")).toBe(
    "a\nb\nc\n",
  );
});

it("提案の内容は、衝突した箇所に提案の変更後の内容を採る", () => {
  expect(
    proposedContent({ path: "a.md", before: "a\nb\nc\n", after: "a\nY\nc\n" }, "a\nX\nc\n"),
  ).toBe("a\nY\nc\n");
  expect(
    proposedContent(
      { path: "a.md", before: "a\nb\nc\nd\n", after: "a\nB\nc\nd\ne\n" },
      "A\na\nX\nc\nd\n",
    ),
  ).toBe("A\na\nB\nc\nd\ne\n");
  expect(proposedContent({ path: "a.md", before: "a\nb\n", after: "a\nB\n" }, null)).toBe("a\nB\n");
});
