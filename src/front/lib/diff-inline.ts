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

type CachedLine = { tokens: Token[]; texts: string[]; overLimit: boolean };

function cachedLine(text: string, cache: Map<string, CachedLine>): CachedLine {
  const cached = cache.get(text);
  if (cached) return cached;
  const overLimit = exceedsLineLimit(text);
  const tokens = overLimit ? [] : tokenize(text);
  const entry = { tokens, texts: tokens.map((token) => token.text), overLimit };
  cache.set(text, entry);
  return entry;
}

function compareGroup(
  lines: readonly InlineDiffLine[],
  start: number,
  end: number,
  result: InlineRange[][],
  cache: Map<string, CachedLine>,
): void {
  const entries: CachedLine[] = [];
  for (let index = start; index < end; index += 1) {
    const entry = cachedLine(lines[index].text, cache);
    if (entry.overLimit) return;
    entries.push(entry);
  }
  const oldTexts: string[] = [];
  const newTexts: string[] = [];
  const sides: { line: number; old: boolean; offset: number }[] = [];
  for (let index = start; index < end; index += 1) {
    const old = lines[index].kind === "del";
    const texts = old ? oldTexts : newTexts;
    sides.push({ line: index, old, offset: texts.length });
    for (const text of entries[index - start].texts) texts.push(text);
  }
  const changes = diffArrays(oldTexts, newTexts, { maxEditLength: MAX_EDIT_LENGTH });
  if (changes === undefined) return;
  const oldChanged = Array.from({ length: oldTexts.length }, () => false);
  const newChanged = Array.from({ length: newTexts.length }, () => false);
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
  for (const side of sides) {
    const changed = side.old ? oldChanged : newChanged;
    const { tokens } = entries[side.line - start];
    const lineChanged = tokens.map((_, tokenIndex) => changed[side.offset + tokenIndex] ?? false);
    result[side.line] = lineRanges(lines[side.line].text, tokens, lineChanged);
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
  const cache = new Map<string, CachedLine>();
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
    if (groupCount <= maxGroups) compareGroup(lines, index, end, result, cache);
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
