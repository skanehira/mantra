import type { ReactNode } from "react";
import type { PartMarker } from "../buffer/line";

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

export function highlighted(text: string, query: string | null): ReactNode {
  return partMarker(text, query)(text, 0);
}
