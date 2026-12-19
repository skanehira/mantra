import type { EditorState } from "@codemirror/state";
import { blockedLines, foldField } from "../lib/files/markdown-decorations";
import type { LineInfo } from "./line";
import { canPlaceCursor } from "./no-cursor";
import { bufferField } from "./state";

export function lastPlaceableLine(
  lines: readonly LineInfo[],
  hidden?: { has(line: number): boolean },
  blocked?: ReadonlySet<number>,
): number {
  if (!lines.length) return -1;
  let last = lines.length - 1;
  while (last > 0 && (hidden?.has(last) || blocked?.has(last) || !canPlaceCursor(lines[last])))
    last--;
  return last;
}

export function isTailFollowing(state: EditorState, busy: boolean, followTail: boolean): boolean {
  if (!followTail || busy) return false;
  const lines = state.field(bufferField).lines;
  if (!lines.length) return false;
  const selection = state.selection.main;
  if (!selection.empty) return false;
  const layout = state.field(foldField, false);
  const lastLine = lastPlaceableLine(lines, layout?.hidden, blockedLines(state));
  return lastLine >= 0 && state.doc.lineAt(selection.head).number - 1 === lastLine;
}
