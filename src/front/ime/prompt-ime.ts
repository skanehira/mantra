import {
  StateEffect,
  StateField,
  type Extension,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { ImeEngine } from "./engine";
import {
  createInputIme,
  type ImePhase,
  type ImeRenderState,
  type ImeStatus,
  type InputIme,
} from "./input-ime";
import type { PreeditPart } from "./session";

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
    preedit.setAttribute("aria-hidden", "true");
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
  EditorView.editorAttributes.of((view) => ({
    class: view.state.field(preeditField).preedit ? "cm-ime-has-preedit" : "",
  })),
];

export function withoutLineBreaks(
  transaction: Transaction,
): TransactionSpec | readonly TransactionSpec[] {
  if (!transaction.docChanged) return transaction;
  const breaks = [...transaction.newDoc.toString().matchAll(/[\r\n]/g)];
  if (!breaks.length) return transaction;
  return [
    transaction,
    { changes: breaks.map(({ index }) => ({ from: index, to: index + 1 })), sequential: true },
  ];
}

export type ImeHostOptions = {
  view: EditorView;
  engine: ImeEngine;
  action: (keys: string) => string | undefined;
  notify: (message: string, kind: "error" | "info") => void;
  canReceive: () => boolean;
  focusOut: "commit" | "discard";
  handlePrintable?: (char: string, state: { status: ImeStatus; empty: boolean }) => boolean;
  preeditChanged?: () => void;
  changed: (state: ImeRenderState) => void;
};

export type ImeHost = {
  receive: (event: KeyboardEvent, token: string | null) => boolean;
  flush: () => void;
  discard: () => void;
  select: (index: number) => void;
  empty: () => boolean;
  status: () => ImeStatus;
  phase: () => ImePhase;
  dispose: () => void;
};

export function createImeHost(host: ImeHostOptions): ImeHost {
  const { view, engine } = host;
  const insert = (text: string) => {
    if (!text) return;
    view.dispatch({ ...view.state.replaceSelection(text), scrollIntoView: true });
  };
  const input: InputIme = createInputIme({
    engine,
    action: host.action,
    notify: host.notify,
    canReceive: host.canReceive,
    insert,
    render: (state) => {
      const parts = state.preedit;
      const at = view.state.selection.main.head;
      view.dispatch({ effects: setPreedit.of(parts.length ? { at, parts } : null) });
      host.preeditChanged?.();
      host.changed(state);
    },
    ...(host.handlePrintable ? { handlePrintable: host.handlePrintable } : {}),
  });
  const commit = () => input.flush();
  const discard = () => input.discard();
  const onMouseDown = () => commit();
  const onCompositionStart = () => commit();
  const onPaste = () => commit();
  const onFocusOut = () => {
    if (host.focusOut === "commit") commit();
    else discard();
  };
  view.contentDOM.addEventListener("mousedown", onMouseDown, true);
  view.contentDOM.addEventListener("compositionstart", onCompositionStart, true);
  view.dom.addEventListener("paste", onPaste, true);
  view.dom.addEventListener("focusout", onFocusOut);
  return {
    receive: (event, token) => input.receive(event, token),
    flush: input.flush,
    discard: input.discard,
    select: input.select,
    empty: input.empty,
    status: input.status,
    phase: input.phase,
    dispose() {
      view.contentDOM.removeEventListener("mousedown", onMouseDown, true);
      view.contentDOM.removeEventListener("compositionstart", onCompositionStart, true);
      view.dom.removeEventListener("paste", onPaste, true);
      view.dom.removeEventListener("focusout", onFocusOut);
      input.dispose();
    },
  };
}
