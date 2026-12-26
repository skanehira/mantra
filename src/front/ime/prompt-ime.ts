import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { ImeEngine } from "./engine";
import { createInputIme, type ImePhase, type ImeStatus, type InputIme } from "./input-ime";
import type { CandidateWindowModel, PreeditPart } from "./session";

type Preedit = { at: number; parts: PreeditPart[] } | null;

const setPreedit = StateEffect.define<Preedit>();

class PreeditWidget extends WidgetType {
  private readonly parts: PreeditPart[];
  constructor(parts: PreeditPart[]) {
    super();
    this.parts = parts;
  }
  eq(other: PreeditWidget): boolean {
    return (
      other.parts.length === this.parts.length &&
      other.parts.every(
        (part, index) =>
          part.text === this.parts[index].text && part.focus === this.parts[index].focus,
      )
    );
  }
  toDOM(): HTMLElement {
    const preedit = document.createElement("span");
    preedit.className = "cm-ime-preedit";
    for (const part of this.parts) {
      const segment = document.createElement("span");
      segment.textContent = part.text;
      if (part.focus) segment.className = "cm-ime-focus bg-sel text-accent";
      preedit.append(segment);
    }
    return preedit;
  }
}

const preeditField = StateField.define<{ preedit: Preedit; decorations: DecorationSet }>({
  create: () => ({ preedit: null, decorations: Decoration.none }),
  update(value, transaction) {
    let preedit = value.preedit && {
      ...value.preedit,
      at: transaction.changes.mapPos(value.preedit.at),
    };
    for (const effect of transaction.effects) if (effect.is(setPreedit)) preedit = effect.value;
    if (preedit === value.preedit) return value;
    return {
      preedit,
      decorations: preedit
        ? Decoration.set([
            Decoration.widget({ widget: new PreeditWidget(preedit.parts), side: -1 }).range(
              preedit.at,
            ),
          ])
        : Decoration.none,
    };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

export const promptImeExtension: Extension = [
  preeditField,
  EditorView.theme({ ".cm-ime-preedit": { textDecoration: "underline" } }),
];

export type PromptImeHost = {
  view: EditorView;
  engine: ImeEngine;
  action: (keys: string) => string | undefined;
  insertMode: () => boolean;
  notify: (message: string, kind: "error" | "info") => void;
  changed: (status: ImeStatus, window: CandidateWindowModel | null, phase: ImePhase) => void;
};

export type PromptIme = {
  receive: (event: KeyboardEvent, token: string | null) => boolean;
  flush: () => void;
  select: (index: number) => void;
  empty: () => boolean;
  dispose: () => void;
};

function inLeadingSlashWord(doc: string, head: number): boolean {
  if (!doc.startsWith("/") || head <= 0) return false;
  const end = doc.slice(1).search(/\s/);
  return head <= (end < 0 ? doc.length : end + 1);
}

export function createPromptIme(host: PromptImeHost): PromptIme {
  const { view, engine } = host;
  const insert = (text: string) => {
    if (!text) return;
    view.dispatch({ ...view.state.replaceSelection(text), scrollIntoView: true });
  };
  const input: InputIme = createInputIme({
    engine,
    action: host.action,
    notify: host.notify,
    canReceive: host.insertMode,
    insert,
    render: (state) => {
      const parts = state.preedit;
      const at = view.state.selection.main.head;
      view.dispatch({ effects: setPreedit.of(parts.length ? { at, parts } : null) });
      host.changed(state.status, state.window, state.phase);
    },
    handlePrintable: (char, state) => {
      const { ranges, main } = view.state.selection;
      const single = ranges.length === 1 && main.empty;
      if (char === "/" && state.status === "on" && state.empty && single && main.head === 0) {
        insert("/");
        return true;
      }
      if (
        state.status === "on" &&
        state.empty &&
        single &&
        inLeadingSlashWord(view.state.doc.toString(), main.head)
      ) {
        insert(char);
        return true;
      }
      return false;
    },
  });
  const onMouseDown = () => input.flush();
  const onBlur = () => input.flush();
  view.contentDOM.addEventListener("mousedown", onMouseDown, true);
  view.contentDOM.addEventListener("compositionstart", onBlur, true);
  view.dom.addEventListener("paste", onBlur, true);
  view.dom.addEventListener("focusout", onBlur);
  return {
    receive: (event, token) => input.receive(event, token),
    flush: input.flush,
    select: input.select,
    empty: input.empty,
    dispose() {
      view.contentDOM.removeEventListener("mousedown", onMouseDown, true);
      view.contentDOM.removeEventListener("compositionstart", onBlur, true);
      view.dom.removeEventListener("paste", onBlur, true);
      view.dom.removeEventListener("focusout", onBlur);
      input.dispose();
    },
  };
}
