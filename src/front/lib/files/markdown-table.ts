import { StateEffect, type Range, type Text } from "@codemirror/state";
import { Decoration, type EditorView, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { parser } from "@lezer/markdown";
import type { Element as HastElement, ElementContent } from "hast";
import { cellImageWidth, imageLabel, type FontSizes } from "./markdown-images";
import { inQuote, isCellBreak, linkParts } from "./markdown-ranges";
import { decodeCharacterReferences, decodeSourceText } from "./markdown-document";

export type SyntaxNode = ReturnType<typeof parser.parse>["topNode"];
export type Font = { bold: boolean; mono: boolean };
export type TextWidth = (text: string, font: Font) => number;

export type Align = "left" | "center" | "right" | undefined;
type Cell = { node: SyntaxNode; column: number };
type Row = { line: number; head: boolean; cells: Cell[] };
type Segment = { text: string; font: Font } | { em: number } | "break";
export type ImageWidth = (image: SyntaxNode) => number | null;
export type TableImageSource = { src: string; alt: string };
export type TableMeasure = {
  width: TextWidth;
  linkMode?: "raw" | "label";
  image?: TableImageSize;
  resolveImage?: (
    image: SyntaxNode,
    slice: (from: number, to: number) => string,
  ) => TableImageSource | null;
  resolveHtmlImage?: (src: string, alt: string) => TableImageSource;
};
export type Rule = { edge: "top" | "middle" | "bottom"; width: number | "full" };
export type QuotedRules = Map<number, Rule>;

const CELL = "cm-file-table-cell";
const HEAD = "cm-file-table-head";
const RULE = "cm-file-table-rule";
const FIRST = "cm-file-table-first";
const CELL_PADDING = 1;
const SKIPPED = new Set(["EmphasisMark", "StrikethroughMark", "CodeMark", "LinkMark"]);
const LINE = "linear-gradient(var(--color-line), var(--color-line))";
const EDGE_Y = { top: "top", middle: "center", bottom: "bottom" } as const;

export function ruleLayer(
  rule: Rule,
  left: string,
): { image: string; position: string; size: string } {
  const width = rule.width === "full" ? `calc(100% - ${left})` : `${rule.width}em`;
  return { image: LINE, position: `${left} ${EDGE_Y[rule.edge]}`, size: `${width} 1px` };
}

function ruleStyle(rule: Rule): string {
  const layer = ruleLayer(rule, "0");
  return [
    `background-image:${layer.image}`,
    `background-position:${layer.position}`,
    `background-size:${layer.size}`,
    "background-repeat:no-repeat",
    "background-origin:content-box",
  ].join(";");
}

function wide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code >= 0x1f300
  );
}

export const estimateWidth: TextWidth = (text, font) => {
  let width = 0;
  for (const char of text) width += wide(char.codePointAt(0) ?? 0) ? 1 : 0.6;
  return font.bold ? width * 1.05 : width;
};

export function measureDocumentWidth(
  document: Document,
  base: "sans" | "mono" = "sans",
): TextWidth {
  const context =
    typeof OffscreenCanvas === "undefined" ? null : new OffscreenCanvas(1, 1).getContext("2d");
  if (context === null) return estimateWidth;
  const style = document.defaultView?.getComputedStyle(document.documentElement);
  const family = (name: "sans" | "mono") =>
    style?.getPropertyValue(`--font-${name}`).trim() ||
    (name === "mono" ? "monospace" : "sans-serif");
  const sans = family(base);
  const mono = family("mono");
  return (text, font) => {
    context.font = `${font.bold ? 700 : 400} 100px ${font.mono ? mono : sans}`;
    return context.measureText(text).width / 100;
  };
}

export function measureWidth(view: EditorView, base: "sans" | "mono"): TextWidth {
  return measureDocumentWidth(view.dom.ownerDocument, base);
}

const relayout = StateEffect.define<null>();

