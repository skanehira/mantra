import { codePointEdge } from "../../../../shared/stock-columns";
import { isMarkdownPath } from "../../../../shared/files";
import {
  foldLineEdits,
  parseFolds,
  stripFoldTagSlices,
  type FoldLineEdits,
  type FoldSlice,
} from "../../../../shared/fold-ranges";
import type { Quote } from "../../../../shared/stock";

export function isStale(quote: Quote, content: string | undefined): boolean {
  if (quote.kind !== "file") return false;
  if (content === undefined) return true;
  const { start, end, mode } = quote;
  const lines = content.split("\n");
  if (start.line > end.line || end.line > lines.length) return true;
  const selected = lines.slice(start.line - 1, end.line);
  const edits = isMarkdownPath(quote.path)
    ? foldLineEdits(lines, parseFolds(lines))
    : new Map<number, FoldLineEdits>();
  const stripped = (slices: readonly FoldSlice[]) =>
    stripFoldTagSlices(lines, edits, slices)
      .filter((part): part is string => part !== null)
      .join("\n");
  const lineSlices = (): FoldSlice[] => {
    const slices: FoldSlice[] = [];
    for (let line = start.line; line <= end.line; line++)
      slices.push({ line: line - 1, from: 0, to: lines[line - 1]!.length });
    return slices;
  };
  if (mode === "line") return stripped(lineSlices()) !== quote.text;
  if (mode === "block") {
    const blockSlices = (edge: boolean): FoldSlice[] => {
      const slices: FoldSlice[] = [];
      for (let line = start.line; line <= end.line; line++) {
        const text = lines[line - 1]!;
        slices.push({
          line: line - 1,
          from: edge ? codePointEdge(text, start.col, false) : start.col,
          to: edge ? codePointEdge(text, end.col, true) : end.col,
        });
      }
      return slices;
    };
    if (stripped(blockSlices(true)) === quote.text) return false;
    return stripped(blockSlices(false)) !== quote.text;
  }
  if (start.col > selected[0]!.length || end.col > selected[selected.length - 1]!.length)
    return true;
  const slices: FoldSlice[] = [];
  for (let line = start.line; line <= end.line; line++)
    slices.push({
      line: line - 1,
      from: line === start.line ? start.col : 0,
      to: line === end.line ? end.col : lines[line - 1]!.length,
    });
  return stripped(slices) !== quote.text;
}
