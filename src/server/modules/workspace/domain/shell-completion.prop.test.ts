import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  emptyShellCompletionMessage,
  lineShellCompletionMessage,
  longShellCompletionMessage,
  maxShellCompletionBytes,
  type ShellCompletionCandidate,
} from "../../../../shared/api/command-shell";
import { parseCompletionText, shellCompletionCandidates } from "./shell-completion";
import { shellCandidateLimit } from "./shell-candidates";

test.prop([fc.string({ maxLength: 40 })])(
  "補完の文は空か空白だけ・NUL や改行を含む・64 KiB を超えるときだけ断り、それ以外はそのまま受け付ける",
  (text) => {
    const parsed = parseCompletionText(text);
    if (text.trim() === "") {
      expect(parsed._unsafeUnwrapErr()).toEqual({
        code: "invalid_input",
        message: emptyShellCompletionMessage,
      });
    } else if (/[\0\n\r]/.test(text)) {
      expect(parsed._unsafeUnwrapErr()).toEqual({
        code: "invalid_input",
        message: lineShellCompletionMessage,
      });
    } else if (new TextEncoder().encode(text).length > maxShellCompletionBytes) {
      expect(parsed._unsafeUnwrapErr()).toEqual({
        code: "invalid_input",
        message: longShellCompletionMessage,
      });
    } else {
      expect(parsed._unsafeUnwrap()).toBe(text);
    }
  },
);

test("補完の文は 64 KiB ちょうどなら受け付け、1 バイト超えると断る", () => {
  expect(parseCompletionText("a".repeat(maxShellCompletionBytes))._unsafeUnwrap()).toBe(
    "a".repeat(maxShellCompletionBytes),
  );
  expect(parseCompletionText("a".repeat(maxShellCompletionBytes + 1))._unsafeUnwrapErr()).toEqual({
    code: "invalid_input",
    message: longShellCompletionMessage,
  });
});

const candidateChar = fc.constantFrom("a", "b", " ", "\t", "/", "あ", "\\");
const candidate = fc
  .record({
    text: fc.string({ unit: candidateChar, maxLength: 8 }),
    directory: fc.boolean(),
  })
  .map(({ text, directory }): ShellCompletionCandidate => ({ text, directory }));

test.prop([fc.array(candidate, { maxLength: 20 })])(
  "補完の候補は末尾の空白を除いて重複を除き、zsh が返した順に並べ、ディレクトリは / を付けて印を付ける",
  (raw) => {
    const { candidates, truncated } = shellCompletionCandidates(raw);
    const normalized = raw
      .map((item) => {
        const text = item.text.replace(/[ \t]+$/u, "");
        if (text === "") return null;
        return {
          text: item.directory && !text.endsWith("/") ? `${text}/` : text,
          directory: item.directory,
        };
      })
      .filter((item): item is ShellCompletionCandidate => item !== null);
    const expected: ShellCompletionCandidate[] = [];
    const seen = new Set<string>();
    for (const item of normalized) {
      if (seen.has(item.text)) continue;
      seen.add(item.text);
      expected.push(item);
    }
    expect(truncated).toBe(expected.length > shellCandidateLimit);
    expect(candidates).toEqual(expected.slice(0, shellCandidateLimit));
    expect(new Set(candidates.map((item) => item.text)).size).toBe(candidates.length);
    for (const item of candidates) {
      expect(item.text).toBe(item.text.replace(/[ \t]+$/u, ""));
      if (item.directory) expect(item.text.endsWith("/")).toBe(true);
    }
  },
);

test("補完の候補は 5,000 件で切り、1 件でも超えたら切れたことを返す", () => {
  const raw = (count: number): ShellCompletionCandidate[] =>
    Array.from({ length: count }, (_, index) => ({
      text: `cmd${String(index).padStart(5, "0")}`,
      directory: false,
    }));
  const exact = shellCompletionCandidates(raw(shellCandidateLimit));
  expect({ length: exact.candidates.length, truncated: exact.truncated }).toEqual({
    length: shellCandidateLimit,
    truncated: false,
  });
  const over = shellCompletionCandidates([
    ...raw(shellCandidateLimit),
    { text: "extra", directory: false },
  ]);
  expect({ length: over.candidates.length, truncated: over.truncated }).toEqual({
    length: shellCandidateLimit,
    truncated: true,
  });
});
