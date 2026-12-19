export type { MarkdownFold } from "../../../shared/fold-ranges";
import type { MarkdownFold } from "../../../shared/fold-ranges";
export { codeRows, foldKey, parseFolds } from "../../../shared/fold-ranges";

export type FoldEvent =
  | "open"
  | "close"
  | "redraw"
  | "leave"
  | "history"
  | "historyTarget"
  | "request"
  | "response"
  | "failure"
  | "update"
  | "replace"
  | "time"
  | "resize"
  | "hidden"
  | "delete";

export function stepFold(open: boolean, event: FoldEvent, initial: boolean): boolean | null {
  switch (event) {
    case "open":
    case "historyTarget":
      return true;
    case "close":
      return false;
    case "history":
    case "replace":
      return initial;
    case "leave":
    case "delete":
      return null;
    default:
      return open;
  }
}

export type FoldStates = ReadonlyMap<string, boolean>;
export const foldOpen = (states: FoldStates, fold: MarkdownFold) =>
  states.get(fold.key) ?? fold.initial;

export function setFold(states: FoldStates, fold: MarkdownFold, open: boolean) {
  const next = stepFold(foldOpen(states, fold), open ? "open" : "close", fold.initial);
  return new Map(states).set(fold.key, next ?? fold.initial);
}

export function retainFolds(states: FoldStates, folds: readonly MarkdownFold[]) {
  const next = new Map<string, boolean>();
  for (const fold of folds) if (states.has(fold.key)) next.set(fold.key, foldOpen(states, fold));
  return next;
}

export type MarkdownPart = {
  first: number;
  last: number;
  parents: readonly MarkdownFold[];
  heading?: MarkdownFold;
};

export function foldParts(length: number, folds: readonly MarkdownFold[]): MarkdownPart[] {
  const parts: MarkdownPart[] = [];
  let parents: MarkdownFold[] = [];
  let first = 0;
  const prose = (last: number) => {
    if (first <= last) parts.push({ first, last, parents });
  };
  const finish = (before: number) => {
    while (parents.length && parents[parents.length - 1].end < before) {
      const end = parents[parents.length - 1].end;
      prose(end - 1);
      first = end + 1;
      parents = parents.slice(0, -1);
    }
  };
  for (const heading of folds) {
    finish(heading.start);
    prose(heading.start - 1);
    parts.push({ first: heading.start, last: heading.heading, parents, heading });
    first = heading.heading + 1;
    parents = [...parents, heading];
  }
  finish(length);
  prose(length - 1);
  return parts;
}

export function visibleParts(parts: readonly MarkdownPart[], states: FoldStates) {
  return parts.filter((part) => part.parents.every((fold) => foldOpen(states, fold)));
}

export function foldDisplay(
  lines: readonly string[],
  folds: readonly MarkdownFold[],
  states: FoldStates,
) {
  const headings = new Map<number, MarkdownFold>();
  const source = Array.from({ length: lines.length }, () => "");
  const shown = new Set<number>();
  for (const part of visibleParts(foldParts(lines.length, folds), states)) {
    if (part.heading) headings.set(part.first, part.heading);
    else
      for (let index = part.first; index <= part.last; index++) {
        source[index] = lines[index];
        shown.add(index);
      }
  }
  return { source: source.join("\n"), headings, shown };
}
