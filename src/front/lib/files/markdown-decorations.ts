import {
  parseFolds,
  foldParts,
  foldOpen,
  visibleParts,
  retainFolds,
  setFold,
  summaryInner,
  type MarkdownFold,
  type FoldStates,
} from "./markdown-fold";
import {
  Facet,
  StateField,
  StateEffect,
  type EditorState,
  type Transaction,
  type Extension,
  type Range,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  estimateWidth,
  layersStyle,
  relayoutTables,
  TableLayout,
  tableLayers,
  type TableMetrics,
  tableRanges,
  tableTheme,
  type QuotedRules,
  type TextWidth,
} from "./markdown-table";
import {
  blockRanges,
  blockSpacing,
  blockTheme,
  MARK_CURSOR_CLASS,
  Marker,
  MD_BODY,
  mdBody,
  tableIndent,
  tableLineIndents,
  TaskCheckbox,
  type BlockSpacing,
  type CodeLineInfo,
} from "./markdown-blocks";
import {
  CellImage,
  hasImageSyntax,
  imageLabel,
  imageOf,
  markdownImageBase,
  markdownImageField,
  markdownImageTheme,
  type ImageBase,
  type ImageSpan,
} from "./markdown-images";
import { findMermaid, mermaidField, mermaidTheme } from "./markdown-mermaid";
import { linkAt, markdownLinks, webMarkdown, type WebLink } from "./markdown-links";
import { inlineMarkdown, markdown } from "./markdown-syntax";
import { BAND_END, type Band } from "../../buffer/band";
import { CODE_LINE_FONT_SIZE, QUOTE_BODY_FONT_SIZE } from "../../buffer/theme";
import {
  inCell,
  markdownSpans,
  plainDoc,
  type InlineFormat,
  type LinkSpan,
} from "./markdown-ranges";
import type { Concealed } from "./markdown-stops";

type MarkdownTree = ReturnType<typeof markdown.parse>;
type SyntaxNode = MarkdownTree["topNode"];
const format: Record<InlineFormat, string> = {
  strong: "cm-file-strong",
  emphasis: "cm-file-emphasis",
  "inline-code": "cm-file-inline-code",
  strike: "cm-file-strike",
  link: "cm-file-link",
  underline: "cm-file-underline",
  sub: "cm-file-sub",
  sup: "cm-file-sup",
  kbd: "cm-file-kbd",
  "html-code": "cm-file-inline-code",
  quote: "cm-file-inline-quote",
  ruby: "cm-file-ruby",
  rt: "cm-file-rt",
  rp: "cm-file-rp",
};
class CellBreak extends WidgetType {
  toDOM(view: EditorView): HTMLElement {
    return view.dom.ownerDocument.createElement("br");
  }
}
const cellBreak = Decoration.replace({ widget: new CellBreak() });

class ImageLabel extends WidgetType {
  private readonly alt: string;
  private readonly cursor: boolean;

  constructor(alt: string, cursor: boolean) {
    super();
    this.alt = alt;
    this.cursor = cursor;
  }
  get label(): string {
    return imageLabel(this.alt);
  }
  eq(other: ImageLabel): boolean {
    return other.alt === this.alt && other.cursor === this.cursor;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.textContent = this.label;
    span.className = this.cursor ? `cm-file-link ${MARK_CURSOR_CLASS}` : "cm-file-link";
    return span;
  }
}

class LineBreak extends WidgetType {
  toDOM(view: EditorView): HTMLElement {
    return view.dom.ownerDocument.createElement("br");
  }
}

class TextAtom extends WidgetType {
  readonly label: string;
  readonly cursor: boolean;

  constructor(label: string, cursor: boolean) {
    super();
    this.label = label;
    this.cursor = cursor;
  }
  eq(other: TextAtom): boolean {
    return other.label === this.label && other.cursor === this.cursor;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-file-atom";
    if (this.cursor) {
      const text = document.createElement("span");
      text.className = MARK_CURSOR_CLASS;
      text.textContent = this.label;
      span.append(text);
    } else span.textContent = this.label;
    return span;
  }
}

const BAR = "linear-gradient(var(--color-line), var(--color-line))";
const QUOTE_STEP = 1.25;
const QUOTE_WIDTH = 0.25;

class MarginWidget extends WidgetType {
  private readonly gap: number;
  private readonly quotes: number;
  private readonly band: Band | null;
  private readonly quoteCard: boolean;

  constructor(gap: number, quotes: number, band: Band | null, quoteCard = false) {
    super();
    this.gap = gap;
    this.quotes = quotes;
    this.band = band;
    this.quoteCard = quoteCard;
  }
  eq(other: MarginWidget): boolean {
    return (
      other.gap === this.gap &&
      other.quotes === this.quotes &&
      other.band === this.band &&
      other.quoteCard === this.quoteCard
    );
  }
  toDOM(): HTMLElement {
    const div = document.createElement("div");
    const classes = ["cm-file-margin"];
    if (this.band !== null) classes.push(`cm-file-margin-${this.band}`);
    if (this.quoteCard) classes.push("cm-file-quote-block");
    div.className = classes.join(" ");
    div.setAttribute("aria-hidden", "true");
    div.style.height = mdBody(this.gap);
    if (this.quotes > 0 && !this.quoteCard) {
      const positions = Array.from(
        { length: this.quotes },
        (_, index) => `calc(var(--line-pad, 0px) + ${index * QUOTE_STEP} * ${MD_BODY}) 0`,
      );
      div.style.backgroundImage = Array.from({ length: this.quotes }, () => BAR).join(",");
      div.style.backgroundPosition = positions.join(",");
      div.style.backgroundSize = Array.from(
        { length: this.quotes },
        () => `${mdBody(QUOTE_WIDTH)} 100%`,
      ).join(",");
      div.style.backgroundRepeat = "no-repeat";
      div.style.backgroundOrigin = "padding-box";
    }
    return div;
  }
}

