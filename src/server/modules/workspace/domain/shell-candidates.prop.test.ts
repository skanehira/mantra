import { resolve } from "node:path";
import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  isExecutableFile,
  parseShellDirectoryPath,
  resolveShellDirectory,
  shellCandidateLimit,
  shellCommandNames,
} from "./shell-candidates";

const validPath = fc.oneof(
  fc.constant(""),
  fc.constantFrom("/tmp/", "~/src/", "./", "../", "src/", "a/b/"),
);
test.prop([validPath])("探すディレクトリは空か / で終わる形を受け付ける", (path) => {
  expect(parseShellDirectoryPath(path).isOk()).toBe(true);
});

test.prop([fc.string({ minLength: 1, maxLength: 20 }).filter((value) => !/[\0\n\r]/.test(value))])(
  "空でなく / で終わらないパスは断る",
  (path) => {
    if (path.endsWith("/")) return;
    expect(parseShellDirectoryPath(path).isErr()).toBe(true);
  },
);

test.each(["a\nb/", "a\0b/", "a\rb/"])("改行か NUL を含むパスは断る %j", (path) => {
  expect(parseShellDirectoryPath(path).isErr()).toBe(true);
});

test.prop([
  fc.string({ maxLength: 10 }),
  fc.constantFrom("/tmp/", "~/x/", "./a/", "../b/", "c/d/", ""),
])("実行先からの相対パス・絶対パス・ホームを実行先とホームの場所から解く", (_tail, path) => {
  const places = { home: "/Users/dev", cwd: "/Users/dev/src/app" };
  const resolved = resolveShellDirectory(path, places);
  if (path === "") expect(resolved).toBe(places.cwd);
  else if (path.startsWith("/")) expect(resolved).toBe(resolve(path));
  else if (path.startsWith("~/")) expect(resolved).toBe(resolve("/Users/dev", path.slice(2)));
  else expect(resolved).toBe(resolve(places.cwd, path));
  expect(resolved.endsWith("/") && resolved.length > 1).toBe(false);
});

test.prop([fc.constantFrom(0o000, 0o100, 0o010, 0o001, 0o755, 0o644), fc.boolean()])(
  "ディレクトリでないファイルに実行の許可があるときだけ候補にする",
  (mode, isFile) => {
    expect(isExecutableFile({ isFile: () => isFile, mode })).toBe(isFile && (mode & 0o111) !== 0);
  },
);

const name = fc.constantFrom("git", "Git", "grep", "vp", "a", "A", "ls");
test.prop([fc.array(name, { maxLength: 30 })])(
  "コマンド名は重複をまとめ、大文字と小文字を区別しない名前の順 (同じなら文字コードの順) に並べる",
  (names) => {
    const result = shellCommandNames(names);
    const unique = [...new Set(names)];
    const sorted = unique.toSorted((a, b) => {
      const left = a.toLowerCase();
      const right = b.toLowerCase();
      return left < right ? -1 : left > right ? 1 : a < b ? -1 : a > b ? 1 : 0;
    });
    expect(result).toEqual({ names: sorted, truncated: false });
  },
);

test("コマンド名は 5,000 件で切り、ちょうどは切り捨てない", () => {
  const exact = Array.from(
    { length: shellCandidateLimit },
    (_, index) => `c${String(index).padStart(5, "0")}`,
  );
  expect(shellCommandNames(exact)).toEqual({ names: exact, truncated: false });
  const over = [...exact, "zzz"];
  const result = shellCommandNames(over);
  expect(result).toEqual({
    names: [...exact, "zzz"].slice(0, shellCandidateLimit),
    truncated: true,
  });
  expect(result.names).toHaveLength(shellCandidateLimit);
});
