import type { Range, Text } from "@codemirror/state";
import { Decoration, WidgetType } from "@codemirror/view";
import { markdown } from "./markdown-syntax";
import { foldOpen, foldParts, type FoldStates, type MarkdownFold } from "./markdown-fold";
import { BLOCK_NAMES } from "./markdown-ranges";
import { layersStyle, tableLayers, type Layer, type QuotedRules } from "./markdown-table";

type SyntaxNode = ReturnType<typeof markdown.parse>["topNode"];

export type ListLevel = {
  mark: string;
  ordered: boolean;
  task: "open" | "done" | null;
  number?: number;
};
export type BlockLine = { quotes: number; lists: ListLevel[]; marked: boolean };
export type BulletShape = "disc" | "circle" | "square";
export type BlockLayout = {
  label: string | null;
  bullet: BulletShape | null;
  indent: number;
  hang: number;
  bars: number[];
};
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
const BULLET_LABELS = ["•", "◦", "▪"];
const BULLETS: readonly BulletShape[] = ["disc", "circle", "square"];
const LINE_PAD = "var(--line-pad, 0px)";
export const MD_BODY = "var(--md-body-size, 1em)";
export const mdBody = (value: number) => `calc(${value} * ${MD_BODY})`;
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
  return BULLET_LABELS[Math.min(depth, BULLET_LABELS.length - 1)];
}

export function bulletShape(depth: number): BulletShape {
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
  if (!marked || innermost === undefined)
    return { label: null, bullet: null, indent, hang: 0, bars };
  const bullet =
    innermost.task === null && !innermost.ordered ? bulletShape(lists.length - 1) : null;
  return {
    label: markerLabel(innermost, lists.length - 1),
    bullet,
    indent,
    hang: LIST_STEP,
    bars,
  };
}

export const MARK_CURSOR_CLASS = "cm-file-mark-cursor";

export class TaskCheckbox extends WidgetType {
  readonly done: boolean;

  constructor(done: boolean) {
    super();
    this.done = done;
  }
  eq(other: TaskCheckbox): boolean {
    return other.done === this.done;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-file-marker cm-file-task";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.disabled = true;
    input.checked = this.done;
    input.className = "cm-file-checkbox";
    input.tabIndex = -1;
    span.append(input);
    return span;
  }
}

export class Marker extends WidgetType {
  readonly label: string;
  readonly cursor: boolean;
  readonly bullet: BulletShape | null;

  constructor(label: string, cursor: boolean, bullet: BulletShape | null = null) {
    super();
    this.label = label;
    this.cursor = cursor;
    this.bullet = bullet;
  }
  eq(other: Marker): boolean {
    return (
      other.label === this.label && other.cursor === this.cursor && other.bullet === this.bullet
    );
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    if (this.bullet !== null) {
      span.className = `cm-file-marker cm-file-marker-bullet cm-file-marker-bullet-${this.bullet}`;
      const shape = document.createElement("span");
      shape.className = `cm-file-bullet cm-file-bullet-${this.bullet}`;
      if (this.cursor) {
        const cursor = document.createElement("span");
        cursor.className = `${MARK_CURSOR_CLASS} cm-file-bullet-cursor`;
        cursor.append(shape);
        span.append(cursor);
      } else span.append(shape);
      return span;
    }
    span.className = "cm-file-marker cm-file-marker-number";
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
  const styles = [
    `padding-left:calc(${LINE_PAD} + ${layout.indent} * ${MD_BODY}${code ? " + 16px" : ""})`,
  ];
  if (layout.indent > 0) styles.push(`--line-indent:${mdBody(layout.indent)}`);
  if (layout.hang > 0) styles.push(`text-indent:calc(-${layout.hang} * ${MD_BODY})`);
  if (gap > 0) styles.push(`padding-top:calc(${gap} * ${MD_BODY})`);
  if (code || pad) styles.push(`--code-box-left:calc(${LINE_PAD} + ${layout.indent} * ${MD_BODY})`);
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

function isBlock(node: SyntaxNode) {
  return BLOCK_NAMES.has(node.name);
}

function isListBlock(node: SyntaxNode) {
  return node.name === "BulletList" || node.name === "OrderedList";
}

function previousBlock(node: SyntaxNode): SyntaxNode | null {
  for (let sibling = node.prevSibling; sibling; sibling = sibling.prevSibling)
    if (isBlock(sibling)) return sibling;
  return null;
}

function lastListItem(node: SyntaxNode): SyntaxNode | null {
  let found = node.name === "ListItem" ? node : null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const inner = lastListItem(child);
    if (inner !== null) found = inner;
  }
  return found;
}

function listDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let current: SyntaxNode | null = node; current; current = current.parent)
    if (current.name === "ListItem") depth += 1;
  return depth;
}

function quoteDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let current: SyntaxNode | null = node; current; current = current.parent)
    if (current.name === "Blockquote") depth += 1;
  return depth;
}

export function listIndentBefore(node: SyntaxNode): number {
  const previous = previousBlock(node);
  if (previous === null || !isListBlock(previous)) return 0;
  const last = lastListItem(previous);
  if (last === null) return 0;
  return Math.max(0, listDepth(last) - listDepth(node));
}

export function tableIndent(node: SyntaxNode): number {
  return quoteDepth(node) * QUOTE_STEP + (listDepth(node) + listIndentBefore(node)) * LIST_STEP;
}

export function tableLineIndents(
  doc: Text,
  tree: ReturnType<typeof markdown.parse>,
  offset: number,
): Map<number, number> {
  const indents = new Map<number, number>();
  tree.iterate({
    enter(ref) {
      if (ref.name !== "Table") return undefined;
      const indent = tableIndent(ref.node);
      const first = doc.lineAt(ref.from + offset).number;
      const last = doc.lineAt(Math.max(ref.from + offset, ref.to + offset - 1)).number;
      for (let number = first; number <= last; number += 1) indents.set(number, indent);
      return false;
    },
  });
  return indents;
}

export function blockRanges(
  doc: Text,
  tree: ReturnType<typeof markdown.parse>,
  offset: number,
  reveal: ReadonlySet<number>,
  lineLayers: QuotedRules,
  tableIndents: ReadonlyMap<number, number>,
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
  const looseLists = new Set<SyntaxNode>();
  const isLoose = (list: SyntaxNode) => {
    if (looseLists.has(list)) return true;
    const items = list.getChildren("ListItem");
    const hasBlank = (start: number, end: number) =>
      start < end && /\n[ \t]*\n/.test(doc.sliceString(start + offset, end + offset));
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (index > 0 && hasBlank(items[index - 1].to, item.from)) {
        looseLists.add(list);
        return true;
      }
      const children: SyntaxNode[] = [];
      for (let child = item.firstChild; child; child = child.nextSibling)
        if (isBlock(child)) children.push(child);
      for (let child = 1; child < children.length; child++)
        if (hasBlank(children[child - 1].to, children[child].from)) {
          looseLists.add(list);
          return true;
        }
    }
    return false;
  };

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
        if (
          ref.node.prevSibling?.name === "ListItem" &&
          ref.node.parent !== null &&
          !isLoose(ref.node.parent)
        )
          gapLines.add(markerLine.number);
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
    const baseLayout = blockLayout({
      quotes: line.quotes,
      lists: line.items.map((item) => item.level),
      marked,
    });
    const lineTableIndent = tableIndents.get(number);
    const layout =
      lineTableIndent === undefined ? baseLayout : { ...baseLayout, indent: lineTableIndent };
    const info = codeLines?.get(number);
    const start = Math.max(from, line.quoteEnd);
    let contentStart: number;
    if (marked && line.contentStart !== null) contentStart = line.contentStart;
    else if (info?.kind === "line" && info.sourceStart !== undefined)
      contentStart = Math.max(from, info.sourceStart);
    else contentStart = skipSpaces(doc, start, to, innermost?.column ?? 0);
    if (contentStart > from) {
      const widget =
        marked && innermost?.level.task != null
          ? new TaskCheckbox(innermost.level.task === "done")
          : layout.label === null
            ? undefined
            : new Marker(layout.label, from === cursor, layout.bullet);
      ranges.push(Decoration.replace({ widget }).range(from, contentStart));
    }
    const layers: Layer[] = layout.bars.map((bar) => ({
      image: BAR,
      position: `calc(${LINE_PAD} + ${bar} * ${MD_BODY}) 0`,
      size: `${mdBody(QUOTE_WIDTH)} 100%`,
    }));
    const tableLine = lineLayers.get(number);
    if (tableLine !== undefined) {
      layers.push(...tableLayers(tableLine, `calc(${LINE_PAD} + ${layout.indent} * ${MD_BODY})`));
    }
    ranges.push(
      Decoration.line({
        class: [
          line.quotes > 0 ? "cm-file-block cm-file-quote" : "cm-file-block",
          ...(tableLine !== undefined ? ["cm-file-table-row"] : []),
        ].join(" "),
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

export function blockIndentAt(
  doc: Text,
  tree: ReturnType<typeof markdown.parse>,
  offset: number,
  position: number,
): { indent: number; task: boolean } {
  let quotes = 0;
  let lists = 0;
  let innermost: SyntaxNode | null = null;
  for (let node: SyntaxNode | null = tree.resolveInner(position, 1); node; node = node.parent) {
    if (node.name === "Blockquote") quotes += 1;
    else if (node.name === "ListItem") {
      lists += 1;
      innermost ??= node;
    }
  }
  const line = doc.lineAt(offset + position).number;
  const marker = innermost?.getChild("Task")?.getChild("TaskMarker");
  const task = marker != null && doc.lineAt(offset + marker.from).number === line;
  return { indent: quotes * QUOTE_STEP + lists * LIST_STEP, task };
}

function blockKind(node: SyntaxNode) {
  if (node.name.startsWith("ATXHeading") || node.name.startsWith("SetextHeading")) return "heading";
  if (node.name === "HorizontalRule") return "hr";
  if (node.name === "Paragraph" || node.name === "Task") return "paragraph";
  if (node.name === "Blockquote") return "quote";
  if (node.name === "BulletList" || node.name === "OrderedList") return "list";
  if (node.name === "Table") return "table";
  if (node.name === "FencedCode" || node.name === "CodeBlock") return "code";
  return "html";
}

type MarginInfo = { gap: number; quotes: number };
export type BlockSpacing = {
  margins: Map<number, MarginInfo>;
  blank: Set<number>;
  firstTop: number;
  lastBottom: number;
  lastLine: number | null;
};
export type BlockSpacingOptions = {
  folds?: readonly MarkdownFold[];
  states?: FoldStates;
};

type SpacingInfo = {
  node: SyntaxNode;
  kind: string;
  top: number;
  bottom: number;
  first: number;
  last: number;
};
type SpacingBlock = { kind: string; top: number; bottom: number; first: number; last: number };
type FoldNode = { kind: "fold"; fold: MarkdownFold; open: boolean; children: SpacingNode[] };
type ProseNode = { kind: "prose"; first: number; last: number };
type SpacingNode = FoldNode | ProseNode;

export function blockSpacing(
  doc: Text,
  tree: ReturnType<typeof markdown.parse>,
  offset: number,
  from: number,
  to: number,
  options: BlockSpacingOptions = {},
): BlockSpacing {
  const margins = new Map<number, MarginInfo>();
  const blank = new Set<number>();
  const addMargin = (line: number, gap: number, quotes: number) => {
    if (gap <= 0) return;
    const existing = margins.get(line);
    if (!existing || gap > existing.gap) margins.set(line, { gap, quotes });
    else if (gap === existing.gap && quotes > existing.quotes) margins.set(line, { gap, quotes });
  };
  const firstLine = (node: SyntaxNode, base: number) => doc.lineAt(node.from + base).number;
  const lastLine = (node: SyntaxNode, base: number) =>
    doc.lineAt(Math.max(node.from + base, node.to + base - 1)).number;
  const isFoldTagBlock = (node: SyntaxNode, base: number) => {
    if (node.name !== "HTMLBlock") return false;
    const lines = doc
      .sliceString(node.from + base, node.to + base)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    return (
      lines.length > 0 &&
      lines.every((line) => /^<\/?(?:details|summary)(?:\s[^>]*)?>$/i.test(line))
    );
  };
  const itemChildren = (item: SyntaxNode) => {
    const found: SyntaxNode[] = [];
    for (let child = item.firstChild; child; child = child.nextSibling)
      if (isBlock(child)) found.push(child);
    return found;
  };
  const blockChildren = (node: SyntaxNode, base: number) => {
    const found: SyntaxNode[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling)
      if (isBlock(child) && !isFoldTagBlock(child, base)) found.push(child);
    return found;
  };
  const listLoose = (list: SyntaxNode, base: number) => {
    const items = list.getChildren("ListItem");
    const hasBlank = (start: number, end: number) =>
      start < end && /\n[ \t]*\n/.test(doc.sliceString(start + base, end + base));
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (index > 0 && hasBlank(items[index - 1].to, item.from)) return true;
      const blocks = itemChildren(item);
      for (let child = 1; child < blocks.length; child++)
        if (hasBlank(blocks[child - 1].to, blocks[child].from)) return true;
    }
    return false;
  };

  const visit = (
    nodes: SyntaxNode[],
    opts: { container: "root" | "quote" | "item"; quotes: number; tight: boolean },
    base: number,
    resetEdges = true,
  ): SpacingInfo[] => {
    const blocks = nodes.filter((node) => isBlock(node) && !isFoldTagBlock(node, base));
    const infos: SpacingInfo[] = blocks.map((node) => {
      const kind = blockKind(node);
      let top = 0;
      let bottom = 0;
      if (kind === "heading") {
        top = 1.5;
        bottom = 1;
      } else if (kind === "hr") {
        top = 1.5;
        bottom = 1.5;
      } else if (
        kind === "paragraph" ||
        kind === "quote" ||
        kind === "table" ||
        kind === "code" ||
        kind === "html"
      ) {
        bottom = 1;
      } else if (kind === "list") {
        bottom = node.parent?.name === "ListItem" ? 0 : 1;
      }
      return {
        node,
        kind,
        top,
        bottom,
        first: firstLine(node, base),
        last: lastLine(node, base),
      };
    });
    infos.forEach((info, index) => {
      const first = index === 0;
      const last = index === infos.length - 1;
      let { top, bottom } = info;
      if (first && resetEdges) top = 0;
      if (last && resetEdges) bottom = 0;
      if (opts.tight && info.kind === "paragraph") bottom = 0;
      if (opts.container === "item" && info.kind === "paragraph" && !first) top = 1;
      info.top = top;
      info.bottom = bottom;
      if (info.kind === "quote") {
        visit(
          blockChildren(info.node, base),
          {
            container: "quote",
            quotes: opts.quotes + 1,
            tight: false,
          },
          base,
        );
      } else if (info.kind === "list") {
        const loose = listLoose(info.node, base);
        const items = info.node.getChildren("ListItem");
        for (const item of items)
          visit(
            itemChildren(item),
            {
              container: "item",
              quotes: opts.quotes,
              tight: !loose,
            },
            base,
          );
        if (loose)
          for (let index = 0; index < items.length - 1; index++)
            addMargin(lastLine(items[index], base), 1, opts.quotes);
      }
    });
    for (let index = 0; index < infos.length - 1; index++) {
      const gap = Math.max(infos[index].bottom, infos[index + 1].top);
      addMargin(infos[index].last, gap, opts.quotes);
    }
    return infos;
  };

  const markBlank = (
    sliceTree: ReturnType<typeof markdown.parse>,
    base: number,
    firstDocLine: number,
    lastDocLine: number,
  ) => {
    const excluded: { first: number; last: number }[] = [];
    sliceTree.iterate({
      enter(ref) {
        if (["FencedCode", "CodeBlock", "Table", "HTMLBlock"].includes(ref.name)) {
          excluded.push({
            first: doc.lineAt(ref.from + base).number,
            last: doc.lineAt(Math.max(ref.from + base, ref.to + base - 1)).number,
          });
          if (ref.name === "FencedCode" || ref.name === "HTMLBlock") return false;
        }
        return undefined;
      },
    });
    for (let number = firstDocLine; number <= lastDocLine; number++) {
      const text = doc.line(number).text;
      if (text.trim() !== "" && !/^(?:[ \t]*>[ \t]*)+$/.test(text)) continue;
      if (excluded.some((range) => range.first <= number && number <= range.last)) continue;
      blank.add(number);
    }
  };

  const folds = options.folds ?? [];
  const states = options.states;
  if (folds.length > 0 && states) {
    const baseLine = doc.lineAt(from).number - 1;
    const lineCount = doc.lineAt(to).number - baseLine;
    const relFolds = folds.map((fold) => ({
      ...fold,
      start: fold.start - baseLine,
      heading: fold.heading - baseLine,
      end: fold.end - baseLine,
    }));
    const parts = foldParts(lineCount, relFolds);
    const root: SpacingNode[] = [];
    const stack: { node: FoldNode; visible: boolean }[] = [];
    for (const part of parts) {
      while (stack.length > part.parents.length) stack.pop();
      const parent = stack.at(-1);
      const visible = stack.every((entry) => entry.visible);
      if (part.heading) {
        const open = foldOpen(states, part.heading);
        const node: FoldNode = { kind: "fold", fold: part.heading, open, children: [] };
        if (visible) (parent ? parent.node.children : root).push(node);
        stack.push({ node, visible: visible && open });
      } else if (visible) {
        const node: ProseNode = { kind: "prose", first: part.first, last: part.last };
        (parent ? parent.node.children : root).push(node);
      }
    }
    const proseBlocks = (node: ProseNode): SpacingBlock[] => {
      const firstAbs = baseLine + node.first + 1;
      const lastAbs = baseLine + node.last + 1;
      const lineFrom = doc.line(firstAbs).from;
      const lineTo = doc.line(lastAbs).to;
      const slice = doc.sliceString(lineFrom, lineTo);
      const sliceTree = markdown.parse(slice);
      markBlank(sliceTree, lineFrom, firstAbs, lastAbs);
      return visit(
        blockChildren(sliceTree.topNode, lineFrom),
        { container: "root", quotes: 0, tight: false },
        lineFrom,
        false,
      ).map((info) => ({
        kind: info.kind,
        top: info.top,
        bottom: info.bottom,
        first: info.first,
        last: info.last,
      }));
    };
    const container = (nodes: SpacingNode[]): SpacingBlock[] => {
      const blocks: SpacingBlock[] = [];
      for (const node of nodes) {
        if (node.kind === "prose") {
          blocks.push(...proseBlocks(node));
          continue;
        }
        const headingLine = baseLine + node.fold.heading + 1;
        if (node.open) {
          const inner = container(node.children);
          if (inner.length > 0) {
            inner[0].top = 0;
            inner[inner.length - 1].bottom = 1;
            blocks.push(...inner);
            continue;
          }
        }
        const lastLine = node.open ? headingLine : baseLine + node.fold.end + 1;
        blocks.push({ kind: "details", top: 0, bottom: 1, first: headingLine, last: lastLine });
      }
      for (let index = 0; index < blocks.length - 1; index++) {
        const gap = Math.max(blocks[index].bottom, blocks[index + 1].top);
        addMargin(blocks[index].last, gap, 0);
      }
      return blocks;
    };
    const blocks = container(root);
    return {
      margins,
      blank,
      firstTop: blocks[0]?.top ?? 0,
      lastBottom: blocks.at(-1)?.bottom ?? 0,
      lastLine: blocks.at(-1)?.last ?? null,
    };
  }

  const infos = visit(
    blockChildren(tree.topNode, offset),
    { container: "root", quotes: 0, tight: false },
    offset,
    false,
  );
  const firstDocLine = doc.lineAt(from).number;
  const lastDocLine = doc.lineAt(Math.max(from, to)).number;
  markBlank(tree, offset, firstDocLine, lastDocLine);
  return {
    margins,
    blank,
    firstTop: infos[0]?.top ?? 0,
    lastBottom: infos.at(-1)?.bottom ?? 0,
    lastLine: infos.at(-1)?.last ?? null,
  };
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
    fontSize: MD_BODY,
  },
  ".cm-file-marker.cm-file-marker-number": { paddingRight: "0.375em" },
  ".cm-file-marker.cm-file-marker-bullet-disc, .cm-file-marker.cm-file-marker-bullet-square": {
    paddingRight: "0.78125em",
  },
  ".cm-file-marker.cm-file-marker-bullet-circle": { paddingRight: "0.71875em" },
  ".cm-file-marker.cm-file-task": {
    width: "calc(0.8em + 13px)",
    paddingLeft: "0.6em",
    paddingRight: "0",
    textAlign: "left",
  },
  ".cm-file-bullet": {
    display: "inline-block",
    verticalAlign: "middle",
    boxSizing: "border-box",
  },
  ".cm-file-bullet-disc": {
    width: "0.3125em",
    height: "0.3125em",
    borderRadius: "50%",
    backgroundColor: "currentColor",
  },
  ".cm-file-bullet-circle": {
    width: "0.4375em",
    height: "0.4375em",
    borderRadius: "50%",
    border: "1px solid currentColor",
  },
  ".cm-file-bullet-square": {
    width: "0.3125em",
    height: "0.3125em",
    backgroundColor: "currentColor",
  },
  ".cm-file-bullet-cursor": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    marginRight: "-0.1em",
    padding: "0.15em 0.1em",
    verticalAlign: "middle",
  },
  ".cm-file-quote": { color: "var(--color-muted)" },
  ".cm-file-checkbox": {
    accentColor: "var(--color-accent)",
    width: "13px",
    height: "13px",
    margin: "0 0.2em 0 0",
    verticalAlign: "middle",
    pointerEvents: "none",
  },
};
