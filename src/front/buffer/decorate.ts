import type { EditorState, Range } from "@codemirror/state";
import { Decoration, type EditorView, WidgetType } from "@codemirror/view";
import { stockLocation } from "../../shared/stock-message";
import { BOUNDARY, bandOf, type Band } from "./band";
import {
  columnSpans,
  columnWidth,
  imageRun,
  type ColumnDef,
  type LineInfo,
  type LineKind,
  type QuoteCardPart,
} from "./line";
import { menuRun } from "./menu";
import {
  ADD_STRONG,
  AI_BULLET,
  BAND_AI,
  BAND_FIRST,
  BAND_TOP,
  BAND_YOU,
  CLICKABLE,
  COLUMN,
  COLUMN_HANG,
  DEL_STRONG,
  KIND_CLASS,
  LINK_CLASS,
  MENU,
  MENU_BUTTON,
  MENU_BUTTON_DANGER,
  MENU_BUTTON_DONE,
  MENU_BUTTON_MAIN,
  MENU_CURSOR,
  MENU_DANGER,
  MENU_DESCRIPTION,
  MENU_DONE,
  MENU_GAP,
  MENU_MAIN,
  MENU_NAME,
  MENU_NUMBER,
  MENU_PLAIN,
  MENU_PLAIN_CURSOR,
  MENU_PLAIN_DESCRIPTION,
  MENU_PLAIN_DESCRIPTION_BLOCK,
  MENU_PLAIN_LAST,
  MENU_PLAIN_NAME,
  MENU_PLAIN_NUMBER,
  MENU_PLAIN_QUESTION,
  MENU_SELECTED,
  PROGRESS_BAR,
  QUOTE_ACT,
  QUOTE_BUTTON,
  QUOTE_FIRST,
  QUOTE_HEAD,
  QUOTE_LAST,
  QUOTE_LINE,
  QUOTE_MORE,
  QUOTE_SOURCE,
  QUOTE_STALE,
  SEARCH_HIGHLIGHT,
  STRONG,
  TOOL_ELBOW,
  toneClass,
} from "./theme";

const PAD: Partial<Record<LineKind, number>> = { heading: 14, section: 8 };

const TOOL_RESULT_HEAD = "  ⎿";

function startsMarkdownBlock(lines: readonly LineInfo[], index: number): boolean {
  const line = lines[index];
  if (line.markdown !== true || (line.kind !== "text" && line.kind !== "ask")) return false;
  if (line.kind === "ask") return true;
  const prev = lines[index - 1];
  return !(
    prev?.markdown === true &&
    prev.seq === line.seq &&
    prev.quoteCard?.itemId === line.quoteCard?.itemId
  );
}

function paddingStyle(lines: LineInfo[], index: number): string | null {
  const base = PAD[lines[index].kind] ?? 0;
  return base === 0 ? null : `padding-top:${base}px`;
}

function columnClasses(def: ColumnDef | undefined, index: number): string[] {
  const classes = [COLUMN];
  for (const name of def?.classes?.[index]?.split(" ") ?? []) {
    if (name !== "") classes.push(name);
  }
  return classes;
}

function columnStyle(def: ColumnDef | undefined, index: number): string | null {
  const width = columnWidth(def?.widths ?? [], index);
  const align = def?.align?.[index];
  const parts: string[] = [];
  if (width !== null) parts.push(`width:${width}`);
  if (align === "right") parts.push("text-align:right");
  if (def?.wrap) parts.push("vertical-align:top");
  if (def?.wrap?.[index]) parts.push("white-space:pre-wrap", "overflow-wrap:anywhere");
  return parts.length === 0 ? null : parts.join(";");
}

function mark(
  lineFrom: number,
  span: { from: number; to: number },
  classes: string[],
  style: string | null,
): Range<Decoration> {
  if (span.from === span.to) {
    return Decoration.widget({ widget: new EmptyColumn(classes.join(" "), style), side: 1 }).range(
      lineFrom + span.from,
    );
  }
  return Decoration.mark({
    class: classes.join(" "),
    ...(style === null ? {} : { attributes: { style } }),
  }).range(lineFrom + span.from, lineFrom + span.to);
}