const CONTENT_SIDES = ["paddingLeft", "paddingRight"] as const;
const LINE_SIDES = [
  "marginLeft",
  "marginRight",
  "borderLeftWidth",
  "borderRightWidth",
  "paddingLeft",
  "paddingRight",
] as const;

function sidesWidth(style: CSSStyleDeclaration | undefined, sides: readonly string[]): number {
  return sides.reduce(
    (sum, side) => sum + (Number.parseFloat(style?.getPropertyValue(kebab(side)) ?? "") || 0),
    0,
  );
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
}

type Measured = { available: number; line: number; root: number };

function fontSizes(view: EditorView, line: Element): { line: number; root: number } {
  const styleOf = (element: Element) =>
    view.dom.ownerDocument.defaultView?.getComputedStyle(element);
  return {
    line: Number.parseFloat(styleOf(line)?.fontSize ?? "") || 16,
    root: Number.parseFloat(styleOf(view.dom.ownerDocument.documentElement)?.fontSize ?? "") || 16,
  };
}

function measureLayout(view: EditorView): Measured {
  const styleOf = (element: Element) =>
    view.dom.ownerDocument.defaultView?.getComputedStyle(element);
  const width = view.contentDOM.clientWidth;
  const line =
    view.contentDOM.querySelector(`.${CELL}`)?.closest(".cm-line") ??
    view.contentDOM.querySelector(".cm-line") ??
    view.contentDOM;
  const lineStyle = styleOf(line);
  const { line: fontSize, root } = fontSizes(view, line);
  if (width === 0) return { available: Number.POSITIVE_INFINITY, line: fontSize, root };
  const inner =
    width -
    sidesWidth(styleOf(view.contentDOM), CONTENT_SIDES) -
    (line === view.contentDOM ? 0 : sidesWidth(lineStyle, LINE_SIDES));
  return { available: inner / fontSize, line: fontSize, root };
}

export function relayoutTables(view: EditorView): void {
  view.dispatch({ effects: relayout.of(null) });
}

export class TableLayout {
  readonly width: TextWidth;
  available = Number.POSITIVE_INFINITY;
  private fonts: { line: number; root: number } = { line: 16, root: 16 };
  private fontsUsed = false;
  private destroyed = false;
  private readonly stopFonts: () => void;

  constructor(view: EditorView, base: "sans" | "mono") {
    this.width = measureWidth(view, base);
    const fonts = view.dom.ownerDocument.fonts as FontFaceSet | undefined;
    const reload = () => this.dispatch(view);
    fonts?.addEventListener("loadingdone", reload);
    this.stopFonts = () => fonts?.removeEventListener("loadingdone", reload);
    this.measure(view);
  }
  get cellBorder(): number {
    return 1 / this.fonts.line;
  }
  readonly imageWidth = (url: string): number | null => {
    const width = cellImageWidth(url, this.fonts);
    if (width !== null) this.fontsUsed = true;
    return width;
  };
  changed(update: ViewUpdate): boolean {
    if (update.geometryChanged) this.measure(update.view);
    return update.transactions.some((tr) => tr.effects.some((effect) => effect.is(relayout)));
  }
  destroy(): void {
    this.destroyed = true;
    this.stopFonts();
  }
  private measure(view: EditorView): void {
    view.requestMeasure({
      key: this,
      read: measureLayout,
      write: ({ available, line, root }) => {
        const fonts = this.fontsUsed && (line !== this.fonts.line || root !== this.fonts.root);
        this.fonts = { line, root };
        if (!fonts && (available === this.available || Math.abs(available - this.available) < 0.5))
          return;
        this.available = available;
        queueMicrotask(() => this.dispatch(view));
      },
    });
  }
  private dispatch(view: EditorView): void {
    if (!this.destroyed) view.dispatch({ effects: relayout.of(null) });
  }
}

