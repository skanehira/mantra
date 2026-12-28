import { createHash } from "node:crypto";
import type { DiffFile } from "../api/improvements";

export type DiffHashFile = {
  path: string;
  added: readonly string[];
  deleted: readonly string[];
};

export type DiffTextLine = {
  path: string;
  kind: "add" | "del" | "ctx";
  text: string;
  oldNo: number | null;
  newNo: number | null;
};

export type ParsedDiffText = {
  files: Map<string, { added: string[]; deleted: string[] }>;
  lines: DiffTextLine[];
};

export function diffHashOfFiles(files: readonly DiffHashFile[]): string {
  const canonical = [...files]
    .map((file) => ({
      path: file.path,
      deleted: [...file.deleted].sort(),
      added: [...file.added].sort(),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function diffHashFromDiffFiles(files: readonly DiffFile[]): string {
  return diffHashOfFiles(
    files.map((file) => {
      const lines = file.hunks.flatMap((hunk) => hunk.lines);
      return {
        path: file.path,
        added: lines.filter((line) => line.kind === "add").map((line) => line.text),
        deleted: lines.filter((line) => line.kind === "del").map((line) => line.text),
      };
    }),
  );
}

export function parseDiffText(text: string): ParsedDiffText {
  const files = new Map<string, { added: string[]; deleted: string[] }>();
  const lines: DiffTextLine[] = [];
  let current: string | null = null;
  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;
  const ensure = (path: string) => {
    let entry = files.get(path);
    if (!entry) {
      entry = { added: [], deleted: [] };
      files.set(path, entry);
    }
    return entry;
  };
  for (const line of text.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("\\")) continue;
      if (line.startsWith("+")) {
        const content = line.slice(1);
        ensure(current!).added.push(content);
        lines.push({ path: current!, kind: "add", text: content, oldNo: null, newNo });
        newNo++;
        newLeft--;
        continue;
      }
      if (line.startsWith("-")) {
        const content = line.slice(1);
        ensure(current!).deleted.push(content);
        lines.push({ path: current!, kind: "del", text: content, oldNo, newNo: null });
        oldNo++;
        oldLeft--;
        continue;
      }
      if (line.startsWith(" ")) {
        lines.push({
          path: current!,
          kind: "ctx",
          text: line.slice(1),
          oldNo,
          newNo,
        });
        oldNo++;
        newNo++;
        oldLeft--;
        newLeft--;
        continue;
      }
    }
    const gitHeader = /^diff --git a\/.+ b\/(.+)$/.exec(line);
    if (gitHeader) {
      current = gitHeader[1]!;
      ensure(current);
      oldLeft = 0;
      newLeft = 0;
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current !== null) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[3]);
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
      continue;
    }
    if (line.startsWith("+++ ")) {
      const path = line.slice(4).trim();
      if (path !== "/dev/null") {
        current = path.replace(/^b\//, "");
        ensure(current);
      }
      continue;
    }
    if (line.startsWith("--- ")) {
      const path = line.slice(4).trim();
      if (current === null && path !== "/dev/null") {
        current = path.replace(/^a\//, "");
        ensure(current);
      }
    }
  }
  return { files, lines };
}

export function diffLinesFromText(
  text: string,
): Map<string, { added: string[]; deleted: string[] }> {
  return parseDiffText(text).files;
}

export function diffTextLines(text: string): DiffTextLine[] {
  return parseDiffText(text).lines;
}
export function diffPaths(text: string): string[] {
  const paths = new Set(diffLinesFromText(text).keys());
  let renameFrom: string | null = null;
  let oldHeader: string | null = null;
  const flush = () => {
    if (renameFrom !== null) {
      paths.add(renameFrom);
      if (oldHeader !== null) paths.add(oldHeader);
    }
    renameFrom = null;
    oldHeader = null;
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      flush();
      continue;
    }
    if (line.startsWith("rename from ")) {
      const path = line.slice("rename from ".length).trim();
      if (path) renameFrom = path;
      continue;
    }
    if (line.startsWith("--- a/")) {
      const path = line.slice("--- a/".length).trim();
      if (path && path !== "/dev/null") oldHeader = path;
    }
  }
  flush();
  return [...paths];
}

export function diffHashFromDiffText(text: string): string {
  return diffHashOfFiles([...diffLinesFromText(text)].map(([path, lines]) => ({ path, ...lines })));
}

export function sameDiffTexts(left: string, right: string): boolean {
  return changedDiffPaths(left, right).length === 0;
}

export function changedDiffPaths(left: string, right: string): string[] {
  const a = diffLinesFromText(left);
  const b = diffLinesFromText(right);
  const paths = new Set([...a.keys(), ...b.keys()]);
  return [...paths]
    .filter((path) => {
      const x = a.get(path);
      const y = b.get(path);
      if (!x || !y) return true;
      return !sameLines(x.added, y.added) || !sameLines(x.deleted, y.deleted);
    })
    .sort();
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((line, index) => line === b[index]);
}
