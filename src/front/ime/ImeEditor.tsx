import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, drawSelection, keymap, placeholder, runScopeHandlers } from "@codemirror/view";
import { defaultKeymap, history } from "@codemirror/commands";
import { candidateWindowMaxHeight, drawCandidateWindow } from "../buffer/CompletionWindow";
import { placeCandidateWindow } from "../buffer/completion-window";
import { eventKey } from "../buffer/keymap/notation";
import { CandidateWindow } from "./CandidateWindow";
import { ModeLabel } from "./ModeLabel";
import { placeModeLabel } from "./mode-label";
import {
  imeKeyAction,
  imeWindowHints,
  type ImeBinding,
  type ImeEditorHandle,
  type ImePhase,
  type ImeRenderState,
  type ImeStatus,
} from "./input-ime";
import { createImeHost, promptImeExtension, withoutLineBreaks, type ImeHost } from "./prompt-ime";
import type { CandidateWindowModel } from "./session";

const emptyState: ImeRenderState = { status: "off", phase: "idle", window: null, preedit: [] };

const searchTheme = EditorView.theme({
  "&": {
    width: "100%",
    borderRadius: "6px",
    border: "1px solid var(--color-accent)",
    backgroundColor: "var(--color-surface)",
    fontSize: "13px",
    lineHeight: "20px",
    outline: "none",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    overflowX: "hidden",
    overflowY: "hidden",
    fontFamily: "inherit",
    lineHeight: "20px",
  },
  ".cm-content": {
    padding: "6px 10px",
    whiteSpace: "pre",
    caretColor: "var(--color-accent)",
  },
  ".cm-line": { padding: "0" },
  ".cm-ime-preedit": { whiteSpace: "nowrap" },
  "&.cm-ime-has-preedit .cm-placeholder": { display: "none" },
  ".cm-placeholder": { color: "var(--color-muted)" },
  ".cm-cursor": { borderLeftColor: "var(--color-accent)" },
  ".cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--color-sel) !important",
  },
});

export type ImeEditorImeState = {
  status: ImeStatus;
  phase: ImePhase;
  window: CandidateWindowModel | null;
  preedit: boolean;
};

export type ImeEditorHost = {
  view: EditorView;
  receiveIme: (event: KeyboardEvent, token: string | null) => boolean;
  flush: () => void;
  discard: () => void;
  empty: () => boolean;
  status: () => ImeStatus;
  phase: () => ImePhase;
  hideLabel: () => void;
};

type BaseProps = {
  ime?: ImeBinding;
  value: string;
  onChange: (value: string) => void;
  onCompositionStart?: () => void;
  onCompositionEnd?: (value: string) => void;
  readOnly?: boolean;
  autoFocus?: boolean;
  ref?: Ref<ImeEditorHandle>;
  onImeChange?: (state: ImeEditorImeState) => void;
};

export type SearchImeEditorProps = BaseProps & {
  variant: "search";
  field: string;
  listId: string;
  selectedId?: string;
};

export type PromptImeEditorProps = BaseProps & {
  variant: "prompt";
  extensions?: Extension[];
  canReceiveIme?: (view: EditorView) => boolean;
  handlePrintable?: (
    char: string,
    state: { status: ImeStatus; empty: boolean },
    view: EditorView,
  ) => boolean;
  labelAllowed?: (view: EditorView) => boolean;
  keyDown?: (event: KeyboardEvent, host: ImeEditorHost) => boolean;
  onView?: (view: EditorView, host: ImeEditorHost) => (() => void) | void;
};

export type ImeEditorProps = SearchImeEditorProps | PromptImeEditorProps;

function searchContentAttributes(props: SearchImeEditorProps) {
  return {
    role: "combobox",
    "aria-label": props.field,
    "aria-expanded": "true",
    "aria-controls": props.listId,
    ...(props.selectedId ? { "aria-activedescendant": props.selectedId } : {}),
    "aria-multiline": "false",
    spellcheck: "false",
    "data-1p-ignore": "",
  };
}

