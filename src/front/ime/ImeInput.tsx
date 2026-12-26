import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { candidateWindowMaxHeight } from "../buffer/CompletionWindow";
import { eventKey } from "../buffer/keymap/notation";
import { CandidateWindow } from "./CandidateWindow";
import { attachFieldImeEvents, createFieldIme, type FieldIme } from "./field-ime";
import {
  imeKeyAction,
  imeWindowHints,
  type ImeBinding,
  type ImeInputHandle,
  type ImeRenderState,
  type ImeStatus,
} from "./input-ime";
import { ModeLabel } from "./ModeLabel";
import { placeModeLabel } from "./mode-label";

const emptyState: ImeRenderState = { status: "off", phase: "idle", window: null, preedit: [] };

export function ImeInput({
  ime,
  field,
  value,
  onChange,
  onCompositionStart,
  onCompositionEnd,
  readOnly = false,
  listId,
  selectedId,
  autoFocus = true,
  ref,
  onImeChange,
}: {
  ime?: ImeBinding;
  field: string;
  value: string;
  onChange: (value: string) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: (value: string) => void;
  readOnly?: boolean;
  listId: string;
  selectedId?: string;
  autoFocus?: boolean;
  ref?: Ref<ImeInputHandle>;
  onImeChange?: (state: { status: ImeStatus; preedit: boolean }) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
  const mirrorRef = useRef<HTMLSpanElement | null>(null);
  const lineRef = useRef<HTMLDivElement | null>(null);
  const candidateRef = useRef<HTMLDivElement | null>(null);
  const imeRef = useRef<FieldIme | null>(null);
  const disposedRef = useRef(false);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const bindingRef = useRef(ime);
  bindingRef.current = ime;
  const onImeChangeRef = useRef(onImeChange);
  onImeChangeRef.current = onImeChange;
  const previousStatusRef = useRef<ImeStatus | null>(null);
  const lastImeChangeRef = useRef<{ status: ImeStatus; preedit: boolean } | null>(null);
  const labelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const labelShownRef = useRef(false);
  const measureLabelRef = useRef<() => void>(() => {});
  const [state, setState] = useState<ImeRenderState>(emptyState);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [label, setLabel] = useState<ImeStatus | null>(null);

  const hideLabel = () => {
    if (labelTimerRef.current !== null) {
      clearTimeout(labelTimerRef.current);
      labelTimerRef.current = null;
    }
    labelShownRef.current = false;
    setLabel(null);
  };
  const showLabel = (status: ImeStatus) => {
    if (labelTimerRef.current !== null) clearTimeout(labelTimerRef.current);
    labelShownRef.current = true;
    setLabel(status);
    labelTimerRef.current = setTimeout(() => {
      labelTimerRef.current = null;
      labelShownRef.current = false;
      setLabel(null);
    }, 1000);
  };
  const handleChanged = (next: ImeRenderState) => {
    if (disposedRef.current) return;
    setState(next);
    const hasPreedit = next.preedit.length > 0;
    if (hasPreedit) {
      const input = inputRef.current;
      setAnchor(input?.selectionEnd ?? input?.value.length ?? 0);
    } else {
      setAnchor(null);
    }
    const previousStatus = previousStatusRef.current;
    previousStatusRef.current = next.status;
    const editable = !readOnlyRef.current && document.activeElement === inputRef.current;
    if (previousStatus !== null && previousStatus !== next.status) {
      if (editable) showLabel(next.status);
      else hideLabel();
    }
    const last = lastImeChangeRef.current;
    if (!last || last.status !== next.status || last.preedit !== hasPreedit) {
      lastImeChangeRef.current = { status: next.status, preedit: hasPreedit };
      onImeChangeRef.current?.({ status: next.status, preedit: hasPreedit });
    }
  };

  useLayoutEffect(() => {
    const input = inputRef.current;
    const binding = bindingRef.current;
    if (!input || !binding) return;
    disposedRef.current = false;
    const field = createFieldIme({
      element: input,
      engine: binding.engine,
      action: (keys) => binding.action(keys),
      notify: (message, kind) => binding.notify(message, kind),
      readOnly: () => readOnlyRef.current,
      focused: () => document.activeElement === inputRef.current,
      changed: handleChanged,
    });
    imeRef.current = field;
    const detach = attachFieldImeEvents(input, {
      commit: () => field.flush(),
      discard: () => field.discard(),
    });
    return () => {
      disposedRef.current = true;
      detach();
      field.dispose();
      imeRef.current = null;
      if (labelTimerRef.current !== null) {
        clearTimeout(labelTimerRef.current);
        labelTimerRef.current = null;
      }
      labelShownRef.current = false;
    };
  }, [ime?.engine]);

  useLayoutEffect(() => {
    if (!readOnly) return;
    hideLabel();
    imeRef.current?.discard();
  }, [readOnly]);

  const receiveKey = (event: KeyboardEvent) => {
    const field = imeRef.current;
    const input = inputRef.current;
    if (!field || !input) return false;
    if (event.isComposing || event.keyCode === 229) return false;
    if (readOnlyRef.current || document.activeElement !== input) return false;
    const token = eventKey(event);
    if (token === null) return false;
    if (token === "<Esc>" && field.status() !== "off" && !field.empty()) {
      field.discard();
      return true;
    }
    if (event.repeat && !field.empty() && bindingRef.current?.action(token) === "prompt.ime.commit")
      return true;
    if (token === "<Tab>" || token === "<S-Tab>") {
      const action = imeKeyAction(field.status(), field.phase(), bindingRef.current?.action(token));
      if (action) return field.receive(event, token);
      if (!field.empty()) field.discard();
      return false;
    }
    return field.receive(event, token);
  };

  useImperativeHandle(
    ref,
    () => ({
      focus: () => inputRef.current?.focus(),
      receiveKey: (event) => receiveKey(event),
      flush: () => imeRef.current?.flush(),
      cancel: () => imeRef.current?.discard(),
      empty: () => imeRef.current?.empty() ?? true,
    }),
    [],
  );

  const placeCandidateElement = () => {
    const element = candidateRef.current;
    const input = inputRef.current;
    if (!element || !input) return;
    const rect = input.getBoundingClientRect();
    const height = element.getBoundingClientRect().height || candidateWindowMaxHeight;
    const above = rect.bottom + 1 + height > window.innerHeight;
    element.style.left = "0px";
    element.style.width = "100%";
    element.style.top = above ? "" : "calc(100% + 1px)";
    element.style.bottom = above ? "calc(100% + 1px)" : "";
    element.style.visibility = "visible";
  };

  const placeCandidate = (element: HTMLDivElement | null) => {
    candidateRef.current = element;
    if (element) placeCandidateElement();
  };

  useLayoutEffect(() => {
    if (!state.window) return;
    const place = () => placeCandidateElement();
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [state.window, value]);

  useLayoutEffect(() => {
    if (!label) return;
    const measure = () => {
      const labelElement = labelRef.current;
      const frameElement = frameRef.current;
      const inputElement = inputRef.current;
      const mirror = mirrorRef.current;
      if (!labelElement || !frameElement || !inputElement || !mirror) return;
      const selectionEnd = inputElement.selectionEnd ?? inputElement.value.length;
      mirror.textContent = inputElement.value.slice(0, selectionEnd);
      const mirrorWidth = mirror.getBoundingClientRect().width;
      const style = getComputedStyle(inputElement);
      const padLeft = Number.parseFloat(style.paddingLeft) || 0;
      const borderLeft = Number.parseFloat(style.borderLeftWidth) || 0;
      const padTop = Number.parseFloat(style.paddingTop) || 0;
      const borderTop = Number.parseFloat(style.borderTopWidth) || 0;
      const lineHeight = Number.parseFloat(style.lineHeight) || 20;
      const rect = inputElement.getBoundingClientRect();
      const caretX = rect.left + borderLeft + padLeft + mirrorWidth - inputElement.scrollLeft;
      const textTop = rect.top + borderTop + padTop;
      const cursor = {
        left: caretX,
        right: caretX + 1,
        top: textTop,
        bottom: textTop + lineHeight,
      };
      const bounds = frameElement.getBoundingClientRect();
      const inner = {
        left: bounds.left + frameElement.clientLeft,
        top: bounds.top + frameElement.clientTop,
        right: bounds.left + frameElement.clientLeft + frameElement.clientWidth,
        bottom: bounds.top + frameElement.clientTop + frameElement.clientHeight,
      };
      const size = labelElement.getBoundingClientRect();
      const placed = placeModeLabel(cursor, inner, { width: size.width, height: size.height });
      labelElement.style.left = `${placed.left - inner.left}px`;
      labelElement.style.top = `${placed.top - inner.top}px`;
      labelElement.style.visibility = "visible";
    };
    measureLabelRef.current = measure;
    measure();
    window.addEventListener("resize", measure);
    inputRef.current?.addEventListener("scroll", measure);
    return () => {
      measureLabelRef.current = () => {};
      window.removeEventListener("resize", measure);
      inputRef.current?.removeEventListener("scroll", measure);
    };
  }, [label, state, value]);

  const syncScroll = () => {
    const input = inputRef.current;
    const line = lineRef.current;
    if (input && line) line.style.transform = `translateX(${-input.scrollLeft}px)`;
  };

  useLayoutEffect(() => {
    syncScroll();
  }, [state.preedit, value]);

  const hasPreedit = state.preedit.length > 0;
  const cursorPos = Math.min(anchor ?? value.length, value.length);
  const before = hasPreedit ? value.slice(0, cursorPos) : "";
  const after = hasPreedit ? value.slice(cursorPos) : "";

  return (
    <div ref={frameRef} className="relative shrink-0 border-b border-line px-3 pb-3 pt-6">
      <div className="relative">
        <input
          ref={inputRef}
          data-1p-ignore=""
          autoFocus={autoFocus}
          role="combobox"
          aria-label={field}
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={selectedId}
          autoComplete="off"
          spellCheck={false}
          value={value}
          readOnly={readOnly}
          placeholder={field}
          onChange={(event) => onChange(event.target.value)}
          onCompositionStart={() => {
            onCompositionStart?.();
            imeRef.current?.flush();
          }}
          onCompositionEnd={(event) => onCompositionEnd?.(event.currentTarget.value)}
          onBlur={() => hideLabel()}
          onSelect={() => measureLabelRef.current()}
          onScroll={() => {
            syncScroll();
            measureLabelRef.current();
          }}
          className={`w-full rounded-md border border-accent bg-surface px-2.5 py-1.5 text-[13px] leading-5 outline-none ${hasPreedit ? "text-transparent caret-accent placeholder:text-transparent" : ""}`}
        />
        <span
          ref={mirrorRef}
          aria-hidden="true"
          className="pointer-events-none invisible absolute top-0 left-0 whitespace-pre text-[13px] leading-5"
        />
        {hasPreedit ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-hidden rounded-md border border-transparent px-2.5 py-1.5 text-[13px] leading-5"
          >
            <div ref={lineRef} data-ime-preedit="" className="whitespace-nowrap">
              <span>{before}</span>
              <span className="underline decoration-2 underline-offset-2">
                {state.preedit.map((part, index) => (
                  <span key={index} className={part.focus ? "bg-sel text-accent" : undefined}>
                    {part.text}
                  </span>
                ))}
              </span>
              <span>{after}</span>
            </div>
          </div>
        ) : null}
        {state.window ? (
          <CandidateWindow
            model={state.window}
            keys={imeWindowHints(ime ? ime.entries() : [], state.window)}
            place={placeCandidate}
            pick={(index) => imeRef.current?.select(index)}
          />
        ) : null}
      </div>
      {label ? <ModeLabel status={label} elementRef={labelRef} /> : null}
    </div>
  );
}
