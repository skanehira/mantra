import {
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
} from "react";
import {
  acceptCompletion,
  completionShown,
  findCompletionWord,
  shownCompletionItems,
  type CompletionAnswer,
  type CompletionItem,
  type CompletionSpec,
  type CompletionWord,
} from "../buffer/completion-window";
import { loadingFiles } from "../lib/conversation/completion";

type Panel = { word: CompletionWord; name: string; answer: CompletionAnswer };

export function fitPromptToViewport(element: HTMLDivElement | null) {
  const view = element?.ownerDocument.defaultView;
  const viewport = view?.visualViewport;
  if (!element || !view || !viewport) return;
  const fit = () => {
    const gap = view.innerHeight - viewport.height - viewport.offsetTop;
    element.style.marginBottom = `${Math.max(0, gap)}px`;
    element.style.setProperty("--prompt-top", `${viewport.offsetTop}px`);
  };
  fit();
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  return () => {
    viewport.removeEventListener("resize", fit);
    viewport.removeEventListener("scroll", fit);
  };
}

function observePrompt(spec: CompletionSpec) {
  const skill = spec.sources.find((source) => "char" in source && source.char === "/");
  let field: HTMLTextAreaElement | null = null;
  let text = "";
  let cursor = -1;
  let composing = false;
  let dismissed = false;
  let pressed: HTMLButtonElement | null | undefined;
  let pending: ReturnType<typeof acceptCompletion> | null = null;
  let state: { panel: Panel | null; skills?: CompletionAnswer } = { panel: null };
  let notify = () => {};
  const update = (panel: Panel | null) => {
    state = { ...state, panel };
    notify();
  };
  const query = (word: CompletionWord) => {
    const source = spec.sources[word.index];
    const answer = source.query(word.query);
    update({ word, name: source.name, answer });
  };
  const track = (input: HTMLTextAreaElement | null) => {
    if (input && composing && dismissed) return;
    if (input && pending) {
      if (input.value === pending.text) input.setSelectionRange(pending.cursor, pending.cursor);
      pending = null;
    }
    const current =
      input &&
      input.ownerDocument.activeElement === input &&
      !composing &&
      input.selectionStart === input.selectionEnd
        ? input
        : null;
    const value = current?.value ?? "";
    const at = current?.selectionStart ?? -1;
    if (field === current && text === value && cursor === at) return;
    dismissed = false;
    if (pressed) pressed = null;
    field = current;
    text = value;
    cursor = at;
    const word = current && findCompletionWord(value, at, spec.sources);
    if (word) query(word);
    else if (state.panel) update(null);
  };
  const subscribe = (listener: () => void) => {
    notify = listener;
    const stop = spec.subscribe(() => {
      state = { ...state, skills: skill?.query("") };
      const { panel } = state;
      if (panel && (spec.sources[panel.word.index] === skill || panel.answer === loadingFiles))
        query(panel.word);
      else notify();
    });
    state = { ...state, skills: skill?.query("") };
    return () => {
      notify = () => {};
      stop();
    };
  };
  return {
    snapshot: () => state,
    subscribe,
    track,
    compose(active: boolean, input: HTMLTextAreaElement) {
      composing = active;
      track(input);
    },
    press(this: void, event: PointerEvent<HTMLButtonElement>) {
      event.preventDefault();
      pressed = event.currentTarget;
    },
    cancel(this: void) {
      if (pressed) pressed = null;
    },
    choose(
      target: HTMLButtonElement,
      panel: Panel,
      item: CompletionItem,
      edit: (text: string) => void,
    ) {
      track(field);
      const valid = pressed === undefined || pressed === target;
      pressed = undefined;
      if (!valid || !field || state.panel !== panel) return;
      pending = acceptCompletion(text, panel.word, item.insert, item.continues);
      edit(pending.text);
    },
    close(this: void) {
      dismissed = true;
      update(null);
    },
  };
}