function codeBlockLines(
  doc: Text,
  tree: MarkdownTree,
  offset: number,
  reveal: ReadonlySet<number>,
): Map<number, CodeLineInfo> {
  const result = new Map<number, CodeLineInfo>();
  const update = (number: number, patch: Partial<CodeLineInfo>) => {
    const existing = result.get(number);
    result.set(number, {
      kind: "line",
      revealed: reveal.has(number),
      ...existing,
      ...patch,
    });
  };
  const collect = (node: SyntaxNode) => {
    const lines: number[] = [];
    const starts = new Map<number, number>();
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
      if (child.name !== "CodeText") continue;
      const from = child.from + offset;
      const to = child.to + offset;
      if (to <= from) continue;
      const first = doc.lineAt(from);
      const last = doc.lineAt(Math.max(from, to - 1));
      for (let number = first.number; number <= last.number; number++) {
        if (!lines.includes(number)) lines.push(number);
        const line = doc.line(number);
        const start = number === first.number ? from : line.from;
        const previous = starts.get(number);
        starts.set(number, previous === undefined ? start : Math.min(previous, start));
      }
    }
    return { lines, starts };
  };
  tree.iterate({
    enter(ref) {
      if (ref.name === "FencedCode") {
        const marks: SyntaxNode[] = [];
        for (let child = ref.node.firstChild; child !== null; child = child.nextSibling)
          if (child.name === "CodeMark") marks.push(child);
        const [opening, closing] = marks;
        const { lines, starts } = collect(ref.node);
        for (const number of lines) {
          update(number, {
            kind: "line",
            revealed: reveal.has(number),
            sourceStart: starts.get(number),
          });
        }
        if (opening) {
          const line = doc.lineAt(opening.from + offset);
          if (!reveal.has(line.number))
            update(line.number, { kind: "pad", revealed: false, padEdge: "top" });
        }
        if (closing) {
          const line = doc.lineAt(closing.from + offset);
          if (!reveal.has(line.number))
            update(line.number, { kind: "pad", revealed: false, padEdge: "bottom" });
        } else if (lines.length > 0) {
          const last = Math.max(...lines);
          if (!reveal.has(last)) {
            const existing = result.get(last);
            if (existing) result.set(last, { ...existing, bottom: true });
          }
        }
        return false;
      }
      if (ref.name === "CodeBlock") {
        const { lines, starts } = collect(ref.node);
        if (lines.length === 0) return false;
        const sorted = [...lines].sort((a, b) => a - b);
        for (const number of sorted) {
          update(number, {
            kind: "line",
            revealed: reveal.has(number),
            sourceStart: starts.get(number),
          });
        }
        const first = sorted[0];
        const last = sorted[sorted.length - 1];
        if (!reveal.has(first)) {
          const existing = result.get(first);
          if (existing) result.set(first, { ...existing, top: true });
        }
        if (!reveal.has(last)) {
          const existing = result.get(last);
          if (existing) result.set(last, { ...existing, bottom: true });
        }
        return false;
      }
      return undefined;
    },
  });
  return result;
}

export function markdownRanges(
  doc: Text,
  reveal: ReadonlySet<number>,
  from: number,
  to: number,
  {
    tree = markdown.parse(doc.sliceString(from, to)),
    width = estimateWidth,
    available = Number.POSITIVE_INFINITY,
    base = null,
    imageWidth = () => null,
    tableMetrics,
    window,
    fontSize = 16,
    link,
    cursor,
    activeLine,
  }: {
    tree?: MarkdownTree;
    width?: TextWidth;
    available?: number;
    base?: ImageBase | null;
    imageWidth?: (url: string, metrics: TableMetrics) => number | null;
    tableMetrics?: (first: number, last: number) => TableMetrics;
    window?: { from: number; to: number };
    fontSize?: number;
    link?: LinkSpan | null;
    cursor?: number;
    activeLine?: number;
  } = {},
): Range<Decoration>[] {
  const slice = (start: number, end: number) => doc.sliceString(start + from, end + from);
  const imageWidget = (node: SyntaxNode, at: number) => {
    const { alt, url } = imageOf(node, slice, base);
    return url !== null && inCell(node)
      ? new CellImage(url, alt, relayoutTables)
      : new ImageLabel(alt, at === cursor);
  };
  const lineLayers: QuotedRules = new Map();
  const tableIndents = tableLineIndents(doc, tree, from);
  const ranges = markdownSpans(doc, reveal, from, to, tree, window, link, true).flatMap(
    (range): Range<Decoration>[] => {
      switch (range.kind) {
        case "cell-break":
          return [cellBreak.range(range.from, range.to)];
        case "hide": {
          let widget;
          if (range.image) widget = imageWidget(range.image, range.from);
          else if (range.text !== undefined)
            widget = new TextAtom(range.text, range.from === cursor);
          else if (range.lineBreak) widget = new LineBreak();
          return [Decoration.replace(widget ? { widget } : {}).range(range.from, range.to)];
        }
        case "mark":
          return [Decoration.mark({ class: format[range.format] }).range(range.from, range.to)];
        case "align":
          return [Decoration.line({ class: `cm-file-align-${range.align}` }).range(range.from)];
        case "table": {
          const start = range.node.from + from;
          const end = range.node.to + from;
          const metrics = tableMetrics
            ? tableMetrics(doc.lineAt(start).number, doc.lineAt(Math.max(start, end - 1)).number)
            : { available, line: fontSize, root: 16 };
          return tableRanges(
            doc,
            range.node,
            from,
            reveal,
            width,
            Math.max(0, metrics.available - tableIndent(range.node)),
            (image) => {
              const { url } = imageOf(image, slice, base);
              return url === null ? null : imageWidth(url, metrics);
            },
            metrics.line,
            lineLayers,
            activeLine,
          );
        }
        case "line":
          if (range.format === "blank") {
            return [Decoration.line({ class: "cm-file-blank" }).range(range.at)];
          }
          if (range.format === "heading") {
            const classes = ["cm-file-heading", `cm-file-heading-${range.level}`];
            if (range.border) classes.push("cm-file-heading-border");
            return [Decoration.line({ class: classes.join(" ") }).range(range.at)];
          }
          if (range.format === "code") return [];
          if (range.quoted) {
            lineLayers.set(range.number, {
              ...lineLayers.get(range.number),
              rule: { edge: "middle", width: "full", thickness: "0.25em" },
            });
          }
          return [Decoration.line({ class: "cm-file-rule" }).range(range.at)];
      }
    },
  );
  const codeLines = codeBlockLines(doc, tree, from, reveal);
  const block = blockRanges(
    doc,
    tree,
    from,
    reveal,
    lineLayers,
    tableIndents,
    codeLines,
    window,
    cursor,
  );
  const extra: Range<Decoration>[] = [];
  for (const [number, layers] of lineLayers) {
    if (block.decorated.has(number)) continue;
    const layersList = tableLayers(layers, "0px");
    if (layersList.length === 0) continue;
    const indent = tableIndents.get(number) ?? 0;
    const style = [
      indent > 0 ? `padding-left:calc(var(--line-pad, 0px) + ${indent} * ${MD_BODY})` : "",
      layersStyle(layersList, "content-box"),
    ]
      .filter((value) => value !== "")
      .join(";");
    extra.push(
      Decoration.line({
        class: "cm-file-table-row",
        attributes: { style },
      }).range(doc.line(number).from),
    );
  }
  const spacing = blockSpacing(doc, tree, from, from, to);
  for (const number of spacing.blank) {
    if (reveal.has(number)) continue;
    extra.push(Decoration.line({ class: "cm-file-blank" }).range(doc.line(number).from));
  }
  for (const [number, info] of codeLines) {
    const line = doc.line(number);
    if (info.kind === "pad") {
      extra.push(
        Decoration.line({
          class: `cm-file-code-pad ${
            info.padEdge === "top" ? "cm-file-code-pad-top" : "cm-file-code-pad-bottom"
          }`,
        }).range(line.from),
      );
      continue;
    }
    const classes = ["cm-file-code-line"];
    if (info.revealed) classes.push("cm-file-code-revealed");
    else {
      if (info.top) classes.push("cm-file-code-first");
      if (info.bottom) classes.push("cm-file-code-last");
    }
    extra.push(Decoration.line({ class: classes.join(" ") }).range(line.from));
    if (
      !info.revealed &&
      !block.decorated.has(number) &&
      info.sourceStart !== undefined &&
      info.sourceStart > line.from
    )
      extra.push(Decoration.replace({}).range(line.from, info.sourceStart));
  }
  return [...block.ranges, ...ranges, ...extra];
}

