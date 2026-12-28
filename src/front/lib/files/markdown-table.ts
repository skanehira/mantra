import { StateEffect, type Range, type Text } from "@codemirror/state";
import { Decoration, type EditorView, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { parser } from "@lezer/markdown";
import { cellImageWidth } from "./markdown-images";
import { decodeEntities, pairHtmlTags, parseHtmlTag, type HtmlTagToken } from "./markdown-html";
import { EMOJI } from "./emoji-data";

type SyntaxNode = ReturnType<typeof parser.parse>["topNode"];
export type Font = { bold: boolean; mono: boolean };
export type TextWidth = (text: string, font: Font) => number;

export type Align = "left" | "center" | "right" | undefined;
type Cell = { node: SyntaxNode; column: number };
type Row = { line: number; head: boolean; cells: Cell[]; bodyIndex: number };
type TextStyle = { bold: boolean; mono: boolean; scale: number; hidden: boolean };
type Segment = { text: string; font: Font; scale?: number } | { em: number } | "break";
type HtmlFrame = { name: string; style: TextStyle; quote: boolean; hidden: boolean };
type HtmlTagInfo =
  | { kind: "raw" }
  | { kind: "break" }
  | { kind: "rule" }
  | { kind: "open"; frame: HtmlFrame }
  | { kind: "close"; frame: HtmlFrame };
type HtmlState = { info: Map<number, HtmlTagInfo>; frames: HtmlFrame[]; fontSize: number };
const HEADING_SCALES = [2, 1.5, 1.25, 1, 0.875, 0.85];
export type ImageWidth = (image: SyntaxNode) => number | null;
export type Rule = {
  edge: "top" | "middle" | "bottom";
  width: number | "full";
  thickness?: string;
};
export type TableLineLayers = {
  rule?: Rule;
  stripe?: number;
  verticals?: number[];
  highlight?: number;
};
export type QuotedRules = Map<number, TableLineLayers>;
export type Layer = { image: string; position: string; size: string };

const CELL = "cm-file-table-cell";
const HEAD = "cm-file-table-head";
const LAST = "cm-file-table-last";
const BODY_FIRST = "cm-file-table-body-first";
const RULE = "cm-file-table-rule";
const CELL_PADDING_X = 13;
const CELL_PADDING_Y = 6;
const CELL_BORDER = 1;
const CELL_DELIMITER_PADDING = 2;
const CELL_CHROME = CELL_PADDING_X * 2 + CELL_BORDER * 2;
const CELL_SLACK = 0.1;
const AVAILABLE_MARGIN = 0.5;
const INLINE_CODE_SCALE = 0.85;
const INLINE_CODE_PADDING_X = 0.4;
const HTML_CODE_TAGS = new Set(["code", "tt", "samp", "var"]);
const SKIPPED = new Set(["EmphasisMark", "StrikethroughMark", "CodeMark", "LinkMark"]);
const LINE = "linear-gradient(var(--color-line), var(--color-line))";
const STRIPE =
  "linear-gradient(color-mix(in srgb, var(--color-ink) 3.5%, transparent), color-mix(in srgb, var(--color-ink) 3.5%, transparent))";
const EDGE_Y = { top: "top", middle: "center", bottom: "bottom" } as const;

export function ruleLayer(rule: Rule, left: string): Layer {
  const width = rule.width === "full" ? `calc(100% - ${left})` : `${rule.width}em`;
  return {
    image: LINE,
    position: `${left} ${EDGE_Y[rule.edge]}`,
    size: `${width} ${rule.thickness ?? "1px"}`,
  };
}

export function stripeLayer(left: string, width: string): Layer {
  return { image: STRIPE, position: `${left} 0`, size: `${width} 100%` };
}

export function tableLayers(layers: TableLineLayers, left: string): Layer[] {
  const result: Layer[] = [];
  if (layers.rule) result.push(ruleLayer(layers.rule, left));
  const verticals = layers.verticals;
  if (verticals !== undefined) {
    verticals.forEach((x, index) => {
      const last = index === verticals.length - 1;
      const offset = last
        ? left === "0px"
          ? `calc(${x}em - 1px)`
          : `calc(${left} + ${x}em - 1px)`
        : x === 0
          ? left
          : `calc(${left} + ${x}em)`;
      result.push({ image: LINE, position: `${offset} 0`, size: "1px 100%" });
    });
  }
  if (layers.highlight !== undefined)
    result.push({
      image:
        "linear-gradient(var(--table-cursor-fill, transparent), var(--table-cursor-fill, transparent))",
      position: `${left} 0`,
      size: `${layers.highlight}em 100%`,
    });
  if (layers.stripe !== undefined) result.push(stripeLayer(left, `${layers.stripe}em`));
  return result;
}

export function layersStyle(layers: Layer[], origin: "padding-box" | "content-box"): string {
  return [
    `background-image:${layers.map((layer) => layer.image).join(",")}`,
    `background-position:${layers.map((layer) => layer.position).join(",")}`,
    `background-size:${layers.map((layer) => layer.size).join(",")}`,
    "background-repeat:no-repeat",
    `background-origin:${origin}`,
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

export function measureWidth(view: EditorView, base: "sans" | "mono"): TextWidth {
  const context =
    typeof OffscreenCanvas === "undefined" ? null : new OffscreenCanvas(1, 1).getContext("2d");
  if (context === null) return estimateWidth;
  const root = view.dom.ownerDocument;
  const style = root.defaultView?.getComputedStyle(root.documentElement);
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

const relayout = StateEffect.define<null>();

const CONTENT_SIDES = ["paddingLeft", "paddingRight"] as const;

function sidesWidth(style: CSSStyleDeclaration | undefined, sides: readonly string[]): number {
  return sides.reduce(
    (sum, side) => sum + (Number.parseFloat(style?.getPropertyValue(kebab(side)) ?? "") || 0),
    0,
  );
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
}

export type TableMetrics = { available: number; line: number; root: number };

type Measured = { fallback: TableMetrics; lines: Map<number, TableMetrics> };

function styleOf(view: EditorView) {
  return (element: Element) => view.dom.ownerDocument.defaultView?.getComputedStyle(element);
}

function rootFontSize(view: EditorView): number {
  const style = styleOf(view)(view.dom.ownerDocument.documentElement);
  return Number.parseFloat(style?.fontSize ?? "") || 16;
}

function lineMetrics(view: EditorView, line: Element, width: number, root: number): TableMetrics {
  const style = styleOf(view)(line);
  const fontSize = Number.parseFloat(style?.fontSize ?? "") || 16;
  if (width === 0) return { available: Number.POSITIVE_INFINITY, line: fontSize, root };
  const inner =
    width -
    sidesWidth(styleOf(view)(view.contentDOM), CONTENT_SIDES) -
    (line === view.contentDOM ? 0 : lineSides(style));
  return { available: inner / fontSize - AVAILABLE_MARGIN, line: fontSize, root };
}

function measureLayout(view: EditorView): Measured {
  const width = view.contentDOM.clientWidth;
  const root = rootFontSize(view);
  const lines = new Map<number, TableMetrics>();
  for (const line of view.contentDOM.querySelectorAll(".cm-line.cm-file-table-row")) {
    try {
      const number = view.state.doc.lineAt(view.posAtDOM(line, 0)).number;
      lines.set(number, lineMetrics(view, line, width, root));
    } catch {
      continue;
    }
  }
  return { fallback: lineMetrics(view, view.contentDOM, width, root), lines };
}

function sameMetrics(a: TableMetrics, b: TableMetrics): boolean {
  return (
    a.line === b.line &&
    a.root === b.root &&
    (a.available === b.available || Math.abs(a.available - b.available) < 0.5)
  );
}

function sameLines(a: Map<number, TableMetrics>, b: Map<number, TableMetrics>): boolean {
  if (a.size !== b.size) return false;
  for (const [number, metrics] of a) {
    const other = b.get(number);
    if (other === undefined || !sameMetrics(metrics, other)) return false;
  }
  return true;
}

function lineSides(style: CSSStyleDeclaration | undefined): number {
  const sides = sidesWidth(style, [
    "marginLeft",
    "marginRight",
    "borderLeftWidth",
    "borderRightWidth",
  ]);
  const paddingRight = Number.parseFloat(style?.getPropertyValue("padding-right") ?? "") || 0;
  return sides + cssPx(style?.getPropertyValue("--line-pad") ?? "") + paddingRight;
}

function cssPx(value: string): number {
  const text = value.trim();
  const px = /^([\d.]+)px$/.exec(text);
  if (px) return Number(px[1]);
  const calc = /^calc\(\s*([\d.]+)px\s*-\s*([\d.]+)px\s*\)$/.exec(text);
  return calc ? Number(calc[1]) - Number(calc[2]) : 0;
}

export function relayoutTables(view: EditorView): void {
  view.dispatch({ effects: relayout.of(null) });
}

export class TableLayout {
  readonly width: TextWidth;
  private fallback: TableMetrics = { available: Number.POSITIVE_INFINITY, line: 16, root: 16 };
  private lines = new Map<number, TableMetrics>();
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
  readonly imageWidth = (url: string, fonts: TableMetrics): number | null =>
    cellImageWidth(url, fonts);
  metricsAt(first: number, last: number): TableMetrics {
    for (let line = first; line <= last; line += 1) {
      const metrics = this.lines.get(line);
      if (metrics !== undefined) return metrics;
    }
    return this.fallback;
  }
  changed(update: ViewUpdate): boolean {
    if (update.geometryChanged || update.viewportChanged || update.selectionSet)
      this.measure(update.view);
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
      write: ({ fallback, lines }) => {
        if (sameMetrics(this.fallback, fallback) && sameLines(this.lines, lines)) return;
        this.fallback = fallback;
        this.lines = lines;
        queueMicrotask(() => this.dispatch(view));
      },
    });
  }
  private dispatch(view: EditorView): void {
    if (!this.destroyed) view.dispatch({ effects: relayout.of(null) });
  }
}

export function fitColumns(needs: number[], available: number): number[] {
  const fitted = [...needs];
  if (needs.reduce((sum, need) => sum + need, 0) <= available) return fitted;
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

type EmojiState = { converted: boolean };

function pushEmojiText(
  doc: Text,
  offset: number,
  start: number,
  value: string,
  style: TextStyle,
  segments: Segment[],
  state: EmojiState,
) {
  const font = { bold: style.bold, mono: style.mono };
  const pattern = /:([a-z0-9_+-]+):/g;
  let at = 0;
  for (let found; (found = pattern.exec(value));) {
    const emoji = EMOJI[found[1]];
    if (emoji === undefined) continue;
    const absolute = start + found.index + offset;
    const before = absolute === 0 ? undefined : doc.sliceString(absolute - 1, absolute);
    if (before === "\n") state.converted = false;
    if (!state.converted && before !== undefined && before !== " " && before !== "\t") continue;
    if (found.index > at)
      segments.push({ text: value.slice(at, found.index), font, scale: style.scale });
    segments.push({ text: emoji, font, scale: style.scale });
    state.converted = true;
    at = found.index + found[0].length;
  }
  if (at < value.length) {
    const rest = value.slice(at);
    segments.push({ text: rest, font, scale: style.scale });
    if (rest.includes("\n")) state.converted = false;
  }
}

function tagStyle(name: string, fontSize: number): TextStyle {
  const base: TextStyle = { bold: false, mono: false, scale: 1, hidden: false };
  const heading = /^h([1-6])$/.exec(name);
  if (heading) return { ...base, bold: true, scale: HEADING_SCALES[Number(heading[1]) - 1] };
  if (name === "b" || name === "strong") return { ...base, bold: true };
  if (name === "code" || name === "tt" || name === "samp" || name === "var")
    return { ...base, mono: true, scale: INLINE_CODE_SCALE };
  if (name === "sub" || name === "sup") return { ...base, scale: 0.75 };
  if (name === "rt") return { ...base, scale: 0.5 };
  if (name === "kbd") return { ...base, scale: 11 / (fontSize > 0 ? fontSize : 16) };
  return base;
}

function htmlTagTokens(node: SyntaxNode, doc: Text, offset: number): HtmlTagToken[] {
  const tokens: HtmlTagToken[] = [];
  const visit = (parent: SyntaxNode) => {
    for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
      if (child.name === "HTMLTag") {
        const raw = doc.sliceString(child.from + offset, child.to + offset);
        const tag = parseHtmlTag(raw);
        if (tag) tokens.push({ from: child.from, to: child.to, tag });
      } else if (child.firstChild) visit(child);
    }
  };
  visit(node);
  return tokens;
}

function cellHtmlState(node: SyntaxNode, doc: Text, offset: number, fontSize: number): HtmlState {
  const info = new Map<number, HtmlTagInfo>();
  const visible: HtmlTagToken[] = [];
  let detailsDepth = 0;
  for (const token of htmlTagTokens(node, doc, offset)) {
    if (token.tag.name === "details") {
      info.set(token.from, { kind: "raw" });
      if (token.tag.closing) detailsDepth = Math.max(0, detailsDepth - 1);
      else if (!token.tag.selfClosing) detailsDepth += 1;
      continue;
    }
    if (detailsDepth > 0) {
      info.set(token.from, { kind: "raw" });
      continue;
    }
    visible.push(token);
  }
  const { pairs, unpaired } = pairHtmlTags(visible, node.to);
  for (const token of unpaired) info.set(token.from, { kind: "raw" });
  for (const pair of pairs) {
    const name = pair.tag.name;
    if (name === "br") {
      info.set(pair.open.from, { kind: "break" });
      continue;
    }
    if (name === "hr") {
      info.set(pair.open.from, { kind: "rule" });
      continue;
    }
    const frame: HtmlFrame = {
      name,
      style: tagStyle(name, fontSize),
      quote: name === "q",
      hidden: name === "rp",
    };
    info.set(pair.open.from, { kind: "open", frame });
    if (pair.close) info.set(pair.close.from, { kind: "close", frame });
  }
  return { info, frames: [], fontSize };
}

function effectiveStyle(base: TextStyle, html: HtmlState): TextStyle {
  let { bold, mono, scale, hidden } = base;
  for (const frame of html.frames) {
    if (frame.style.bold) bold = true;
    if (frame.style.mono) mono = true;
    scale *= frame.style.scale;
    if (frame.hidden) hidden = true;
  }
  return { bold, mono, scale, hidden };
}

function fontOf(style: TextStyle): Font {
  return { bold: style.bold, mono: style.mono };
}

function shownSegments(
  doc: Text,
  node: SyntaxNode,
  offset: number,
  style: TextStyle,
  imageWidth: ImageWidth,
  state: EmojiState,
  code = false,
  html: HtmlState = { info: new Map(), frames: [], fontSize: 16 },
): Segment[] {
  const segments: Segment[] = [];
  let cursor = node.name === "Escape" ? node.from + 1 : node.from;
  const labelEnd = node.name === "Link" ? node.getChildren("LinkMark")[1]?.from : undefined;
  const text = (to: number) => {
    if (cursor >= to) return;
    const effective = effectiveStyle(style, html);
    if (effective.hidden) return;
    const value = doc.sliceString(cursor + offset, to + offset);
    if (code) segments.push({ text: value, font: fontOf(effective), scale: effective.scale });
    else pushEmojiText(doc, offset, cursor, value, effective, segments, state);
  };
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    text(child.from);
    if (child.from === labelEnd) return segments;
    cursor = child.to;
    if (SKIPPED.has(child.name)) continue;
    if (child.name === "Entity" && !code) {
      const effective = effectiveStyle(style, html);
      if (effective.hidden) continue;
      segments.push({
        text: decodeEntities(doc.sliceString(child.from + offset, child.to + offset)),
        font: fontOf(effective),
        scale: effective.scale,
      });
      continue;
    }
    if (child.name === "HTMLTag") {
      const raw = doc.sliceString(child.from + offset, child.to + offset);
      const info = html.info.get(child.from);
      if (!info || info.kind === "raw") {
        const effective = effectiveStyle(style, html);
        if (!effective.hidden)
          segments.push({ text: raw, font: fontOf(effective), scale: effective.scale });
        continue;
      }
      if (info.kind === "break") {
        segments.push("break");
        continue;
      }
      if (info.kind === "rule") continue;
      if (info.kind === "open") {
        if (info.frame.quote) {
          const effective = effectiveStyle(style, html);
          if (!effective.hidden)
            segments.push({ text: '"', font: fontOf(effective), scale: effective.scale });
        }
        html.frames.push(info.frame);
        if (HTML_CODE_TAGS.has(info.frame.name)) {
          const effective = effectiveStyle(style, html);
          if (!effective.hidden) segments.push({ em: INLINE_CODE_PADDING_X * effective.scale });
        }
        continue;
      }
      if (info.frame.quote) {
        const index = html.frames.lastIndexOf(info.frame);
        if (index >= 0) html.frames.splice(index, 1);
        const effective = effectiveStyle(style, html);
        if (!effective.hidden)
          segments.push({ text: '"', font: fontOf(effective), scale: effective.scale });
        continue;
      }
      const index = html.frames.lastIndexOf(info.frame);
      if (index >= 0) {
        if (HTML_CODE_TAGS.has(info.frame.name)) {
          const effective = effectiveStyle(style, html);
          if (!effective.hidden) segments.push({ em: INLINE_CODE_PADDING_X * effective.scale });
        }
        html.frames.splice(index, 1);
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
      const effective = effectiveStyle(style, html);
      if (alt && !effective.hidden)
        segments.push({ text: alt, font: fontOf(effective), scale: effective.scale });
      continue;
    }
    if (child.name === "InlineCode") {
      const inner = { ...style, mono: true, scale: style.scale * INLINE_CODE_SCALE };
      const padding = { em: INLINE_CODE_PADDING_X * effectiveStyle(inner, html).scale };
      segments.push(padding);
      segments.push(...shownSegments(doc, child, offset, inner, imageWidth, state, true, html));
      segments.push(padding);
      continue;
    }
    const inner = child.name === "StrongEmphasis" ? { ...style, bold: true } : style;
    segments.push(...shownSegments(doc, child, offset, inner, imageWidth, state, code, html));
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
    } else
      line +=
        "em" in segment ? segment.em : width(segment.text, segment.font) * (segment.scale ?? 1);
  }
  return Math.max(widest, line);
}

function cellClass(head: boolean, last: boolean, bodyFirst: boolean): string {
  return [
    CELL,
    ...(head ? [HEAD] : []),
    ...(!head && bodyFirst ? [BODY_FIRST] : []),
    ...(last ? [LAST] : []),
  ].join(" ");
}

class EmptyCells extends WidgetType {
  private readonly widths: string[];
  private readonly start: number;
  private readonly head: boolean;
  private readonly columns: number;
  private readonly bodyFirst: boolean;

  constructor(widths: string[], start: number, head: boolean, columns: number, bodyFirst: boolean) {
    super();
    this.widths = widths;
    this.start = start;
    this.head = head;
    this.columns = columns;
    this.bodyFirst = bodyFirst;
  }
  eq(other: EmptyCells): boolean {
    return (
      other.head === this.head &&
      other.start === this.start &&
      other.columns === this.columns &&
      other.bodyFirst === this.bodyFirst &&
      other.widths.join() === this.widths.join()
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = view.dom.ownerDocument.createElement("span");
    this.widths.forEach((width, index) => {
      const column = this.start + index;
      const cell = view.dom.ownerDocument.createElement("span");
      cell.className = cellClass(this.head, column === this.columns - 1, this.bodyFirst);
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

export function tableRanges(
  doc: Text,
  table: SyntaxNode,
  offset: number,
  reveal: ReadonlySet<number>,
  width: TextWidth,
  available: number,
  imageWidth: ImageWidth,
  fontSize: number,
  lineLayers: QuotedRules,
  activeLine?: number,
): Range<Decoration>[] {
  const rows: Row[] = [];
  const widths: number[] = [];
  let align: Align[] = [];
  let rule: number | null = null;
  let bodyIndex = -1;
  for (let child = table.firstChild; child !== null; child = child.nextSibling) {
    const line = doc.lineAt(child.from + offset).number;
    if (child.name === "TableDelimiter") {
      align = aligns(doc.sliceString(child.from + offset, child.to + offset));
      rule = line;
      continue;
    }
    if (child.name !== "TableHeader" && child.name !== "TableRow") continue;
    const head = child.name === "TableHeader";
    if (!head) bodyIndex += 1;
    const cells = rowCells(child);
    rows.push({ line, head, cells, bodyIndex: head ? -1 : bodyIndex });
    for (const cell of cells) {
      const segments = shownSegments(
        doc,
        cell.node,
        offset,
        { bold: head, mono: false, scale: 1, hidden: false },
        imageWidth,
        { converted: false },
        false,
        cellHtmlState(cell.node, doc, offset, fontSize),
      );
      widths[cell.column] = Math.max(widths[cell.column] ?? 0, widestLine(segments, width));
    }
  }
  const columns = Math.max(widths.length, align.length);
  for (let column = 0; column < columns; column += 1) widths[column] ??= 0;
  const chrome = CELL_CHROME / (fontSize > 0 ? fontSize : 16) + CELL_SLACK;
  const fitted = fitColumns(
    widths.map((value) => value + chrome),
    available,
  );
  const total = fitted.reduce((sum, value) => sum + value, 0);
  const verticals = [0];
  for (const width of fitted) verticals.push((verticals.at(-1) ?? 0) + width);
  const cellWidth = (column: number) => `--cell-width:${fitted[column]}em`;
  const setLayers = (line: number, patch: Partial<TableLineLayers>) => {
    lineLayers.set(line, { ...lineLayers.get(line), ...patch });
  };

  const ranges: Range<Decoration>[] = [];
  const gap = (from: number, to: number, start: number, end: number, row: Row) => {
    const styles = [];
    for (let column = start; column < end; column += 1) styles.push(cellWidth(column));
    const bodyFirst = !row.head && row.bodyIndex === 0;
    const widget =
      start < end ? new EmptyCells(styles, start, row.head, columns, bodyFirst) : undefined;
    if (from < to) ranges.push(Decoration.replace({ widget }).range(from, to));
    else if (widget) ranges.push(Decoration.widget({ widget, side: 1 }).range(from));
  };
  for (const row of rows) {
    if (reveal.has(row.line)) continue;
    setLayers(row.line, {
      rule: { edge: row.head ? "top" : "bottom", width: total },
      verticals,
      ...(row.line === activeLine ? { highlight: total } : {}),
      ...(!row.head && row.bodyIndex % 2 === 1 ? { stripe: total } : {}),
    });
    const line = doc.line(row.line);
    let cursor = line.from;
    let next = 0;
    for (const cell of row.cells) {
      const from = cell.node.from + offset;
      const to = cell.node.to + offset;
      gap(cursor, from, next, cell.column, row);
      const styles = [cellWidth(cell.column)];
      const side = align[cell.column];
      if (side !== undefined) styles.push(`text-align:${side}`);
      ranges.push(
        Decoration.mark({
          inclusive: true,
          class: cellClass(row.head, cell.column === columns - 1, !row.head && row.bodyIndex === 0),
          attributes: { style: styles.join(";") },
        }).range(from, to),
      );
      cursor = to;
      next = cell.column + 1;
    }
    gap(cursor, line.to, next, columns, row);
  }
  if (rule !== null && !reveal.has(rule)) {
    setLayers(rule, {
      rule: { edge: "middle", width: total },
      verticals,
      ...(rule === activeLine ? { highlight: total } : {}),
    });
    const line = doc.line(rule);
    ranges.push(Decoration.line({ class: RULE }).range(line.from));
    if (line.from < line.to) ranges.push(Decoration.replace({}).range(line.from, line.to));
  }
  return ranges;
}

export const tableTheme = {
  [`.${CELL}`]: {
    display: "inline-block",
    boxSizing: "border-box",
    width: "var(--cell-width)",
    padding: `${CELL_PADDING_Y}px ${CELL_PADDING_X}px`,
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--color-line)",
    borderRightWidth: "0px",
    borderRightStyle: "solid",
    borderRightColor: "var(--color-line)",
    verticalAlign: "middle",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    textAlign: "left",
    fontVariantNumeric: "tabular-nums",
  },
  [`.${LAST}`]: { borderRightWidth: "1px" },
  [`.${HEAD}`]: {
    fontWeight: "600",
    textAlign: "center",
    paddingBottom: `${CELL_DELIMITER_PADDING}px`,
  },
  [`.${BODY_FIRST}`]: { paddingTop: `${CELL_DELIMITER_PADDING}px` },
  [`.${CELL}:empty::before`]: { content: '"\\200b"' },
  [`.${CELL} .cm-file-inline-code`]: { lineHeight: "1" },
  [`.${RULE}`]: { height: "8px", lineHeight: "8px", overflow: "hidden" },
};