export function ImeEditor(props: ImeEditorProps) {
  const { ref } = props;
  const search = props.variant === "search";
  const propsRef = useRef(props);
  propsRef.current = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
  const candidateRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const imeHostRef = useRef<ImeHost | null>(null);
  const disposedRef = useRef(false);
  const readOnlyRef = useRef(props.readOnly ?? false);
  readOnlyRef.current = props.readOnly ?? false;
  const previousStatusRef = useRef<ImeStatus | null>(null);
  const labelShownRef = useRef(false);
  const labelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const externalChangeRef = useRef(false);
  const lastValueRef = useRef(props.value);
  const measureLabelRef = useRef<() => void>(() => {});
  const measureCandidateRef = useRef<() => void>(() => {});
  const keepCursorVisibleRef = useRef<() => void>(() => {});

  const [compartments] = useState(() => ({
    readOnly: new Compartment(),
    attrs: new Compartment(),
  }));
  const [state, setState] = useState<ImeRenderState>(emptyState);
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
      if (!disposedRef.current) setLabel(null);
    }, 1000);
  };
  const labelCanShow = () => {
    const view = viewRef.current;
    if (!view || readOnlyRef.current) return false;
    const current = propsRef.current;
    if (current.variant === "search") return document.activeElement === view.contentDOM;
    return current.labelAllowed ? current.labelAllowed(view) : true;
  };
  const handleImeChanged = (next: ImeRenderState) => {
    if (disposedRef.current) return;
    setState(next);
    const previous = previousStatusRef.current;
    previousStatusRef.current = next.status;
    if (previous !== null && previous !== next.status) {
      if (labelCanShow()) showLabel(next.status);
      else hideLabel();
    }
    propsRef.current.onImeChange?.({
      status: next.status,
      phase: next.phase,
      window: next.window,
      preedit: next.preedit.length > 0,
    });
  };
  const receiveKey = (event: KeyboardEvent): boolean => {
    const imeHost = imeHostRef.current;
    const view = viewRef.current;
    if (!imeHost || !view) return false;
    if (event.isComposing || event.keyCode === 229) return false;
    const token = eventKey(event);
    if (token === null) return false;
    if (propsRef.current.variant === "prompt") return imeHost.receive(event, token);
    if (readOnlyRef.current || document.activeElement !== view.contentDOM) return false;
    if (token === "<Esc>" && imeHost.status() !== "off" && !imeHost.empty()) {
      imeHost.discard();
      return true;
    }
    const action = propsRef.current.ime?.action(token);
    if (event.repeat && !imeHost.empty() && action === "prompt.ime.commit") return true;
    if (token === "<Tab>" || token === "<S-Tab>") {
      if (imeKeyAction(imeHost.status(), imeHost.phase(), action))
        return imeHost.receive(event, token);
      if (!imeHost.empty()) imeHost.discard();
      return false;
    }
    return imeHost.receive(event, token);
  };

  const editKey = (event: KeyboardEvent): boolean => {
    const view = viewRef.current;
    if (!view || readOnlyRef.current) return false;
    if (event.isComposing || event.keyCode === 229) return false;
    if (event.key.length <= 1 && !event.ctrlKey && !event.altKey && !event.metaKey) return false;
    if (document.activeElement !== view.contentDOM) return false;
    if (!runScopeHandlers(view, event, "editor")) return false;
    event.preventDefault();
    return true;
  };

  useImperativeHandle(
    ref,
    () => ({
      focus: () => viewRef.current?.focus(),
      receiveKey: (event) => receiveKey(event),
      editKey: (event) => editKey(event),
      flush: () => imeHostRef.current?.flush(),
      cancel: () => imeHostRef.current?.discard(),
      empty: () => imeHostRef.current?.empty() ?? true,
    }),
    [],
  );

  const placeCandidate = (element: HTMLDivElement | null) => {
    candidateRef.current = element;
    if (element) measureCandidateRef.current();
  };

  useLayoutEffect(() => {
    const hostElement = hostRef.current;
    if (!hostElement) return;
    disposedRef.current = false;
    previousStatusRef.current = null;
    const props = propsRef.current;
    const isSearch = props.variant === "search";
    const initialValue = props.value;
    const extensions: Extension[] = [
      promptImeExtension,
      EditorState.lineSeparator.of("\n"),
      drawSelection(),
      history(),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !externalChangeRef.current) {
          propsRef.current.onChange(update.state.doc.toString());
        }
        if (update.docChanged || update.selectionSet || update.focusChanged) {
          if (update.docChanged || update.selectionSet) keepCursorVisibleRef.current();
          measureLabelRef.current();
          measureCandidateRef.current();
        }
        if (update.focusChanged && !update.view.hasFocus && propsRef.current.variant === "search")
          hideLabel();
      }),
      ...(props.variant === "prompt" ? (props.extensions ?? []) : []),
      keymap.of(defaultKeymap),
    ];
    if (props.variant === "search") {
      extensions.push(
        EditorState.transactionFilter.of(withoutLineBreaks),
        searchTheme,
        placeholder(props.field),
        compartments.readOnly.of(EditorState.readOnly.of(readOnlyRef.current)),
        compartments.attrs.of(EditorView.contentAttributes.of(searchContentAttributes(props))),
      );
    } else {
      extensions.push(compartments.readOnly.of(EditorState.readOnly.of(readOnlyRef.current)));
    }
    const view = new EditorView({
      parent: hostElement,
      state: EditorState.create({
        doc: initialValue,
        selection: { anchor: initialValue.length },
        extensions,
      }),
    });
    viewRef.current = view;
    const measureLabel = () => {
      const element = labelRef.current;
      const frameElement = isSearch ? frameRef.current : (hostRef.current?.parentElement ?? null);
      if (!element || !frameElement || !labelShownRef.current) return;
      view.requestMeasure({
        key: measureLabel,
        read: () => {
          if (!labelShownRef.current || !element || !frameElement) return null;
          const cursor = view.coordsAtPos(view.state.selection.main.head);
          if (!cursor) return null;
          const bounds = frameElement.getBoundingClientRect();
          const inner = {
            left: bounds.left + frameElement.clientLeft,
            top: bounds.top + frameElement.clientTop,
            right: bounds.left + frameElement.clientLeft + frameElement.clientWidth,
            bottom: bounds.top + frameElement.clientTop + frameElement.clientHeight,
          };
          const size = element.getBoundingClientRect();
          const placed = placeModeLabel(cursor, inner, { width: size.width, height: size.height });
          return { left: placed.left - inner.left, top: placed.top - inner.top };
        },
        write: (position) => {
          const current = labelRef.current;
          if (!position || !current || !labelShownRef.current) return;
          current.style.left = `${position.left}px`;
          current.style.top = `${position.top}px`;
          current.style.visibility = "visible";
        },
      });
    };
    const measureCandidate = () => {
      const element = candidateRef.current;
      if (!element) return;
      if (isSearch) {
        const rect = view.dom.getBoundingClientRect();
        const height = element.getBoundingClientRect().height || candidateWindowMaxHeight;
        const above = rect.bottom + 1 + height > window.innerHeight;
        element.style.left = "0px";
        element.style.width = "100%";
        element.style.top = above ? "" : "calc(100% + 1px)";
        element.style.bottom = above ? "calc(100% + 1px)" : "";
        element.style.visibility = "visible";
        return;
      }
      const frameElement = hostRef.current?.parentElement ?? null;
      if (!frameElement) return;
      view.requestMeasure({
        key: measureCandidate,
        read: () => {
          const preedit = view.dom.querySelector(".cm-ime-preedit");
          if (!preedit) return null;
          const anchor = view.dom.querySelector(".cm-ime-focus") ?? preedit;
          const { top, bottom } = preedit.getBoundingClientRect();
          const box = frameElement.getBoundingClientRect();
          const visible = view.scrollDOM.getBoundingClientRect();
          return {
            placement: placeCandidateWindow({
              line: { top, bottom },
              visible: { top: visible.top, bottom: visible.bottom },
              anchor: anchor.getBoundingClientRect().left,
              frame: { left: box.left, width: box.width, top: box.top, bottom: box.bottom },
              maxHeight: candidateWindowMaxHeight,
              viewportBottom: window.innerHeight,
            }),
            frameBorder: { top: frameElement.clientTop, left: frameElement.clientLeft },
          };
        },
        write: (placed) => {
          const current = candidateRef.current;
          if (current && placed) drawCandidateWindow(current, placed.placement, placed.frameBorder);
        },
      });
    };
    const keepCursorVisible = () => {
      if (!isSearch) return;
      view.requestMeasure({
        key: keepCursorVisible,
        read: () => {
          const cursor = view.coordsAtPos(view.state.selection.main.head);
          if (!cursor) return null;
          const scroller = view.scrollDOM;
          const box = scroller.getBoundingClientRect();
          const margin = 10;
          let delta = 0;
          if (cursor.right > box.right - margin) delta = cursor.right - (box.right - margin);
          else if (cursor.left < box.left + margin) delta = cursor.left - (box.left + margin);
          if (delta === 0) return null;
          const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
          const next = Math.min(max, Math.max(0, scroller.scrollLeft + delta));
          return next === scroller.scrollLeft ? null : next;
        },
        write: (left) => {
          if (left === null) return;
          view.scrollDOM.scrollLeft = left;
          measureLabelRef.current();
          measureCandidateRef.current();
        },
      });
    };
    measureLabelRef.current = measureLabel;
    measureCandidateRef.current = measureCandidate;
    keepCursorVisibleRef.current = keepCursorVisible;

    const onCompositionStart = () => propsRef.current.onCompositionStart?.();
    const onCompositionEnd = () => {
      if (!propsRef.current.onCompositionEnd) return;
      queueMicrotask(() => {
        if (disposedRef.current) return;
        propsRef.current.onCompositionEnd?.(viewRef.current?.state.doc.toString() ?? "");
      });
    };
    view.contentDOM.addEventListener("compositionstart", onCompositionStart, true);
    view.contentDOM.addEventListener("compositionend", onCompositionEnd);

    const binding = props.ime;
    let imeHost: ImeHost | null = null;
    if (binding) {
      imeHost = createImeHost({
        view,
        engine: binding.engine,
        action: (keys) => propsRef.current.ime?.action(keys),
        notify: (message, kind) => propsRef.current.ime?.notify(message, kind),
        canReceive: () => {
          if (readOnlyRef.current) return false;
          const current = propsRef.current;
          if (current.variant === "search") return document.activeElement === view.contentDOM;
          return current.canReceiveIme ? current.canReceiveIme(view) : true;
        },
        focusOut: isSearch ? "discard" : "commit",
        ...(isSearch ? { preeditChanged: () => keepCursorVisibleRef.current() } : {}),
        ...(props.variant === "prompt" && props.handlePrintable
          ? {
              handlePrintable: (char: string, state: { status: ImeStatus; empty: boolean }) => {
                const current = propsRef.current;
                return current.variant === "prompt"
                  ? (current.handlePrintable?.(char, state, view) ?? false)
                  : false;
              },
            }
          : {}),
        changed: handleImeChanged,
      });
    }
    imeHostRef.current = imeHost;
    const editorHost: ImeEditorHost = {
      view,
      receiveIme: (event, token) => imeHost?.receive(event, token) ?? false,
      flush: () => imeHost?.flush(),
      discard: () => imeHost?.discard(),
      empty: () => imeHost?.empty() ?? true,
      status: () => imeHost?.status() ?? "off",
      phase: () => imeHost?.phase() ?? "idle",
      hideLabel: () => hideLabel(),
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const current = propsRef.current;
      if (current.variant !== "prompt" || !current.keyDown) return;
      if (current.keyDown(event, editorHost)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    if (props.variant === "prompt") view.dom.addEventListener("keydown", onKeyDown, true);

    let cleanupOnView: (() => void) | void;
    if (propsRef.current.variant === "prompt" && propsRef.current.onView) {
      cleanupOnView = propsRef.current.onView(view, editorHost);
    }

    const replace = () => {
      keepCursorVisibleRef.current();
      measureCandidate();
      measureLabel();
    };
    window.addEventListener("resize", replace);
    view.scrollDOM.addEventListener("scroll", replace);
    const frameResizes = new ResizeObserver(replace);
    const frameElement = isSearch ? frameRef.current : (hostRef.current?.parentElement ?? null);
    if (frameElement) frameResizes.observe(frameElement);
    if (props.autoFocus ?? isSearch) view.focus();

    return () => {
      disposedRef.current = true;
      if (labelTimerRef.current !== null) {
        clearTimeout(labelTimerRef.current);
        labelTimerRef.current = null;
      }
      labelShownRef.current = false;
      previousStatusRef.current = null;
      window.removeEventListener("resize", replace);
      view.scrollDOM.removeEventListener("scroll", replace);
      frameResizes.disconnect();
      view.dom.removeEventListener("keydown", onKeyDown, true);
      view.contentDOM.removeEventListener("compositionstart", onCompositionStart, true);
      view.contentDOM.removeEventListener("compositionend", onCompositionEnd);
      cleanupOnView?.();
      imeHost?.dispose();
      view.destroy();
      viewRef.current = null;
      imeHostRef.current = null;
      measureLabelRef.current = () => {};
      measureCandidateRef.current = () => {};
      keepCursorVisibleRef.current = () => {};
    };
  }, []);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.state.readOnly !== (props.readOnly ?? false)) {
      view.dispatch({
        effects: compartments.readOnly.reconfigure(
          EditorState.readOnly.of(props.readOnly ?? false),
        ),
      });
    }
    if (props.readOnly) {
      hideLabel();
      imeHostRef.current?.discard();
    }
  }, [props.readOnly]);

  useLayoutEffect(() => {
    if (lastValueRef.current === props.value) return;
    lastValueRef.current = props.value;
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === props.value) return;
    externalChangeRef.current = true;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: props.value },
      selection: { anchor: props.value.length },
      annotations: Transaction.addToHistory.of(false),
    });
    externalChangeRef.current = false;
  }, [props.value]);

  const field = props.variant === "search" ? props.field : "";
  const listId = props.variant === "search" ? props.listId : "";
  const selectedId = props.variant === "search" ? props.selectedId : undefined;
  useLayoutEffect(() => {
    if (!search) return;
    const view = viewRef.current;
    if (!view || propsRef.current.variant !== "search") return;
    view.dispatch({
      effects: compartments.attrs.reconfigure(
        EditorView.contentAttributes.of(searchContentAttributes(propsRef.current)),
      ),
    });
  }, [search, field, listId, selectedId]);

  useLayoutEffect(() => {
    keepCursorVisibleRef.current();
    if (state.window) measureCandidateRef.current();
    if (label) measureLabelRef.current();
  }, [state.window, state.preedit, state.phase, label]);

  const ime = props.ime;
  const candidateWindow =
    state.window && ime ? (
      <CandidateWindow
        model={state.window}
        keys={imeWindowHints(ime.entries(), state.window)}
        place={placeCandidate}
        pick={(index) => imeHostRef.current?.select(index)}
      />
    ) : null;

  if (props.variant === "search") {
    return (
      <div ref={frameRef} className="relative shrink-0 border-b border-line px-3 pb-3 pt-6">
        <div className="relative">
          <div ref={hostRef} />
          {candidateWindow}
        </div>
        {label ? <ModeLabel status={label} elementRef={labelRef} /> : null}
      </div>
    );
  }
  return (
    <>
      <div ref={hostRef} />
      {label ? <ModeLabel status={label} elementRef={labelRef} /> : null}
      {candidateWindow}
    </>
  );
}
