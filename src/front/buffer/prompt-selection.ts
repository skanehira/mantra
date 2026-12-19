import { EditorSelection, type Text, Transaction } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import {
  Vim,
  type CodeMirror,
  type CM5RangeInterface,
  type InputStateInterface,
  type Pos,
  type vimState,
} from "@replit/codemirror-vim";
import { codePointEdge } from "../../shared/stock-columns";
import { findCompletionWord, isCompletionSpace, type CompletionTrigger } from "./completion-window";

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

type Shape = { width: number; height: number };

function rectangle({ anchor, head }: CM5RangeInterface) {
  return {
    start: { line: Math.min(anchor.line, head.line), ch: Math.min(anchor.ch, head.ch) },
    width: Math.abs(anchor.ch - head.ch) + 1,
    height: Math.abs(anchor.line - head.line) + 1,
  };
}

export function editRows(doc: Text, start: Pos, { width, height }: Shape) {
  const length = Math.min(height, doc.lines - start.line);
  return Array.from({ length }, (_, index) => {
    const line = start.line + index;
    const text = doc.line(line + 1).text;
    return {
      line,
      from: codePointEdge(text, start.ch, false),
      to: codePointEdge(text, start.ch + width, true),
    };
  });
}

function insertPositions(doc: Text, start: Pos, shape: Shape, append: boolean) {
  return editRows(doc, start, shape).map(({ line, from, to }) => ({
    line,
    ch: append ? to : from,
  }));
}

export function pasteRows(
  text: string,
  repeat: number,
  indent: string | undefined,
  tabSize: number,
) {
  const lines = text.split("\n");
  if (indent !== undefined) {
    const columns = (line: string) =>
      line.match(/^[ \t]*/)![0].replaceAll("\t", " ".repeat(tabSize)).length;
    const delta = columns(indent) - columns(lines[0]);
    return lines.map(
      (line) =>
        line && (" ".repeat(Math.max(0, delta + columns(line))) + line.trimStart()).repeat(repeat),
    );
  }
  return lines.map((line) => line.repeat(repeat));
}

export function pasteTarget(doc: Text, start: Pos, shape: Shape, after: boolean, endLine: number) {
  const positions = insertPositions(doc, start, shape, after);
  const keptBreaks = Math.min(shape.height - 1, endLine - start.line);
  for (let i = 1; i <= keptBreaks; i++) positions[i].ch = 0;
  const missing = shape.height - positions.length;
  for (let i = positions.length; i < shape.height; i++)
    positions.push({ line: start.line + i, ch: 0 });
  return { positions, keptBreaks, missing };
}

function preparePaste(cm: CodeMirror, state: vimState, cursor: Pos) {
  const input = state.lastEditInputState;
  const command = state.lastEditActionCommand;
  if (!input || command?.action !== "paste") return;
  const register = Vim.getRegisterController().getRegister(input.registerName);
  if (register.linewise || (!register.blockwise && state.visualMode)) return;
  const { doc, selection, tabSize } = cm.cm6.state;
  const after = !state.visualMode && !!command.actionArgs?.after;
  const width = after && cursor.ch < doc.line(cursor.line + 1).length ? 1 : 0;
  if (!register.blockwise) {
    const [start] = insertPositions(doc, cursor, { width, height: 1 }, after);
    return { kind: "character" as const, start, offset: start.ch - cursor.ch - Number(after) };
  }
  const indent = command.actionArgs?.matchIndent ? cm.getLine(cursor.line) : undefined;
  const lines = pasteRows(register.toString(), input.getRepeat() || 1, indent, tabSize);
  const start = state.visualBlock
    ? rectangle(state.sel).start
    : cm.posFromIndex(selection.main.from);
  const endLine =
    state.visualMode && !state.visualBlock ? cm.posFromIndex(selection.main.to).line : start.line;
  const target = pasteTarget(doc, start, { width, height: lines.length }, after, endLine);
  const replacements = lines.map((line, i) => {
    if (state.visualMode || !line) return line;
    const length = cm.getLine(start.line + i).length;
    return " ".repeat(Math.max(0, start.ch + width - length)) + line;
  });
  return { kind: "block" as const, ...target, replacements, visual: state.visualMode };
}

type RowInsert = {
  text: string;
  spaces: (number | null)[];
  replacement?: { word: string; removed: number };
};
type BlockEdit = Shape & { contents: RowInsert[] };
type Insertion = { positions: Pos[]; block?: BlockEdit };
type Command = {
  doc: Text;
  previous: InputStateInterface | void;
  paste?: ReturnType<typeof preparePaste>;
  insert?: Insertion;
  replay?: { ranges: CM5RangeInterface[]; contents: string[]; cursor: Pos; restore: () => void };
};

function cursorRanges(positions: Pos[]) {
  return positions.map((pos) => ({ anchor: pos, head: pos }));
}