export function usePromptCompletion(
  spec: CompletionSpec,
  edit: (text: string) => void,
  active: boolean,
  takeFocus?: () => boolean,
) {
  const [prompt] = useState(() => observePrompt(spec));
  const { panel, skills } = useSyncExternalStore(prompt.subscribe, prompt.snapshot);
  const track = (event: SyntheticEvent<HTMLTextAreaElement>) =>
    prompt.track(active ? event.currentTarget : null);
  const input = {
    ref: (element: HTMLTextAreaElement | null) => {
      if (!element) return;
      if (takeFocus?.()) element.focus();
      prompt.track(active ? element : null);
    },
    onFocus: track,
    onSelect: track,
    onBlur: () => prompt.track(null),
    onCompositionStart: (event: SyntheticEvent<HTMLTextAreaElement>) =>
      prompt.compose(true, event.currentTarget),
    onCompositionEnd: (event: SyntheticEvent<HTMLTextAreaElement>) =>
      prompt.compose(false, event.currentTarget),
    onChange: (event: SyntheticEvent<HTMLTextAreaElement>) => edit(event.currentTarget.value),
  };
  const answer = panel?.answer;
  const shown = answer?.kind === "items" ? shownCompletionItems(answer.items) : null;
  const keepFocus = (event: MouseEvent) => event.preventDefault();
  return {
    input,
    skills,
    panel:
      active && panel && completionShown(panel.answer) ? (
        <div
          role="group"
          aria-label="補完の候補"
          className={`flex min-h-[46px] flex-col overflow-hidden rounded-lg border border-line bg-surface compact-prompt:max-h-[max(46px,30cqh)] inline-prompt:h-[46px] inline-prompt:flex-1 ${shown ? "min-h-[90px] compact-prompt:min-h-[46px] compact-prompt:flex-row" : ""}`}
          onMouseDown={keepFocus}
        >
          <div
            className={`flex min-h-11 items-center justify-between overflow-y-auto bg-raised pl-3 text-[13px] ${shown ? "compact-prompt:contents" : ""}`}
          >
            {answer?.kind === "message" ? (
              <span
                role="status"
                className="max-h-[max(2.75rem,30cqh)] overflow-y-auto break-all text-muted"
              >
                {answer.text}
              </span>
            ) : (
              <span className="max-h-11 overflow-y-auto font-bold compact-prompt:max-h-[max(2.75rem,30cqh-2px)] compact-prompt:max-w-1/3 compact-prompt:bg-raised compact-prompt:p-2 inline-prompt:p-1">
                {panel.name}
                <span className="ml-2 font-normal text-muted">{shown?.count}</span>
                {answer?.note ? (
                  <span className="ml-2 font-normal text-muted">{answer.note}</span>
                ) : null}
              </span>
            )}
            <button
              type="button"
              aria-label="候補を閉じる"
              className="order-last h-11 w-11 shrink-0 text-xl text-muted"
              onPointerDown={keepFocus}
              onClick={prompt.close}
            >
              ×
            </button>
          </div>
          {shown ? (
            <div
              className="max-h-[min(168px,30cqh)] min-h-11 overflow-y-auto overscroll-contain compact-prompt:flex-1 inline-prompt:min-w-11"
              onScroll={prompt.cancel}
            >
              {shown.items.map((item, index) => (
                <button
                  type="button"
                  key={JSON.stringify([index, item])}
                  aria-label={item.label}
                  aria-description={item.description.split("\n", 1)[0] || undefined}
                  className="block min-h-11 w-full border-t border-line px-3 py-1.5 text-left inline-prompt:px-1 inline-prompt:py-0 active:bg-sel"
                  onPointerDown={prompt.press}
                  onPointerCancel={prompt.cancel}
                  onClick={(event) => prompt.choose(event.currentTarget, panel, item, edit)}
                >
                  <span className="block font-mono text-[14px] leading-5 break-all text-accent">
                    {item.label}
                  </span>
                  {item.description ? (
                    <span className="block truncate text-[12px] leading-5 text-muted">
                      {item.description.split("\n", 1)[0]}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null,
  };
}