export type MarkdownSource = {
  first: number;
  last: number;
  scope: string;
  band?: ImageSpan["band"];
  closesBand?: boolean;
  quoteCard?: boolean;
  quoteCardEnd?: boolean;
  prefix?: number;
  partial?: number;
  seq?: number;
};
type MessageSource = {
  lines: (state: EditorState) => MarkdownSource[];
  changed: (tr: Transaction) => boolean;
};
export const messageSource = Facet.define<MessageSource>();
export const webLinkSource = Facet.define<(state: EditorState) => { from: number; to: number }[]>();
export const confirmReply = StateEffect.define<{
  epoch: number;
  seq: number;
  position: (from: number, to?: number) => number | undefined;
}>();
const filePreview = Facet.define<boolean>();
export const revealReply = StateEffect.define<number>();
export const changeFolds = StateEffect.define<FoldStates>();

class DefaultHeading extends WidgetType {
  readonly index: number;
  readonly open: boolean;
  constructor(index: number, open: boolean) {
    super();
    this.index = index;
    this.open = open;
  }
  eq(other: DefaultHeading) {
    return other.index === this.index && other.open === this.open;
  }
  toDOM(view: EditorView) {
    const button = view.dom.ownerDocument.createElement("button");
    button.type = "button";
    button.textContent = "詳細";
    button.dataset.mdFold = String(this.index);
    button.setAttribute("aria-expanded", String(this.open));
    return button;
  }
}

function decorateFold(
  doc: Text,
  fold: MarkdownFold,
  open: boolean,
  ranges: Range<Decoration>[],
  prefix: number,
) {
  const { start, heading, column, end } = fold;
  const from = doc.line(start + 1).from + prefix;
  const line = doc.line(heading + 1);
  const last = open ? line.to : doc.line(end + 1).to;
  if (column < 0)
    ranges.push(
      Decoration.replace({ widget: new DefaultHeading(heading, open) }).range(from, last),
    );
  else {
    const { headingLevel, inner } = summaryInner(fold);
    const at = line.from + column;
    const openTag = headingLevel === undefined ? null : /^<h[1-6][^>]*>/i.exec(fold.label);
    const innerFrom = openTag ? at + openTag[0].length : at;
    const innerTo = innerFrom + inner.length;
    ranges.push(
      Decoration.mark({
        tagName: "button",
        attributes: {
          "data-md-fold": String(heading),
          "aria-expanded": String(open),
          type: "button",
        },
        ...(headingLevel === undefined
          ? {}
          : { class: `cm-file-heading cm-file-heading-${headingLevel}` }),
      }).range(heading === start ? from : line.from, line.to),
    );
    const spans = inner
      ? markdownSpans(
          plainDoc(inner),
          new Set(),
          0,
          inner.length,
          inlineMarkdown.parse(inner),
          undefined,
          null,
          true,
        )
      : [];
    for (const span of spans) {
      if (span.kind === "hide") {
        const spanFrom = innerFrom + span.from;
        const spanTo = innerFrom + span.to;
        if (span.image) {
          const { alt } = imageOf(span.image, (start, end) => inner.slice(start, end), null);
          ranges.push(
            Decoration.replace({ widget: new ImageLabel(alt, false) }).range(spanFrom, spanTo),
          );
        } else if (span.text !== undefined)
          ranges.push(
            Decoration.replace({ widget: new TextAtom(span.text, false) }).range(spanFrom, spanTo),
          );
        else if (span.lineBreak)
          ranges.push(Decoration.replace({ widget: new LineBreak() }).range(spanFrom, spanTo));
        else ranges.push(Decoration.replace({}).range(spanFrom, spanTo));
      } else if (span.kind === "mark") {
        ranges.push(
          Decoration.mark({ class: format[span.format] }).range(
            innerFrom + span.from,
            innerFrom + span.to,
          ),
        );
      }
    }
    ranges.push(
      Decoration.replace({}).range(from, innerFrom),
      Decoration.replace({}).range(innerTo, last),
    );
  }
  if (open) {
    const closing = doc.line(end + 1);
    ranges.push(Decoration.replace({ block: true }).range(closing.from, closing.to));
  }
}