export function fitColumns(needs: number[], available: number): number[] {
  const total = needs.reduce((sum, need) => sum + need, 0);
  if (!Number.isFinite(available)) return [...needs];
  if (total <= available) {
    if (total === 0) return [...needs];
    return needs.map((need) => (need * available) / total);
  }
  const fitted = [...needs];
  let open = needs.map((_, index) => index);
  let remaining = available;
  for (;;) {
    const fair = remaining / open.length;
    const small = open.filter((index) => needs[index] <= fair);
    if (small.length === 0) {
      for (const index of open) fitted[index] = fair;
      return fitted;
    }
    for (const index of small) remaining -= needs[index];
    open = open.filter((index) => needs[index] > fair);
  }
}

export type TableLayoutOptions = { padding: number; border: number; cap?: number };
export type ResolvedTableWidths = { width: number; columns: number[] };

export function resolveTableWidths(
  contents: number[],
  available: number,
  { padding, border, cap = Number.POSITIVE_INFINITY }: TableLayoutOptions,
): ResolvedTableWidths {
  const needs = contents.map((content) => Math.min(Math.max(content, 0), cap) + padding + border);
  const total = needs.reduce((sum, need) => sum + need, 0);
  if (!Number.isFinite(available) || total <= available) {
    if (!Number.isFinite(available) || total === 0) return { width: total, columns: needs };
    return { width: available, columns: needs.map((need) => (need * available) / total) };
  }
  if (Number.isFinite(cap)) return { width: total, columns: needs };
  return { width: available, columns: fitColumns(needs, available) };
}

function shownSegments(
  doc: Text,
  node: SyntaxNode,
  offset: number,
  font: Font,
  imageWidth: ImageWidth,
  baseFont: Font = font,
): Segment[] {
  const segments: Segment[] = [];
  let cursor = node.name === "Escape" ? node.from + 1 : node.from;
  const text = (to: number) => {
    if (cursor < to) segments.push({ text: doc.sliceString(cursor + offset, to + offset), font });
  };
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    text(child.from);
    cursor = child.to;
    if (child.name === "EmphasisMark" || child.name === "StrikethroughMark") {
      if (child.from < child.to)
        segments.push({
          text: doc.sliceString(child.from + offset, child.to + offset),
          font: baseFont,
        });
      continue;
    }
    if (child.name === "CodeMark" || child.name === "CodeInfo") continue;
    if (child.name === "LinkMark" && node.name === "Autolink") continue;
    if (child.name === "HTMLTag") {
      if (isCellBreak(child, doc.sliceString(child.from + offset, child.to + offset))) {
        segments.push("break");
      }
      continue;
    }
    if (child.name === "Image") {
      const em = imageWidth(child);
      if (em !== null) {
        segments.push({ em });
        continue;
      }
      const [opening, closing] = child.getChildren("LinkMark");
      const alt =
        opening && closing ? doc.sliceString(opening.to + offset, closing.from + offset) : "";
      segments.push({ text: imageLabel(alt), font });
      continue;
    }
    const inner =
      child.name === "StrongEmphasis"
        ? { ...font, bold: true }
        : child.name === "InlineCode"
          ? { ...font, mono: true }
          : font;
    segments.push(...shownSegments(doc, child, offset, inner, imageWidth, baseFont));
  }
  text(node.to);
  return segments;
}

function widestLine(segments: Segment[], width: TextWidth): number {
  let widest = 0;
  let line = 0;
  for (const segment of segments) {
    if (segment === "break") {
      widest = Math.max(widest, line);
      line = 0;
    } else line += "em" in segment ? segment.em : width(segment.text, segment.font);
  }
  return Math.max(widest, line);
}

function cellClass(head: boolean, column: number): string {
  return [CELL, ...(head ? [HEAD] : []), ...(column === 0 ? [FIRST] : [])].join(" ");
}

class EmptyCells extends WidgetType {
  private readonly widths: string[];
  private readonly start: number;
  private readonly head: boolean;

