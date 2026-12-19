import type { LineInfo } from "../../buffer/line";
import { canPlaceCursor } from "../../buffer/no-cursor";
import { findGroupLine } from "../../buffer/seq-index";

export type ThreadOpenTarget = { line: number; top: boolean };

export function lastPlaceableLine(lines: readonly LineInfo[]): number | null {
  for (let index = lines.length - 1; index >= 0; index--)
    if (canPlaceCursor(lines[index])) return index;
  return null;
}

function lineForSeq(lines: readonly LineInfo[], seq: number): number | null {
  const index = lines.findIndex(
    (line) => line.seq === seq && line.seqs === undefined && canPlaceCursor(line),
  );
  return index >= 0 ? index : findGroupLine(lines, seq);
}

export function lastDeveloperMessageLine(lines: readonly LineInfo[]): number | null {
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (line.kind !== "speaker" || line.text !== "あなた") continue;
    for (let next = index + 1; next < lines.length; next++) {
      if (lines[next].kind === "speaker") break;
      if (canPlaceCursor(lines[next])) return next;
    }
  }
  return null;
}

export function threadOpenTarget(
  lines: readonly LineInfo[],
  { moving, unreadSeq }: { moving: boolean; unreadSeq: number | null },
): ThreadOpenTarget | null {
  const last = lastPlaceableLine(lines);
  if (last === null) return null;
  if (moving) return { line: last, top: false };
  const unread = unreadSeq === null ? null : lineForSeq(lines, unreadSeq);
  if (unread !== null) return { line: unread, top: true };
  const developer = lastDeveloperMessageLine(lines);
  if (developer !== null) return { line: developer, top: true };
  return { line: last, top: false };
}
