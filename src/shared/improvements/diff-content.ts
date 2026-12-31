import type { DiffFile, ImprovementFileLine } from "../api/improvements";

export const maxFileLines = 5000;

export type ItemDiff = {
  path: string;
  before: string | null;
  after: string | null;
};

export type ContentLine = {
  kind: "add" | "del" | "ctx";
  oldNo: number | null;
  newNo: number | null;
  text: string;
};

function rows(text: string) {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function stripNewline(row: string) {
  return row.replace(/\n$/, "");
}

export function splitLines(text: string): string[] {
  return rows(text).map(stripNewline);
}

function matched(base: string[], other: string[]): Map<number, number> {
  const table = Array.from({ length: base.length + 1 }, () =>
    Array.from({ length: other.length + 1 }, () => 0),
  );
  for (let i = base.length - 1; i >= 0; i--)
    for (let j = other.length - 1; j >= 0; j--)
      table[i]![j] =
        base[i] === other[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const pairs = new Map<number, number>();
  let i = 0;
  let j = 0;
  while (i < base.length && j < other.length) {
    if (base[i] === other[j]) {
      pairs.set(i++, j++);
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

type RowLine = {
  kind: "add" | "del" | "ctx";
  oldNo: number | null;
  newNo: number | null;
  row: string;
};

function rowDiff(before: string, after: string): RowLine[] {
  const a = rows(before);
  const b = rows(after);
  const pairs = matched(a, b);
  const changes: RowLine[] = [];
  let ai = 0;
  let bi = 0;
  const sorted = [...pairs.entries()].sort(([x], [y]) => x - y);
  for (const [at, bt] of [...sorted, [a.length, b.length] as const]) {
    while (ai < at) changes.push({ kind: "del", oldNo: ai + 1, newNo: null, row: a[ai++]! });
    while (bi < bt) changes.push({ kind: "add", oldNo: null, newNo: bi + 1, row: b[bi++]! });
    if (at < a.length) changes.push({ kind: "ctx", oldNo: ++ai, newNo: ++bi, row: a[at]! });
  }
  return changes;
}

export function contentDiffLines(before: string, after: string): ContentLine[] {
  return rowDiff(before, after).map(({ kind, oldNo, newNo, row }) => ({
    kind,
    oldNo,
    newNo,
    text: stripNewline(row),
  }));
}

export function itemLines(item: ItemDiff): { added: string[]; deleted: string[] } {
  if (item.before === null) return { added: rows(item.after ?? ""), deleted: [] };
  if (item.after === null) return { added: [], deleted: rows(item.before) };
  const lines = rowDiff(item.before, item.after);
  return {
    added: lines.filter((line) => line.kind === "add").map((line) => line.row),
    deleted: lines.filter((line) => line.kind === "del").map((line) => line.row),
  };
}

export function diffFilesFromItems(items: readonly ItemDiff[]): DiffFile[] {
  return [...items]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((item) => {
      const status: DiffFile["status"] =
        item.before === null ? "added" : item.after === null ? "deleted" : "modified";
      const binary = (item.before ?? "").includes("\0") || (item.after ?? "").includes("\0");
      if (binary) return { path: item.path, status, binary: true, hunks: [] };
      const lines = contentDiffLines(item.before ?? "", item.after ?? "");
      if (lines.length === 0) return { path: item.path, status, binary: false, hunks: [] };
      const oldLines = lines.filter((line) => line.kind !== "add").length;
      const newLines = lines.filter((line) => line.kind !== "del").length;
      return {
        path: item.path,
        status,
        binary: false,
        hunks: [
          {
            oldStart: oldLines ? 1 : 0,
            oldLines,
            newStart: newLines ? 1 : 0,
            newLines,
            lines,
          },
        ],
      };
    });
}

export function diffTextFromItems(items: readonly ItemDiff[]): string {
  return [...items]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((item) => {
      const beforeHeader = item.before === null ? "--- /dev/null" : `--- a/${item.path}`;
      const afterHeader = item.after === null ? "+++ /dev/null" : `+++ b/${item.path}`;
      if ((item.before ?? "").includes("\0") || (item.after ?? "").includes("\0"))
        return (
          `diff --git a/${item.path} b/${item.path}\n${beforeHeader}\n${afterHeader}\n` +
          `Binary files a/${item.path} and b/${item.path} differ\n`
        );
      const lines = contentDiffLines(item.before ?? "", item.after ?? "");
      const oldLines = lines.filter((line) => line.kind !== "add").length;
      const newLines = lines.filter((line) => line.kind !== "del").length;
      const hunk =
        lines.length === 0
          ? ""
          : `@@ -${oldLines ? 1 : 0},${oldLines} +${newLines ? 1 : 0},${newLines} @@\n` +
            lines
              .map((line) => ({ add: "+", del: "-", ctx: " " })[line.kind] + line.text + "\n")
              .join("");
      return `diff --git a/${item.path} b/${item.path}\n${beforeHeader}\n${afterHeader}\n${hunk}`;
    })
    .join("");
}

export function fileViewFromItem(item: ItemDiff): {
  path: string;
  binary: boolean;
  tooLarge: boolean;
  lines: ImprovementFileLine[];
} {
  const binary = (item.before ?? "").includes("\0") || (item.after ?? "").includes("\0");
  if (binary) return { path: item.path, binary: true, tooLarge: false, lines: [] };
  const content = item.after !== null ? item.after : item.before;
  const count = content === null ? 0 : splitLines(content).length;
  if (count > maxFileLines) return { path: item.path, binary: false, tooLarge: true, lines: [] };
  if (item.before === null)
    return {
      path: item.path,
      binary: false,
      tooLarge: false,
      lines: splitLines(item.after ?? "").map((text, index) => ({
        kind: "add",
        lineNo: index + 1,
        text,
      })),
    };
  if (item.after === null)
    return {
      path: item.path,
      binary: false,
      tooLarge: false,
      lines: splitLines(item.before).map((text, index) => ({
        kind: "del",
        lineNo: index + 1,
        text,
      })),
    };
  return {
    path: item.path,
    binary: false,
    tooLarge: false,
    lines: contentDiffLines(item.before, item.after).map((line) => ({
      kind: line.kind,
      lineNo: (line.kind === "del" ? line.oldNo : line.newNo)!,
      text: line.text,
    })),
  };
}

function mergeText(
  base: string,
  ours: string,
  theirs: string,
  onConflict: "markers" | "theirs" = "markers",
): { text: string; conflicted: boolean } {
  const b = rows(base);
  const o = rows(ours);
  const t = rows(theirs);
  const toOurs = matched(b, o);
  const toTheirs = matched(b, t);
  const output: string[] = [];
  let conflicted = false;
  let bi = 0;
  let oi = 0;
  let ti = 0;
  const same = (left: string[], right: string[]) =>
    left.length === right.length && left.every((value, index) => value === right[index]);
  const ensureNewline = (row: string) => (row.endsWith("\n") ? row : `${row}\n`);
  const flush = (bEnd: number, oEnd: number, tEnd: number) => {
    const bChunk = b.slice(bi, bEnd);
    const oChunk = o.slice(oi, oEnd);
    const tChunk = t.slice(ti, tEnd);
    if (same(oChunk, bChunk)) output.push(...tChunk);
    else if (same(tChunk, bChunk) || same(oChunk, tChunk)) output.push(...oChunk);
    else {
      conflicted = true;
      if (onConflict === "theirs") output.push(...tChunk);
      else
        output.push(
          "<<<<<<< ours\n",
          ...oChunk.map(ensureNewline),
          "=======\n",
          ...tChunk.map(ensureNewline),
          ">>>>>>> theirs\n",
        );
    }
  };
  for (let at = 0; at < b.length; at++) {
    const oAt = toOurs.get(at);
    const tAt = toTheirs.get(at);
    if (oAt === undefined || tAt === undefined || oAt < oi || tAt < ti) continue;
    flush(at, oAt, tAt);
    output.push(b[at]!);
    bi = at + 1;
    oi = oAt + 1;
    ti = tAt + 1;
  }
  flush(b.length, o.length, t.length);
  return { text: output.join(""), conflicted };
}

function conflictMarkers(ours: string | null, theirs: string | null): string {
  const ensureNewline = (row: string) => (row.endsWith("\n") ? row : `${row}\n`);
  return [
    "<<<<<<< ours\n",
    ...rows(ours ?? "").map(ensureNewline),
    "=======\n",
    ...rows(theirs ?? "").map(ensureNewline),
    ">>>>>>> theirs\n",
  ].join("");
}

export function merge3(
  base: string | null,
  ours: string | null,
  theirs: string | null,
  onConflict: "markers" | "theirs" = "markers",
): { content: string | null; conflicted: boolean } {
  if (ours === theirs) return { content: ours, conflicted: false };
  if (theirs === base) return { content: ours, conflicted: false };
  if (ours === base) return { content: theirs, conflicted: false };
  if (base !== null && ours !== null && theirs !== null) {
    const merged = mergeText(base, ours, theirs, onConflict);
    return { content: merged.text, conflicted: merged.conflicted };
  }
  if (onConflict === "theirs") return { content: theirs, conflicted: true };
  return { content: conflictMarkers(ours, theirs), conflicted: true };
}

export function proposedContent(item: ItemDiff, ours: string | null): string | null {
  if (item.before === null) return item.after;
  if (item.after === null) return null;
  return merge3(item.before, ours, item.after, "theirs").content;
}
