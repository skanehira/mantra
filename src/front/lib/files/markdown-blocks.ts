import type { Range, Text } from "@codemirror/state";
import { Decoration, WidgetType } from "@codemirror/view";
import type { markdown } from "./markdown-syntax";
import { layersStyle, tableLayers, type Layer, type QuotedRules } from "./markdown-table";

type SyntaxNode = ReturnType<typeof markdown.parse>["topNode"];

export type ListLevel = {
  mark: string;
  ordered: boolean;
  task: "open" | "done" | null;
  number?: number;
};
export type BlockLine = { quotes: number; lists: ListLevel[]; marked: boolean };
export type BlockLayout = { label: string | null; indent: number; hang: number; bars: number[] };
export type CodeLineInfo = {
  kind: "line" | "pad";
  revealed: boolean;
  sourceStart?: number;
  padEdge?: "top" | "bottom";
  top?: boolean;
  bottom?: boolean;
};

const QUOTE_WIDTH = 0.25;
const QUOTE_STEP = 1.25;
const LIST_STEP = 2;
const MARKER_GAP = 0.35;
const ITEM_GAP = 0.25;
const BULLETS = ["•", "◦", "▪"];
const LINE_PAD = "var(--line-pad, 0px)";
const BAR = "linear-gradient(var(--color-line), var(--color-line))";
const ROMAN: readonly [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function toRoman(value: number): string {
  if (!Number.isInteger(value) || value < 1 || value > 3999) return String(value);
  let left = value;
  let out = "";
  for (const [amount, letters] of ROMAN) {
    while (left >= amount) {
      out += letters;
      left -= amount;
    }
  }
  return out;
}

function toAlpha(value: number): string {
  if (!Number.isInteger(value) || value < 1) return String(value);
  let left = value;
  let out = "";
  while (left > 0) {
    left -= 1;
    out = String.fromCharCode(97 + (left % 26)) + out;
    left = Math.floor(left / 26);
  }
  return out;
}

export function orderedLabel(depth: number, number: number): string {
  if (depth <= 0) return `${number}.`;
  if (depth === 1) return `${toRoman(number)}.`;
  return `${toAlpha(number)}.`;
}

export function bulletLabel(depth: number): string {
  return BULLETS[Math.min(depth, BULLETS.length - 1)];
}

export function parseOrderNumber(mark: string): number {
  const parsed = Number.parseInt(mark, 10);
  return Number.isFinite(parsed) ? parsed : 1;
}

export function markerLabel(level: ListLevel, depth: number): string {
  if (level.task !== null) return level.task === "done" ? "☑" : "☐";
  if (level.ordered) return orderedLabel(depth, level.number ?? parseOrderNumber(level.mark));
  return bulletLabel(depth);
}

export function blockLayout({ quotes, lists, marked }: BlockLine): BlockLayout {
  const indent = quotes * QUOTE_STEP + lists.length * LIST_STEP;
  const bars = Array.from({ length: quotes }, (_, index) => index * QUOTE_STEP);
  const innermost = lists.at(-1);
  if (!marked || innermost === undefined) return { label: null, indent, hang: 0, bars };
  return {
    label: markerLabel(innermost, lists.length - 1),
    indent,
    hang: LIST_STEP,
    bars,
  };
}

export const MARK_CURSOR_CLASS = "cm-file-mark-cursor";

export class Marker extends WidgetType {
  readonly label: string;
  readonly cursor: boolean;

  constructor(label: string, cursor: boolean) {
    super();
    this.label = label;
    this.cursor = cursor;
  }
  eq(other: Marker): boolean {
    return other.label === this.label && other.cursor === this.cursor;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-file-marker";
    if (this.cursor) {
      const text = document.createElement("span");
      text.className = MARK_CURSOR_CLASS;
      text.textContent = this.label;
      span.append(text);
    } else span.textContent = this.label;
    return span;
  }
}

type Item = { level: ListLevel; markerLine: number; column: number };
type LineState = { quotes: number; items: Item[]; quoteEnd: number; contentStart: number | null };

function lineStyle(
  layout: BlockLayout,
  layers: Layer[],
  { code, pad, gap }: { code: boolean; pad: boolean; gap: number },
): string {
  const styles = [`padding-left:calc(${LINE_PAD} + ${layout.indent}em${code ? " + 16px" : ""})`];
  if (layout.hang > 0) styles.push(`text-indent:-${layout.hang}em`);
  if (gap > 0) styles.push(`padding-top:${gap}em`);
  if (code || pad) styles.push(`--code-box-left:calc(${LINE_PAD} + ${layout.indent}em)`);
  if (layers.length > 0) styles.push(layersStyle(layers, "padding-box"));
  return styles.join(";");
}

function skipSpaces(doc: Text, from: number, to: number, limit = Number.POSITIVE_INFINITY): number {
  let position = from;
  while (
    position < to &&
    position - from < limit &&
    /[ \t]/.test(doc.sliceString(position, position + 1))
  )
    position += 1;
  return position;
}

export function blockRanges(
  doc: Text,
  tree: ReturnType<typeof markdown.parse>,
  offset: number,
  reveal: ReadonlySet<number>,
  lineLayers: QuotedRules,
  codeLines: ReadonlyMap<number, CodeLineInfo> | undefined,
  window?: { from: number; to: number },
  cursor?: number,
): { ranges: Range<Decoration>[]; decorated: Set<number> } {
  const states = new Map<number, LineState>();
  const state = (number: number) => {
    let found = states.get(number);
    if (found === undefined) {
      found = { quotes: 0, items: [], quoteEnd: doc.line(number).from, contentStart: null };
      states.set(number, found);
    }
    return found;
  };
  const lines = (node: SyntaxNode) => {
    const numbers: number[] = [];
    const last = doc.lineAt(node.to + offset).number;
    for (let number = doc.lineAt(node.from + offset).number; number <= last; number++)
      numbers.push(number);
    return numbers;
  };
  const orderedCounts = new Map<SyntaxNode, number>();
  const gapLines = new Set<number>();

  tree.iterate({
    from: window ? window.from - offset : 0,
    to: window ? window.to - offset : tree.length,
    enter(ref) {
      if (ref.name === "Blockquote") {
        for (const number of lines(ref.node)) state(number).quotes += 1;
      } else if (ref.name === "QuoteMark") {
        const line = state(doc.lineAt(ref.from + offset).number);
        line.quoteEnd = skipSpaces(doc, ref.to + offset, doc.lineAt(ref.to + offset).to, 1);
      } else if (ref.name === "ListItem") {
        const mark = ref.node.getChild("ListMark");
        if (mark === null) return;
        const taskMarker = ref.node.getChild("Task")?.getChild("TaskMarker") ?? null;
        const markText = doc.sliceString(mark.from + offset, mark.to + offset);
        const taskText =
          taskMarker === null
            ? null
            : doc.sliceString(taskMarker.from + offset, taskMarker.to + offset);
        const markerLine = doc.lineAt(mark.from + offset);
        const contentStart = skipSpaces(doc, (taskMarker ?? mark).to + offset, markerLine.to);
        const ordered = ref.node.parent?.name === "OrderedList";
        let number: number | undefined;
        const parentList = ref.node.parent;
        if (ordered && parentList !== null) {
          const previous = orderedCounts.get(parentList);
          number = previous === undefined ? parseOrderNumber(markText) : previous + 1;
          orderedCounts.set(parentList, number);
        }
        const item: Item = {
          level: {
            mark: markText,
            ordered,
            task: taskText === null ? null : /x/i.test(taskText) ? "done" : "open",
            number,
          },
          markerLine: markerLine.number,
          column: contentStart - markerLine.from,
        };
        if (ref.node.prevSibling?.name === "ListItem") gapLines.add(markerLine.number);
        for (const number of lines(ref.node)) state(number).items.push(item);
        state(markerLine.number).contentStart = contentStart;
      }
    },
  });

  const ranges: Range<Decoration>[] = [];
  const decorated = new Set<number>();
  for (const [number, line] of states) {
    if (reveal.has(number) || (line.quotes === 0 && line.items.length === 0)) continue;
    const { from, to } = doc.line(number);
    const innermost = line.items.at(-1);
    const marked = innermost !== undefined && innermost.markerLine === number;
    const layout = blockLayout({
      quotes: line.quotes,
      lists: line.items.map((item) => item.level),
      marked,
    });
    const info = codeLines?.get(number);
    const start = Math.max(from, line.quoteEnd);
    let contentStart: number;
    if (marked && line.contentStart !== null) contentStart = line.contentStart;
    else if (info?.kind === "line" && info.sourceStart !== undefined)
      contentStart = Math.max(from, info.sourceStart);
    else contentStart = skipSpaces(doc, start, to, innermost?.column ?? 0);
    if (contentStart > from) {
      const widget = layout.label === null ? undefined : new Marker(layout.label, from === cursor);
      ranges.push(Decoration.replace({ widget }).range(from, contentStart));
    }
    const layers: Layer[] = layout.bars.map((bar) => ({
      image: BAR,
      position: `calc(${LINE_PAD} + ${bar}em) 0`,
      size: `${QUOTE_WIDTH}em 100%`,
    }));
    const tableLine = lineLayers.get(number);
    if (tableLine !== undefined) {
      layers.push(...tableLayers(tableLine, `calc(${LINE_PAD} + ${layout.indent}em)`));
    }
    ranges.push(
      Decoration.line({
        class: line.quotes > 0 ? "cm-file-block cm-file-quote" : "cm-file-block",
        attributes: {
          style: lineStyle(layout, layers, {
            code: info?.kind === "line" && !info.revealed,
            pad: info?.kind === "pad",
            gap: marked && gapLines.has(number) ? ITEM_GAP : 0,
          }),
        },
      }).range(from),
    );
    decorated.add(number);
  }
  return { ranges, decorated };
}

export const blockTheme = {
  ".cm-file-marker": {
    display: "inline-block",
    width: `${LIST_STEP}em`,
    boxSizing: "border-box",
    paddingRight: `${MARKER_GAP}em`,
    textAlign: "right",
    whiteSpace: "nowrap",
    textIndent: "0",
  },
  ".cm-file-quote": { color: "var(--color-muted)" },
};
