import { GFM, parser } from "@lezer/markdown";

const foldParser = parser.configure([GFM]);

export type MarkdownFold = {
  key: string;
  start: number;
  heading: number;
  end: number;
  initial: boolean;
  label: string;
  column: number;
  prefix?: number;
};

export function foldKey(scope: string, lines: readonly string[], start: number, heading: number) {
  return JSON.stringify([scope, start, lines[start], heading, lines[heading]]);
}

function section(
  lines: readonly string[],
  start: number,
  end: number,
  scope: string,
): MarkdownFold | null {
  const tag = /^ {0,3}<details( open)?>/i.exec(lines[start]);
  if (!tag) return null;
  let heading = start;
  let candidate = lines[start].slice(tag[0].length).trimEnd();
  if (candidate && !candidate.startsWith("<")) return null;
  if (!candidate) {
    let at = start + 1;
    while (at < end && !lines[at].trim()) at++;
    if (at < end && /^ {0,3}<\/?summary\b/i.test(lines[at])) {
      heading = at;
      candidate = lines[at].trimEnd();
    }
  }
  const summary = /^ {0,3}<summary>(.*?)<\/summary>$/i.exec(candidate);
  if (candidate && (!summary || /<\/?summary\b/i.test(summary[1]))) return null;
  const label = summary?.[1].trim() ?? "";
  const column = label
    ? lines[heading].indexOf(label, lines[heading].toLowerCase().indexOf("<summary>") + 9)
    : -1;
  return {
    key: foldKey(scope, lines, start, heading),
    start,
    heading,
    end,
    column,
    label: label || "詳細",
    initial: !!tag[1],
  };
}

export function codeRows(lines: readonly string[]): Set<number> {
  const rows = new Set<number>();
  if (!lines.some((line) => /[`~]/.test(line))) return rows;
  const text = lines.join("\n").replaceAll("<", "x");
  const codeEnds = new Map<number, number>();
  let row = 0;
  let start = 0;
  const fencePattern = /^ {0,3}(`{3,}|~{3,})/;
  foldParser.parse(text).iterate({
    enter(node) {
      if (node.name !== "FencedCode" && node.name !== "InlineCode") return;
      while (row < lines.length && start + lines[row].length < node.from)
        start += lines[row++].length + 1;
      if (
        node.name === "FencedCode" &&
        fencePattern.test(lines[row]) &&
        (node.node.parent?.name !== "ListItem" || node.node.getChildren("CodeMark").length < 2)
      )
        return false;
      let at = start;
      let end = row;
      while (end < lines.length && at < node.to) at += lines[end++].length + 1;
      const first = node.name === "FencedCode" ? row : row + 1;
      if (end > first) codeEnds.set(first, end);
      return false;
    },
  });
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index++) {
    const codeEnd = codeEnds.get(index);
    if (!fence && codeEnd !== undefined) {
      for (let i = index; i < codeEnd; i++) rows.add(i);
      index = codeEnd - 1;
      continue;
    }
    const line = lines[index];
    const marker = fencePattern.exec(line)?.[1];
    if (fence) {
      rows.add(index);
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
    } else if (marker) {
      rows.add(index);
      fence = marker;
    }
  }
  return rows;
}

export function parseFolds(lines: readonly string[], scope = ""): MarkdownFold[] {
  const pending: number[] = [];
  const folds: MarkdownFold[] = [];
  const code = codeRows(lines);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trimEnd();
    if (code.has(index)) continue;
    if (/^ {0,3}<details(?=[\s/>]|$)/i.test(line)) pending.push(index);
    else if (/^ {0,3}<\/details>$/i.test(line)) {
      const start = pending.pop();
      if (start === undefined) continue;
      const fold = section(lines, start, index, scope);
      if (fold) folds.push(fold);
    }
  }
  return folds.sort((a, b) => a.start - b.start);
}

export type FoldEdit = { from: number; to: number };
export type FoldLineEdits = { removals: FoldEdit[]; omit: boolean };
export type FoldSlice = { line: number; from: number; to: number };

function addRemoval(edits: Map<number, FoldLineEdits>, line: number, from: number, to: number) {
  if (from >= to) return;
  const current = edits.get(line) ?? { removals: [], omit: false };
  current.removals.push({ from, to });
  edits.set(line, current);
}

function summaryRemovals(
  edits: Map<number, FoldLineEdits>,
  line: number,
  text: string,
  offset = 0,
) {
  const pattern = /<\/?summary\b[^>]*>/gi;
  for (let match; (match = pattern.exec(text));)
    addRemoval(edits, line, offset + match.index, offset + match.index + match[0].length);
}

export function foldLineEdits(
  lines: readonly string[],
  folds: readonly MarkdownFold[],
): Map<number, FoldLineEdits> {
  const edits = new Map<number, FoldLineEdits>();
  for (const fold of folds) {
    const prefix = fold.prefix ?? 0;
    const startText = lines[fold.start] ?? "";
    const body = startText.slice(prefix);
    const startTag = /^ {0,3}<details(?: open)?>/i.exec(body);
    if (startTag) {
      const leading = /^ */.exec(startTag[0])?.[0].length ?? 0;
      addRemoval(edits, fold.start, prefix + leading, prefix + startTag.index + startTag[0].length);
      if (fold.heading === fold.start && /<\/?summary\b/i.test(body)) {
        summaryRemovals(edits, fold.start, startText, prefix);
      } else {
        const current = edits.get(fold.start) ?? { removals: [], omit: false };
        const tagStart = startTag.index + leading;
        const tagEnd = startTag.index + startTag[0].length;
        const remaining = body.slice(0, tagStart) + body.slice(tagEnd);
        current.omit = remaining.trim() === "";
        edits.set(fold.start, current);
      }
    }
    if (fold.heading !== fold.start) {
      const headingText = lines[fold.heading] ?? "";
      summaryRemovals(edits, fold.heading, headingText);
    }
    const endText = lines[fold.end] ?? "";
    const endTag = /<\/details\s*>/i.exec(endText);
    if (endTag) {
      addRemoval(edits, fold.end, endTag.index, endTag.index + endTag[0].length);
      const current = edits.get(fold.end) ?? { removals: [], omit: false };
      const remaining = (
        endText.slice(0, endTag.index) + endText.slice(endTag.index + endTag[0].length)
      ).trim();
      current.omit = remaining === "";
      edits.set(fold.end, current);
    }
  }
  return edits;
}

function stripSlice(
  text: string,
  from: number,
  to: number,
  edits: FoldLineEdits | undefined,
): string | null {
  const slice = text.slice(from, to);
  if (!edits) return slice;
  let result = "";
  let cursor = 0;
  let removed = false;
  for (const removal of [...edits.removals].sort((left, right) => left.from - right.from)) {
    const start = Math.max(0, removal.from - from);
    const end = Math.min(slice.length, removal.to - from);
    if (start >= end) continue;
    removed = true;
    result += slice.slice(cursor, start);
    cursor = end;
  }
  result += slice.slice(cursor);
  return edits.omit && removed && result.trim() === "" ? null : result;
}

export function stripFoldTagSlices(
  lines: readonly string[],
  edits: ReadonlyMap<number, FoldLineEdits>,
  slices: readonly FoldSlice[],
): (string | null)[] {
  return slices.map((slice) =>
    stripSlice(lines[slice.line] ?? "", slice.from, slice.to, edits.get(slice.line)),
  );
}
