import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  Vim,
  type CodeMirror,
  type CM5RangeInterface,
  type Operation,
  type Pos,
} from "@replit/codemirror-vim";
import { codePointEdge } from "../../shared/stock-columns";

function alignVisualCorners(cm: CodeMirror, { anchor, head }: CM5RangeInterface) {
  const first = cm.getLine(anchor.line);
  if (anchor.ch < first.length) {
    const start = codePointEdge(first, anchor.ch, false);
    if (start !== anchor.ch && head.line === anchor.line && head.ch === anchor.ch + 1)
      head.ch = start;
    anchor.ch = start;
  }
  const last = cm.getLine(head.line);
  if (head.ch < last.length) head.ch = codePointEdge(last, head.ch, false);
}

function alignVisualRanges(cm: CodeMirror, ranges: CM5RangeInterface[]) {
  for (const { anchor, head } of ranges) {
    if (anchor.line === head.line && anchor.ch === head.ch) continue;
    const forward = anchor.line === head.line ? anchor.ch < head.ch : anchor.line < head.line;
    const first = cm.getLine(anchor.line);
    anchor.ch = codePointEdge(first, anchor.ch, !forward);
    head.ch = codePointEdge(
      anchor.line === head.line ? first : cm.getLine(head.line),
      head.ch,
      forward,
    );
  }
}

function blockCursors(cm: CodeMirror, count: number) {
  const { line, ch } = cm.getCursor();
  return Array.from({ length: count }, (_, i) => {
    const cursor = { line: line + i, ch };
    return { anchor: cursor, head: cursor };
  });
}

type Block = { columns: Map<number, number>; source?: number };

export function alignPromptSelections(cm: CodeMirror) {
  const blocks = new WeakMap<Operation, Block>();
  const rememberEdges = (append: boolean) => {
    if (!cm.curOp) return;
    const edge = append ? Math.max : Math.min;
    const columns = new Map<number, number>();
    for (const { anchor, head } of cm.listSelections())
      columns.set(anchor.line, edge(anchor.ch, head.ch));
    blocks.set(cm.curOp, { columns });
  };
  cm.on("vim-mode-change", () => {
    const state = cm.state.vim;
    if (!state?.visualMode || state.visualLine) return;
    if (!state.insertMode) alignVisualCorners(cm, state.sel);
    else if (state.visualBlock)
      rememberEdges(state.lastEditActionCommand?.actionArgs?.insertAt === "endOfSelectedArea");
  });

  const setCursor = cm.setCursor.bind(cm);
  cm.setCursor = (line: number | Pos, ch?: number) => {
    if (typeof line === "number") return setCursor(line, ch!);
    const block = cm.curOp && blocks.get(cm.curOp);
    if (!block || block.source !== line.ch) return setCursor(line);
    setCursor(line.line, block.columns.get(line.line) ?? line.ch);
  };

  const setSelections = cm.setSelections.bind(cm);
  cm.setSelections = (ranges, primary) => {
    const state = cm.state.vim;
    const command = state?.lastEditActionCommand;
    const paste = primary === undefined && command?.action === "paste";
    if (!paste && state?.visualMode) {
      if (!state.visualLine) alignVisualRanges(cm, ranges);
      return setSelections(ranges, primary);
    }

    const block = cm.curOp && blocks.get(cm.curOp);
    const { isPlaying, lastInsertModeChanges } = Vim.getVimGlobalState_().macroModeState;
    const repeat =
      isPlaying &&
      ranges.every(({ anchor, head }) => anchor.line === head.line && anchor.ch === head.ch) &&
      lastInsertModeChanges.visualBlock;
    if (!block && !paste && !repeat) return setSelections(ranges, primary);

    if (paste && state?.visualMode && state.lastPastedText) {
      const count = state.lastPastedText.split("\n").length;
      const missing = cm.getCursor().line + count - cm.lineCount();
      if (missing > 0) cm.replaceRange("\n".repeat(missing), { line: cm.lineCount(), ch: 0 });
      ranges = blockCursors(cm, count);
    } else if (repeat && ranges.length === 0) {
      ranges = blockCursors(cm, Math.abs(repeat) + 1);
    }

    const after = paste
      ? !state?.visualMode && command.actionArgs?.after
      : command?.actionArgs?.insertAt === "endOfSelectedArea";
    const source = ranges[0].anchor.ch;
    const columns = block?.columns ?? new Map<number, number>();
    for (const { anchor, head } of ranges) {
      const ch =
        columns.get(anchor.line) ?? codePointEdge(cm.getLine(anchor.line), anchor.ch, !!after);
      columns.set(anchor.line, ch);
      anchor.ch = head.ch = ch;
    }
    if (cm.curOp) blocks.set(cm.curOp, { columns, source });
    setSelections(ranges, primary);
  };

  const replaceSelections = cm.replaceSelections.bind(cm);
  cm.replaceSelections = (replacements: string[] | string) => {
    const state = cm.state.vim;
    if (typeof replacements === "string") {
      if (state) state.lastPastedText = undefined;
      replaceSelections(replacements.split("\n"));
    } else {
      replaceSelections(replacements);
      if (state?.visualMode && state.lastPastedText) rememberEdges(false);
    }
  };
}

export function alignPasteCursors(_event: ClipboardEvent, view: EditorView) {
  const { doc, selection } = view.state;
  const ranges = selection.ranges.map((range) => {
    if (!range.empty) return range;
    const line = doc.lineAt(range.head);
    const anchor = line.from + codePointEdge(line.text, range.head - line.from, true);
    return anchor === range.head ? range : EditorSelection.cursor(anchor);
  });
  if (ranges.some((range, i) => range !== selection.ranges[i]))
    view.dispatch({ selection: EditorSelection.create(ranges, selection.mainIndex) });
}
