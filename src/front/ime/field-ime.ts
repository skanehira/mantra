import type { ImeEngine } from "./engine";
import { createInputIme, type ImePhase, type ImeRenderState, type ImeStatus } from "./input-ime";

export type FieldIme = {
  receive: (event: KeyboardEvent, token: string | null) => boolean;
  flush: () => void;
  discard: () => void;
  empty: () => boolean;
  status: () => ImeStatus;
  phase: () => ImePhase;
  select: (index: number) => void;
  dispose: () => void;
};

export function createFieldIme({
  element,
  engine,
  action,
  notify,
  readOnly,
  focused,
  changed,
}: {
  element: HTMLInputElement;
  engine: ImeEngine;
  action: (keys: string) => string | undefined;
  notify: (message: string, kind: "error" | "info") => void;
  readOnly: () => boolean;
  focused: () => boolean;
  changed: (state: ImeRenderState) => void;
}): FieldIme {
  const insert = (text: string) => {
    if (!text) return;
    const start = element.selectionStart ?? element.value.length;
    const end = element.selectionEnd ?? start;
    const next = element.value.slice(0, start) + text + element.value.slice(end);
    const cursor = start + text.length;
    Reflect.set(HTMLInputElement.prototype, "value", next, element);
    element.setSelectionRange(cursor, cursor);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const input = createInputIme({
    engine,
    action,
    notify,
    canReceive: () => !readOnly() && focused(),
    insert,
    render: changed,
  });
  return {
    receive: (event, token) => input.receive(event, token),
    flush: input.flush,
    discard: input.discard,
    empty: input.empty,
    status: input.status,
    phase: input.phase,
    select: input.select,
    dispose: input.dispose,
  };
}

export function attachFieldImeEvents(
  element: HTMLInputElement,
  handlers: { commit: () => void; discard: () => void },
): () => void {
  const commit = () => handlers.commit();
  const discard = () => handlers.discard();
  element.addEventListener("mousedown", commit);
  element.addEventListener("paste", commit);
  element.addEventListener("blur", discard);
  return () => {
    element.removeEventListener("mousedown", commit);
    element.removeEventListener("paste", commit);
    element.removeEventListener("blur", discard);
  };
}