function lastShownLine(
  line: number,
  hidden: ReadonlyMap<number, MarkdownFold>,
  headings: ReadonlyMap<number, MarkdownFold>,
): number {
  const fold = hidden.get(line);
  if (fold === undefined) return headings.get(line)?.start ?? line;
  return line === fold.end ? lastShownLine(line - 1, hidden, headings) : fold.start;
}

function readSources(state: EditorState) {
  const { doc } = state;
  const sources: MarkdownSource[] = state.facet(filePreview).length
    ? [{ first: 0, last: doc.lines - 1, scope: JSON.stringify(state.facet(markdownImageBase)) }]
    : state.facet(messageSource).flatMap((source) => source.lines(state));
  return sources.map((source) => {
    const { first, last, prefix = 0 } = source;
    const text = doc.sliceString(doc.line(first + 1).from + prefix, doc.line(last + 1).to);
    const folds = /<details/i.test(text) ? parseFolds(text.split("\n"), source.scope) : [];
    return { ...source, text, folds };
  });
}

type Sources = ReturnType<typeof readSources>;

function foldLayout(state: EditorState, sources: Sources, states: FoldStates) {
  const { doc } = state;
  const parser = state.facet(webLinkSource).length ? webMarkdown : markdown;
  const decorations: Range<Decoration>[] = [];
  const headings = new Map<number, MarkdownFold>();
  const hidden = new Map<number, MarkdownFold>();
  const all: MarkdownFold[] = [];
  const groups = sources.map((source) => {
    const { first, last, folds, prefix = 0 } = source;
    const absolute = folds.map((fold) => ({
      ...fold,
      start: first + fold.start,
      heading: first + fold.heading,
      end: first + fold.end,
      prefix: fold.start === 0 ? prefix : 0,
      column: fold.column >= 0 && fold.heading === 0 ? fold.column + prefix : fold.column,
    }));
    all.push(...absolute);
    const parts = visibleParts(foldParts(last - first + 1, folds), states);
    const ranges = parts.flatMap((part) => {
      if (part.heading) return [];
      const from = doc.line(first + part.first + 1).from;
      const to = doc.line(first + part.last + 1).to;
      const text = doc.sliceString(from, to);
      return [{ from, to, tree: hasImageSyntax(text) ? parser.parse(text) : undefined }];
    });
    for (const fold of absolute) {
      if (hidden.has(fold.start)) continue;
      const open = foldOpen(states, fold);
      headings.set(fold.heading, fold);
      for (let i = fold.start; i < fold.heading; i++) hidden.set(i, fold);
      for (let i = open ? fold.end : fold.heading + 1; i <= fold.end; i++) hidden.set(i, fold);
      decorateFold(doc, fold, open, decorations, fold.prefix);
    }
    const bandEnd = source.closesBand
      ? doc.line(lastShownLine(last, hidden, headings) + 1)
      : undefined;
    if (bandEnd) decorations.push(Decoration.line({ class: BAND_END }).range(bandEnd.from));
    return {
      from: doc.line(first + 1).from,
      to: doc.line(last + 1).to,
      band: source.band,
      quoteCard: source.quoteCard === true,
      quoteCardEnd: source.quoteCardEnd === true,
      bandEnd: bandEnd?.number,
      ranges,
      folds: absolute,
    };
  });
  return {
    sources,
    groups,
    parser,
    plain: state.facet(webLinkSource).flatMap((source) => source(state)),
    all,
    headings,
    hidden,
    states,
    decorations: Decoration.set(decorations, true),
  };
}

function confirmedFolds(tr: Transaction, previous: Sources, sources: Sources) {
  const confirmation = tr.effects.find((item) => item.is(confirmReply))?.value;
  if (!confirmation) return [];
  const partial = previous.find((source) => source.partial === confirmation.epoch);
  const confirmed = sources.find((source) => source.seq === confirmation.seq);
  if (!partial || !confirmed) return [];
  const { position } = confirmation;
  const { startState } = tr;
  const byStart = new Map(confirmed.folds.map((fold) => [fold.start, fold]));
  return partial.folds.flatMap((previous) => {
    const start = startState.doc.line(partial.first + previous.start + 1);
    const heading = startState.doc.line(partial.first + previous.heading + 1);
    const offset = position(start.from, heading.to);
    if (offset === undefined) return [];
    const first = tr.newDoc.lineAt(offset);
    const fold = byStart.get(first.number - confirmed.first - 1);
    if (
      !fold ||
      first.text !== start.text ||
      fold.heading - fold.start !== previous.heading - previous.start ||
      tr.newDoc.line(confirmed.first + fold.heading + 1).text !== heading.text
    )
      return [];
    return [{ fold, oldKey: previous.key }];
  });
}