class EmptyColumn extends WidgetType {
  private readonly classes: string;
  private readonly style: string | null;

  constructor(classes: string, style: string | null) {
    super();
    this.classes = classes;
    this.style = style;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = view.dom.ownerDocument.createElement("span");
    span.className = this.classes;
    if (this.style !== null) span.setAttribute("style", this.style);
    return span;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

function progressStyle(parts: number[]): string {
  let cursor = 0;
  const colors = ["done", "doing", "wait", "line"];
  const gradient = colors.map((color, index) => {
    const from = cursor;
    cursor = Math.min(100, cursor + Math.max(0, parts[index] ?? 0) * 100);
    return `var(--color-${color}) ${from}% ${cursor}%`;
  });
  return `background:linear-gradient(to right,${gradient.join(",")}) center / 100% 6px no-repeat`;
}

function lineDecoration(
  lines: LineInfo[],
  index: number,
  band: Band | null,
  def: ColumnDef | undefined,
  extraClasses: string[] = [],
): Decoration {
  const line = lines[index];
  const classes = [`${KIND_CLASS}${line.kind}`, ...extraClasses];
  if (line.kind === "menu") {
    classes.push(MENU);
    if (line.plain === true && band !== null) classes.push(band === "you" ? BAND_YOU : BAND_AI);
  } else if (band !== null) {
    classes.push(band === "you" ? BAND_YOU : BAND_AI);
    const prevBand = index > 0 ? bandOf(lines, index - 1) : null;
    if (prevBand !== band) {
      classes.push(BAND_FIRST);
      if (lines[index - 1]?.kind !== "speaker") classes.push(BAND_TOP);
    }
    if (band === "ai" && (startsMarkdownBlock(lines, index) || line.aiBullet === true))
      classes.push(AI_BULLET);
  }
  const card = line.quoteCard;
  if (card) {
    classes.push(QUOTE_LINE);
    if (card.part === "head") classes.push(QUOTE_HEAD);
    if (card.first) classes.push(QUOTE_FIRST);
    if (card.last) classes.push(QUOTE_LAST);
    if (card.part === "more") classes.push(QUOTE_MORE);
    if (card.part === "body" && card.quote.kind !== "conversation") classes.push(QUOTE_SOURCE);
    if (quoteHasButton(card)) classes.push(QUOTE_ACT);
  }
  const disclosure = line.disclosure !== undefined && line.id !== undefined;
  if (disclosure)
    classes.push("cursor-pointer", "focus-visible:outline", "focus-visible:-outline-offset-1");
  if (line.clickable === true) classes.push(CLICKABLE, "cursor-pointer");
  if (line.strong === true) classes.push(STRONG);
  if (line.link === true) classes.push(LINK_CLASS);
  if (line.tone !== undefined) classes.push(toneClass(line.tone));
  if (line.kind === "pair" && (def?.widths[0] ?? 0) > 0) classes.push(COLUMN_HANG);

  const style = [
    paddingStyle(lines, index),
    line.progress ? progressStyle(line.progress) : null,
    line.kind === "pair" && (def?.widths[0] ?? 0) > 0
      ? `padding-left:calc(${def?.widths[0]}rem + 16px);text-indent:calc(-${def?.widths[0]}rem - 8px)`
      : null,
  ]
    .filter((value): value is string => value !== null)
    .join(";");

  return Decoration.line({
    class: classes.join(" "),
    attributes: {
      ...(style === "" ? {} : { style }),
      ...(line.alert === true ? { role: "alert" } : {}),
      ...(line.status === true ? { role: "status" } : {}),
      ...(disclosure
        ? {
            role: "button",
            tabindex: "0",
            "aria-expanded": String(line.disclosure),
            "data-buffer-disclosure": line.id!,
          }
        : {}),
    },
  });
}

class MenuDescription extends WidgetType {
  private readonly text: string;

  constructor(text: string) {
    super();
    this.text = text;
  }

  eq(other: MenuDescription): boolean {
    return other.text === this.text;
  }

  toDOM(view: EditorView): HTMLElement {
    const element = view.dom.ownerDocument.createElement("div");
    element.className = MENU_DESCRIPTION;
    element.textContent = this.text;
    return element;
  }
}

class InlineButtonWidget extends WidgetType {
  private readonly label: string;

  constructor(label: string) {
    super();
    this.label = label;
  }

  eq(other: InlineButtonWidget): boolean {
    return other.label === this.label;
  }

  toDOM(view: EditorView): HTMLElement {
    const button = view.dom.ownerDocument.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.className = QUOTE_BUTTON;
    button.textContent = this.label;
    return button;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class ProgressBarWidget extends WidgetType {
  private readonly percent: number;

  constructor(percent: number) {
    super();
    this.percent = percent;
  }

  eq(other: ProgressBarWidget): boolean {
    return other.percent === this.percent;
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const bar = document.createElement("span");
    bar.className = PROGRESS_BAR;
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-label", "進捗");
    bar.setAttribute("aria-valuenow", String(this.percent));
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    const fill = document.createElement("span");
    fill.style.width = `${this.percent}%`;
    bar.appendChild(fill);
    return bar;
  }
}

class QuoteWidget extends WidgetType {
  private readonly kind: "button" | "stale";

  constructor(kind: "button" | "stale") {
    super();
    this.kind = kind;
  }

  eq(other: QuoteWidget): boolean {
    return other.kind === this.kind;
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    if (this.kind === "stale") {
      const span = document.createElement("span");
      span.className = QUOTE_STALE;
      span.textContent = "箇所が古くなっています";
      return span;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.className = QUOTE_BUTTON;
    button.textContent = "元の箇所へ";
    return button;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

function quoteHasButton(card: QuoteCardPart): boolean {
  return card.button;
}

function quoteDecorations(line: LineInfo, from: number, to: number): Range<Decoration>[] {
  const card = line.quoteCard;
  if (!card) return [];
  const located = card.quote.kind !== "conversation";
  const ranges: Range<Decoration>[] = [];
  if (card.part === "body") {
    if (located && line.text.startsWith("> "))
      ranges.push(Decoration.replace({}).range(from, from + 2));
  } else if (card.part === "head") {
    const label = located ? (stockLocation(card.quote) ?? "") : line.text;
    const end = line.text.startsWith(label) ? from + label.length : to;
    if (located && end > from)
      ranges.push(Decoration.mark({ class: QUOTE_SOURCE }).range(from, end));
    if (end < to) ranges.push(Decoration.replace({}).range(end, to));
    if (card.stale)
      ranges.push(Decoration.widget({ widget: new QuoteWidget("stale"), side: 1 }).range(to));
  }
  if (quoteHasButton(card))
    ranges.push(Decoration.widget({ widget: new QuoteWidget("button"), side: 2 }).range(to));
  return ranges;
}

type MenuState = { cursor: number; selected: [number, number] | null };

export function menuState(state: EditorState): MenuState {
  const { main } = state.selection;
  const cursor = state.doc.lineAt(main.head).number - 1;
  if (main.empty) return { cursor, selected: null };
  return {
    cursor,
    selected: [state.doc.lineAt(main.from).number - 1, state.doc.lineAt(main.to - 1).number - 1],
  };
}

function questionGroupIndex(group: string | undefined): string | null {
  const match = /^question:(\d+):/.exec(group ?? "");
  return match ? match[1] : null;
}

function plainLastRow(lines: LineInfo[], index: number): boolean {
  const current = questionGroupIndex(lines[index]?.group);
  if (current === null) return false;
  const next = lines[index + 1];
  return !(
    next?.kind === "menu" &&
    next.plain === true &&
    questionGroupIndex(next.group) === current
  );
}

function menuDecorations(
  state: EditorState,
  lines: LineInfo[],
  index: number,
  menu: MenuState,
  band: Band | null,
): Range<Decoration>[] {
  const line = lines[index];
  const run = menuRun(lines, index)!;
  const docLine = state.doc.line(index + 1);
  const spans = columnSpans(line);
  const [number, name] = spans;
  const ranges: Range<Decoration>[] = [];
  const cursor = menu.cursor >= run.start && menu.cursor < run.end ? menu.cursor : null;
  const at = (offset: number) => docLine.from + offset;
  if (line.plain === true) {
    const questionRow = questionGroupIndex(line.group) !== null;
    const extra = [MENU_PLAIN];
    if (cursor === index) extra.push(MENU_PLAIN_CURSOR);
    if (plainLastRow(lines, index)) extra.push(MENU_PLAIN_LAST);
    if (questionRow) extra.push(MENU_PLAIN_QUESTION);
    ranges.push(lineDecoration(lines, index, band, undefined, extra).range(docLine.from));
    if (number === undefined || name === undefined) return ranges;
    if (number.to > number.from)
      ranges.push(
        Decoration.mark({ class: MENU_PLAIN_NUMBER }).range(at(number.from), at(number.to)),
      );
    const nameClasses = [MENU_NAME, MENU_PLAIN_NAME];
    if (line.main === true) nameClasses.push(MENU_MAIN);
    if (line.danger === true) nameClasses.push(MENU_DANGER);
    if (line.done === true) nameClasses.push(MENU_DONE);
    if (name.to > name.from)
      ranges.push(
        Decoration.mark({ class: nameClasses.join(" ") }).range(at(name.from), at(name.to)),
      );
    const description = spans[2];
    if (description !== undefined && description.to > description.from) {
      if (questionRow) {
        const numberWidth = number.to - number.from;
        ranges.push(
          Decoration.mark({
            class: `${MENU_PLAIN_DESCRIPTION} ${MENU_PLAIN_DESCRIPTION_BLOCK}`,
            attributes: { style: `padding-left:calc(${numberWidth}ch + 1ch)` },
          }).range(at(description.from), at(description.to)),
        );
      } else
        ranges.push(
          Decoration.mark({ class: MENU_PLAIN_DESCRIPTION }).range(
            at(description.from),
            at(description.to),
          ),
        );
    }
    return ranges;
  }
  if (index === run.start)
    ranges.push(lineDecoration(lines, index, null, undefined).range(docLine.from));
  if (number === undefined || name === undefined) return ranges;
  const selected = menu.selected !== null && index >= menu.selected[0] && index <= menu.selected[1];
  const button = [MENU_BUTTON];
  if (line.main === true) button.push(MENU_BUTTON_MAIN);
  if (line.danger === true) button.push(MENU_BUTTON_DANGER);
  if (line.done === true && line.danger !== true) button.push(MENU_BUTTON_DONE);
  if (cursor === index) button.push(MENU_CURSOR);
  if (selected) button.push(MENU_SELECTED);
  const nameClasses = [MENU_NAME];
  if (line.main === true) nameClasses.push(MENU_MAIN);
  if (line.danger === true) nameClasses.push(MENU_DANGER);
  if (line.done === true) nameClasses.push(MENU_DONE);
  ranges.push(
    Decoration.mark({
      class: button.join(" "),
      ...(line.buttonRole === true
        ? {
            attributes: {
              role: "button",
              "aria-label": line.ariaLabel ?? line.cols?.[1] ?? line.text,
              ...(line.disabled === true ? { "aria-disabled": "true" } : {}),
            },
          }
        : {}),
    }).range(at(number.from), at(name.to)),
  );
  if (number.to > number.from)
    ranges.push(
      Decoration.mark({
        class: line.main === true ? `${MENU_NUMBER} ${MENU_MAIN}` : MENU_NUMBER,
      }).range(at(number.from), at(number.to)),
    );
  if (name.from > number.to)
    ranges.push(Decoration.mark({ class: MENU_GAP }).range(at(number.to), at(name.from)));
  if (name.to > name.from)
    ranges.push(
      Decoration.mark({ class: nameClasses.join(" ") }).range(at(name.from), at(name.to)),
    );
  const hiddenTo = index + 1 < run.end ? state.doc.line(index + 2).from : docLine.to;
  if (hiddenTo > at(name.to)) ranges.push(Decoration.replace({}).range(at(name.to), hiddenTo));
  const description = cursor === null ? undefined : lines[cursor].cols;
  if (index === run.end - 1 && description?.[2])
    ranges.push(
      Decoration.widget({
        widget: new MenuDescription(`${description[1]}: ${description[2]}`),
        block: true,
        side: 1,
      }).range(docLine.to),
    );
  return ranges;
}

type TextSpan = { from: number; to: number };

function clipSpan(span: TextSpan, length: number): TextSpan | null {
  const from = Math.max(0, Math.min(length, span.from));
  const to = Math.max(from, Math.min(length, span.to));
  return to > from ? { from, to } : null;
}

function withoutSpans(span: TextSpan, holes: readonly TextSpan[]): TextSpan[] {
  let pieces = [span];
  for (const hole of holes) {
    const next: TextSpan[] = [];
    for (const piece of pieces) {
      if (hole.to <= piece.from || hole.from >= piece.to) {
        next.push(piece);
        continue;
      }
      if (hole.from > piece.from) next.push({ from: piece.from, to: hole.from });
      if (hole.to < piece.to) next.push({ from: hole.to, to: piece.to });
    }
    pieces = next;
  }
  return pieces;
}

export function buildDecorations(
  state: EditorState,
  lines: LineInfo[],
  from: number,
  to: number,
  columns: ColumnDef[],
): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = [];
  let band = from === 0 ? null : bandOf(lines, from - 1);
  const menu = menuState(state);

  for (let index = from; index < to && index < lines.length; index += 1) {
    if (index + 1 > state.doc.lines) break;
    const line = lines[index];
    const docLine = state.doc.line(index + 1);
    const def = columns.find((column) => column.name === line.colDef);

    if (line.kind === "menu") {
      band = line.band ?? null;
      ranges.push(...menuDecorations(state, lines, index, menu, band));
      continue;
    }

    if (line.band !== undefined) {
      band = line.band;
    } else if (BOUNDARY.has(line.kind)) {
      band = null;
    }

    const images = imageRun(lines, index);
    if (images) {
      if (index === images.start)
        ranges.push(lineDecoration(lines, index, band, def).range(docLine.from));
      continue;
    }

    ranges.push(lineDecoration(lines, index, band, def).range(docLine.from));

    if (line.progressBar !== undefined)
      ranges.push(
        Decoration.widget({
          widget: new ProgressBarWidget(line.progressBar),
          block: true,
          side: 1,
        }).range(docLine.to),
      );

    ranges.push(...quoteDecorations(line, docLine.from, docLine.to));

    if (line.inlineButton !== undefined)
      ranges.push(
        Decoration.widget({
          widget: new InlineButtonWidget(line.inlineButton.label),
          side: 2,
        }).range(docLine.to),
      );

    const searchSpans =
      line.highlights && line.noHighlight !== true
        ? line.highlights
            .map((span) => clipSpan(span, docLine.length))
            .filter((span): span is TextSpan => span !== null)
        : [];
    const strongClass = line.kind === "add" ? ADD_STRONG : line.kind === "del" ? DEL_STRONG : null;
    if (strongClass !== null && line.diffRanges)
      for (const span of line.diffRanges) {
        const clipped = clipSpan(span, docLine.length);
        if (clipped === null) continue;
        for (const piece of withoutSpans(clipped, searchSpans))
          ranges.push(
            Decoration.mark({ class: strongClass }).range(
              docLine.from + piece.from,
              docLine.from + piece.to,
            ),
          );
      }
    for (const span of searchSpans)
      ranges.push(
        Decoration.mark({ class: SEARCH_HIGHLIGHT }).range(
          docLine.from + span.from,
          docLine.from + span.to,
        ),
      );

    if (line.kind === "output" && line.ansi)
      for (const span of line.ansi)
        if (span.to > span.from)
          ranges.push(
            Decoration.mark({ attributes: { style: span.style } }).range(
              docLine.from + span.from,
              docLine.from + Math.min(docLine.length, span.to),
            ),
          );

    if (line.kind === "tool" && line.text.startsWith(TOOL_RESULT_HEAD)) {
      const elbow = docLine.from + TOOL_RESULT_HEAD.length - 1;
      ranges.push(Decoration.mark({ class: TOOL_ELBOW }).range(elbow, elbow + 1));
    }

    const spans = columnSpans(line);
    spans.forEach((span, columnIndex) => {
      ranges.push(
        mark(docLine.from, span, columnClasses(def, columnIndex), columnStyle(def, columnIndex)),
      );
    });
  }

  return ranges;
}
