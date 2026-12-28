import type { LineInfo, LineKind } from "./line";

export type Band = "you" | "ai";

export const BOUNDARY: ReadonlySet<LineKind> = new Set<LineKind>([
  "speaker",
  "separator",
  "heading",
  "section",
  "row",
  "note",
  "queued",
]);

export function bandOf(lines: readonly LineInfo[], index: number): Band | null {
  for (let current = Math.min(index, lines.length - 1); current >= 0; current -= 1) {
    const line = lines[current];
    if (line.band !== undefined) return line.band;
    if (BOUNDARY.has(line.kind) || line.kind === "menu") return null;
  }
  return null;
}