function revealNewFolds(
  tr: Transaction,
  states: FoldStates,
  reply: number,
  previousSources: Sources,
  sources: Sources,
  carried: ReturnType<typeof confirmedFolds>,
) {
  const previous = previousSources.find((source) => source.partial !== undefined);
  const existing = new Set(previous?.folds.map((fold) => fold.key));
  for (const { fold } of carried) existing.add(fold.key);
  const ranges = tr.newSelection.ranges;
  const first = tr.newDoc.lineAt(ranges[0].from).number - 1 - reply;
  const last = ranges[ranges.length - 1];
  const end = tr.newDoc.lineAt(Math.max(last.from, last.to - 1)).number - 1 - reply;
  for (const fold of sources.find((source) => source.first === reply)?.folds ?? []) {
    if (
      fold.heading < end &&
      first < fold.end &&
      fold.heading + 1 < fold.end &&
      !existing.has(fold.key) &&
      !foldOpen(states, fold)
    )
      states = setFold(states, fold, true);
  }
  return states;
}

export const foldField = StateField.define<ReturnType<typeof foldLayout>>({
  create(state) {
    return foldLayout(state, readSources(state), new Map());
  },
  update(value, tr) {
    const changed =
      tr.docChanged ||
      tr.reconfigured ||
      tr.state.facet(messageSource).some((provider) => provider.changed(tr));
    const effect = tr.effects.find((effect) => effect.is(changeFolds));
    if (!changed && !effect) return value;
    const sources = changed ? readSources(tr.state) : value.sources;
    let states: FoldStates = effect?.value ?? value.states;
    const reply = tr.effects.find((item) => item.is(revealReply))?.value;
    const carried =
      changed && (states.size || reply !== undefined)
        ? confirmedFolds(tr, value.sources, sources)
        : [];
    if (changed && states.size) {
      for (const { fold, oldKey } of carried) {
        const previous = states.get(oldKey);
        if (previous !== undefined) states = setFold(states, fold, previous);
      }
      states = retainFolds(
        states,
        sources.flatMap((source) => source.folds),
      );
    }
    if (reply !== undefined)
      states = revealNewFolds(tr, states, reply, value.sources, sources, carried);
    return foldLayout(tr.state, sources, states);
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

type ParsedBlock = { tree: MarkdownTree; links: WebLink[] };

export const holdPointer = StateEffect.define<boolean>();
const pointerHeld = StateField.define<boolean>({
  create: () => false,
  update: (value, tr) =>
    tr.effects.reduce((held, effect) => (effect.is(holdPointer) ? effect.value : held), value),
});

export const holdLink = StateEffect.define<boolean>();
const heldLink = StateField.define<{ link: LinkSpan | null } | null>({
  create: () => null,
  update: (value, tr) =>
    tr.effects.reduce<{ link: LinkSpan | null } | null>(
      (held, effect) =>
        effect.is(holdLink) ? (effect.value ? { link: cursorLink(tr.startState) } : null) : held,
      value,
    ),
});

function linkAround(state: EditorState, position: number): LinkSpan | null {
  const layout = state.field(foldField, false);
  const range = layout?.groups
    .flatMap((group) => group.ranges)
    .find(({ from, to }) => from <= position && position < to);
  if (!range) return null;
  const tree = range.tree ?? layoutTree(state, range.from, range.to);
  for (
    let node: SyntaxNode | null = tree.resolveInner(position - range.from, 1);
    node;
    node = node.parent
  )
    if (node.name === "Link" || node.name === "Autolink")
      return { from: node.from + range.from, to: node.to + range.from };
  return null;
}

export function cursorLink(state: EditorState): LinkSpan | null {
  const held = state.field(heldLink, false);
  if (held) return held.link;
  const { selection } = state;
  if (selection.ranges.length > 1 || !selection.main.empty) return null;
  return linkAround(state, selection.main.head);
}

function revealedLines(state: EditorState): ReadonlySet<number> {
  const { doc, selection } = state;
  const lines = new Set<number>();
  if (state.field(pointerHeld, false) || selection.ranges.every((range) => range.empty))
    return lines;
  const first = doc.lineAt(selection.ranges[0].from).number;
  const { from, to } = selection.ranges[selection.ranges.length - 1];
  const last = doc.lineAt(Math.max(from, to - 1)).number;
  for (let number = first; number <= last; number++) lines.add(number);
  return lines;
}

function decorations(
  view: EditorView,
  layout: TableLayout,
  blocks: Map<number, ParsedBlock>,
  links: WebLink[],
): DecorationSet {
  const { doc, selection } = view.state;
  const reveal = revealedLines(view.state);
  const link = cursorLink(view.state);
  const cursor =
    selection.ranges.length === 1 && selection.main.empty ? selection.main.head : undefined;
  const decorations: Range<Decoration>[] = [];
  const { groups, plain, parser } = view.state.field(foldField);
  const visible = ({ from, to }: { from: number; to: number }) =>
    (from <= selection.main.head && selection.main.head <= to) ||
    view.visibleRanges.some((range) => from <= range.to && range.from <= to);
  const block = (from: number, to: number, plain: boolean, imageTree?: MarkdownTree) => {
    let parsed = blocks.get(from);
    if (!parsed) {
      const text = doc.sliceString(from, to);
      const tree = imageTree ?? layoutTree(view.state, from, to);
      parsed = {
        tree,
        links:
          parser === webMarkdown
            ? markdownLinks(text, { tree, offset: from, plain, html: true })
            : [],
      };
      blocks.set(from, parsed);
    }
    for (const link of parsed.links) {
      links.push(link);
      decorations.push(
        Decoration.mark({
          class: "cm-web-link",
          attributes: {
            role: "link",
            "data-link-from": String(link.from),
            "data-link-group": String(link.labelFrom ?? link.from),
          },
        }).range(link.from, link.to),
      );
    }
    return parsed.tree;
  };
  for (const range of plain) if (visible(range)) block(range.from, range.to, true);
  for (const group of groups) {
    if (!visible(group)) continue;
    for (const { from, to, tree: imageTree } of group.ranges) {
      const tree = block(from, to, false, imageTree);
      decorations.push(
        ...markdownRanges(doc, reveal, from, to, {
          tree,
          width: layout.width,
          tableMetrics: (first, last) => layout.metricsAt(first, last),
          base: view.state.facet(markdownImageBase),
          imageWidth: layout.imageWidth,
          link,
          cursor,
          activeLine: doc.lineAt(selection.main.head).number,
        }),
      );
    }
  }
  return Decoration.set(decorations, true);
}

export function webLinkAt(view: EditorView, position: number) {
  return linkAt(view.plugin(markdownPlugin)?.links ?? [], position);
}

export const markdownTheme: Extension = EditorView.theme({
  "[data-md-fold]": {
    display: "inline-block",
    width: "100%",
    textAlign: "left",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontWeight: "700",
    paddingBlock: "4px",
    cursor: "pointer",
    borderRadius: "4px",
  },
  "[data-md-fold]:hover": { backgroundColor: "var(--color-raised)" },
  "[data-md-fold]:focus-visible": {
    outline: "2px solid var(--color-accent)",
    outlineOffset: "-2px",
  },
  "[data-md-fold]::before": { content: "'▸'", color: "var(--color-accent)", marginRight: "8px" },
  '[data-md-fold][aria-expanded="true"]::before': { content: "'▾'" },
  ".cm-file-heading": {
    fontWeight: "600",
    lineHeight: "1.25",
    overflowWrap: "break-word",
  },
  ".cm-file-heading-1, .cm-content .cm-line.cm-file-heading-1": { fontSize: mdBody(2) },
  ".cm-file-heading-2, .cm-content .cm-line.cm-file-heading-2": { fontSize: mdBody(1.5) },
  ".cm-file-heading-3, .cm-content .cm-line.cm-file-heading-3": { fontSize: mdBody(1.25) },
  ".cm-file-heading-4, .cm-content .cm-line.cm-file-heading-4": { fontSize: mdBody(1) },
  ".cm-file-heading-5, .cm-content .cm-line.cm-file-heading-5": { fontSize: mdBody(0.875) },
  ".cm-file-heading-6, .cm-content .cm-line.cm-file-heading-6": {
    fontSize: mdBody(0.85),
    color: "var(--color-muted)",
  },
  ".cm-line.cm-file-heading-border": {
    paddingBottom: "0.3em",
    position: "relative",
  },
  ".cm-line.cm-file-heading-border::after": {
    content: '""',
    position: "absolute",
    left: "calc(var(--line-pad, 0px) + var(--line-indent, 0em))",
    right: "var(--line-end, 16px)",
    bottom: "0",
    height: "1px",
    backgroundColor: "var(--color-line)",
    pointerEvents: "none",
  },
  ".cm-file-strong": { fontWeight: "600" },
  ".cm-file-emphasis": { fontStyle: "italic" },
  ".cm-file-underline": { textDecoration: "underline" },
  ".cm-file-sub": {
    fontSize: "75%",
    lineHeight: "0",
    position: "relative",
    verticalAlign: "baseline",
    bottom: "-0.25em",
  },
  ".cm-file-sup": {
    fontSize: "75%",
    lineHeight: "0",
    position: "relative",
    verticalAlign: "baseline",
    top: "-0.5em",
  },
  ".cm-file-kbd": {
    display: "inline-block",
    fontFamily: "var(--font-mono)",
    fontSize: "11px",
    lineHeight: "10px",
    padding: "4px",
    border: "1px solid var(--color-line)",
    borderRadius: "6px",
    boxShadow: "inset 0 -1px 0 var(--color-line)",
    verticalAlign: "middle",
  },
  ".cm-file-inline-quote::before": { content: "'\"'" },
  ".cm-file-inline-quote::after": { content: "'\"'" },
  ".cm-file-rt": { fontSize: "50%", verticalAlign: "super" },
  ".cm-file-rp": { display: "none" },
  ".cm-file-blank": {
    lineHeight: "0",
    height: "0",
    overflow: "hidden",
    paddingTop: "0",
    paddingBottom: "0",
  },
  ".cm-file-margin": { pointerEvents: "none" },
  ".cm-line.cm-quote-line + .cm-file-margin": {
    "--md-body-size": `${QUOTE_BODY_FONT_SIZE}px`,
    "--line-pad": `calc(24px - ${QUOTE_BODY_FONT_SIZE}px)`,
  },
  ".cm-file-margin-you": {
    marginLeft: "8px",
    marginRight: "16px",
    backgroundColor: "var(--color-raised)",
    boxShadow: "inset 3px 0 0 var(--color-accent)",
    "--line-pad": "12px",
  },
  ".cm-file-quote-block": { position: "relative", isolation: "isolate" },
  ".cm-file-quote-block::before": {
    content: '""',
    position: "absolute",
    inset: "0 12px",
    zIndex: "-1",
    pointerEvents: "none",
    backgroundColor: "var(--color-ground)",
  },
  ".cm-file-quote-block::after": {
    content: '""',
    position: "absolute",
    left: "14px",
    top: "0",
    bottom: "0",
    width: "2px",
    backgroundColor: "var(--color-line)",
    pointerEvents: "none",
  },
  ".cm-file-quote-block.cm-file-quote-block-end": { paddingBottom: "5px" },
  ".cm-file-quote-block.cm-file-quote-block-end::before": {
    bottom: "4px",
    borderBottomLeftRadius: "6px",
    borderBottomRightRadius: "6px",
  },
  ".cm-file-quote-block.cm-file-quote-block-end::after": { bottom: "4px" },
  ".cm-file-margin-ai": {
    marginLeft: "8px",
    boxShadow: "inset 3px 0 0 color-mix(in srgb, var(--color-ink) 28%, transparent)",
    "--line-pad": "12px",
  },
  ".cm-file-align-left": { textAlign: "left" },
  ".cm-file-align-center": { textAlign: "center" },
  ".cm-file-align-right": { textAlign: "right" },
  ".cm-file-inline-code": {
    fontFamily: "var(--font-mono)",
    fontSize: "85%",
    lineHeight: "1.5",
    padding: "0.2em 0.4em",
    borderRadius: "6px",
    backgroundColor: "var(--color-ground)",
  },
  ".cm-file-heading .cm-file-inline-code": {
    fontSize: "1em",
    lineHeight: "inherit",
    padding: "0 0.2em",
  },
  ".cm-file-code-line, .cm-file-code-pad": { position: "relative", isolation: "isolate" },
  ".cm-file-code-line::before, .cm-file-code-pad::before": {
    content: '""',
    position: "absolute",
    left: "var(--code-box-left, var(--line-pad, 0px))",
    right: "var(--line-end, 16px)",
    top: "0",
    bottom: "0",
    backgroundColor: "var(--color-ground)",
    zIndex: "-1",
    pointerEvents: "none",
  },
  ".cm-file-code-first::before, .cm-file-code-pad-top::before": {
    borderTopLeftRadius: "6px",
    borderTopRightRadius: "6px",
  },
  ".cm-file-code-last::before, .cm-file-code-pad-bottom::before": {
    borderBottomLeftRadius: "6px",
    borderBottomRightRadius: "6px",
  },
  ".cm-content .cm-line.cm-file-code-line": {
    fontFamily: "var(--font-mono)",
    fontSize: mdBody(0.85),
    lineHeight: "1.45",
    paddingLeft: "calc(var(--line-pad, 0px) + 16px)",
    paddingRight: "calc(var(--line-end, 16px) + 16px)",
  },
  ".cm-content .cm-line.cm-file-code-line.cm-file-code-first": { paddingTop: "16px" },
  ".cm-content .cm-line.cm-file-code-line.cm-file-code-last": { paddingBottom: "16px" },
  ".cm-content .cm-line.cm-file-code-line.cm-file-code-revealed": {
    paddingLeft: "var(--line-pad, 0px)",
    paddingRight: "var(--line-end, 16px)",
    paddingTop: "0",
    paddingBottom: "0",
  },
  ".cm-content .cm-line.cm-file-code-pad": {
    height: "16px",
    lineHeight: "16px",
    paddingLeft: "var(--line-pad, 0px)",
    paddingRight: "var(--line-end, 16px)",
  },
  "&.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-file-code-line, &.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-file-code-pad":
    { backgroundColor: "transparent" },
  "&.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-band-you.cm-file-code-line, &.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-band-you.cm-file-code-pad":
    { backgroundColor: "var(--color-raised)" },
  "&.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-file-code-line::before, &.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-file-code-pad::before":
    { backgroundColor: "var(--color-cursor-line)" },
  "&.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-band-you.cm-file-code-line::before, &.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-band-you.cm-file-code-pad::before":
    { backgroundColor: "var(--color-cursor-line-band)" },
  "&.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-file-table-row":
    {
      backgroundColor: "transparent",
      "--table-cursor-fill": "var(--color-cursor-line)",
    },
  "&.cm-focused > .cm-scroller:not(.cm-buffer-visual-char) .cm-line.cm-activeLine.cm-band-you.cm-file-table-row":
    {
      backgroundColor: "var(--color-raised)",
      "--table-cursor-fill": "var(--color-cursor-line-band)",
    },
  ".cm-file-strike": { textDecoration: "line-through" },
  ".cm-web-link": {
    color: "var(--color-accent)",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
    cursor: "pointer",
  },
  ".cm-file-link": { color: "var(--color-accent)" },
  [`&.cm-focused .${MARK_CURSOR_CLASS}`]: {
    backgroundColor: "var(--color-accent)",
    color: "var(--color-surface)",
    borderRadius: "2px",
  },
  ".cm-file-rule": {
    height: "0.25em",
    lineHeight: "0.25em",
    backgroundImage: "linear-gradient(var(--color-line), var(--color-line))",
    backgroundRepeat: "no-repeat",
    backgroundPosition: "0 50%",
    backgroundSize: "100% 0.25em",
    backgroundOrigin: "content-box",
  },
  ...tableTheme,
  ...blockTheme,
  ...mermaidTheme,
  ...markdownImageTheme,
});

const layoutChanged = (tr: Transaction) =>
  tr.startState.field(foldField) !== tr.state.field(foldField);
const markdownPlugin = ViewPlugin.fromClass(
  class {
    layout: TableLayout;
    blocks = new Map<number, ParsedBlock>();
    links: WebLink[] = [];
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.layout = new TableLayout(view, view.state.facet(filePreview).length ? "mono" : "sans");
      this.decorations = decorations(view, this.layout, this.blocks, this.links);
    }
    update(update: ViewUpdate) {
      const changed = update.startState.field(foldField) !== update.state.field(foldField);
      if (changed) this.blocks.clear();
      const held = update.startState.field(pointerHeld) !== update.state.field(pointerHeld);
      if (
        this.layout.changed(update) ||
        changed ||
        held ||
        update.selectionSet ||
        update.viewportChanged
      ) {
        this.links = [];
        this.decorations = decorations(update.view, this.layout, this.blocks, this.links);
      }
    }
    destroy() {
      this.layout.destroy();
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
function marginDecorations(state: EditorState): DecorationSet {
  const layout = state.field(foldField);
  const ranges: Range<Decoration>[] = [];
  const spacings: BlockSpacing[] = [];
  for (const group of layout.groups) {
    const { from, to } = group;
    const tree = layoutTree(state, from, to);
    const spacing = blockSpacing(state.doc, tree, from, from, to, {
      folds: group.folds,
      states: layout.states,
    });
    spacings.push(spacing);
    for (const [number, { gap, quotes }] of spacing.margins) {
      const line = state.doc.line(number);
      if (line.from < from || line.to > to) continue;
      ranges.push(
        Decoration.widget({
          widget: new MarginWidget(gap, quotes, group.band ?? null, group.quoteCard),
          block: true,
          side: 1,
        }).range(line.to),
      );
    }
  }
  for (let index = 0; index < layout.groups.length - 1; index++) {
    const previous = layout.groups[index];
    const next = layout.groups[index + 1];
    if (previous.quoteCard || next.quoteCard) continue;
    const previousLast = state.doc.lineAt(previous.to).number;
    const nextFirst = state.doc.lineAt(next.from).number;
    if (nextFirst !== previousLast + 1) continue;
    const gap = Math.max(spacings[index].lastBottom, spacings[index + 1].firstTop);
    if (gap <= 0) continue;
    const number = spacings[index].lastLine ?? previousLast;
    const line = state.doc.line(number);
    if (line.from < previous.from || line.to > previous.to) continue;
    ranges.push(
      Decoration.widget({
        widget: new MarginWidget(gap, 0, previous.band ?? null),
        block: true,
        side: 1,
      }).range(line.to),
    );
  }
  return Decoration.set(ranges, true);
}

const marginField = StateField.define<DecorationSet>({
  create: (state) => marginDecorations(state),
  update: (value, tr) =>
    tr.startState.field(foldField) !== tr.state.field(foldField)
      ? marginDecorations(tr.state)
      : value,
  provide: (field) => EditorView.decorations.from(field, (value) => value),
});

export const markdownDisplay: Extension = [
  foldField,
  marginField,
  pointerHeld,
  heldLink,
  markdownPlugin,
  mermaidField(
    (state) =>
      state.field(foldField).groups.map((group) =>
        group.ranges.flatMap(({ from, to }) =>
          findMermaid(state.doc, state.doc.lineAt(from).number, state.doc.lineAt(to).number).map(
            (block) => ({
              ...block,
              band: group.band,
              closesBand: state.doc.lineAt(block.end).number === group.bandEnd,
              quoteCard: group.quoteCard,
              quoteCardEnd:
                group.quoteCardEnd &&
                state.doc.lineAt(Math.max(block.end - 1, 0)).number ===
                  state.doc.lineAt(Math.max(group.to - 1, 0)).number,
            }),
          ),
        ),
      ),
    layoutChanged,
  ),
  markdownImageField((state) => state.field(foldField).groups, layoutChanged),
  markdownTheme,
];
export const markdownPreview: Extension = [
  filePreview.of(true),
  markdownDisplay,
  EditorView.theme({
    ".cm-content .cm-line.cm-kind-code": { whiteSpace: "break-spaces" },
    ".cm-content": { "--md-body-size": `${CODE_LINE_FONT_SIZE}px` },
  }),
];

export function concealedRanges(
  doc: Text,
  from: number,
  to: number,
  tree?: MarkdownTree,
  window?: { from: number; to: number },
  link?: LinkSpan | null,
): Map<number, Concealed[]> {
  const lines = new Map<number, Concealed[]>();
  for (const range of markdownRanges(doc, new Set(), from, to, { tree, window, link })) {
    if (!range.value.point || range.from >= range.to) continue;
    const { widget } = range.value.spec;
    const line = doc.lineAt(range.from);
    const found = lines.get(line.number) ?? [];
    let mark = false;
    let label: string | undefined;
    let bar = false;
    if (widget instanceof Marker || widget instanceof ImageLabel || widget instanceof TextAtom) {
      mark = true;
      label = widget.label;
    } else if (widget instanceof TaskCheckbox || widget instanceof CellImage) {
      mark = true;
      bar = true;
    }
    found.push({
      from: range.from - line.from,
      to: range.to - line.from,
      mark,
      ...(label === undefined ? {} : { label }),
      ...(bar ? { bar } : {}),
    });
    lines.set(line.number, found);
  }
  return lines;
}

const parsedTrees = new WeakMap<object, Map<string, MarkdownTree>>();

function layoutTree(state: EditorState, from: number, to: number): MarkdownTree {
  const layout = state.field(foldField);
  let trees = parsedTrees.get(layout);
  if (!trees) parsedTrees.set(layout, (trees = new Map()));
  const key = `${from}:${to}`;
  let tree = trees.get(key);
  if (!tree) trees.set(key, (tree = layout.parser.parse(state.doc.sliceString(from, to))));
  return tree;
}

const concealedLines = new WeakMap<object, Map<number, readonly Concealed[]>>();

function lineRange(state: EditorState, index: number) {
  const layout = state.field(foldField, false);
  if (!layout || index < 0 || index >= state.doc.lines) return;
  const line = state.doc.line(index + 1);
  return layout.groups
    .flatMap((group) => group.ranges)
    .find(({ from, to }) => from <= line.from && line.to <= to);
}

export function isMarkdownLine(state: EditorState, index: number) {
  return lineRange(state, index) !== undefined;
}

export function lineConcealed(
  state: EditorState,
  index: number,
  link: LinkSpan | null = cursorLink(state),
): readonly Concealed[] {
  const layout = state.field(foldField, false);
  if (!layout || index < 0 || index >= state.doc.lines) return [];
  const row = state.doc.line(index + 1);
  if (link && link.from <= row.to && row.from < link.to) {
    const range = lineRange(state, index);
    if (!range) return [];
    const tree = range.tree ?? layoutTree(state, range.from, range.to);
    return concealedRanges(state.doc, range.from, range.to, tree, row, link).get(row.number) ?? [];
  }
  let lines = concealedLines.get(layout);
  if (!lines) concealedLines.set(layout, (lines = new Map()));
  const cached = lines.get(index);
  if (cached) return cached;
  const line = state.doc.line(index + 1);
  const range = lineRange(state, index);
  const tree = range && (range.tree ?? layoutTree(state, range.from, range.to));
  const found = range
    ? (concealedRanges(state.doc, range.from, range.to, tree, line).get(line.number) ?? [])
    : [];
  lines.set(index, found);
  return found;
}

export function cursorBar(state: EditorState): boolean {
  const { selection } = state;
  if (selection.ranges.length > 1 || !selection.main.empty) return false;
  const head = selection.main.head;
  const line = state.doc.lineAt(head);
  const concealed = lineConcealed(state, line.number - 1);
  return concealed.some((range) => range.bar && range.from === head - line.from);
}
