import { defaultLeader } from "../../../shared/settings/key-notation";
import { stripFoldTags } from "../../../shared/fold-tags";
import { foldLineEdits, stripFoldTagSlices, type FoldSlice } from "../../../shared/fold-ranges";
import { getCM, type Operation, Vim } from "@replit/codemirror-vim";
import { findClusterBreak } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { foldField, lineConcealed } from "../../lib/files/markdown-decorations";
import { visibleStops } from "../../lib/files/markdown-stops";
import type { BufferController, Mode } from "../controller";
import { copyText } from "../clipboard";
import { addedQuoteLine } from "../line";
import { parseKeys } from "./notation";
import type { BufferSelection } from "../selection";
import type { ActionContext, KeymapEntry } from "./registry";

export function clearWorkspaceVimState(): void {
  Vim.resetVimGlobalState_();
}

export function vimMode(view: EditorView): Mode {
  const state = getCM(view)?.state.vim;
  if (state?.insertMode) return state.mode === "replace" ? "REPLACE" : "INSERT";
  if (state?.visualMode)
    return state.visualBlock ? "VISUAL BLOCK" : state.visualLine ? "VISUAL LINE" : "VISUAL";
  return "NORMAL";
}
export function vimCount(view: EditorView): string {
  const count = getCM(view)?.state.vim?.inputState.keyBuffer.join("") ?? "";
  return /^[1-9]\d*$/.test(count) ? count : "";
}

type VisualMotion = Parameters<typeof Vim.defineMotion>[1];

const VISUAL_MOTION = "sukunaVisualMotion";
const VISUAL_MOTION_KEY = "<SukunaVisualMotion>";

export function runVisualMotion(
  view: EditorView,
  motion: VisualMotion,
  { scroll = true }: { scroll?: boolean } = {},
): void {
  const cm = getCM(view);
  const state = cm?.state.vim;
  if (!cm || !state) return;
  const { inputState, status, expectLiteralNext } = state;
  state.inputState = new (inputState.constructor as new () => typeof inputState)();
  if (!scroll) cm.scrollIntoView = () => {};
  Vim.defineMotion(VISUAL_MOTION, motion);
  Vim.mapCommand(VISUAL_MOTION_KEY, "motion", VISUAL_MOTION, {}, { context: "visual" });
  try {
    Vim.handleKey(cm, VISUAL_MOTION_KEY, "mapping");
  } finally {
    Vim.unmap(VISUAL_MOTION_KEY, "visual");
    if (!scroll) Reflect.deleteProperty(cm, "scrollIntoView");
    Object.assign(state, { inputState, status, expectLiteralNext });
  }
}

function bufferSelection(view: EditorView): BufferSelection | undefined {
  const state = getCM(view)?.state.vim;
  if (!state?.visualMode) return;
  const mode = state.visualBlock ? "block" : state.visualLine ? "line" : "char";
  const { doc, selection } = view.state;
  const ranges = selection.ranges.flatMap(({ from, to }) => {
    const first = doc.lineAt(from);
    const last = doc.lineAt(to > from && mode === "line" ? to - 1 : to);
    const result = [];
    for (let number = first.number; number <= last.number; number++) {
      const line = doc.line(number);
      result.push({
        line: number - 1,
        from: Math.max(0, from - line.from),
        to: Math.min(line.length, to - line.from),
      });
    }
    return result;
  });
  if (mode !== "block") return { mode, ranges };
  const { anchor, head } = state.sel;
  const from = Math.min(anchor.ch, head.ch);
  const to = Math.max(anchor.ch, head.ch) + 1;
  return Number.isFinite(to) ? { mode, ranges, block: { from, to } } : { mode, ranges };
}

type MappedMotion = (key: string, event: KeyboardEvent) => boolean | undefined;

function runMappedKeys(
  cm: NonNullable<ReturnType<typeof getCM>>,
  keys: string,
  motion: MappedMotion,
  event: KeyboardEvent,
) {
  const tokens = parseKeys(keys) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const key = tokens[i];
    if (motion(key, event)) continue;
    const state = cm.state.vim;
    if (!/^[/:?]$/.test(key) || state?.expectLiteralNext) {
      Vim.handleKey(cm, key === "<lt>" ? "<" : key, "mapping");
      continue;
    }
    const start = i;
    while (i + 1 < tokens.length && tokens[i] !== "<CR>" && tokens[i] !== "<Esc>") i++;
    const binding = "<SukunaPrompt>";
    const mode = state?.inputState.operator
      ? "operatorPending"
      : state?.visualMode
        ? "visual"
        : "normal";
    Vim.noremap(binding, tokens.slice(start, i + 1).join(""), mode);
    try {
      Vim.handleKey(cm, binding, "mapping");
    } finally {
      Vim.unmap(binding, mode);
    }
  }
}

