import { foldLineEdits, parseFolds, stripFoldTagSlices } from "./fold-ranges";

export function stripFoldTags(text: string): string {
  if (!/<details/i.test(text)) return text;
  const lines = text.split("\n");
  const edits = foldLineEdits(lines, parseFolds(lines));
  if (!edits.size) return text;
  const slices = lines.map((line, index) => ({ line: index, from: 0, to: line.length }));
  return stripFoldTagSlices(lines, edits, slices)
    .filter((line): line is string => line !== null)
    .join("\n");
}
