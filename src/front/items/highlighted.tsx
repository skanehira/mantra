import type { ReactNode } from "react";
import type { PartMarker } from "../buffer/line";
import type { InlineRange } from "../lib/diff-inline";

function originalSpans(text: string) {
  const spans: { from: number; to: number }[] = [];
  let from = 0;
  for (const char of text) {
    const to = from + char.length;
    const length = char.toLowerCase().length;
    for (let index = 0; index < length; index++) spans.push({ from, to });
    from = to;
  }
  return spans;
}

function matchRanges(text: string, query: string | null): [number, number][] {
  if (!query) return [];
  const sensitive = query !== query.toLowerCase();
  const haystack = sensitive ? text : text.toLowerCase();
  let found = haystack.indexOf(query);
  if (found < 0) return [];
  const spans = haystack.length === text.length ? null : originalSpans(text);
  const ranges: [number, number][] = [];
  while (found >= 0) {
    const end = found + query.length;
    const start = spans ? spans[found].from : found;
    const stop = spans ? spans[end - 1].to : end;
    const previous = ranges.at(-1);
    if (previous && start < previous[1]) previous[1] = stop;
    else ranges.push([start, stop]);
    found = haystack.indexOf(query, end);
  }
  return ranges;
}

export function partMarker(text: string, query: string | null): PartMarker {
  const ranges = matchRanges(text, query);
  return (part, at) => {
    const end = at + part.length;
    const parts: ReactNode[] = [];
    let from = at;
    for (const [start, stop] of ranges) {
      const left = Math.max(start, at);
      const right = Math.min(stop, end);
      if (left >= right) continue;
      if (left > from) parts.push(text.slice(from, left));
      parts.push(
        <mark key={left} className="bg-sel text-inherit">
          {text.slice(left, right)}
        </mark>,
      );
      from = right;
    }
    if (parts.length === 0) return part;
    if (from < end) parts.push(text.slice(from, end));
    return parts;
  };
}

function clippedRanges(text: string, ranges: readonly InlineRange[]): [number, number][] {
  const clipped: [number, number][] = [];
  for (const range of ranges) {
    const from = Math.max(0, Math.min(text.length, range.from));
    const to = Math.max(from, Math.min(text.length, range.to));
    if (to > from) clipped.push([from, to]);
  }
  return clipped;
}

export function highlighted(
  text: string,
  query: string | null,
  strong?: { ranges: readonly InlineRange[]; className: string },
): ReactNode {
  if (!strong) return partMarker(text, query)(text, 0);
  const marks = matchRanges(text, query);
  const strongRanges = clippedRanges(text, strong.ranges);
  if (marks.length === 0 && strongRanges.length === 0) return text;
  const boundaries = new Set<number>([0, text.length]);
  for (const [from, to] of [...marks, ...strongRanges]) {
    boundaries.add(from);
    boundaries.add(to);
  }
  const points = [...boundaries].sort((left, right) => left - right);
  const covers = (ranges: readonly [number, number][], at: number) =>
    ranges.some(([from, to]) => from <= at && at < to);
  const parts: ReactNode[] = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    if (to <= from) continue;
    const piece = text.slice(from, to);
    if (covers(marks, from))
      parts.push(
        <mark key={from} className="bg-sel text-inherit">
          {piece}
        </mark>,
      );
    else if (covers(strongRanges, from))
      parts.push(
        <span key={from} className={strong.className}>
          {piece}
        </span>,
      );
    else parts.push(piece);
  }
  return parts;
}
