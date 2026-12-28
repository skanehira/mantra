import { foldField } from "../lib/files/markdown-decorations";
import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet, WidgetType } from "@codemirror/view";
import type { LineInfo } from "./line";
import { strongestSymbol } from "../lib/stock/marks";
import { bandOf } from "./band";
import { bufferField } from "./state";
import { LINE_MARK, LINE_MARK_WIDGET } from "./theme";

export type BufferMarks = {
  read(lines: readonly LineInfo[]): ReadonlyMap<number, string>;
  subscribe(listener: () => void): () => void;
};

export function headingLines(state: EditorState, index: number) {
  const layout = state.field(foldField, false);
  const fold = layout?.headings.get(index) ?? layout?.hidden.get(index);
  if (!fold || index > fold.heading) return [index];
  return Array.from({ length: fold.heading - fold.start + 1 }, (_, offset) => fold.start + offset);
}

export const refreshMarks = StateEffect.define<null>();

export function markField(marks: BufferMarks) {
  return StateField.define<ReadonlyMap<number, string>>({
    create: (state) => marks.read(state.field(bufferField).lines),
    update: (value, transaction) => {
      const lines = transaction.state.field(bufferField).lines;
      return lines !== transaction.startState.field(bufferField).lines ||
        transaction.effects.some((effect) => effect.is(refreshMarks))
        ? marks.read(lines)
        : value;
    },
  });
}

class MarkWidget extends WidgetType {
  private readonly mark: string;

  constructor(mark: string) {
    super();
    this.mark = mark;
  }

  eq(other: MarkWidget): boolean {
    return other.mark === this.mark;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = view.dom.ownerDocument.createElement("span");
    span.className = LINE_MARK_WIDGET;
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.mark;
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function markOverlay(state: EditorState, marks: ReadonlyMap<number, string>): DecorationSet {
  if (marks.size === 0) return Decoration.none;
  const layout = state.field(foldField, false);
  const lines = state.field(bufferField).lines;
  const grouped = new Map<number, string[]>();
  for (const [index, symbol] of marks) {
    if (index < 0 || index >= state.doc.lines) continue;
    let target = index;
    const fold = layout?.hidden.get(index);
    if (fold) {
      if (index < fold.heading) target = fold.heading;
      else continue;
    }
    grouped.set(target, [...(grouped.get(target) ?? []), symbol]);
  }
  const ranges = [];
  for (const [index, symbols] of grouped) {
    const mark = strongestSymbol(symbols);
    if (mark === undefined) continue;
    const line = state.doc.line(index + 1);
    ranges.push(
      Decoration.line({
        class: LINE_MARK,
        attributes: { "data-mark": mark },
      }).range(line.from),
    );
    const info = lines[index];
    if (info?.quoteCard !== undefined && bandOf(lines, index) === "you")
      ranges.push(Decoration.widget({ widget: new MarkWidget(mark), side: 1 }).range(line.from));
  }
  return Decoration.set(ranges, true);
}

export function markOverlayField(field: StateField<ReadonlyMap<number, string>>) {
  return StateField.define<DecorationSet>({
    create: (state) => markOverlay(state, state.field(field)),
    update: (value, transaction) => {
      const marks = transaction.state.field(field, false);
      if (marks === undefined) return value;
      const previous = transaction.startState.field(field, false);
      if (
        marks === previous &&
        transaction.state.field(bufferField).lines ===
          transaction.startState.field(bufferField).lines &&
        transaction.state.field(foldField, false) === transaction.startState.field(foldField, false)
      )
        return value;
      return markOverlay(transaction.state, marks);
    },
    provide: (overlay) => EditorView.decorations.from(overlay),
  });
}
