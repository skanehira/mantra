import { diffArrays } from "diff";

export type InlineDiffLine = { kind: "add" | "del" | "ctx"; text: string };
export type InlineRange = { from: number; to: number };

const MAX_LINE_CODE_POINTS = 5000;
const MAX_EDIT_LENGTH = 100;
export const MAX_INLINE_GROUPS = 500;
const WHITESPACE_ONLY = /^\s+$/u;

const segmenter = new Intl.Segmenter("ja", { granularity: "word" });

type Token = { text: string; index: number };

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const { segment, index } of segmenter.segment(text)) {
    tokens.push({ text: segment, index });
  }
  return tokens;
}

function exceedsLineLimit(text: string): boolean {
  let count = 0;
  for (const _ of text) {
    count += 1;
    if (count > MAX_LINE_CODE_POINTS) return true;
  }
  return false;
}

function lineRanges(
  text: string,
  tokens: readonly Token[],
  changed: readonly boolean[],
): InlineRange[] {
  const ranges: InlineRange[] = [];
  let index = 0;
  while (index < tokens.length) {
    if (!changed[index]) {
      index += 1;
      continue;
    }
    let last = index;
    let next = index + 1;
    while (next < tokens.length) {
      if (changed[next]) {
        last = next;
        next += 1;
        continue;
      }
      if (!WHITESPACE_ONLY.test(tokens[next].text)) break;
      let after = next;
      while (after < tokens.length && !changed[after] && WHITESPACE_ONLY.test(tokens[after].text)) {
        after += 1;
      }
      if (after < tokens.length && changed[after]) {
        last = after;
        next = after + 1;
        continue;
      }
      break;
    }
    const from = tokens[index].index;
    const to = tokens[last].index + tokens[last].text.length;
    if (!WHITESPACE_ONLY.test(text.slice(from, to))) ranges.push({ from, to });
    index = next;
  }
  return ranges;
}

function compareGroup(
  lines: readonly InlineDiffLine[],
  start: number,
  end: number,
  result: InlineRange[][],
): void {
  for (let index = start; index < end; index += 1) {
    if (exceedsLineLimit(lines[index].text)) return;
  }
  const oldTokens: Token[] = [];
  const newTokens: Token[] = [];
  const oldRefs: { line: number; token: number }[] = [];
  const newRefs: { line: number; token: number }[] = [];
  const lineTokens: Token[][] = [];
  const lineChanged: boolean[][] = [];
  for (let index = start; index < end; index += 1) {
    const tokens = tokenize(lines[index].text);
    const changed = Array.from({ length: tokens.length }, () => false);
    lineTokens[index] = tokens;
    lineChanged[index] = changed;
    const refs = lines[index].kind === "del" ? oldRefs : newRefs;
    const all = lines[index].kind === "del" ? oldTokens : newTokens;
    tokens.forEach((token, tokenIndex) => {
      refs.push({ line: index, token: tokenIndex });
      all.push(token);
    });
  }
  const changes = diffArrays(
    oldTokens.map((token) => token.text),
    newTokens.map((token) => token.text),
    { maxEditLength: MAX_EDIT_LENGTH },
  );
  if (changes === undefined) return;
  const oldChanged = Array.from({ length: oldTokens.length }, () => false);
  const newChanged = Array.from({ length: newTokens.length }, () => false);
  let oldPos = 0;
  let newPos = 0;
  for (const change of changes) {
    const count = change.value.length;
    if (change.removed) {
      for (let offset = 0; offset < count; offset += 1) oldChanged[oldPos + offset] = true;
      oldPos += count;
    } else if (change.added) {
      for (let offset = 0; offset < count; offset += 1) newChanged[newPos + offset] = true;
      newPos += count;
    } else {
      oldPos += count;
      newPos += count;
    }
  }
  oldRefs.forEach((ref, tokenIndex) => {
    lineChanged[ref.line][ref.token] = oldChanged[tokenIndex];
  });
  newRefs.forEach((ref, tokenIndex) => {
    lineChanged[ref.line][ref.token] = newChanged[tokenIndex];
  });
  for (let index = start; index < end; index += 1) {
    result[index] = lineRanges(lines[index].text, lineTokens[index], lineChanged[index]);
  }
}

export function countInlineGroups(lines: readonly InlineDiffLine[]): number {
  let count = 0;
  let inGroup = false;
  for (const line of lines) {
    if (line.kind === "ctx") {
      inGroup = false;
    } else if (!inGroup) {
      inGroup = true;
      count += 1;
    }
  }
  return count;
}

export function inlineDiffRanges(
  lines: readonly InlineDiffLine[],
  maxGroups = MAX_INLINE_GROUPS,
): InlineRange[][] {
  const result: InlineRange[][] = lines.map(() => []);
  let groupCount = 0;
  let index = 0;
  while (index < lines.length) {
    if (lines[index].kind === "ctx") {
      index += 1;
      continue;
    }
    let end = index;
    while (end < lines.length && lines[end].kind !== "ctx") end += 1;
    groupCount += 1;
    if (groupCount <= maxGroups) compareGroup(lines, index, end, result);
    index = end;
  }
  return result;
}

export function inlineHunkRanges(hunks: readonly (readonly InlineDiffLine[])[]): InlineRange[][][] {
  let remaining = MAX_INLINE_GROUPS;
  return hunks.map((lines) => {
    const ranges = inlineDiffRanges(lines, remaining);
    remaining = Math.max(0, remaining - countInlineGroups(lines));
    return ranges;
  });
}
