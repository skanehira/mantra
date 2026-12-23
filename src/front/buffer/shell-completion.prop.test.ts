import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { shellCompletionWord } from "./command-shell";
import {
  acceptShellCompletion,
  escapeShellName,
  shellCandidateSource,
  shellFileItems,
  splitShellWord,
  unescapeShellWord,
} from "./shell-completion";

const nameChar = fc.constantFrom(
  "a",
  "B",
  ".",
  "-",
  " ",
  ";",
  "&",
  "|",
  "(",
  ")",
  "*",
  "?",
  "[",
  "]",
  "#",
  "!",
  "~",
  "\\",
  '"',
  "'",
  "`",
  "$",
  "漢",
  "😀",
);
const name = fc.string({ unit: nameChar, maxLength: 10 });

test.prop([name])(
  "空白とシェルの特殊文字を含む名前はそれぞれの前に \\ を付けてエスケープし、外すと元に戻る",
  (value) => {
    const escaped = escapeShellName(value);
    expect(unescapeShellWord(escaped)).toBe(value);
    expect(escaped.length).toBeGreaterThanOrEqual(value.length);
    const specials = /[\s\\"'`$;&|<>()*?[\]!#~]/u;
    for (const char of value) if (specials.test(char)) expect(escaped).toContain(`\\${char}`);
  },
);

test("空白と特殊文字のない名前はそのままエスケープする", () => {
  expect(escapeShellName("plain_name-1.txt")).toBe("plain_name-1.txt");
  expect(escapeShellName("my file.txt")).toBe("my\\ file.txt");
  expect(escapeShellName("a;b")).toBe("a\\;b");
});

test.prop([fc.string({ unit: nameChar, maxLength: 12 })])(
  "語を最後の / の前のディレクトリと後ろの名前の先頭に分け、つなぐと元に戻る",
  (word) => {
    const { directory, prefix } = splitShellWord(word);
    expect(directory + prefix).toBe(word);
    if (directory !== "") expect(directory.endsWith("/")).toBe(true);
    expect(prefix.includes("/")).toBe(false);
  },
);

const wordChar = fc.constantFrom("a", "b", "/", ".", "-", "=", " ", "$", '"', "'", "`", "漢");
test.prop([fc.string({ unit: wordChar, maxLength: 8 }), fc.integer({ min: 0, max: 3 })])(
  "候補の元は語の位置と語の形で決まり、- で始まるか = や引用符や $ を含む語は候補を出さない",
  (word, index) => {
    const source = shellCandidateSource(word, index);
    if (word.startsWith("-") || word.includes("=") || /["'`$]/.test(word))
      expect(source).toBeNull();
    else if (index === 0 && !word.includes("/")) expect(source).toBe("commands");
    else expect(source).toBe("files");
  },
);

const entryName = fc.constantFrom("a", "A", ".git", "docs", "my file", "x;y", "漢字");
const entries = fc
  .uniqueArray(entryName, { maxLength: 8 })
  .chain((list) =>
    fc.tuple(...list.map((value) => fc.boolean().map((directory) => ({ name: value, directory })))),
  );
const prefix = fc.constantFrom("", ".", "a", "A", "d", "m", "x", "漢");

test.prop([entries, prefix])(
  "ファイルとディレクトリの候補は名前の先頭で絞り、ディレクトリは / を付けて語を続け、名前をエスケープする",
  (list, start) => {
    const items = shellFileItems("src/", list, start);
    const expected = list.filter(
      ({ name: value }) =>
        value.toLowerCase().startsWith(start.toLowerCase()) &&
        (!value.startsWith(".") || start.startsWith(".")),
    );
    expect(items.map((item) => unescapeShellWord(item.label.slice(4)).replace(/\/$/, ""))).toEqual(
      expected
        .map((entry) => entry.name)
        .toSorted((a, b) => {
          const left = a.toLowerCase();
          const right = b.toLowerCase();
          return left < right ? -1 : left > right ? 1 : a < b ? -1 : a > b ? 1 : 0;
        }),
    );
    for (const item of items) {
      expect(item.label.startsWith("src/")).toBe(true);
      expect(item.description).toBe("");
      const directory = list.find(
        (entry) =>
          unescapeShellWord(item.label.slice(4)) === `${entry.name}/` ||
          unescapeShellWord(item.label.slice(4)) === entry.name,
      )!;
      if (directory.directory) {
        expect(item.label.endsWith("/")).toBe(true);
        expect(item.continues).toBe(true);
      } else {
        expect(item.label.endsWith("/")).toBe(false);
        expect(item.continues).toBeUndefined();
      }
    }
  },
);

const lineChar = fc.constantFrom("!", "a", "b", " ", "/", "漢");
test.prop([
  fc.string({ unit: lineChar, maxLength: 12 }),
  fc.string({ unit: nameChar, maxLength: 6 }),
  fc.boolean(),
])(
  "候補を入れると語の始まりからカーソルまでを置き換え、カーソルの後ろの文字を残し、ディレクトリ以外は後ろに空白を 1 つ置く",
  (tail, insert, continues) => {
    const input = `!cat wo${tail}`;
    const cursor = 7;
    const word = shellCompletionWord(input, cursor, ":")!;
    expect(word).not.toBeNull();
    const accepted = acceptShellCompletion(input, word, insert, continues);
    const after = input.slice(cursor);
    if (continues) {
      expect(accepted).toEqual({
        value: `!cat ${insert}${after}`,
        cursor: 5 + insert.length,
      });
    } else {
      const space = /^[ \t]/.test(after) ? "" : " ";
      expect(accepted).toEqual({
        value: `!cat ${insert}${space}${after}`,
        cursor: 5 + insert.length + space.length,
      });
    }
    expect(accepted.value.endsWith(after)).toBe(true);
  },
);
