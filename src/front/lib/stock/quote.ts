import { codePointEdge } from "../../../shared/stock-columns";
import { isMarkdownPath } from "../../../shared/files";
import {
  foldLineEdits,
  parseFolds,
  stripFoldTagSlices,
  type FoldLineEdits,
  type FoldSlice,
} from "../../../shared/fold-ranges";
import type { Quote } from "../../../shared/stock";
import type { LineInfo } from "../../buffer/line";
import type { BufferSelection, SelectedRange } from "../../buffer/selection";

type Position = { line: number };
type ConversationPosition = Position & { seq: number; markdown?: boolean };
type Positions<T> = { positions: readonly (T | undefined)[] };
export type QuoteSource =
  | ({
      kind: "conversation";
      launchSeq?: (seq: number) => number | null;
    } & Positions<ConversationPosition>)
  | ({ kind: "file"; path: string } & Positions<Position>)
  | { kind: "terminal" };

export function conversationSource(
  lines: readonly LineInfo[],
  launchSeq?: (seq: number) => number | null,
): QuoteSource {
  return {
    kind: "conversation",
    ...(launchSeq ? { launchSeq } : {}),
    positions: lines.map((line) =>
      line.seq !== undefined &&
      line.seqLine !== undefined &&
      line.noQuote !== true &&
      ["text", "tool", "add", "del", "code"].includes(line.kind)
        ? {
            seq: line.seq,
            line: line.seqLine,
            ...(line.markdown === true ? { markdown: true } : {}),
          }
        : undefined,
    ),
  };
}

export function fileSource(path: string, lines: readonly LineInfo[]): QuoteSource {
  return {
    kind: "file",
    path,
    positions: lines.map((line, index) => (line.kind === "code" ? { line: index + 1 } : undefined)),
  };
}

function foldEdits(source: QuoteSource, lines: readonly string[]): Map<number, FoldLineEdits> {
  if (source.kind === "terminal") return new Map();
  if (source.kind === "file") {
    if (!isMarkdownPath(source.path)) return new Map();
    return foldLineEdits(lines, parseFolds(lines));
  }
  const edits = new Map<number, FoldLineEdits>();
  let start = 0;
  while (start < lines.length) {
    const position = source.positions[start];
    if (!position?.markdown) {
      start++;
      continue;
    }
    let end = start;
    while (end + 1 < lines.length) {
      const next = source.positions[end + 1];
      if (!next?.markdown || next.seq !== position.seq) break;
      end++;
    }
    const group = lines.slice(start, end + 1);
    const folds = parseFolds(group).map((fold) => ({
      ...fold,
      start: fold.start + start,
      heading: fold.heading + start,
      end: fold.end + start,
    }));
    for (const [line, edit] of foldLineEdits(lines, folds)) edits.set(line, edit);
    start = end + 1;
  }
  return edits;
}

export function makeQuote(
  source: QuoteSource,
  lines: readonly string[],
  selection: BufferSelection,
): Quote | null {
  const mode = selection.mode;
  const ranges = selection.ranges.filter(
    ({ line }) =>
      lines[line] !== undefined &&
      (source.kind === "terminal" || source.positions[line] !== undefined),
  );
  if (!ranges.length) return null;
  const block =
    selection.block ??
    selection.ranges.reduce(
      (bounds, range) => ({
        from: Math.max(bounds.from, range.from),
        to: Math.max(bounds.to, range.to),
      }),
      { from: 0, to: 0 },
    );
  const coordinates = ({ line, from, to }: SelectedRange) => ({
    from: mode === "line" ? 0 : codePointEdge(lines[line], from, false),
    to: mode === "line" ? lines[line].length : codePointEdge(lines[line], to, true),
  });
  const slices: FoldSlice[] = ranges.map((range) => {
    const line = lines[range.line];
    if (mode === "block")
      return {
        line: range.line,
        from: codePointEdge(line, block.from, false),
        to: codePointEdge(line, block.to, true),
      };
    const { from, to } = coordinates(range);
    return { line: range.line, from, to };
  });
  const text = stripFoldTagSlices(lines, foldEdits(source, lines), slices)
    .filter((part): part is string => part !== null)
    .join("\n");
  const base = { text, mode };
  if (source.kind === "terminal") return { ...base, kind: source.kind };

  const first = ranges[0];
  const last = ranges[ranges.length - 1];
  const start = { col: mode === "block" ? block.from : coordinates(first).from };
  const end = { col: mode === "block" ? block.to : coordinates(last).to };
  if (source.kind === "conversation") {
    const firstPosition = source.positions[first.line]!;
    const lastPosition = source.positions[last.line]!;
    return {
      ...base,
      kind: source.kind,
      start: { seq: firstPosition.seq, line: firstPosition.line, ...start },
      end: { seq: lastPosition.seq, line: lastPosition.line, ...end },
    };
  }
  return {
    ...base,
    kind: source.kind,
    path: source.path,
    start: { ...source.positions[first.line]!, ...start },
    end: { ...source.positions[last.line]!, ...end },
  };
}

export function quoteSummary(quote: Quote): string {
  switch (quote.kind) {
    case "conversation":
      return "会話";
    case "file":
      return `${quote.path}:${quote.start.line}`;
    case "terminal":
      return "ターミナル";
  }
}