  constructor(widths: string[], start: number, head: boolean) {
    super();
    this.widths = widths;
    this.start = start;
    this.head = head;
  }
  eq(other: EmptyCells): boolean {
    return (
      other.head === this.head &&
      other.start === this.start &&
      other.widths.join() === this.widths.join()
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = view.dom.ownerDocument.createElement("span");
    this.widths.forEach((width, index) => {
      const cell = view.dom.ownerDocument.createElement("span");
      cell.className = cellClass(this.head, this.start + index);
      cell.setAttribute("style", width);
      wrap.append(cell);
    });
    return wrap;
  }
}

export function aligns(source: string): Align[] {
  return source
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((part): Align => {
      const spec = part.trim();
      if (spec.startsWith(":") && spec.endsWith(":")) return "center";
      if (spec.endsWith(":")) return "right";
      if (spec.startsWith(":")) return "left";
      return undefined;
    });
}

export function rowCells(row: SyntaxNode): Cell[] {
  const cells: Cell[] = [];
  let pipes = 0;
  const leading = row.firstChild?.name === "TableDelimiter" ? 1 : 0;
  for (let child = row.firstChild; child !== null; child = child.nextSibling) {
    if (child.name === "TableDelimiter") pipes += 1;
    else if (child.name === "TableCell") cells.push({ node: child, column: pipes - leading });
  }
  return cells;
}

export function columnContentWidths(
  doc: Text,
  table: SyntaxNode,
  offset: number,
  width: TextWidth,
  imageWidth: ImageWidth,
): number[] {
  let columns = 0;
  for (let child = table.firstChild; child !== null; child = child.nextSibling) {
    if (child.name === "TableDelimiter") {
      columns = aligns(doc.sliceString(child.from + offset, child.to + offset)).length;
      break;
    }
  }
  const widths = Array.from({ length: columns }, () => 0);
  for (let child = table.firstChild; child !== null; child = child.nextSibling) {
    if (child.name !== "TableHeader" && child.name !== "TableRow") continue;
    const head = child.name === "TableHeader";
    for (const cell of rowCells(child)) {
      if (cell.column >= columns) continue;
      const segments = shownSegments(
        doc,
        cell.node,
        offset,
        { bold: head, mono: false },
        imageWidth,
      );
      widths[cell.column] = Math.max(widths[cell.column] ?? 0, widestLine(segments, width));
    }
  }
  return widths.map((value) => (value > 0 ? value : 1));
}

export function tableRanges(
  doc: Text,
  table: SyntaxNode,
  offset: number,
  reveal: ReadonlySet<number>,
  width: TextWidth,
  available: number,
  imageWidth: ImageWidth,
  quotedRules: QuotedRules,
  cellBorder = 1 / 16,
): Range<Decoration>[] {
  const contents = columnContentWidths(doc, table, offset, width, imageWidth);
  const columns = contents.length;
  const fitted = fitColumns(
    contents.map((value) => value + CELL_PADDING + cellBorder),
    available,
  );
  const total = fitted.reduce((sum, value) => sum + value, 0);
  const cellWidth = (column: number) => `--cell-width:${fitted[column]}em`;
  const rows: Row[] = [];
  let align: Align[] = [];
  let rule: number | null = null;
  for (let child = table.firstChild; child !== null; child = child.nextSibling) {
    const line = doc.lineAt(child.from + offset).number;
    if (child.name === "TableDelimiter") {
      align = aligns(doc.sliceString(child.from + offset, child.to + offset));
      rule = line;
      continue;
    }
    if (child.name !== "TableHeader" && child.name !== "TableRow") continue;
    rows.push({ line, head: child.name === "TableHeader", cells: rowCells(child) });
  }

  const ranges: Range<Decoration>[] = [];
  const quoted = inQuote(table);
  const addRule = (line: number, edge: Rule["edge"]) => {
    const spec = { edge, width: total };
    if (quoted) quotedRules.set(line, spec);
    else
      ranges.push(
        Decoration.line({ attributes: { style: ruleStyle(spec) } }).range(doc.line(line).from),
      );
  };
  const gap = (from: number, to: number, start: number, end: number, head: boolean) => {
    const styles = [];
    for (let column = start; column < end; column += 1) styles.push(cellWidth(column));
    const widget = start < end ? new EmptyCells(styles, start, head) : undefined;
    if (from < to) ranges.push(Decoration.replace({ widget }).range(from, to));
    else if (widget) ranges.push(Decoration.widget({ widget, side: 1 }).range(from));
  };
  for (const row of rows) {
    if (reveal.has(row.line)) continue;
    addRule(row.line, row.head ? "top" : "bottom");
    const line = doc.line(row.line);
    let cursor = line.from;
    let next = 0;
    for (const cell of row.cells) {
      if (cell.column >= columns) break;
      const from = cell.node.from + offset;
      const to = cell.node.to + offset;
      gap(cursor, from, next, cell.column, row.head);
      const styles = [cellWidth(cell.column)];
      const side = align[cell.column];
      if (side !== undefined) styles.push(`text-align:${side}`);
      ranges.push(
        Decoration.mark({
          inclusive: true,
          class: cellClass(row.head, cell.column),
          attributes: { style: styles.join(";") },
        }).range(from, to),
      );
      cursor = to;
      next = cell.column + 1;
    }
    gap(cursor, line.to, next, columns, row.head);
  }
  if (rule !== null && !reveal.has(rule)) {
    addRule(rule, "middle");
    const line = doc.line(rule);
    ranges.push(Decoration.line({ class: RULE }).range(line.from));
    if (line.from < line.to) ranges.push(Decoration.replace({}).range(line.from, line.to));
  }
  return ranges;
}

export type TableCellPart =
  | { kind: "text"; text: string; bold: boolean; mono: boolean }
  | { kind: "break" }
  | { kind: "image"; src: string; alt: string; bold: boolean; mono: boolean };
export type TableRow = readonly (readonly TableCellPart[])[];
export type TableImageSize = (image: { src: string; alt: string }) => {
  em: number | null;
  text: string;
};

function cellParts(cell: HastElement, bold: boolean, mono: boolean): TableCellPart[] {
  const parts: TableCellPart[] = [];
  const walk = (node: ElementContent, nextBold: boolean, nextMono: boolean) => {
    if (node.type === "text") {
      if (node.value)
        parts.push({ kind: "text", text: node.value, bold: nextBold, mono: nextMono });
      return;
    }
    if (node.type !== "element") return;
    if (node.tagName === "br") {
      parts.push({ kind: "break" });
      return;
    }
    if (node.tagName === "img") {
      const properties = node.properties ?? {};
      parts.push({
        kind: "image",
        src: typeof properties.src === "string" ? properties.src : "",
        alt: typeof properties.alt === "string" ? properties.alt : "",
        bold: nextBold,
        mono: nextMono,
      });
      return;
    }
    if (node.tagName === "input") return;
    const boldChild = nextBold || node.tagName === "strong" || node.tagName === "b";
    const monoChild = nextMono || node.tagName === "code" || node.tagName === "kbd";
    for (const child of node.children) walk(child, boldChild, monoChild);
  };
  for (const child of cell.children) walk(child, bold, mono);
  return parts;
}

export function hastTableRows(node: HastElement): TableRow[] {
  const rows: HastElement[] = [];
  const visit = (element: HastElement) => {
    for (const child of element.children) {
      if (child.type !== "element") continue;
      if (child.tagName === "tr") rows.push(child);
      else if (child.tagName !== "table") visit(child);
    }
  };
  visit(node);
  return rows.map((row) => {
    const cells: TableCellPart[][] = [];
    for (const child of row.children) {
      if (child.type !== "element" || (child.tagName !== "td" && child.tagName !== "th")) continue;
      cells.push(cellParts(child, child.tagName === "th", false));
    }
    return cells;
  });
}

export function tableContentWidths(
  rows: readonly TableRow[],
  width: TextWidth,
  image: TableImageSize,
): number[] {
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const contents = Array.from({ length: columns }, () => 0);
  for (const row of rows) {
    for (let column = 0; column < row.length; column += 1) {
      let line = 0;
      let widest = 0;
      for (const part of row[column] ?? []) {
        if (part.kind === "break") {
          widest = Math.max(widest, line);
          line = 0;
        } else if (part.kind === "text") {
          line += width(part.text, { bold: part.bold, mono: part.mono });
        } else {
          const size = image({ src: part.src, alt: part.alt });
          line += size.em ?? width(size.text, { bold: part.bold, mono: part.mono });
        }
      }
      widest = Math.max(widest, line);
      contents[column] = Math.max(contents[column] ?? 0, widest);
    }
  }
  return contents.map((value) => (value > 0 ? value : 1));
}

export function tableImageDisplaySize(
  url: string | null,
  alt: string,
  fonts: FontSizes,
  failed: boolean,
): { em: number | null; text: string } {
  if (url === null) return { em: null, text: imageLabel(alt) };
  if (failed) return { em: null, text: `画像が見つかりません${alt ? ` ${alt}` : ""}` };
  return { em: cellImageWidth(url, fonts), text: imageLabel(alt) };
}

const HTML_TAG_NAME = /^<\s*(\/?)\s*([A-Za-z][A-Za-z0-9-]*)/;
const BOLD_TAGS = new Set(["b", "strong"]);
const MONO_TAGS = new Set(["code", "kbd"]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function htmlAttribute(tag: string, name: string): string {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`,
    "i",
  ).exec(tag);
  return decodeCharacterReferences(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function defaultImageSource(
  image: SyntaxNode,
  slice: (from: number, to: number) => string,
): TableImageSource {
  const { opening, closing, destination } = linkParts(image);
  const alt = opening && closing ? slice(opening.to, closing.from) : "";
  const src = destination ? decodeSourceText(slice(destination.from, destination.to)).text : "";
  return { src: src.replace(/^<(.*)>$/, "$1"), alt: decodeSourceText(alt).text };
}

function renderedCellParts(
  doc: Text,
  node: SyntaxNode,
  offset: number,
  head: boolean,
  measure: TableMeasure | undefined,
): TableCellPart[] {
  const rawMode = measure?.linkMode === "raw";
  const parts: TableCellPart[] = [];
  const slice = (from: number, to: number) => doc.sliceString(from + offset, to + offset);
  const resolveImage = measure?.resolveImage ?? defaultImageSource;
  const resolveHtmlImage = measure?.resolveHtmlImage ?? ((src, alt) => ({ src, alt }));
  const html: string[] = [];
  const fontOf = (font: { bold: boolean; mono: boolean }) => ({
    bold: font.bold || html.some((tag) => BOLD_TAGS.has(tag)),
    mono: font.mono || html.some((tag) => MONO_TAGS.has(tag)),
  });
  const pushText = (text: string, font: { bold: boolean; mono: boolean }) => {
    if (!text) return;
    const effective = fontOf(font);
    parts.push({ kind: "text", text, bold: effective.bold, mono: effective.mono });
  };
  const handleTag = (tag: string, font: { bold: boolean; mono: boolean }) => {
    const match = HTML_TAG_NAME.exec(tag);
    if (!match) return;
    const closing = match[1] === "/";
    const name = match[2].toLowerCase();
    if (name === "br") {
      parts.push({ kind: "break" });
      return;
    }
    if (name === "img") {
      if (closing) return;
      const src = htmlAttribute(tag, "src");
      const alt = htmlAttribute(tag, "alt");
      const resolved = resolveHtmlImage(src, alt);
      const effective = fontOf(font);
      parts.push({
        kind: "image",
        src: resolved.src,
        alt: resolved.alt,
        bold: effective.bold,
        mono: effective.mono,
      });
      return;
    }
    if (name === "input" || VOID_TAGS.has(name)) return;
    if (closing) {
      const index = html.lastIndexOf(name);
      if (index >= 0) html.length = index;
      return;
    }
    if (/\/\s*>$/.test(tag)) return;
    html.push(name);
  };
  const walk = (
    current: SyntaxNode,
    font: { bold: boolean; mono: boolean },
    raw: boolean,
    baseFont: { bold: boolean; mono: boolean },
  ): void => {
    let cursor = current.name === "Escape" ? current.from + 1 : current.from;
    const labelEnd =
      !rawMode && current.name === "Link" ? current.getChildren("LinkMark")[1]?.from : undefined;
    const text = (to: number) => {
      if (cursor < to) pushText(slice(cursor, to), font);
    };
    for (let child = current.firstChild; child !== null; child = child.nextSibling) {
      text(child.from);
      if (child.from === labelEnd) return;
      cursor = child.to;
      if (rawMode && (child.name === "EmphasisMark" || child.name === "StrikethroughMark")) {
        pushText(slice(child.from, child.to), baseFont);
        continue;
      }
      if (rawMode && current.name === "Autolink" && child.name === "LinkMark") continue;
      if (rawMode ? child.name === "CodeMark" : SKIPPED.has(child.name)) continue;
      if (child.name === "HTMLTag") {
        if (raw) pushText(slice(child.from, child.to), font);
        else handleTag(slice(child.from, child.to), font);
        continue;
      }
      if (child.name === "Entity" && !raw) {
        pushText(decodeCharacterReferences(slice(child.from, child.to)), font);
        continue;
      }
      if (child.name === "Image") {
        const resolved = resolveImage(child, slice);
        if (resolved === null) {
          pushText(decodeSourceText(slice(child.from, child.to)).text, font);
          continue;
        }
        const effective = fontOf(font);
        parts.push({
          kind: "image",
          src: resolved.src,
          alt: resolved.alt,
          bold: effective.bold,
          mono: effective.mono,
        });
        continue;
      }
      const inner =
        child.name === "StrongEmphasis"
          ? { ...font, bold: true }
          : child.name === "InlineCode"
            ? { ...font, mono: true }
            : font;
      walk(child, inner, raw || child.name === "InlineCode", baseFont);
    }
    text(current.to);
  };
  const baseFont = { bold: head, mono: false };
  walk(node, baseFont, false, baseFont);
  return parts;
}

export function renderedColumnContentWidths(
  doc: Text,
  table: SyntaxNode,
  offset: number,
  measure: TableMeasure | undefined,
): number[] {
  let columns = 0;
  for (let child = table.firstChild; child !== null; child = child.nextSibling) {
    if (child.name === "TableDelimiter") {
      columns = aligns(doc.sliceString(child.from + offset, child.to + offset)).length;
      break;
    }
  }
  const rows: TableRow[] = [];
  for (let child = table.firstChild; child !== null; child = child.nextSibling) {
    if (child.name !== "TableHeader" && child.name !== "TableRow") continue;
    const cells: TableCellPart[][] = Array.from({ length: columns }, () => []);
    for (const cell of rowCells(child)) {
      if (cell.column >= columns) continue;
      cells[cell.column] = renderedCellParts(
        doc,
        cell.node,
        offset,
        child.name === "TableHeader",
        measure,
      );
    }
    rows.push(cells);
  }
  return tableContentWidths(
    rows,
    measure?.width ?? estimateWidth,
    measure?.image ?? (({ alt }) => ({ em: null, text: imageLabel(alt) })),
  );
}

export const tableTheme = {
  [`.${CELL}`]: {
    display: "inline-block",
    boxSizing: "border-box",
    width: "var(--cell-width)",
    padding: `0 ${CELL_PADDING / 2}em`,
    borderLeft: "1px solid var(--color-line)",
    verticalAlign: "top",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  [`.${FIRST}`]: { borderLeft: "none" },
  [`.${CELL}:empty::before`]: { content: '"\\200b"' },
  [`.${HEAD}`]: { fontWeight: "700" },
  [`.${CELL} .cm-file-inline-code`]: { lineHeight: "1" },
  [`.${RULE}`]: { lineHeight: "0.6em" },
};