function completionCursors({ changes, transactions, state }: ViewUpdate) {
  const event = transactions
    .map((tr) => tr.annotation(Transaction.userEvent))
    .find((name) => name === "input.complete" || name === "input.complete.continue");
  if (!event) return;
  const cursors = new Set(state.selection.ranges.map((range) => range.head));
  const completed = new Map<number, { from: number; cursor: number; endsWord: boolean }>();
  changes.iterChanges((from, to, _start, end) => {
    const cursor = cursors.has(end) ? end : end + 1;
    if (cursors.has(cursor))
      completed.set(to, { from, cursor, endsWord: event === "input.complete" });
  });
  return completed;
}

function recordInsert(cm: CodeMirror, positions: Pos[], block: BlockEdit) {
  const rows = positions.map(({ line, ch }) => {
    const { from, text } = cm.cm6.state.doc.line(line + 1);
    const spaces: RowInsert["spaces"] = [];
    return { from, to: from + ch, prefix: text.slice(0, ch), word: "", spaces };
  });
  return {
    update(update: ViewUpdate) {
      const { changes } = update;
      const completed = completionCursors(update);
      for (const row of rows) {
        row.spaces = row.spaces.map((pos) => {
          if (pos === null) return null;
          const start = changes.mapPos(pos, 1);
          return start < changes.mapPos(pos + 1, -1) ? start : null;
        });
        const completion = completed?.get(row.to);
        if (completion) {
          row.word ||= row.prefix.slice(completion.from - row.from);
          if (completion.endsWord) row.spaces.push(completion.cursor - 1);
        }
        row.from = changes.mapPos(row.from, -1);
        row.to = completion?.cursor ?? changes.mapPos(row.to, 1);
      }
    },
    finish() {
      block.contents = rows.map(({ from, to, prefix, spaces, word }) => {
        const text = cm.cm6.state.doc.sliceString(from, to);
        let common = 0;
        while (common < prefix.length && prefix[common] === text[common]) common++;
        common = codePointEdge(text, common, false);
        const removed = prefix.length - common;
        return {
          replacement: word && removed <= word.length ? { word, removed } : undefined,
          text: text.slice(common),
          spaces: spaces.map((pos) => (pos === null ? null : pos - from - common)),
        };
      });
    },
  };
}

export function repeatInsert({ text, spaces }: RowInsert, after: string) {
  let consumed = 0;
  for (const pos of spaces) {
    const blank = after.charAt(consumed);
    const reuse = isCompletionSpace(blank);
    if (pos !== null) text = text.slice(0, pos) + (reuse ? blank : " ") + text.slice(pos + 1);
    if (reuse) consumed++;
  }
  return { text, consumed };
}

export function repeatRow(
  content: RowInsert,
  line: string,
  from: number,
  to: number,
  sources: readonly CompletionTrigger[],
) {
  const { replacement } = content;
  if (replacement) {
    const word = findCompletionWord(line, from, sources);
    if (!word || line.slice(word.from, from) !== replacement.word)
      return { from, to: from, text: "" };
    from -= replacement.removed;
  }
  const { text, consumed } = repeatInsert(content, line.slice(to));
  return { from, to: to + consumed, text };
}