export function applyVim(
  view: EditorView,
  controller: BufferController,
  side: string,
  viewName: string,
  mappedMotion?: MappedMotion,
): () => void {
  const cm = getCM(view);
  if (!cm) return () => {};
  const prompt = side === "prompt";
  let prefix = "";
  let attached = true;
  const stopReset = controller.onInputReset(() => {
    prefix = "";
    const state = cm.state.vim;
    if (!state) return;
    const { inputState } = state;
    state.inputState = new (inputState.constructor as new () => typeof inputState)();
    state.status = "";
    state.expectLiteralNext = false;
  });
  const syncMode = () => {
    if (controller.snapshot().active === side && view.hasFocus) {
      controller.update({ mode: vimMode(view) });
    }
  };
  const modeChanged = prompt
    ? syncMode
    : () => {
        queueMicrotask(() => {
          if (attached) syncMode();
        });
      };
  cm.on("vim-mode-change", modeChanged);
  let yank: { operation: Operation; before: string[] } | undefined;
  const register = () => Vim.getVimGlobalState_().registerController.getRegister('"');
  const beginCommand = () => {
    const command = cm.state.vim?.lastEditInputState;
    yank =
      cm.curOp && command?.operator === "yank" && command.registerName !== "+"
        ? { operation: cm.curOp, before: register().keyBuffer }
        : undefined;
  };
  let selectedFrom = 0;
  let copiedText: string | null = null;
  let copiedLines = false;
  type VisibleEntry = { start: number; end: number; char: string };
  const visibleEntries = (lineIndex: number): VisibleEntry[] => {
    const doc = view.state.doc;
    if (lineIndex < 0 || lineIndex >= doc.lines) return [];
    const line = doc.line(lineIndex + 1);
    const layout = view.state.field(foldField, false);
    const heading = layout?.headings.get(lineIndex);
    if (heading) {
      if (heading.column < 0 || !heading.label) return [];
      const entries: VisibleEntry[] = [];
      for (let at = 0; at < heading.label.length;) {
        const next = Math.max(at + 1, findClusterBreak(heading.label, at));
        entries.push({
          start: heading.column + at,
          end: heading.column + next,
          char: heading.label.slice(at, next),
        });
        at = next;
      }
      return entries;
    }
    if (layout?.all.some((fold) => fold.start === lineIndex || fold.end === lineIndex)) return [];
    const concealed = lineConcealed(view.state, lineIndex);
    if (!concealed.length) {
      const entries: VisibleEntry[] = [];
      for (let at = 0; at < line.text.length;) {
        const next = Math.max(at + 1, findClusterBreak(line.text, at));
        entries.push({ start: at, end: next, char: line.text.slice(at, next) });
        at = next;
      }
      return entries;
    }
    return visibleStops(line.text, concealed).map((stop) => {
      const mark = concealed.find((range) => range.mark && range.from === stop);
      const end = Math.max(stop + 1, mark ? mark.to : findClusterBreak(line.text, stop));
      return { start: stop, end, char: line.text.slice(stop, end) };
    });
  };
  const captureCopyText = (): string | null => {
    const vim = cm.state.vim;
    if (!vim?.visualMode) return null;
    const doc = view.state.doc;
    const lines = controller.windowLines(side);
    const skipLine = (index: number) => lines[index] !== undefined && addedQuoteLine(lines[index]!);
    const fullLines = Array.from({ length: doc.lines }, (_, index) => doc.line(index + 1).text);
    const layout = view.state.field(foldField, false);
    const edits = layout?.all.length ? foldLineEdits(fullLines, layout.all) : new Map();
    const stripSlices = (slices: FoldSlice[]) =>
      stripFoldTagSlices(fullLines, edits, slices).filter((line): line is string => line !== null);
    if (vim.visualLine) {
      const first = Math.min(vim.sel.anchor.line, vim.sel.head.line);
      const last = Math.max(vim.sel.anchor.line, vim.sel.head.line);
      const slices: FoldSlice[] = [];
      for (let line = first; line <= last; line++) {
        if (line < 0 || line >= doc.lines || skipLine(line)) continue;
        slices.push({ line, from: 0, to: doc.line(line + 1).text.length });
      }
      copiedLines = true;
      const kept = stripSlices(slices);
      return kept.length ? `${kept.join("\n")}\n` : "";
    }
    if (vim.visualBlock) {
      const anchor = vim.sel.anchor;
      const head = vim.sel.head;
      const fromLine = Math.min(anchor.line, head.line);
      const toLine = Math.max(anchor.line, head.line);
      const fromCol = Math.min(anchor.ch, head.ch);
      const toCol = Math.max(anchor.ch, head.ch);
      const slices: FoldSlice[] = [];
      for (let line = fromLine; line <= toLine; line++) {
        if (line < 0 || line >= doc.lines) continue;
        if (skipLine(line)) continue;
        const entries = visibleEntries(line).filter(
          (entry) => entry.start <= toCol && entry.end > fromCol,
        );
        if (!entries.length) {
          slices.push({ line, from: 0, to: 0 });
          continue;
        }
        slices.push({ line, from: entries[0]!.start, to: entries[entries.length - 1]!.end });
      }
      copiedLines = true;
      return stripFoldTagSlices(fullLines, edits, slices)
        .map((line) => line ?? "")
        .join("\n");
    }
    const ranges = view.state.selection.ranges.filter((range) => !range.empty);
    if (!ranges.length) return null;
    const pieces: string[] = [];
    for (const range of ranges) {
      const firstLine = doc.lineAt(range.from).number - 1;
      const lastLine = doc.lineAt(Math.max(range.from, range.to - 1)).number - 1;
      let firstEntry: { line: number; entry: VisibleEntry } | null = null;
      let lastEntry: { line: number; entry: VisibleEntry } | null = null;
      for (let line = firstLine; line <= lastLine; line++) {
        const docLine = doc.line(line + 1);
        if (range.to <= docLine.from || range.from > docLine.to) continue;
        const lineFrom = Math.max(0, range.from - docLine.from);
        const lineTo = Math.min(docLine.length, range.to - docLine.from);
        const entries = visibleEntries(line).filter(
          (entry) => entry.end > lineFrom && entry.start < lineTo,
        );
        if (!entries.length) continue;
        firstEntry ??= { line, entry: entries[0]! };
        lastEntry = { line, entry: entries[entries.length - 1]! };
      }
      if (!firstEntry || !lastEntry) continue;
      const slices: FoldSlice[] = [];
      if (firstEntry.line === lastEntry.line) {
        if (!skipLine(firstEntry.line))
          slices.push({
            line: firstEntry.line,
            from: firstEntry.entry.start,
            to: lastEntry.entry.end,
          });
      } else {
        for (let line = firstEntry.line; line <= lastEntry.line; line++) {
          if (skipLine(line)) continue;
          const docLine = doc.line(line + 1);
          if (line === firstEntry.line)
            slices.push({ line, from: firstEntry.entry.start, to: docLine.length });
          else if (line === lastEntry.line) slices.push({ line, from: 0, to: lastEntry.entry.end });
          else slices.push({ line, from: 0, to: docLine.length });
        }
      }
      pieces.push(stripSlices(slices).join("\n"));
    }
    if (!pieces.length) return null;
    copiedLines = true;
    return pieces.join("\n");
  };
  const getSelection = cm.getSelection.bind(cm);
  cm.getSelection = () => {
    selectedFrom = Math.min(
      ...cm.listSelections().flatMap(({ anchor, head }) => [anchor.line, head.line]),
    );
    const captured = captureCopyText();
    copiedText = captured;
    if (captured === null) copiedLines = false;
    return getSelection();
  };
  const copyChangedRegister = (before: string[]) => {
    const result = register();
    if (result.keyBuffer === before || !controller.options.clipboard) return;
    const lines = controller.windowLines(side);
    const override = copiedText;
    const usedLines = copiedLines;
    copiedText = null;
    copiedLines = false;
    let text = override ?? result.toString();
    if (override === null || !usedLines) {
      if (override === null && lines.some(addedQuoteLine)) {
        const first = selectedFrom;
        text = text
          .split("\n")
          .filter((part, offset, parts) => {
            const line = lines[first + offset];
            const lineEnd = offset === parts.length - 1 && part === "";
            return lineEnd || line === undefined || !addedQuoteLine(line);
          })
          .join("\n");
      }
      text = stripFoldTags(text);
    }
    void copyText(text, controller.options.clipboard);
  };
  const copyYank = () => {
    const current = yank;
    yank = undefined;
    if (current && current.operation === cm.curOp) copyChangedRegister(current.before);
  };
  cm.on("vim-command-done", beginCommand);
  cm.on("cursorActivity", copyYank);
  cm.on("vim-keypress", syncMode);
  const invoke = (entry: KeymapEntry, context: ActionContext, event: KeyboardEvent) => {
    if (!entry.to) return;
    const mappingKey = "<SukunaDispatch>";
    const mode = getCM(view)?.state.vim?.visualMode ? "visual" : "normal";
    if ("keys" in entry.to) {
      if (mappedMotion) return runMappedKeys(cm, entry.to.keys, mappedMotion, event);
      const keys = entry.to.keys;
      Vim.noremap(mappingKey, keys, mode);
    } else {
      const name = entry.to.action;
      Vim.defineAction("sukunaDispatch", () => {
        if (context.selection && (name === "stock.question" || name === "stock.instruct"))
          Vim.handleKey(cm, "<Esc>", "mapping");
        void controller.run(name, context);
      });
      Vim.mapCommand(mappingKey, "action", "sukunaDispatch", {}, { context: mode });
    }
    try {
      Vim.handleKey(cm, mappingKey, "user");
    } finally {
      Vim.unmap(mappingKey, mode);
    }
  };
  const receive = (event: KeyboardEvent) => {
    if (controller.answer(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.isComposing || event.defaultPrevented) return;
    prefix = controller.snapshot().prefix;
    const token = controller.bindingKey(event);
    if (!token) return;
    if (event.ctrlKey && event.key === "[" && event.target !== view.contentDOM) {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.target?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      return;
    }
    const state = cm.state.vim;
    if (
      !prompt &&
      token === "<CR>" &&
      event.target instanceof HTMLInputElement &&
      state?.inputState.operator === "yank" &&
      state.inputState.registerName !== "+"
    ) {
      const before = register().keyBuffer;
      event.target.addEventListener("keydown", () => copyChangedRegister(before), { once: true });
      return;
    }
    if (event.target !== view.contentDOM && !(event.ctrlKey && event.key === "[")) return;
    if (state?.insertMode || (state?.expectLiteralNext && !prefix)) return;
    if (!prefix && token === "0" && vimCount(view)) {
      controller.update({ number: vimCount(view) + token });
      return;
    }
    const context = state?.visualMode ? "visual" : prompt ? "prompt" : "normal";
    const full = `${prefix}${token}`;
    const { matches, exact, stale } = controller.matchInputKeys(
      context,
      viewName,
      full,
      prompt,
      context === "normal" ? controller.currentLine(side)?.kind : undefined,
    );
    if (state?.inputState.operator && !prefix && !matches.some(({ to }) => to && "keys" in to))
      return;
    const consume = () => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    if (token === "<Esc>" && (prefix || !exact)) {
      consume();
      prefix = "";
      controller.update({ prefix: "", number: "", notice: null });
      Vim.handleKey(cm, "<Esc>", "user");
      return;
    }
    if (exact) {
      consume();
      if (exact.to && "action" in exact.to && exact.to.action === "open") {
        const count = vimCount(view);
        if (count) Vim.handleKey(cm, "<Esc>", "mapping");
        controller.update({ number: count });
      }
      prefix = "";
      controller.update({ prefix: "" });
      const selection = bufferSelection(view);
      invoke(
        exact,
        {
          ...controller.context(side),
          view: viewName,
          text: cm.getSelection(),
          selection,
        },
        event,
      );
      return;
    }
    if (matches.length > 0 || (!prompt && full === controller.leader) || full === "<C-w>") {
      consume();
      prefix = full;
      controller.waitForKey(viewName, prefix, matches);
      return;
    }
    const previous = prefix;
    prefix = "";
    if (stale) {
      consume();
      if (vimCount(view)) Vim.handleKey(cm, "<Esc>", "mapping");
      controller.discardStaleKeys(side);
      return;
    }
    controller.update({ prefix: "" });
    if (
      (!prompt && (previous.startsWith(controller.leader) || previous.startsWith(defaultLeader))) ||
      previous.startsWith("<C-w>")
    ) {
      consume();
      return;
    }
    if (previous) {
      for (const key of parseKeys(previous) ?? []) Vim.handleKey(cm, key, "user");
      if (prompt && token === "<Tab>") consume();
    }
    const count = `${cm.state.vim?.inputState.keyBuffer.join("") ?? ""}${token}`;
    controller.update({ number: /^[1-9]\d*$/.test(count) ? count : "" });
  };
  view.dom.addEventListener("keydown", receive, true);
  return () => {
    attached = false;
    stopReset();
    view.dom.removeEventListener("keydown", receive, true);
    cm.off("vim-mode-change", modeChanged);
    cm.off("vim-command-done", beginCommand);
    cm.off("cursorActivity", copyYank);
    cm.off("vim-keypress", syncMode);
    Reflect.deleteProperty(cm, "getSelection");
  };
}
