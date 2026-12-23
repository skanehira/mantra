import { completionKeyHints } from "./CompletionWindow";
import { useRef, useState } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部ライブラリのライフサイクル連携: 編集可能な CodeMirror を生成し、入力欄を閉じたら破棄する
import { useEffect } from "react";
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { EditorView, drawSelection } from "@codemirror/view";
import { PromptShell, PromptSession } from "./PromptShell";
import { insertionError } from "./prompt-shell";
import { defaultKeymap, history, isolateHistory } from "@codemirror/commands";
import { keymap } from "@codemirror/view";
import { getCM, vim, Vim } from "@replit/codemirror-vim";
import { alignPasteCursors, alignPromptSelections } from "./prompt-selection";
import {
  promptCloseHint,
  type BufferController,
  type PastedImage,
  type PromptSpec,
} from "./controller";
import { firstKeys, resolveHints } from "./hints";
import { applyVim, vimMode } from "./keymap/apply-vim";
import { eventKey } from "./keymap/notation";
import {
  CompletionWindow,
  candidateWindowMaxHeight,
  drawCandidateWindow,
} from "./CompletionWindow";
import {
  acceptCompletion,
  completionShown,
  findCompletionWord,
  placeCandidateWindow,
  shownCompletionItems,
  stepSelection,
  type CandidateWindowPlacement,
  type CompletionAnswer,
  type CompletionWord,
} from "./completion-window";
import type { KeymapEntry } from "./keymap/registry";
import { CandidateWindow } from "../ime/CandidateWindow";
import { ModeLabel } from "../ime/ModeLabel";
import { placeModeLabel } from "../ime/mode-label";
import {
  createPromptIme,
  promptImeExtension,
  imeKeyAction,
  type ImePhase,
  type ImeStatus,
  type PromptIme,
} from "../ime/prompt-ime";
import type { CandidateWindowModel } from "../ime/session";
function PastedThumbnail({
  image,
  number,
  selected,
}: {
  image: PastedImage;
  number: number;
  selected: boolean;
}) {
  const [missing, setMissing] = useState(false);
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={`画像 ${number}`}
      className={`relative h-20 overflow-hidden rounded border border-line ${selected ? "ring-2 ring-accent" : ""}`}
    >
      {image.loading ? (
        <div className="flex h-full w-20 items-center justify-center text-xs text-muted">
          読み込み中
        </div>
      ) : missing ? (
        <div className="flex h-full w-20 items-center justify-center text-xs text-muted">
          見つかりません
        </div>
      ) : (
        <img
          src={image.url}
          alt={`画像 ${number}`}
          className="h-full max-w-40 object-contain"
          onError={() => setMissing(true)}
        />
      )}
      <span className="absolute top-0 left-0 rounded-br bg-raised px-1 font-mono text-[11px]">
        {number}
      </span>
    </div>
  );
}
function imeWindowHints(entries: KeymapEntry[], model: CandidateWindowModel): string {
  const keys = (...actions: string[]) =>
    actions
      .map((action) => firstKeys(entries, "prompt-ime", `prompt.ime.${action}`))
      .filter((key) => key !== null)
      .join(" ");
  const hints: [string, string][] =
    model.kind === "conversion"
      ? [
          [keys("convert", "next"), "次"],
          [keys("prev"), "前"],
          [keys("commit"), "確定"],
        ]
      : [
          [keys("next", "prev"), "選ぶ"],
          [keys("commit"), "確定"],
        ];
  return hints
    .filter(([key]) => key)
    .map(([key, label]) => `${key} ${label}`)
    .join("　");
}
type Placed = {
  placement: CandidateWindowPlacement;
  frameBorder: { top: number; left: number };
};
function windowPlacer() {
  let element: HTMLDivElement | null = null;
  let placed: Placed | null = null;
  const draw = () => {
    if (element && placed) drawCandidateWindow(element, placed.placement, placed.frameBorder);
  };
  return {
    attach: (next: HTMLDivElement | null) => {
      element = next;
      if (!next) placed = null;
      draw();
    },
    write: (next: Placed | null) => {
      placed = next;
      draw();
    },
  };
}
function withoutLineBreaks(transaction: Transaction): TransactionSpec | readonly TransactionSpec[] {
  if (!transaction.docChanged) return transaction;
  const breaks = [...transaction.newDoc.toString().matchAll(/[\r\n]/g)];
  if (!breaks.length) return transaction;
  return [
    transaction,
    { changes: breaks.map(({ index }) => ({ from: index, to: index + 1 })), sequential: true },
  ];
}
function cursorLine(state: EditorState) {
  if (state.doc.lines === 1) return "only";
  const line = state.doc.lineAt(state.selection.main.head).number;
  return line === 1 ? "first" : line === state.doc.lines ? "last" : "middle";
}
function promptAction(
  action: string | undefined,
  spec: PromptSpec,
  mode: string,
  line: ReturnType<typeof cursorLine>,
) {
  if (mode.startsWith("VISUAL")) return;
  if (action === "prompt.submit" && mode !== "NORMAL" && !spec.singleLine) return;
  if (action === "prompt.prev" && line !== "first" && line !== "only") return;
  if (action === "prompt.next" && line !== "last" && line !== "only") return;
  return action;
}
function promptMove(action: string | undefined, spec: PromptSpec | null) {
  if (action === "prompt.prev" && spec?.prev) return "prev";
  if (action === "prompt.next" && spec?.next) return "next";
}
function activeCompletion(action: string | undefined, answer?: CompletionAnswer) {
  if (
    answer &&
    (action === "prompt.completion.close" || (answer.kind === "items" && answer.items.length))
  )
    return action;
}
function promptHints(entries: KeymapEntry[], spec: PromptSpec, insert: boolean, escape: boolean) {
  const submit = firstKeys(entries, "prompt", "prompt.submit");
  const quick = firstKeys(entries, "prompt", "prompt.interrupt");
  return [
    insert && escape && "Esc Normal へ",
    submit && `${submit} ${spec.verb}`,
    quick &&
      ((insert && !spec.singleLine) || spec.interrupt) &&
      `${quick} ${spec.interruptVerb ?? spec.verb}`,
    !insert && `Esc ${promptCloseHint(spec)}`,
  ]
    .filter(Boolean)
    .join("　");
}
function promptImageHints(
  entries: KeymapEntry[],
  controller: BufferController,
  splitId: string,
): [string, string][] {
  const move = ["prompt.image.prev", "prompt.image.next"]
    .map((action) => firstKeys(entries, "prompt-images", action))
    .filter(Boolean)
    .join(" ");
  const upBound = firstKeys(entries, "prompt-images", "win.up");
  const hasUp = controller.splitWindows.neighbor(splitId, "up") !== null;
  return [
    ...(move ? [[move, "選ぶ"] as [string, string]] : []),
    ["prompt.image.delete", "外す"],
    ["prompt.image.open", "開く"],
    ...(upBound && hasUp
      ? []
      : [[upBound ? "win.up" : "prompt.image.leave", "本文へ"] as [string, string]]),
  ];
}
function hintText(
  controller: BufferController,
  hints: [string, string][],
  context: "prompt" | "prompt-images",
): string {
  return resolveHints(hints, controller.entries(), controller.actions, context)
    .map(([key, label]) => `${key} ${label}`)
    .join("　");
}
export function PromptEditor({
  controller,
  spec,
  active,
  selectedImage = null,
  splitId = controller.snapshot().splitId,
}: {
  controller: BufferController;
  spec: PromptSpec;
  active: boolean;
  selectedImage?: string | null;
  splitId?: string;
}) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const host = useRef<HTMLDivElement | null>(null);
  const frame = useRef<HTMLDivElement | null>(null);
  const imageRow = useRef<HTMLDivElement | null>(null);
  const placer = useRef<(element: HTMLDivElement | null) => void>(() => {});
  const picker = useRef<(index: number) => void>(() => {});
  const imePlacer = useRef<(element: HTMLDivElement | null) => void>(() => {});
  const imePicker = useRef<(index: number) => void>(() => {});
  const imeLabelElement = useRef<HTMLDivElement | null>(null);
  const [imeStatus, setImeStatus] = useState<ImeStatus>("off");
  const [imePhase, setImePhase] = useState<ImePhase>("idle");
  const [imeWindow, setImeWindow] = useState<CandidateWindowModel | null>(null);
  const [imeLabel, setImeLabel] = useState<ImeStatus | null>(null);
  const [mode, setMode] = useState("INSERT");
  const [line, setLine] = useState<ReturnType<typeof cursorLine>>(() =>
    controller.promptText(splitId).includes("\n") ? "last" : "only",
  );
  const [completion, setCompletion] = useState<{
    answer: CompletionAnswer;
    selected: number;
  } | null>(null);
  const [shell, setShell] = useState<PromptSession | null>(null);
  const [empty, setEmpty] = useState(false);
  const [status, setStatus] = useState("");
  const [insertedLines, setInsertedLines] = useState(0);
  const [, refresh] = useState(0);
  const initial = useRef(spec);
  useEffect(() => {
    if (!host.current) return;
    const spec = initial.current;
    const text = controller.promptText(splitId);
    let running: PromptSession | null = null;
    let composing = false;
    let inserted = false;
    const emptyLine = (state: EditorState) =>
      !composing &&
      state.selection.ranges.length === 1 &&
      state.selection.main.empty &&
      state.doc.lineAt(state.selection.main.head).length === 0;
    const startComposition = () => {
      composing = true;
      setEmpty(false);
      refreshCompletion();
    };
    const endComposition = () => {
      composing = false;
      setEmpty(emptyLine(view.state));
      refreshCompletion();
    };
    let submitting = false;
    let externalChange = false;
    let destroyed = false;
    let ready = false;
    const sources = spec.completion?.sources ?? [];
    let shown: { word: CompletionWord; answer: CompletionAnswer; selected: number } | null = null;
    let closedFrom: number | null = null;
    let wholeClosed = false;
    let keepingClosed = false;
    let ime: PromptIme | null = null;
    const completionWindowPlace = windowPlacer();
    placer.current = completionWindowPlace.attach;
    const placeNear = (line: { top: number; bottom: number }, anchor: number): Placed | null => {
      const element = frame.current;
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const visible = view.scrollDOM.getBoundingClientRect();
      return {
        placement: placeCandidateWindow({
          line,
          visible: { top: visible.top, bottom: visible.bottom },
          anchor,
          frame: { left: box.left, width: box.width, top: box.top, bottom: box.bottom },
          maxHeight: candidateWindowMaxHeight,
          viewportBottom: window.innerHeight,
        }),
        frameBorder: { top: element.clientTop, left: element.clientLeft },
      };
    };
    const measure = () =>
      view.requestMeasure({
        key: placer,
        read: () => {
          if (!shown) return null;
          const start = view.coordsAtPos(shown.word.from, 1);
          const end = view.coordsAtPos(shown.word.to, -1);
          return start && end
            ? placeNear({ top: start.top, bottom: end.bottom }, start.left)
            : null;
        },
        write: completionWindowPlace.write,
      });
    const showCompletion = (next: typeof shown) => {
      const previous = shown;
      shown = next;
      if (destroyed || (!previous && !next)) return;
      setCompletion(next && { answer: next.answer, selected: next.selected });
    };
    const keptSelection = (word: CompletionWord, answer: CompletionAnswer): number => {
      if (
        shown?.answer.kind !== "items" ||
        answer.kind !== "items" ||
        shown.word.from !== word.from ||
        shown.word.query !== word.query
      )
        return 0;
      const chosen = shownCompletionItems(shown.answer.items).items[shown.selected];
      const kept = shownCompletionItems(answer.items).items.findIndex(
        (item) => item.insert === chosen?.insert,
      );
      return Math.max(kept, 0);
    };
    const refreshCompletion = () => {
      if (!ready || destroyed || running || !sources.length) return;
      const { main } = view.state.selection;
      const word =
        cm.state.vim?.insertMode &&
        view.hasFocus &&
        !view.composing &&
        main.empty &&
        (ime?.empty() ?? true)
          ? findCompletionWord(view.state.doc.toString(), main.head, sources)
          : null;
      if (word?.from !== closedFrom) closedFrom = null;
      const closed = word?.whole ? wholeClosed : closedFrom !== null;
      const answer = word && !closed ? sources[word.index].query(word.query) : null;
      showCompletion(
        word && answer && completionShown(answer)
          ? { word, answer, selected: keptSelection(word, answer) }
          : null,
      );
      if (shown) measure();
    };
    const acceptItem = (index: number) => {
      if (shown?.answer.kind !== "items") return;
      const item = shownCompletionItems(shown.answer.items).items[index];
      if (!item) return;
      const { word } = shown;
      const doc = view.state.doc.toString();
      keepingClosed = Boolean(word.whole && !item.continues);
      if (keepingClosed) wholeClosed = true;
      view.dispatch({
        ...view.state.changeByRange((range) => {
          const current = range.empty ? findCompletionWord(doc, range.head, sources) : null;
          if (current?.index !== word.index || current.query !== word.query) return { range };
          const next = acceptCompletion(doc, current, item.insert, item.continues);
          const to = current.whole ? doc.length : current.to;
          return {
            changes: {
              from: current.from,
              to,
              insert: next.text.slice(current.from, next.text.length - (doc.length - to)),
            },
            range: EditorSelection.cursor(next.cursor),
          };
        }),
        userEvent: word.whole
          ? undefined
          : item.continues
            ? "input.complete.continue"
            : "input.complete",
        scrollIntoView: true,
      });
      keepingClosed = false;
    };
    picker.current = acceptItem;
    const completionKey = (token: string): boolean => {
      if (!shown || !cm.state.vim?.insertMode) return false;
      const action = activeCompletion(controller.completionAction(token), shown.answer);
      if (action === "prompt.completion.close") {
        if (shown.word.whole) wholeClosed = true;
        else closedFrom = shown.word.from;
        showCompletion(null);
        return true;
      }
      const count =
        shown.answer.kind === "items" ? shownCompletionItems(shown.answer.items).items.length : 0;
      if (!count) return false;
      if (action === "prompt.completion.next" || action === "prompt.completion.prev") {
        const step = action === "prompt.completion.next" ? 1 : -1;
        showCompletion({ ...shown, selected: stepSelection(shown.selected, count, step) });
        return true;
      }
      if (action === "prompt.completion.accept") {
        acceptItem(shown.selected);
        return true;
      }
      return false;
    };
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: text,
        selection: { anchor: text.length },
        extensions: [
          vim(),
          history(),
          EditorState.allowMultipleSelections.of(true),
          EditorView.domEventHandlers({ paste: alignPasteCursors }),
          drawSelection(),
          promptImeExtension,
          keymap.of(defaultKeymap),
          EditorState.lineSeparator.of("\n"),
          spec.singleLine ? EditorState.transactionFilter.of(withoutLineBreaks) : [],
          EditorView.lineWrapping,
          EditorState.changeFilter.of(
            (transaction) =>
              externalChange ||
              !transaction.docChanged ||
              (!running &&
                spec.allowChange?.(transaction.newDoc.toString(), transaction.changes) !== false),
          ),
          EditorView.contentAttributes.of(() => ({
            "aria-label": controller.snapshot().prompt?.label ?? spec.label,
          })),
          EditorView.theme({
            // CodeMirror のパネルやツールチップの z-index を編集器の中に閉じ込め、補完と日本語入力の候補のウィンドウより手前に出ないようにする
            "&": { maxHeight: "10rem", fontSize: "15px", isolation: "isolate" },
            ".cm-scroller": { overflow: "auto", fontFamily: "inherit", lineHeight: "24px" },
            ".cm-content": { padding: "8px 12px" },
            "&.cm-focused": { outline: "none" },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet || update.focusChanged) {
              setLine(cursorLine(update.state));
              setEmpty(emptyLine(update.state));
              measureImeLabel();
            }
            if (update.docChanged) {
              recordInsert(update);
              inserted = false;
              setInsertedLines(0);
              setStatus("");
              if (!keepingClosed) wholeClosed = false;
              const text = update.state.doc.toString();
              controller.setPromptDraft(text, splitId);
              if (!externalChange) spec.change?.(text, update.changes);
            }
            if (update.docChanged || update.selectionSet || update.focusChanged)
              refreshCompletion();
          }),
        ],
      }),
    });
    const cm = getCM(view)!;
    const recordInsert = alignPromptSelections(cm, sources);
    const imeWindowPlace = windowPlacer();
    imePlacer.current = imeWindowPlace.attach;
    const measureIme = () =>
      view.requestMeasure({
        key: imePlacer,
        read: () => {
          const preedit = view.dom.querySelector(".cm-ime-preedit");
          if (!preedit) return null;
          const anchor = view.dom.querySelector(".cm-ime-focus") ?? preedit;
          const { top, bottom } = preedit.getBoundingClientRect();
          return placeNear({ top, bottom }, anchor.getBoundingClientRect().left);
        },
        write: imeWindowPlace.write,
      });
    const engine = controller.options.ime;
    let imeLabelTimer: ReturnType<typeof setTimeout> | null = null;
    let imeLabelShown = false;
    let previousImeStatus: ImeStatus | null = null;
    const labelMeasure = {};
    const hideImeLabel = () => {
      if (imeLabelTimer !== null) {
        clearTimeout(imeLabelTimer);
        imeLabelTimer = null;
      }
      imeLabelShown = false;
      setImeLabel(null);
    };
    const measureImeLabel = () => {
      if (destroyed || !imeLabelShown) return;
      view.requestMeasure({
        key: labelMeasure,
        read: () => {
          const element = imeLabelElement.current;
          const frameElement = frame.current;
          if (destroyed || !imeLabelShown || !element || !frameElement) return null;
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
          const element = imeLabelElement.current;
          if (destroyed || !imeLabelShown || !position || !element) return;
          element.style.left = `${position.left}px`;
          element.style.top = `${position.top}px`;
          element.style.visibility = "visible";
        },
      });
    };
    const showImeLabel = (status: ImeStatus) => {
      if (imeLabelTimer !== null) clearTimeout(imeLabelTimer);
      imeLabelShown = true;
      setImeLabel(status);
      imeLabelTimer = setTimeout(() => {
        imeLabelTimer = null;
        imeLabelShown = false;
        if (!destroyed) setImeLabel(null);
      }, 1000);
      measureImeLabel();
    };
    ime = engine
      ? createPromptIme({
          view,
          engine,
          action: (keys) => controller.imeAction(keys),
          insertMode: () => vimMode(view) === "INSERT",
          notify: controller.notify,
          changed: (status, window, phase) => {
            if (destroyed) return;
            const modeChanged = previousImeStatus !== null && status !== previousImeStatus;
            previousImeStatus = status;
            if (modeChanged) {
              if (vimMode(view) === "INSERT") showImeLabel(status);
              else hideImeLabel();
            } else if (imeLabelShown) measureImeLabel();
            if (controller.snapshot().ime !== status) controller.update({ ime: status });
            setImeStatus(status);
            setImePhase(phase);
            setImeWindow(window);
            if (window) measureIme();
            refreshCompletion();
          },
        })
      : null;
    imePicker.current = (index) => ime?.select(index);
    const removeFlush = controller.registerPromptFlush(() => ime?.flush(), splitId);
    const removeLabel = controller.registerPromptLabel(
      () => queueMicrotask(() => view.dispatch({})),
      splitId,
    );
    const removeUpdate = controller.registerPromptUpdate((text, cursorToEnd) => {
      if (view.state.doc.toString() === text && !cursorToEnd) return;
      externalChange = true;
      const end = cm.state.vim?.insertMode ? text.length : Math.max(0, text.length - 1);
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        annotations: Transaction.addToHistory.of(false),
        ...(cursorToEnd ? { selection: { anchor: end }, scrollIntoView: true } : {}),
      });
      externalChange = false;
    }, splitId);
    const syncMode = () => {
      const next = vimMode(view);
      setMode(next);
      if (next !== "INSERT") hideImeLabel();
      if (splitId === controller.splitWindows.focused) controller.update({ mode: next });
      refreshCompletion();
    };
    cm.on("vim-mode-change", syncMode);
    const splitPrompt = () => {
      if (splitId === controller.splitWindows.focused) {
        const { prompt, promptId } = controller.snapshot();
        return { prompt, promptId };
      }
      const stored = controller.splitWindows.state(splitId)?.prompt;
      return { prompt: stored?.spec ?? null, promptId: stored?.promptId ?? -1 };
    };
    const startShell = () => {
      const { prompt, promptId } = splitPrompt();
      const port = controller.options.promptShell;
      if (!port || !prompt?.shell || running) return;
      if (controller.refreshFinishText(splitId) && !emptyLine(view.state)) return;
      const { doc, selection } = view.state;
      const body = doc.toString();
      const from = selection.main.head;
      const current = () =>
        !destroyed && splitPrompt().promptId === promptId && view.state.doc === doc
          ? splitPrompt().prompt
          : null;
      showCompletion(null);
      setStatus("");
      const session = new PromptSession({
        controller,
        port,
        spec: prompt.shell,
        splitId,
        before: body.slice(0, Math.max(0, from - 1)),
        after: body.slice(from + 1),
        changed: () => refresh((value) => value + 1),
        accepts: (insert) => {
          const target = current();
          if (!target?.shell) return false;
          const error = insertionError(body, insert, target.shell);
          if (error) {
            controller.notify(error, "error");
            return false;
          }
          return (
            target.allowChange?.(
              body.slice(0, from) + insert + body.slice(from),
              view.state.changes({ from, insert }),
            ) !== false
          );
        },
        finish: (focus, insert) => {
          running = null;
          if (destroyed) return;
          setShell(null);
          if (!current()) return;
          if (
            splitId === controller.splitWindows.focused &&
            controller.snapshot().active === "prompt"
          )
            controller.update({ mode: "INSERT" });
          if (!focus) return;
          if (host.current) host.current.hidden = false;
          if (insert !== undefined) {
            view.dispatch({
              changes: { from, insert },
              selection: { anchor: from + insert.length },
              annotations: isolateHistory.of("full"),
              scrollIntoView: true,
            });
            inserted = true;
            setInsertedLines(insert.split("\n").length);
          } else setStatus("本文に戻りました");
          view.focus();
        },
      });
      running = session;
      setShell(session);
    };
    const receive = (event: KeyboardEvent) => {
      if (running || (inserted && event.key === "Enter" && event.repeat)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        running?.focus();
        return;
      }
      if (event.isComposing || controller.snapshot().confirmation) return;
      const token = eventKey(event);
      const state = cm.state.vim;
      const action =
        token && !controller.snapshot().prefix && !state?.expectLiteralNext
          ? promptAction(
              controller.contextAction("prompt", token),
              spec,
              vimMode(view),
              cursorLine(view.state),
            )
          : undefined;
      const move = promptMove(action, controller.snapshot().prompt);
      let consumed = false;
      if (ime?.receive(event, token)) {
        consumed = true;
      } else if (token && completionKey(token)) {
        consumed = true;
      } else if (
        token === "!" &&
        !event.repeat &&
        !controller.contextAction("prompt", "!") &&
        !state?.expectLiteralNext &&
        !controller.snapshot().prefix &&
        vimMode(view) === "INSERT" &&
        controller.snapshot().ime === "off" &&
        !view.composing &&
        emptyLine(view.state) &&
        controller.snapshot().prompt?.shell &&
        controller.options.promptShell
      ) {
        consumed = true;
        startShell();
      } else if (token === "<Esc>") {
        consumed = true;
        if (state?.insertMode || state?.visualMode) Vim.handleKey(cm, "<Esc>", "user");
        else {
          controller.closePrompt(view.state.doc.toString());
        }
      } else if (token === "<CR>" && state?.insertMode && !spec.singleLine) {
        consumed = true;
        view.dispatch({ ...view.state.replaceSelection("\n"), scrollIntoView: true });
      } else if (action === "prompt.interrupt" || action === "prompt.submit") {
        consumed = true;
        if (!submitting && !event.repeat) {
          submitting = true;
          void controller
            .submitPrompt(view.state.doc.toString(), action === "prompt.interrupt")
            .then(() => {
              submitting = false;
            });
        }
      } else if (move) {
        consumed = true;
        void controller.movePrompt(move, view.state.doc.toString());
      } else if (
        (token === "<Tab>" || token === ":") &&
        !state?.insertMode &&
        (state?.expectLiteralNext ||
          controller.snapshot().prefix ||
          (!state?.visualMode &&
            controller
              .matchKeys("prompt", "prompt", controller.snapshot().prefix + token, true)
              .matches.some(({ to }) => to && "action" in to && to.action.startsWith("win."))))
      ) {
        return;
      } else if (token === "<Tab>") {
        consumed = true;
      } else if (
        state?.insertMode &&
        (token === "<C-v>" ||
          (token === "<M-v>" && state.mode === "replace" && controller.options.clipboard?.mac))
      ) {
        event.stopPropagation();
      } else if (token === ":" && !state?.insertMode && !controller.snapshot().prefix && !action) {
        consumed = true;
        controller.openCommand();
      }
      if (consumed) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const paste = (event: ClipboardEvent) => {
      if (running) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const data = event.clipboardData;
      const images = [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));
      if (images.length && spec.paste) {
        event.preventDefault();
        event.stopPropagation();
        if (vimMode(view) === "NORMAL") {
          Vim.handleKey(cm, "a", "user");
          alignPasteCursors(event, view);
        }
        spec.paste(images);
      } else if (!data?.getData("text/plain") && !data?.getData("text/uri-list")) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const replace = () => {
      measure();
      measureIme();
      measureImeLabel();
    };
    view.scrollDOM.addEventListener("scroll", replace);
    window.addEventListener("resize", replace);
    const frameResizes = new ResizeObserver(replace);
    if (frame.current) frameResizes.observe(frame.current);
    view.dom.addEventListener("keydown", receive, true);
    view.dom.addEventListener("paste", paste, true);
    view.contentDOM.addEventListener("compositionstart", startComposition);
    view.contentDOM.addEventListener("compositionend", endComposition);
    const unsubscribeCompletion = spec.completion?.subscribe(refreshCompletion);
    const removeKeys = applyVim(view, controller, "prompt", "prompt");
    const focus = () => {
      if (!activeRef.current) {
        controller.focusSplit(splitId);
        controller.focus("prompt");
        return;
      }
      controller.focus("prompt");
    };
    view.dom.addEventListener("focusin", focus);
    const removeFocus = controller.registerPromptFocus((insert) => {
      view.focus();
      if (insert && !cm.state.vim?.insertMode) Vim.handleKey(cm, "i", "user");
      syncMode();
    }, splitId);
    const removeImagesFocus = controller.registerPromptImagesFocus(
      () => imageRow.current?.focus(),
      splitId,
    );
    ready = true;
    Vim.handleKey(cm, "a", "user");
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    const { active: currentActive, workspaceMode, workspaceMenu } = controller.snapshot();
    if (
      splitId === controller.splitWindows.focused &&
      currentActive === "prompt" &&
      !workspaceMode &&
      !workspaceMenu
    )
      controller.focus("prompt");
    return () => {
      destroyed = true;
      if (imeLabelTimer !== null) clearTimeout(imeLabelTimer);
      running?.discard();
      unsubscribeCompletion?.();
      view.contentDOM.removeEventListener("compositionstart", startComposition);
      view.contentDOM.removeEventListener("compositionend", endComposition);
      removeFlush();
      ime?.dispose();
      removeLabel();
      removeUpdate();
      removeFocus();
      removeImagesFocus();
      removeKeys();
      cm.off("vim-mode-change", syncMode);
      view.scrollDOM.removeEventListener("scroll", replace);
      window.removeEventListener("resize", replace);
      frameResizes.disconnect();
      view.dom.removeEventListener("keydown", receive, true);
      view.dom.removeEventListener("paste", paste, true);
      view.dom.removeEventListener("focusin", focus);
      view.destroy();
    };
  }, [controller]);
  const insert = mode === "INSERT" || mode === "REPLACE";
  const imeUses = (key: string) =>
    mode === "INSERT" &&
    controller.options.ime &&
    (imeKeyAction(imeStatus, imePhase, controller.imeAction(key)) ||
      (imeStatus !== "off" && (key === "<lt>" || /^[!-~]$/.test(key))));
  const available = (key: string) =>
    !imeUses(key) &&
    !(insert && activeCompletion(controller.completionAction(key), completion?.answer));
  const entries = controller.entries();
  const promptEntries = entries.filter(
    ({ context, keys, to }) =>
      context === "prompt" &&
      to &&
      "action" in to &&
      promptAction(to.action, spec, mode, line) &&
      available(keys),
  );
  const previous = firstKeys(promptEntries, "prompt", "prompt.prev");
  const commandPaste = controller.options.clipboard?.mac;
  const paste = commandPaste ? "<M-v>" : "<C-v>";
  const availableForInput = (key: string) => {
    if (!available(key)) return false;
    const action = promptAction(controller.contextAction("prompt", key), spec, mode, line);
    return action !== "prompt.interrupt" && action !== "prompt.submit" && !promptMove(action, spec);
  };
  const toggle = controller.options.ime && firstKeys(entries, "prompt-ime", "prompt.ime.toggle");
  const hints = [
    mode.startsWith("VISUAL")
      ? "Esc Normal へ"
      : promptHints(promptEntries, spec, insert, available("<Esc>")),
    ...(insert && spec.completion
      ? spec.completion.sources.map((source) =>
          "char" in source && availableForInput(source.char)
            ? `${source.char} ${source.name}`
            : null,
        )
      : []),
    spec.shell &&
      active &&
      empty &&
      mode === "INSERT" &&
      imeStatus === "off" &&
      available("!") &&
      !controller.contextAction("prompt", "!") &&
      "! コマンド",
    toggle &&
      mode === "INSERT" &&
      `${toggle} ${imeStatus === "off" ? "日本語入力" : "日本語入力を止める"}`,
    spec.paste &&
      insert &&
      availableForInput(paste) &&
      `${commandPaste ? "Cmd+V" : "Ctrl+v"} 貼り付け`,
    spec.prevHint && previous && `${previous} ${spec.prevHint}`,
  ];
  return (
    <div
      ref={frame}
      className={`relative mx-2 mb-2 shrink-0 rounded-lg border ${shell ? "max-h-[80vh] overflow-auto" : ""} ${active ? "border-accent" : "border-line"} bg-raised shadow-lg`}
      aria-label={spec.label}
    >
      {imeLabel ? <ModeLabel status={imeLabel} elementRef={imeLabelElement} /> : null}
      {imeWindow ? (
        <CandidateWindow
          model={imeWindow}
          keys={imeWindowHints(controller.entries(), imeWindow)}
          place={(element) => imePlacer.current(element)}
          pick={(index) => imePicker.current(index)}
        />
      ) : completion ? (
        <CompletionWindow
          answer={completion.answer}
          selected={completion.selected}
          keys={completionKeyHints(entries.filter(({ keys }) => !imeUses(keys)))}
          place={(element) => placer.current(element)}
          pick={(index) => picker.current(index)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pt-2 text-xs break-all">
        <span className={shell ? "font-bold text-doing" : "font-bold"}>
          {shell?.title ?? spec.label}
        </span>
        {shell?.detail ? <span className="font-mono">{shell.detail}</span> : null}
        {spec.stock && selectedImage !== null ? (
          <span className="rounded bg-accent px-1.5 py-0.5 text-[11px] font-bold text-ground">
            画像の段
          </span>
        ) : null}
        <span className="text-muted">{spec.target}</span>
        <span aria-live="polite" className="ml-auto font-bold text-done">
          {insertedLines ? "結果を " + insertedLines + " 行挿入しました" : null}
        </span>
        <span aria-live="polite" className="sr-only">
          {shell ? (shell.starting ? "起動中" : shell.title) : status}
        </span>
      </div>
      {spec.quote?.length ? (
        <div className="px-3 text-xs text-muted">
          {spec.quote.slice(0, 5).map((line, index) => (
            <div key={`${index}:${line}`}>
              <span className="mr-3 font-mono">{index + 1}</span>
              {line}
            </div>
          ))}
          {spec.quote.length > 5 ? <div>…ほか {spec.quote.length - 5} 行</div> : null}
        </div>
      ) : null}
      <div ref={host} hidden={!!shell} />
      {shell ? <PromptShell session={shell} /> : null}
      {spec.pastedImages?.length ? (
        <div
          ref={imageRow}
          role="listbox"
          aria-label="貼った画像"
          tabIndex={-1}
          className="flex flex-wrap gap-2 px-3 pb-2 outline-none"
          onKeyDown={(event) => controller.receivePromptImageKey(event.nativeEvent)}
        >
          {spec.pastedImages.map((image, index) => (
            <PastedThumbnail
              key={image.id}
              image={image}
              number={index + 1}
              selected={image.id === selectedImage}
            />
          ))}
        </div>
      ) : null}
      {spec.unsent ? (
        <div className="px-3 pb-2 text-[13px] text-wait">未送信: {spec.unsent}</div>
      ) : null}
      <div className="px-3 pb-2 text-xs text-muted">
        {shell
          ? shell.hints
          : selectedImage !== null
            ? hintText(
                controller,
                promptImageHints(controller.entries(), controller, splitId),
                "prompt-images",
              )
            : hints.filter(Boolean).join("　")}
        {shell?.result ? (
          <span className="ml-4 text-ink">挿入するまで下書きに保存しません</span>
        ) : null}
        {spec.images ? (
          <span className="ml-4 text-accent">
            画像 {spec.images} 件 ({spec.stock ? "送るときに一緒に届く" : "送信時に一緒に送る"})
          </span>
        ) : null}
        {spec.pastedImages?.length && selectedImage === null && mode === "NORMAL" ? (
          <span className="ml-4">
            {hintText(
              controller,
              [
                [
                  controller.hasNeighbor("down", splitId) ? "prompt.image.focus" : "win.down",
                  "画像を選ぶ",
                ],
              ],
              "prompt",
            )}
          </span>
        ) : null}
      </div>
    </div>
  );
}
