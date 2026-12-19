import type { Quote } from "../../shared/stock";
import { makeQuote, type QuoteSource } from "../lib/stock/quote";

export type QuotePoint = { line: number; col: number };
export type QuoteLines = {
  source: QuoteSource;
  texts: readonly string[];
  mode: "char" | "line";
};
export type QuoteSelection = { lines: QuoteLines; start: QuotePoint; end: QuotePoint };

export const quoteLineAttribute = "data-quote-line";

export function quoteBetween({ lines, start, end }: QuoteSelection): Quote | null {
  const last =
    end.col === 0 && end.line > start.line
      ? { line: end.line - 1, col: lines.texts[end.line - 1]?.length ?? 0 }
      : end;
  if (start.line > last.line) return null;
  if (lines.mode === "char" && start.line === last.line && start.col >= last.col) return null;
  const ranges = [];
  for (let line = start.line; line <= last.line; line++)
    ranges.push({
      line,
      from: line === start.line ? start.col : 0,
      to: line === last.line ? last.col : (lines.texts[line]?.length ?? 0),
    });
  return makeQuote(lines.source, lines.texts, { mode: lines.mode, ranges });
}

type Side = "start" | "end";
type Edge = Side;

function runStart(run: Element): number {
  return Number(run.getAttribute("data-col"));
}

function isLegacyAtom(run: Element): boolean {
  return run.hasAttribute("data-col-end") && !run.hasAttribute("data-source-start");
}

function columnOf(run: Element, side: Side, edge: Edge): number {
  const start = runStart(run);
  if (run.tagName === "BR") {
    const end = Number(run.getAttribute("data-col-end") ?? start);
    return side === "start" ? end : start;
  }
  if (isLegacyAtom(run)) {
    const end = Number(run.getAttribute("data-col-end"));
    return side === "start" ? end : start;
  }
  if (run.hasAttribute("data-col-end")) {
    const end = Number(run.getAttribute("data-col-end"));
    return edge === "start" ? start : end;
  }
  return edge === "start" ? start : start + (run.textContent ?? "").length;
}

function columnAt(run: Element, side: Side, offset: number): number {
  const start = runStart(run);
  if (run.tagName === "BR") return columnOf(run, side, side);
  if (isLegacyAtom(run)) {
    const end = Number(run.getAttribute("data-col-end"));
    return side === "start" ? end : start;
  }
  if (run.hasAttribute("data-col-end")) {
    const end = Number(run.getAttribute("data-col-end"));
    if (offset <= 0) return start;
    if (offset >= (run.textContent ?? "").length) return end;
    return start + offset;
  }
  return start + offset;
}

function runsOf(line: Element): Element[] {
  const list = line.hasAttribute("data-col") ? [line] : [];
  list.push(...line.querySelectorAll("[data-col]"));
  return [...new Set(list)];
}

function offsetInRun(run: Element, node: Node, offset: number): number {
  if (node.nodeType === node.TEXT_NODE) {
    const doc = node.ownerDocument!;
    const range = doc.createRange();
    range.setStart(run, 0);
    range.setEnd(node, offset);
    return range.toString().length;
  }
  return offset;
}

function pointIn(line: Element, node: Node, offset: number, side: Side): number | null {
  const owner = node.nodeType === node.TEXT_NODE ? node.parentElement : (node as Element);
  if (!owner) return null;
  const run = owner.closest("[data-col]");
  if (run && (line === run || line.contains(run))) {
    if (node.nodeType === node.TEXT_NODE && run.contains(node)) {
      return columnAt(run, side, offsetInRun(run, node, offset));
    }
    if (node === run || run.contains(node)) {
      if (run.tagName === "BR") return columnOf(run, side, side);
      return columnAt(run, side, side === "start" ? 0 : (run.textContent ?? "").length);
    }
  }
  const runs = runsOf(line);
  if (runs.length === 0) return null;
  const boundary = node.ownerDocument!.createRange();
  boundary.setStart(node, offset);
  if (side === "start") {
    const next = runs.find((item) => boundary.comparePoint(item, 0) >= 0);
    return next ? columnOf(next, side, "start") : columnOf(runs.at(-1)!, side, "end");
  }
  const previous = runs.findLast(
    (item) => boundary.comparePoint(item, item.childNodes.length) <= 0,
  );
  return previous ? columnOf(previous, side, "end") : columnOf(runs[0], side, "start");
}

function edgeOf(line: Element, side: Side): number {
  const runs = runsOf(line);
  const run = side === "start" ? runs[0] : runs.at(-1);
  return run ? columnOf(run, side, side) : 0;
}

function lineElementAt(node: Node, root: Element, side: Side, first: Element, last: Element) {
  const owner = node.nodeType === node.TEXT_NODE ? node.parentElement : (node as Element);
  const found = owner?.closest(`[${quoteLineAttribute}]`);
  if (found && root.contains(found)) return found;
  return side === "start" ? first : last;
}

export function selectionPoints(
  range: Range,
  root: Element,
): { start: QuotePoint; end: QuotePoint } | null {
  if (range.collapsed) return null;
  const lines = [...root.querySelectorAll(`[${quoteLineAttribute}]`)].filter((line) =>
    range.intersectsNode(line),
  );
  const first = lines[0];
  const last = lines.at(-1);
  if (!first || !last) return null;
  const point = (side: Side): QuotePoint => {
    const [node, offset] =
      side === "start"
        ? [range.startContainer, range.startOffset]
        : [range.endContainer, range.endOffset];
    const line = lineElementAt(node, root, side, first, last);
    const inside = pointIn(line, node, offset, side);
    return {
      line: Number(line.getAttribute(quoteLineAttribute)),
      col: inside ?? edgeOf(line, side),
    };
  };
  return { start: point("start"), end: point("end") };
}
