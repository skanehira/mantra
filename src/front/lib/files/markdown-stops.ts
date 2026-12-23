import { findClusterBreak } from "@codemirror/state";

export type Concealed = {
  from: number;
  to: number;
  mark: boolean;
  label?: string;
  bar?: boolean;
};

export function visibleStops(text: string, concealed: readonly Concealed[]): number[] {
  const stops: number[] = [];
  for (let at = 0; at < text.length; at = findClusterBreak(text, at)) {
    const covering = concealed.filter((range) => range.from <= at && at < range.to);
    if (covering.every((range) => range.mark && range.from === at)) stops.push(at);
  }
  return stops;
}

export function stopAt(stops: readonly number[], column: number): number {
  let found = stops[0] ?? 0;
  for (const stop of stops) if (stop <= column) found = stop;
  return found;
}