export function alignPromptSelections(cm: CodeMirror, sources: readonly CompletionTrigger[]) {
  let active: { command?: Command } = {};
  const edits = new WeakMap<InputStateInterface, BlockEdit>();
  let recording: ReturnType<typeof recordInsert> | undefined;
  const getCursor = cm.getCursor.bind(cm);
  const setCursor = cm.setCursor.bind(cm);
  const setSelections = cm.setSelections.bind(cm);
  const replaceRange = cm.replaceRange.bind(cm);
  const replaceSelections = cm.replaceSelections.bind(cm);

  const operation = cm.operation.bind(cm);
  cm.operation = (fn, force) => {
    const previous = active;
    active = {};
    try {
      return operation(fn, force);
    } finally {
      active.command?.replay?.restore();
      active = previous;
    }
  };

  cm.on("vim-command-done", () => {
    const state = cm.state.vim;
    if (!cm.curOp || !state) return;
    const { doc } = cm.cm6.state;
    const { isPlaying, lastInsertModeChanges } = Vim.getVimGlobalState_().macroModeState;
    const input = state.lastEditInputState;
    const command: Command = { doc, previous: isPlaying ? undefined : input };
    const edit = active.command && isPlaying && input && edits.get(input);
    active.command = command;
    if (!edit) return;
    const cursor = getCursor();
    const append = state.lastEditActionCommand?.actionArgs?.insertAt === "endOfSelectedArea";
    const change = input.operator === "change";
    const contents: string[] = [];
    const ranges = editRows(doc, cursor, edit).map(({ line, from, to }, i) => {
      const row = repeatRow(
        edit.contents[i],
        doc.line(line + 1).text,
        append ? to : from,
        append || change ? to : from,
        sources,
      );
      contents.push(row.text);
      return {
        anchor: { line, ch: row.from },
        head: { line, ch: row.to },
      };
    });
    const { changes } = lastInsertModeChanges;
    lastInsertModeChanges.changes = [];
    command.replay = {
      ranges,
      contents,
      cursor,
      restore: () => {
        lastInsertModeChanges.changes = changes;
      },
    };
    if (!change) {
      setSelections(ranges, 0);
      replaceSelections(contents);
    }
  });

  cm.on("cursorActivity", () => {
    const state = cm.state.vim;
    if (state?.insertMode && state.lastEditInputState && edits.has(state.lastEditInputState))
      Vim.getVimGlobalState_().macroModeState.lastInsertModeChanges.ignoreCount = 0;
  });

  cm.on("vim-mode-change", () => {
    const state = cm.state.vim;
    if (!state?.insertMode) {
      recording?.finish();
      recording = undefined;
    }
    if (!state?.visualMode || state.visualLine) return;
    if (!state.insertMode) return alignVisualCorners(cm, state.sel);
    const { command } = active;
    if (!command || command.insert || command.replay) return;
    const append = state.lastEditActionCommand?.actionArgs?.insertAt === "endOfSelectedArea";
    if (state.visualBlock) {
      const shape = rectangle(state.sel);
      const block: BlockEdit = { width: shape.width, height: shape.height, contents: [] };
      if (state.lastEditInputState) edits.set(state.lastEditInputState, block);
      command.insert = {
        positions: insertPositions(command.doc, shape.start, shape, append),
        block,
      };
    } else if (append) {
      command.insert = { positions: [getCursor("end")] };
    }
  });

  cm.getCursor = (side) => {
    const cursor = getCursor(side);
    const state = cm.state.vim;
    const { command } = active;
    if (
      !side &&
      command &&
      state?.lastEditActionCommand?.action === "paste" &&
      state.lastEditInputState !== command.previous
    ) {
      command.previous = state.lastEditInputState;
      command.paste = preparePaste(cm, state, cursor);
    }
    return cursor;
  };

  cm.setCursor = (line: number | Pos, ch?: number) => {
    const { command } = active;
    if (command?.replay && !cm.state.vim?.insertMode) {
      command.replay.restore();
      return setCursor(command.replay.cursor);
    }
    if (typeof line === "number") return setCursor(line, ch!);
    const paste = command?.paste;
    if (paste?.kind === "character")
      return setCursor(
        line.line,
        codePointEdge(cm.getLine(line.line), line.ch + paste.offset, false),
      );
    if (paste?.kind === "block") return setCursor(paste.positions[0]);
    setCursor(line);
  };

  cm.setSelections = (ranges, primary) => {
    const state = cm.state.vim;
    const { command } = active;
    const paste = command?.paste;
    if (paste?.kind === "block" && primary === undefined) {
      if (paste.missing) replaceRange("\n".repeat(paste.missing), { line: cm.lineCount(), ch: 0 });
      return setSelections(cursorRanges(paste.positions), 0);
    }
    const insert = command?.insert;
    if (state?.visualMode) {
      if (command?.replay && state.visualBlock) {
        if (!state.lastEditInputState?.operatorArgs?.linewise)
          return setSelections(command.replay.ranges, 0);
        ranges.length = Math.min(ranges.length, command.replay.ranges.length);
        primary = Math.min(primary ?? 0, ranges.length - 1);
      }
      if (!state.visualLine) alignVisualRanges(cm, ranges);
      return setSelections(ranges, primary);
    }
    if (!insert) return setSelections(ranges, primary);
    setSelections(cursorRanges(insert.positions), 0);
    const { block } = insert;
    if (!block) return;
    recording = recordInsert(cm, insert.positions, block);
  };

  cm.replaceRange = (text, start, end, source) => {
    const paste = active.command?.paste;
    if (paste?.kind === "block") return;
    replaceRange(text, paste?.start ?? start, end, source);
  };

  cm.replaceSelections = (replacements: string[] | string) => {
    const { command } = active;
    const rows = typeof replacements === "string" ? replacements.split("\n") : replacements;
    if (command?.replay) {
      if (cm.state.vim?.lastEditInputState?.operatorArgs?.linewise) {
        replaceSelections(rows);
        setSelections(cursorRanges(command.replay.ranges.map(({ anchor }) => anchor)), 0);
      }
      return replaceSelections(command.replay.contents);
    }
    const paste = command?.paste;
    if (paste?.kind === "block") {
      if (paste.visual && typeof replacements !== "string")
        return replaceSelections(paste.keptBreaks ? ["\n".repeat(paste.keptBreaks)] : rows);
      if (cm.state.vim) cm.state.vim.lastPastedText = undefined;
      return replaceSelections(paste.replacements);
    }
    replaceSelections(rows);
  };

  return (update: ViewUpdate) => recording?.update(update);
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
