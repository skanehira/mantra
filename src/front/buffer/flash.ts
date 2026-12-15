import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { QUOTE_FLASH } from "./theme";

export type FlashRange = { from: number; to: number };

export const QUOTE_FLASH_MS = 1500;

export const setFlash = StateEffect.define<FlashRange | null>();

const flashLine = Decoration.line({ class: QUOTE_FLASH });

export const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setFlash)) continue;
      const range = effect.value;
      const last = tr.state.doc.lines;
      next =
        range === null
          ? Decoration.none
          : Decoration.set(
              Array.from(
                { length: Math.max(0, range.to - range.from + 1) },
                (_, offset) => range.from + offset + 1,
              )
                .filter((number) => number >= 1 && number <= last)
                .map((number) => flashLine.range(tr.state.doc.line(number).from)),
            );
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});
