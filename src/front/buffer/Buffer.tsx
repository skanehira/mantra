import { matchReceivedText } from "../lib/files/received-text";
import type { WebLink } from "../lib/files/markdown-links";
import {
  cursorBar,
  cursorLink,
  foldField,
  holdLink,
  holdPointer,
  webLinkSource,
  webLinkAt,
} from "../lib/files/markdown-decorations";
import { useContext, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
// oxlint-disable-next-line no-restricted-imports -- CodeMirror の EditorView は要素の寿命に合わせて 1 度だけ作り、追記は dispatch で当てるため effect が要る
import { useEffect } from "react";
import {
  ChangeSet,
  Compartment,
  EditorSelection,
  EditorState,
  Facet,
  findClusterBreak,
  type Extension,
  type SelectionRange,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  drawSelection,
  EditorView,
  scrollPastEnd as scrollBeyondEnd,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { getCM, Vim, vim, type SearchStateInterface } from "@replit/codemirror-vim";
import { bufferDisclosure, type ColumnDef, type LineInfo } from "./line";
import {
  linkViews,
  BufferControllerContext,
  SplitWindowContext,
  ScreenOpeningContext,
  windowId,
  type WindowHandle,
} from "./controller";
import type { SavedPosition } from "./position-store";
import { menuAt, numberMenus, numberMenuOperation } from "./menu";
import { FrameContext } from "./Frame";
import { applyVim, runVisualMotion, vimCount, vimMode } from "./keymap/apply-vim";
import { eventKey } from "./keymap/notation";
import { canPlaceCursor, initialLine, placeCursor } from "./no-cursor";
import { findGroupLine, findSeqLine } from "./seq-index";
import {
  bufferChangeFilter,
  restoreFoldPosition,
  keepLinkColumn,
  searchMatchAnnotation,
  tagPosition,
  type SearchMatch,
  bufferColumns,
  bufferCursorFilter,
  bufferField,
  bufferTransaction,
  initialBufferView,
  type BufferTransactionOptions,
} from "./state";
import {
  appendLines,
  BUFFER_LINE_SEPARATOR,
  contentLines,
  contentText,
  createContent,
  prependLines,
  replaceAllLines,
  replaceLines,
  setTailLines,
  tailPartRange,
  type BufferContent,
  type BufferOp,
  type LineRange,
  type TailPart,
} from "./tail";
import { bufferMarks } from "./gutters";
import {
  sentMessages,
  messageMarkdown,
  toggleHeading,
  foldKeys,
  foldButton,
  foldMotion,
  placeFirstStop,
  visibleSelection,
  concealedCursorLetter,
  cursorOnMark,
} from "./markdown";
import { imageResized } from "./image-item";
import { imagesAtCursor, imagesAtElement, isMarkdownImage } from "../lib/files/markdown-images";
import { questionImageOpener } from "../lib/files/question-images";
import {
  diagramsAtCursor,
  diagramsAtElement,
  isMermaidDiagram,
} from "../lib/files/markdown-mermaid";
import { headingLines, refreshMarks, type BufferMarks } from "./marks";
import { flashField, setFlash, type FlashRange } from "./flash";
import {
  WorkingActivity,
  workingDisplay,
  type WorkingTarget,
} from "../lib/conversation/work-monitor";
import {
  bufferTheme,
  CONCEALED_CURSOR,
  CURSOR_LETTER,
  BAR_CURSOR,
  MARK_CURSOR,
  CLICKABLE,
  MENU_BUTTON,
  MENU_ON_CURSOR,
  MENU_PLAIN,
  QUOTE_BUTTON,
  STEADY_CURSOR,
  VISUAL_CHAR,
  VISUAL_LINE_END_CURSOR,
  VISUAL_SELECTION,
  type BufferSide,
} from "./theme";

const selectedCharacters = Decoration.mark({ class: VISUAL_SELECTION });
const lineEndCursorMark = Decoration.mark({ class: VISUAL_LINE_END_CURSOR });

function alignVisualCharacters(view: EditorView) {
  const vim = getCM(view)?.state.vim;
  const { doc, selection } = view.state;
  const { from, to, head } = selection.main;
  if (!vim || from >= to) return;
  const first = doc.lineAt(from);
  const last = doc.lineAt(to);
  const start = { line: first.number - 1, ch: from - first.from };
  const right = head === to ? vim.sel.head : vim.sel.anchor;
  const atBreak = right.line === last.number - 1 && right.ch === last.length && to === last.to;
  const end = {
    line: last.number - 1,
    ch: atBreak ? last.length : findClusterBreak(last.text, to - last.from, false),
  };
  vim.sel = head === to ? { anchor: start, head: end } : { anchor: end, head: start };
}

function visualLineEndCursor(view: EditorView) {
  const head = getCM(view)?.state.vim?.sel.head;
  const { doc } = view.state;
  if (!head || head.line < 0 || head.line >= doc.lines) return;
  const line = doc.line(head.line + 1);
  const lastCharacter = findClusterBreak(line.text, line.length, false);
  if (head.ch >= lastCharacter && head.ch < line.length)
    return lineEndCursorMark.range(line.from + lastCharacter, line.to);
}

const characterSelection = ViewPlugin.define(
  () => ({
    decorations: Decoration.none,
    update(update: ViewUpdate) {
      if (!update.selectionSet && !update.docChanged) return;
      if (vimMode(update.view) !== "VISUAL") {
        this.decorations = Decoration.none;
        return;
      }
      alignVisualCharacters(update.view);
      const ranges = update.state.selection.ranges.flatMap(({ from, to }) =>
        from < to ? [selectedCharacters.range(from, to)] : [],
      );
      const cursor = visualLineEndCursor(update.view);
      if (cursor) ranges.push(cursor);
      this.decorations = Decoration.set(ranges, true);
    },
  }),
  { decorations: (plugin) => plugin.decorations },
);

const activeLineMark = Decoration.line({ class: "cm-activeLine" });

function activeLines(view: EditorView) {
  const { state } = view;
  const lines = state.field(bufferField).lines;
  const starts = new Set<number>();
  for (const { head } of state.selection.ranges) {
    if (lines[state.doc.lineAt(head).number - 1]?.kind !== "image")
      starts.add(view.lineBlockAt(head).from);
  }
  return Decoration.set(
    [...starts].map((start) => activeLineMark.range(start)),
    true,
  );
}

const cursorLine = ViewPlugin.define(
  (view) => ({
    decorations: activeLines(view),
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet) this.decorations = activeLines(update.view);
    },
  }),
  { decorations: (plugin) => plugin.decorations },
);

type LinePosition = { line: number; column?: number };
type LinePositionOptions = {
  remember?: boolean;
  topLine?: number;
  column?: number;
  end?: boolean;
};

export type BufferHandle = {
  append(lines: LineInfo[], clearTail?: TailPart[]): void;
  prepend(lines: LineInfo[]): void;
  replace(from: number, to: number, lines: LineInfo[]): void;
  setTail(part: TailPart, lines: LineInfo[], breaks?: readonly number[]): void;
  replaceAll(
    lines: LineInfo[],
    options?: {
      missingCursorTarget?: string;
      ready?: boolean;
      position?: LinePosition;
      topLine?: number;
      followTail?: boolean;
    },
  ): void;
  position?(): {
    line: number;
    column: number;
    topLine: number;
    id?: string;
    seq?: number;
    seqLine?: number;
  };
  place?(position: SavedPosition, options?: { restore?: boolean; firstCharacter?: boolean }): void;
  setDisplay?(extension: Extension): void;
  jumpTo(line: number, options?: LinePositionOptions): void;
  searchQuery?(): string;
  restoreSearch?(query: string): void;
  cursorRevision?(): number;
  pushJump(line: number, record?: { seq: number }): void;
  findSeq(seq: number, seqLine?: number): number | null;
  flash?(range: FlashRange | null): void;
};

export type BufferProps = {
  side: BufferSide;
  posKey?: string;
  viewName?: string;
  name?: string;
  lines: LineInfo[];
  columns?: ColumnDef[];
  startLine?: number;
  startTopLine?: number;
  onScroll?: (topLine: number) => void;
  display?: Extension;
  marks?: BufferMarks;
  conversation?: boolean;
  followTail?: boolean;
  scrollPastEnd?: boolean;
  restorePosition?: boolean;
  temporary?: boolean;
  ready?: boolean;
  menuStart?: number;
  working?: WorkingTarget;
  onTopReached?: () => void;
  beforeSearch?: () => Promise<void>;
  onReady: (handle: BufferHandle) => void;
};

type CursorIntent =
  | { kind: "append" }
  | { kind: "prepend"; count: number }
  | { kind: "setTail"; from: number; to: number; count: number }
  | { kind: "replace"; from: number; to: number; count: number }
  | {
      kind: "replaceAll";
      position?: LinePosition;
      topLine?: number;
      missingCursorTarget?: string;
      followTail?: boolean;
    };

type Batch = {
  ready?: boolean;
  changes: ChangeSet;
  content: BufferContent;
  rebuild: LineRange;
  operations: { intent: CursorIntent; op: BufferOp; changes: ChangeSet }[];
};

function lineStart(lines: LineInfo[], index: number): number {
  let offset = 0;
  for (let current = 0; current < index && current < lines.length; current += 1) {
    offset += lines[current].text.length + 1;
  }
  return offset;
}

function unionRange(left: LineRange, right: LineRange, added: number): LineRange {
  return {
    from: Math.min(left.from, right.from),
    to: Math.max(left.to + Math.max(0, added), right.to),
  };
}

const tailFollowing = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

function lastVisibleLine(state: EditorState) {
  const { hidden } = state.field(foldField);
  const { lines } = state.field(bufferField);
  let line = state.doc.lines - 1;
  while (line > 0 && (hidden.has(line) || !canPlaceCursor(lines[line]))) line--;
  return line;
}

function revealTail(view: EditorView, head = view.state.selection.main.head): void {
  const { state } = view;
  if (isBusy(view) || state.doc.lineAt(head).number - 1 !== lastVisibleLine(state)) return;
  view.requestMeasure({
    key: revealTail,
    read: (view) =>
      (view.contentDOM.lastElementChild?.getBoundingClientRect().bottom ?? 0) -
      view.scrollDOM.getBoundingClientRect().bottom,
    write: (overflow, view) => {
      if (overflow <= 0) return;
      // measure の中で scrollTop を動かすと、同じ高さの変化を CodeMirror のスクロール
      // アンカーも補正して二重にスクロールする。measure が終わってから合わせ直す
      queueMicrotask(() => {
        if (!view.dom.isConnected) return;
        const rest =
          (view.contentDOM.lastElementChild?.getBoundingClientRect().bottom ?? 0) -
          view.scrollDOM.getBoundingClientRect().bottom;
        if (rest > 0) view.scrollDOM.scrollTop += rest;
      });
    },
  });
}

function searchShown(view: EditorView): SearchMatch | undefined {
  const match = view.state.field(tagPosition);
  return match && match.query === getCM(view)?.state.vim?.searchState_?.getQuery()
    ? match
    : undefined;
}

function createSearchState(): SearchStateInterface {
  let query: RegExp | undefined;
  let overlay: { query: RegExp } | null = null;
  let annotate: RegExp | null = null;
  return {
    highlightTimeout: undefined,
    getQuery: () => query!,
    setQuery(next) {
      query = typeof next === "string" ? new RegExp(next, "m") : next;
    },
    getOverlay: () => overlay!,
    setOverlay(next) {
      overlay = next;
    },
    isReversed: () => false,
    setReversed() {},
    getScrollbarAnnotate: () => annotate,
    setScrollbarAnnotate(next) {
      annotate = next;
    },
  };
}

function lastPlaceableLineRect(view: EditorView): { top: number; bottom: number } {
  const { state } = view;
  const pos = state.doc.line(lastVisibleLine(state) + 1).from;
  const line = state.doc.lineAt(pos);
  if (line.from >= view.viewport.from && line.to <= view.viewport.to) {
    const { node } = view.domAtPos(pos);
    const element = (node instanceof Element ? node : node.parentElement)?.closest(".cm-line");
    if (element) {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    }
  }
  const block = view.lineBlockAt(pos);
  return { top: block.top + view.documentTop, bottom: block.bottom + view.documentTop };
}

function tailLineVisible(view: EditorView, height?: number): boolean {
  const scroller = view.scrollDOM.getBoundingClientRect();
  const line = lastPlaceableLineRect(view);
  const bottom = scroller.top + (height ?? scroller.height);
  return line.top < bottom && line.bottom > scroller.top;
}

function followsTail(view: EditorView): boolean {
  if (!view.state.facet(tailFollowing)) return false;
  if (isBusy(view)) return false;
  const { state } = view;
  if (!state.selection.main.empty) return false;
  if (searchShown(view)) return false;
  return state.doc.lineAt(state.selection.main.head).number - 1 === lastVisibleLine(state);
}

function tailResizeFollow(view: EditorView): () => void {
  const reveal = followsTail(view) && tailLineVisible(view);
  return () => {
    if (reveal) revealTail(view);
  };
}

const SCROLL_ALIGN_MARGIN = 5;
const SCROLL_ALIGN_ATTEMPTS = 8;
const SCROLL_ALIGN_STABLE = 2;
type ScrollAlign = "start" | "top" | "nearest" | "end";

function contentEnd(view: EditorView): number {
  if (view.viewport.to >= view.state.doc.length) {
    const bottom = view.contentDOM.lastElementChild?.getBoundingClientRect().bottom;
    if (bottom !== undefined) return bottom - view.documentTop;
  }
  return view.lineBlockAt(view.state.doc.length).bottom;
}

// 本文を置き換えた直後は行の高さがまだ測られておらず、高さの見積もりで決めた位置へ
// スクロールすると、測り終えたあとの補正で目的の行が画面の外や下の余白に出ることがある。
// 測り終えてから目的の行の実際の位置に合わせ直し、落ち着くまで数フレーム確かめる。
function alignScroll(
  view: EditorView,
  pos: number,
  align: ScrollAlign,
  token: { current: number },
  id: number,
  attempt = 0,
  stable = 0,
): void {
  if (view.scrollDOM.clientHeight === 0) return;
  view.requestMeasure({
    key: alignScroll,
    read: (view) => {
      const block = view.lineBlockAt(pos);
      const rect = view.scrollDOM.getBoundingClientRect();
      const top = rect.top - view.documentTop;
      const bottom = rect.bottom - view.documentTop;
      const measured = pos >= view.viewport.from && pos <= view.viewport.to;
      let target: number | null = null;
      if (align === "start") {
        target = Math.max(0, block.top - SCROLL_ALIGN_MARGIN);
      } else if (align === "top") {
        target = Math.max(0, block.top);
      } else if (align === "end") {
        target = Math.max(0, contentEnd(view) - rect.height);
      } else if (block.top < top + SCROLL_ALIGN_MARGIN) {
        target = block.top - SCROLL_ALIGN_MARGIN;
      } else if (block.bottom > bottom - SCROLL_ALIGN_MARGIN) {
        target = block.bottom + SCROLL_ALIGN_MARGIN - (bottom - top);
      }
      return { target, measured, top };
    },
    write: ({ target, measured, top }, view) => {
      if (token.current !== id) return;
      const aligned = target === null || (Math.abs(target - top) <= 0.5 && measured);
      if (target !== null && !aligned) view.scrollDOM.scrollTop += target - top;
      const nextStable = aligned ? stable + 1 : 0;
      if (attempt >= SCROLL_ALIGN_ATTEMPTS || nextStable >= SCROLL_ALIGN_STABLE) {
        if (align !== "start" && align !== "top" && aligned) revealTail(view);
        return;
      }
      const next = () => {
        if (view.dom.isConnected && token.current === id)
          alignScroll(view, pos, align, token, id, attempt + 1, nextStable);
      };
      const win = view.dom.ownerDocument.defaultView;
      if (win) win.requestAnimationFrame(next);
      else window.requestAnimationFrame(next);
    },
  });
}

function revealTailWhenVisible(view: EditorView, previousHeight: number): void {
  if (!followsTail(view)) return;
  if (!tailLineVisible(view, previousHeight)) return;
  revealTail(view);
}

function revealTailOnScroll(view: EditorView, range: SelectionRange): boolean {
  revealTail(view, range.head);
  return false;
}

function isBusy(view: EditorView): boolean {
  const vimState = getCM(view)?.state.vim;
  if (vimState === undefined || vimState === null) return false;
  const input = vimState.inputState;
  return (
    vimState.visualMode ||
    vimState.insertMode ||
    vimState.status !== "" ||
    input.keyBuffer.length > 0 ||
    input.operator != null ||
    input.motion != null
  );
}

function cursorSelection(
  doc: Text,
  selection: EditorSelection,
  lines: LineInfo[],
  intent: CursorIntent,
  content: BufferContent,
  followTail: boolean,
): EditorSelection | undefined {
  const head = selection.main.head;
  const cursorLine = doc.lineAt(head).number - 1;
  const nextLines = contentLines(content);

  if (
    followTail &&
    nextLines.length > 0 &&
    (intent.kind === "append" ||
      intent.kind === "setTail" ||
      (intent.kind === "replaceAll" && intent.followTail === true))
  ) {
    return EditorSelection.single(lineStart(nextLines, nextLines.length - 1));
  }
  if (intent.kind === "append") return undefined;
  if (intent.kind === "prepend") return undefined;

  if (intent.kind === "replace" || intent.kind === "setTail") {
    const from = Math.max(0, Math.min(intent.from, lines.length));
    const to = Math.max(from, Math.min(intent.to, lines.length));
    if (cursorLine < from || cursorLine >= to || nextLines.length === 0) return undefined;
    const offset = Math.min(cursorLine - from, Math.max(0, intent.count - 1));
    const target = Math.min(from + offset, nextLines.length - 1);
    const column = head - doc.line(cursorLine + 1).from;
    const start = lineStart(nextLines, target);
    return EditorSelection.single(Math.min(start + column, start + nextLines[target].text.length));
  }

  if (intent.kind === "replaceAll" && intent.position && nextLines.length > 0) {
    const requested = Math.max(0, Math.min(intent.position.line, nextLines.length - 1));
    const target = initialLine(nextLines, requested);
    return EditorSelection.single(
      lineStart(nextLines, target) +
        Math.min(intent.position.column ?? 0, nextLines[target].text.length),
    );
  }

  const previous = lines[cursorLine];
  const id = previous?.id;
  const position = (index: number) => {
    const next = nextLines[index];
    const same =
      previous &&
      previous.id === next.id &&
      previous.seq === next.seq &&
      previous.text === next.text;
    return EditorSelection.single(
      lineStart(nextLines, index) + (same ? head - doc.line(cursorLine + 1).from : 0),
    );
  };
  if (id !== undefined) {
    const index = nextLines.findIndex((line) => line.id === id);
    if (index >= 0) return position(index);
  }
  if (nextLines.length === 0) return EditorSelection.single(0);
  const target = Math.max(0, Math.min(cursorLine, nextLines.length - 1));
  const positional = nextLines[target];
  if (
    intent.kind === "replaceAll" &&
    intent.missingCursorTarget &&
    (id !== undefined || positional.action || positional.target)
  ) {
    const fallback = nextLines.findIndex((line) => line.id === intent.missingCursorTarget);
    if (fallback >= 0) return EditorSelection.single(lineStart(nextLines, fallback));
  }
  return position(target);
}

type ReplyMap = {
  first: number;
  last: number;
  target: number;
  doc: Text;
  locate: (from: number, to?: number) => number | undefined;
};

function carrySelection(
  doc: Text,
  selection: EditorSelection,
  previous: LineInfo[],
  next: LineInfo[],
  linewise: boolean,
  reply?: ReplyMap,
): EditorSelection | undefined {
  const starts: number[] = [];
  const ids = new Map<string, number>();
  let offset = 0;
  for (const [index, line] of next.entries()) {
    starts.push(offset);
    offset += line.text.length + 1;
    if (line.id !== undefined) ids.set(line.id, index);
  }
  const inReply = (index: number) => reply && index >= reply.first && index <= reply.last;
  const findNextLine = (index: number) => {
    const old = previous[index];
    if (reply && inReply(index)) {
      const position = reply.locate(doc.line(index + 1).from);
      return position === undefined ? undefined : reply.doc.lineAt(position).number - 1;
    }
    return old?.id !== undefined
      ? ids.get(old.id)
      : old?.text === next[index]?.text
        ? index
        : undefined;
  };
  const mapPosition = (position: number) => {
    const line = doc.lineAt(position);
    const target = findNextLine(line.number - 1);
    if (target === undefined || next[target] === undefined) return;
    const column =
      linewise && position === line.to ? next[target].text.length : position - line.from;
    return starts[target] + Math.min(next[target].text.length, column);
  };
  const ranges = [];
  for (const range of selection.ranges) {
    const first = doc.lineAt(range.from).number - 1;
    const last = doc.lineAt(range.to).number - 1;
    if (reply && !linewise && inReply(first) && inReply(last)) {
      const from = reply.locate(range.from, range.to);
      if (from === undefined) return;
      const shift = from - range.from;
      ranges.push(EditorSelection.range(range.anchor + shift, range.head + shift));
      continue;
    }
    const firstNext = findNextLine(first);
    if (firstNext === undefined) return;
    for (let index = first + 1; index <= last; index++)
      if (findNextLine(index) !== firstNext + index - first) return;
    const anchor = mapPosition(range.anchor);
    const head = mapPosition(range.head);
    if (anchor === undefined || head === undefined) return;
    if (
      reply &&
      !linewise &&
      doc.sliceString(range.from, range.to) !==
        reply.doc.sliceString(Math.min(anchor, head), Math.max(anchor, head))
    )
      return;
    ranges.push(EditorSelection.range(anchor, head));
  }
  return EditorSelection.create(ranges, selection.mainIndex);
}

function replyMap(state: EditorState, content: BufferContent, nextDoc: Text): ReplyMap | undefined {
  const partial = state.field(foldField).sources.find((source) => source.partial !== undefined);
  if (!partial) return;
  const { first, last } = partial;
  const origin = state.doc.line(first + 1).from;
  const { confirmedReply, committed, tail } = content;
  let target: number;
  let end: number;
  let received = partial.text;
  let breaks: readonly number[] = [];
  if (confirmedReply && confirmedReply.epoch === partial.partial) {
    target = committed.findIndex((line) => line.markdown && line.seq === confirmedReply.seq);
    if (target < 0) return;
    breaks = confirmedReply.breaks ?? [];
    if (breaks.length)
      received = confirmedReply.received
        .filter((line) => line.markdown)
        .map((line) => line.text)
        .join(BUFFER_LINE_SEPARATOR);
    end = target;
    while (
      committed[end + 1]?.markdown &&
      committed[end + 1].seq === confirmedReply.seq &&
      committed[end + 1].kind !== "ask"
    )
      end++;
  } else {
    const start = tail.reply.findIndex((line) => line.markdown);
    if ((content.replyEpoch ?? 0) !== partial.partial || start < 0) return;
    target = committed.length + start;
    end = committed.length + tail.reply.length - 1;
  }
  const offset = nextDoc.line(target + 1).from;
  const locate = matchReceivedText(
    { from: origin, text: received, breaks, folds: partial.folds },
    { from: offset, text: nextDoc.sliceString(offset, nextDoc.line(end + 1).to) },
  );
  if (locate) return { first, last, target, doc: nextDoc, locate };
}

function replySelection(
  state: EditorState,
  reply: ReplyMap | undefined,
  lines: LineInfo[],
  linewise: boolean,
  fallback: EditorSelection,
  search?: SearchMatch,
  columns?: VisualColumns,
): BufferTransactionOptions | undefined {
  const partial = state.field(foldField).sources.find((source) => source.partial !== undefined);
  if (!partial) return;
  const { doc } = state;
  const selection = search ? EditorSelection.single(search.position) : state.selection;
  const { first, last } = partial;
  if (
    selection.ranges[0].from > doc.line(last + 1).to ||
    selection.ranges.at(-1)!.to < doc.line(first + 1).from
  )
    return;
  const cursor = { selection: EditorSelection.single(fallback.main.head) };
  if (!reply) return cursor;
  const { doc: nextDoc, target } = reply;
  const previous = state.field(bufferField).lines;
  const mapped = carrySelection(doc, selection, previous, lines, linewise, reply);
  if (!mapped) return cursor;
  if (columns) {
    const opposite = selection.mainIndex === 0 ? selection.ranges.length - 1 : 0;
    const column = (position: number, ch: number) => {
      const line = doc.lineAt(position);
      if (line.number - 1 < first || line.number - 1 > last || ch >= line.length) return ch;
      const destination = reply.locate(line.from + ch);
      if (destination === undefined) return ch;
      return destination - nextDoc.lineAt(destination).from;
    };
    columns.anchor = column(selection.ranges[opposite].anchor, columns.anchor);
    columns.head = column(selection.main.head, columns.head);
    if (!linewise) {
      const top = nextDoc.lineAt(mapped.ranges[0].from).number;
      const left = Math.min(columns.anchor, columns.head);
      const right = Math.max(columns.anchor, columns.head) + 1;
      for (const [index, range] of mapped.ranges.entries()) {
        const line = nextDoc.lineAt(range.from);
        if (
          line.number !== top + index ||
          range.from !== line.from + Math.min(line.length, left) ||
          range.to !== line.from + Math.min(line.length, right)
        )
          return cursor;
      }
    }
  }
  return {
    selection: mapped,
    search: search && { ...search, position: mapped.main.head },
    revealReply: search || !mapped.main.empty || mapped.ranges.length > 1 ? target : undefined,
  };
}

type VisualColumns = { anchor: number; head: number };

function restoreVisualColumns(view: EditorView, columns: VisualColumns): void {
  const vim = getCM(view)?.state.vim;
  if (!vim?.visualMode) return;
  const { doc, selection } = view.state;
  const { ranges, main, mainIndex } = selection;
  const opposite = mainIndex === 0 ? ranges.length - 1 : 0;
  const origin = vim.visualBlock ? ranges[opposite].anchor : main.anchor;
  const anchor = { line: doc.lineAt(origin).number - 1, ch: columns.anchor };
  const head = { line: doc.lineAt(main.head).number - 1, ch: columns.head };
  runVisualMotion(view, () => [anchor, head], { scroll: false });
}

function sameMenuButton(pressed: LineInfo, current: LineInfo | undefined): boolean {
  return (
    current?.kind === pressed.kind &&
    current.id === pressed.id &&
    current.seq === pressed.seq &&
    current.seqLine === pressed.seqLine &&
    current.text === pressed.text &&
    current.action === pressed.action &&
    current.menuTarget === pressed.menuTarget &&
    current.open === pressed.open &&
    current.openButton === pressed.openButton &&
    current.target?.url === pressed.target?.url
  );
}

export function Buffer({
  side,
  posKey,
  viewName,
  name,
  lines,
  columns,
  startLine,
  startTopLine,
  onScroll,
  display,
  marks,
  conversation = false,
  followTail = false,
  scrollPastEnd = false,
  restorePosition = true,
  temporary = false,
  ready = true,
  menuStart = 1,
  working,
  onTopReached,
  beforeSearch,
  onReady,
}: BufferProps) {
  const controller = useContext(BufferControllerContext);
  const frameTitle = useContext(FrameContext);
  const opening = useContext(ScreenOpeningContext);
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const splitUrl = controller?.splitUrl(splitId) ?? "/";
  const splitEntry = controller?.splitEntry(splitId);
  useSyncExternalStore(
    controller?.subscribe ?? (() => () => {}),
    controller?.snapshot ?? (() => null),
  );
  const [workingHost] = useState<HTMLElement | null>(() => {
    if (!working) return null;
    const host = document.createElement("div");
    host.className = "cm-working";
    return host;
  });
  const workingNode = useMemo(
    () =>
      working && workingHost
        ? createPortal(
            <WorkingActivity monitor={working.source} session={working.session} />,
            workingHost,
          )
        : null,
    [working, workingHost],
  );
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const gutters = useRef(new Compartment()).current;
  const batchRef = useRef<Batch | null>(null);
  const frameRef = useRef<number | null>(null);
  const identity = useRef({});
  const previousAttachment = useRef<{ position: SavedPosition; restored: boolean } | null>(null);
  const configRef = useRef({
    side,
    lines,
    columns: columns ?? [],
    startLine,
    startTopLine,
    onScroll,
    display,
    marks,
    conversation,
    followTail,
    scrollPastEnd,
    menuStart,
    onTopReached,
    beforeSearch,
    onReady,
  });

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const config = configRef.current;
    let contentReady = ready;
    const content = createContent(numberMenus(config.lines, config.menuStart));
    const startTopLine =
      config.startTopLine === undefined
        ? undefined
        : Math.max(0, Math.min(config.startTopLine, config.lines.length - 1));
    const initial = initialLine(config.lines, startTopLine ?? config.startLine);
    const display = new Compartment();
    let rememberSelection = () => {};
    let cursorRevision = 0;
    let jumped = false;
    let restored = false;
    let remountRestore = false;
    const alignToken = { current: 0 };
    const alignTo = (pos: number, align: ScrollAlign) => {
      const id = ++alignToken.current;
      alignScroll(view, pos, align, alignToken, id);
    };
    let searching = false;
    let searchWaiting = false;
    let topCalled = false;
    let topArmed = false;
    const extensions: Extension[] = [
      EditorView.updateListener.of((update) => {
        if (
          !update.docChanged &&
          update.selectionSet &&
          update.startState.selection.main.head !== update.state.selection.main.head
        )
          cursorRevision++;
        updateConcealedCursor();
        if (update.selectionSet || update.docChanged) {
          updateMenuCursor();
          rememberSelection();
        }
      }),
      vim(),
      characterSelection,
      drawSelection(),
      cursorLine,
      EditorView.lineWrapping,
      ...(config.scrollPastEnd ? [scrollBeyondEnd()] : []),
      EditorState.allowMultipleSelections.of(true),
      EditorState.lineSeparator.of(BUFFER_LINE_SEPARATOR),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      bufferChangeFilter,
      EditorState.transactionFilter.of((tr) =>
        bufferCursorFilter(
          tr,
          viewRef.current ? getCM(viewRef.current)?.state.vim : undefined,
          searching,
        ),
      ),
      bufferColumns.of(config.columns),
      bufferField.init((state) => initialBufferView(state, content, config.columns)),
      gutters.of(bufferMarks(config.marks, config.conversation)),
      bufferTheme(config.side, config.conversation),
      messageMarkdown,
      flashField,
      linkViews.includes(viewName ?? side) ? webLinkSource.of(sentMessages) : [],
      imageResized.of(tailResizeFollow),
      questionImageOpener.of((urls, index, descriptions) =>
        controller?.openImageModal(urls, index, "image", descriptions),
      ),
      display.of(config.display ?? []),
      ...(workingHost
        ? [workingDisplay(workingHost), EditorView.scrollHandler.of(revealTailOnScroll)]
        : []),
      tailFollowing.of(config.followTail),
      EditorView.contentAttributes.of({ tabindex: "0", "aria-label": "バッファ" }),
    ];
    const state = EditorState.create({
      doc: contentText(content),
      selection: EditorSelection.single(
        config.lines.length === 0 ? 0 : lineStart(contentLines(content), initial),
      ),
      extensions,
    });
    const view = new EditorView({ parent: host, state });
    let tailWidth = view.scrollDOM.getBoundingClientRect().width;
    let tailHeight = view.scrollDOM.getBoundingClientRect().height;
    const tailObserver = new ResizeObserver(() => {
      const rect = view.scrollDOM.getBoundingClientRect();
      const widthChanged = rect.width !== tailWidth;
      const previousHeight = tailHeight;
      tailWidth = rect.width;
      tailHeight = rect.height;
      if (!widthChanged) revealTailWhenVisible(view, previousHeight);
    });
    tailObserver.observe(view.scrollDOM);
    if (workingHost) tailObserver.observe(workingHost);
    const cm = getCM(view);
    const updateCursorMode = () => {
      const mode = vimMode(view);
      view.scrollDOM.classList.toggle(VISUAL_CHAR, mode === "VISUAL");
      view.scrollDOM.classList.toggle(STEADY_CURSOR, mode === "NORMAL" || mode === "VISUAL");
    };
    const updateConcealedCursor = () => {
      const normal = vimMode(view) === "NORMAL";
      const letter = normal ? concealedCursorLetter(view.state) : undefined;
      const bar = normal && cursorBar(view.state);
      view.scrollDOM.classList.toggle(BAR_CURSOR, bar);
      view.scrollDOM.classList.toggle(MARK_CURSOR, normal && !bar && cursorOnMark(view.state));
      view.scrollDOM.classList.toggle(CONCEALED_CURSOR, letter !== undefined);
      if (letter === undefined) view.scrollDOM.style.removeProperty(CURSOR_LETTER);
      else view.scrollDOM.style.setProperty(CURSOR_LETTER, JSON.stringify(letter));
    };
    const updateMenuCursor = () => {
      const { state } = view;
      const line = state.doc.lineAt(state.selection.main.head).number - 1;
      view.scrollDOM.classList.toggle(
        MENU_ON_CURSOR,
        ["menu", "image"].includes(state.field(bufferField).lines[line]?.kind ?? ""),
      );
    };
    cm?.on("vim-mode-change", updateCursorMode);
    updateCursorMode();
    updateMenuCursor();
    viewRef.current = view;
    view.dispatch({ selection: view.state.selection });
    if (startTopLine !== undefined) {
      const lines = contentLines(content);
      if (lines.length > 0) {
        const pos = lineStart(lines, Math.min(startTopLine, lines.length - 1));
        view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "start" }) });
        jumped = true;
        alignTo(pos, "top");
      }
    } else if (config.startLine !== undefined) {
      view.dispatch({
        effects: EditorView.scrollIntoView(view.state.selection.main.head),
      });
      jumped = true;
      alignTo(view.state.selection.main.head, "nearest");
    }

    const flush = (): void => {
      frameRef.current = null;
      const batch = batchRef.current;
      if (batch === null || viewRef.current !== view) return;
      batchRef.current = null;
      topArmed = false;
      const options: BufferTransactionOptions = {};
      let doc = view.state.doc;
      let selection = view.state.selection;
      let currentLines = view.state.field(bufferField).lines;
      let currentContent = view.state.field(bufferField).content;
      const vimState = getCM(view)?.state.vim;
      const search = searchShown(view);
      const mayFollow = config.followTail && !isBusy(view) && selection.main.empty && !search;
      const atTail = doc.lineAt(selection.main.head).number - 1 === lastVisibleLine(view.state);
      const replaceFollow = !isBusy(view) && selection.main.empty && !search && atTail;
      let follow = mayFollow && atTail;
      let followed = false;
      let followScroll = false;
      let visibleBefore: boolean | undefined;
      const tailVisibleBefore = () => (visibleBefore ??= tailLineVisible(view));
      let explicit = false;
      let questionFollow = false;
      const number = Number(vimCount(view));
      const columns: VisualColumns | undefined =
        vimState?.visualBlock || vimState?.visualLine
          ? { anchor: vimState.sel.anchor.ch, head: vimState.sel.head.ch }
          : undefined;
      let menuChanged = false;
      let prependCount = 0;
      let replaceTopLine: number | null = null;
      for (const { intent, op, changes } of batch.operations) {
        if (intent.kind === "prepend") prependCount += intent.count;
        if (intent.kind === "replaceAll" && intent.topLine !== undefined)
          replaceTopLine = intent.topLine;
        const nextLines = contentLines(op.content);
        const visual =
          intent.kind === "replaceAll" && intent.position === undefined && vimState?.visualMode
            ? carrySelection(doc, selection, currentLines, nextLines, vimState.visualLine)
            : undefined;
        const question = tailPartRange(currentContent, "question");
        const cursorLine = doc.lineAt(selection.main.head).number - 1;
        if (
          !questionFollow &&
          mayFollow &&
          currentContent.tail.question.length > 0 &&
          op.content.tail.question.length === 0 &&
          cursorLine >= question.from &&
          cursorLine < question.to
        ) {
          questionFollow = true;
          if (tailVisibleBefore()) followScroll = true;
        }
        const opFollow =
          intent.kind === "append" || intent.kind === "setTail"
            ? follow
            : intent.kind === "replaceAll" && intent.followTail === true
              ? replaceFollow
              : false;
        if (opFollow) {
          followed = true;
          if (tailVisibleBefore()) followScroll = true;
        }
        let resolved =
          visual ?? cursorSelection(doc, selection, currentLines, intent, op.content, opFollow);
        if (!menuChanged && number && intent.kind === "replaceAll" && intent.missingCursorTarget) {
          const menuId = menuAt(currentLines, number)?.line.id;
          if (menuId && menuAt(nextLines, number)?.line.id !== menuId) {
            const fallback = nextLines.findIndex((line) => line.id === intent.missingCursorTarget);
            if (fallback >= 0) {
              resolved = EditorSelection.single(lineStart(nextLines, fallback));
              menuChanged = true;
            }
          }
        }
        if (resolved !== undefined) selection = resolved;
        else if (intent.kind === "prepend") selection = selection.map(changes, 1);
        else selection = selection.map(changes);
        if (resolved !== undefined) {
          options.selection = selection;
          if (
            intent.kind === "replaceAll" &&
            intent.position !== undefined &&
            intent.topLine === undefined
          ) {
            options.scrollIntoView = true;
          }
        } else if (options.selection !== undefined) {
          options.selection = selection;
        }
        doc = changes.apply(doc);
        currentLines = nextLines;
        currentContent = op.content;
        if (intent.kind === "replaceAll") {
          explicit ||= intent.position !== undefined;
          if (explicit || !changes.empty) {
            follow = mayFollow && !explicit && doc.lineAt(selection.main.head).number === doc.lines;
            followed = opFollow && !explicit;
          }
        }
      }
      if (questionFollow) {
        let target = currentLines.length - 1;
        while (target > 0 && !canPlaceCursor(currentLines[target])) target -= 1;
        selection = EditorSelection.single(lineStart(currentLines, Math.max(0, target)));
        options.selection = selection;
        followed = true;
      }
      const mapping = replyMap(view.state, batch.content, doc);
      options.locateReply = mapping?.locate;
      if (!followed && !explicit && !menuChanged) {
        const reply = replySelection(
          view.state,
          mapping,
          currentLines,
          !!vimState?.visualLine,
          selection,
          search,
          columns,
        );
        if (reply) Object.assign(options, reply);
      }
      const topBlockBefore = prependCount ? view.lineBlockAtHeight(view.scrollDOM.scrollTop) : null;
      const topBefore = topBlockBefore ? view.state.doc.lineAt(topBlockBefore.from).number - 1 : 0;
      const topOffset = topBlockBefore ? view.scrollDOM.scrollTop - topBlockBefore.top : 0;
      if (prependCount > 0) options.prepend = true;
      view.dispatch(bufferTransaction(batch.changes, batch.content, batch.rebuild, options));
      if (prependCount > 0 && topBlockBefore !== null) {
        const lines = view.state.field(bufferField).lines;
        const targetLine = Math.min(lines.length - 1, topBefore + prependCount);
        const pos = lineStart(lines, targetLine);
        const block = view.lineBlockAt(pos);
        view.scrollDOM.scrollTop = Math.max(0, block.top + topOffset);
        if (targetLine > 0) topCalled = false;
      }
      if (replaceTopLine !== null) {
        const lines = view.state.field(bufferField).lines;
        if (lines.length > 0) {
          const targetLine = Math.max(0, Math.min(replaceTopLine, lines.length - 1));
          const pos = lineStart(lines, targetLine);
          view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "start" }) });
          const block = view.lineBlockAt(pos);
          view.scrollDOM.scrollTop = Math.max(0, block.top);
          alignTo(pos, "top");
          if (targetLine > 0) topCalled = false;
        }
      }
      const layout = view.state.field(foldField);
      if (layout.all.length && view.state.selection.main.empty) {
        const line = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
        if (followed || layout.hidden.has(line) || layout.headings.has(line)) {
          view.dispatch({
            selection: followed
              ? EditorSelection.single(view.state.doc.line(lastVisibleLine(view.state) + 1).from)
              : view.state.selection,
            annotations: restoreFoldPosition.of(!explicit),
          });
        }
      }
      if (options.selection !== undefined && columns) restoreVisualColumns(view, columns);
      if (menuChanged) {
        const cm = getCM(view);
        if (cm) Vim.handleKey(cm, "<Esc>", "mapping");
        if (controller?.snapshot().active === logicalSide) controller.update({ number: "" });
      }
      if (followScroll) revealTail(view);
      contentReady = batch.ready ?? contentReady;
      controller?.windowChanged(logicalSide, window, splitId);
    };
    const flushNow = (): void => {
      if (batchRef.current === null) return;
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      flush();
    };

    const enqueue = (
      intent: CursorIntent | ((base: BufferContent) => CursorIntent),
      build: (base: BufferContent) => BufferOp,
      ready?: boolean,
    ): void => {
      if (viewRef.current !== view) return;
      const batch = batchRef.current;
      const base = batch?.content ?? view.state.field(bufferField).content;
      const op = numberMenuOperation(base, build(base), config.menuStart);
      const changes = ChangeSet.of(op.specs, contentText(base).length, BUFFER_LINE_SEPARATOR);
      const operation = {
        intent: typeof intent === "function" ? intent(base) : intent,
        op,
        changes,
      };
      batchRef.current = {
        ready: ready ?? batch?.ready,
        changes: batch === null ? changes : batch.changes.compose(changes),
        content: op.content,
        rebuild:
          batch === null
            ? op.rebuild
            : unionRange(
                batch.rebuild,
                op.rebuild,
                contentLines(op.content).length - contentLines(base).length,
              ),
        operations: [...(batch?.operations ?? []), operation],
      };
      if (frameRef.current === null) frameRef.current = requestAnimationFrame(flush);
    };

    const logicalSide = windowId(side);
    const window: WindowHandle = {
      identity: identity.current,
      ready: () => contentReady,
      contains: (target) => target instanceof Node && view.dom.contains(target),
      name: name ?? frameTitle ?? side,
      url: splitUrl,
      opening: logicalSide === "main" ? (opening ?? controller?.splitOpening(splitId)) : undefined,
      entry: splitEntry,
      restorePosition,
      historyKey: logicalSide === "main" ? undefined : posKey,
      temporary,
      view: viewName ?? side,
      posKey: posKey ?? `${splitUrl}:${logicalSide}:${viewName ?? side}`,
      focus: () => {
        view.focus();
        controller?.update({ mode: vimMode(view), number: vimCount(view) });
      },
      cancelVimSearch: () => {
        const state = getCM(view)?.state;
        if (!/[/?]$/.test(state?.vim?.status ?? "")) return;
        state?.dialog
          ?.querySelector("input:focus")
          ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      },
      lines: () => view.state.field(bufferField).lines,
      markdownLink: () => {
        const cursor = view.state.selection.main;
        return cursor.empty && vimMode(view) === "NORMAL"
          ? webLinkAt(view, cursor.head)?.url
          : undefined;
      },
      markdownImages: () => imagesAtCursor(view),
      markdownDiagrams: () => diagramsAtCursor(view),
      flush: () => flushNow(),
      flash: (range) => {
        flushNow();
        view.dispatch({ effects: setFlash.of(range) });
      },
      position: () => {
        const line = view.state.doc.lineAt(view.state.selection.main.head);
        const info = view.state.field(bufferField).lines[line.number - 1];
        return {
          line: line.number - 1,
          column: view.state.selection.main.head - line.from,
          topLine:
            view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number - 1,
          ...(info?.id ? { id: info.id } : {}),
          ...(info?.seq === undefined ? {} : { seq: info.seq }),
          ...(info?.seqLine === undefined ? {} : { seqLine: info.seqLine }),
        };
      },
      selectionLines() {
        const selection = view.state.selection.main;
        if (selection.empty) return undefined;
        return [
          view.state.doc.lineAt(selection.from).number - 1,
          view.state.doc.lineAt(selection.to - 1).number - 1,
        ];
      },
      markLines: (line) => headingLines(view.state, line),
      toggleFold: () => toggleHeading(view),
      place: (position, { restore = false, firstCharacter = false } = {}) => {
        topArmed = false;
        const lines = view.state.field(bufferField).lines;
        const byId = position.id ? lines.findIndex((line) => line.id === position.id) : -1;
        const bySeq =
          byId < 0 && position.seq !== undefined
            ? (findSeqLine(lines, position.seq, position.seqLine) ??
              findGroupLine(lines, position.seq))
            : null;
        const requested = byId >= 0 ? byId : (bySeq ?? position.line);
        const target = Math.max(0, Math.min(requested, view.state.doc.lines - 1));
        const line = view.state.doc.line(target + 1);
        const link = cursorLink(view.state);
        const startTop = config.startLine !== undefined && remountRestore;
        remountRestore = false;
        const scrollLine = startTop
          ? line
          : view.state.doc.line(
              Math.max(
                1,
                Math.min(position.topLine + requested - position.line + 1, view.state.doc.lines),
              ),
            );
        view.dispatch({
          annotations: [restoreFoldPosition.of(restore), keepLinkColumn.of(true)],
          selection: EditorSelection.single(Math.min(line.to, line.from + position.column)),
          effects: EditorView.scrollIntoView(scrollLine.from, { y: "start" }),
        });
        restored = true;
        jumped = false;
        alignTo(scrollLine.from, "start");
        if (firstCharacter) placeFirstStop(view, link);
      },
      moveCursor: (line) =>
        view.dispatch({
          selection: EditorSelection.single(view.state.doc.line(line + 1).from),
          scrollIntoView: true,
        }),
      scrollCursor: () =>
        view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) }),
      holdScroll: () => {
        const snapshot = view.scrollSnapshot();
        return () => view.dispatch({ effects: snapshot });
      },
    };
    const remember = () => {
      if (!temporary) controller?.positions.setPosition(window.posKey, window.position());
    };
    const focus = (event: FocusEvent) => {
      if (event.target !== view.contentDOM) return;
      controller?.rememberActive(logicalSide, splitId);
      if (splitId === undefined || controller?.snapshot().splitId === splitId)
        controller?.update({
          active: logicalSide,
          mode: vimMode(view),
          number: vimCount(view),
          commandFocused: false,
        });
    };
    const pressFold = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest(foldButton))
        event.preventDefault();
    };
    const startSearching = () => {
      searching = true;
      queueMicrotask(() => {
        searching = false;
      });
    };
    const keyFold = (event: KeyboardEvent) => {
      const search =
        (event.key === "Enter" && event.target instanceof HTMLInputElement) ||
        (event.target === view.contentDOM &&
          /^[nN*#]$/.test(event.key) &&
          !cm?.state.vim?.expectLiteralNext);
      if (search && !controller?.snapshot().prefix) startSearching();
      if (!controller?.snapshot().prefix) foldKeys(view, event);
    };
    const onButton = ({ target }: Event) => {
      const element =
        target instanceof Node && target.nodeType === Node.TEXT_NODE
          ? target.parentElement
          : target;
      return element instanceof Element
        ? element.closest(`.${MENU_BUTTON}, .${MENU_PLAIN}, .${QUOTE_BUTTON}, .${CLICKABLE}`)
        : null;
    };
    const preventButtonSelection = (event: Event) => {
      if (controller && onButton(event)) event.preventDefault();
    };
    const lineAt = (element: Element) => view.state.doc.lineAt(view.posAtDOM(element)).number - 1;
    let pressed: { button: Element; line: LineInfo } | "cancelled" | undefined;
    const pressButton = (event: MouseEvent) => {
      pressed = undefined;
      const button = onButton(event);
      if (!controller || !button) return;
      event.preventDefault();
      const line = window.lines()[lineAt(button)];
      pressed =
        event.button === 0 &&
        !controller.busy(logicalSide) &&
        (line?.kind === "menu" ||
          line?.quoteCard !== undefined ||
          line?.inlineButton !== undefined ||
          line?.clickable === true)
          ? { button, line }
          : "cancelled";
    };
    const leaveButton = (event: MouseEvent) => {
      if (pressed && pressed !== "cancelled" && event.target === pressed.button)
        pressed = "cancelled";
    };
    const linkElement = (event: MouseEvent) =>
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-link-from]")
        : null;
    const unmodified = (event: MouseEvent) =>
      event.button === 0 && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;
    let linkPress: { link: WebLink; x: number; y: number; rects: DOMRect[] } | undefined;
    let linkClick = false;
    const cancelLink = () => {
      linkPress = undefined;
    };
    const pressLink = (event: MouseEvent) => {
      cancelLink();
      const element = linkElement(event);
      if (event.detail < 2) linkClick = !!element;
      if (!element || !unmodified(event) || event.detail >= 2) return;
      const link = webLinkAt(view, Number(element.dataset.linkFrom));
      if (!link) return;
      const group = link.labelFrom ?? link.from;
      const parts = view.contentDOM.querySelectorAll(`[data-link-group="${group}"]`);
      const rects = Array.from(parts).flatMap((part) => Array.from(part.getClientRects()));
      linkPress = { link, x: event.clientX, y: event.clientY, rects };
    };
    const moveLink = (event: MouseEvent) => {
      if (!linkPress) return;
      const { clientX: x, clientY: y } = event;
      const distance = Math.hypot(x - linkPress.x, y - linkPress.y);
      const inside = linkPress.rects.some(
        ({ left, right, top, bottom }) => left <= x && x < right && top <= y && y < bottom,
      );
      if (distance > 3 || (distance > 0 && !inside) || !view.state.selection.main.empty)
        cancelLink();
    };
    const releaseLink = (event: MouseEvent) => {
      moveLink(event);
      const press = linkPress;
      cancelLink();
      if (!press || !controller || !unmodified(event)) return;
      flushNow();
      const link = webLinkAt(view, press.link.from);
      if (
        link &&
        link.from === press.link.from &&
        link.to === press.link.to &&
        link.url === press.link.url
      )
        controller.options.openLink?.(link.url);
    };
    let holding = false;
    const pressSelection = (event: MouseEvent) => {
      if (event.button !== 0) return;
      holding = true;
      view.dispatch({ effects: holdLink.of(true) });
    };
    const holdSelection = (event: MouseEvent) => {
      if (event.button !== 0) return;
      view.dispatch({ effects: holdPointer.of(true) });
    };
    const releaseSelection = () => {
      if (!holding || viewRef.current !== view) return;
      holding = false;
      view.dispatch({
        effects: [holdPointer.of(false), holdLink.of(false)],
        selection: visibleSelection(view.state),
      });
    };
    const doubleClick = (event: MouseEvent) => {
      if (linkClick || linkElement(event)) return;
      if (event.target instanceof Element && event.target.closest(foldButton)) {
        event.stopPropagation();
        return;
      }
      if (event.target instanceof Element && isMarkdownImage(event.target)) {
        const images = imagesAtElement(view, event.target);
        if (images)
          controller?.openImageModal(images.urls, images.index, "image", images.descriptions);
        return;
      }
      if (event.target instanceof Element && isMermaidDiagram(event.target)) {
        const diagrams = diagramsAtElement(view, event.target);
        if (diagrams) controller?.openImageModal(diagrams.urls, diagrams.index, "diagram");
        return;
      }
      if (!(event.target instanceof Element) || !event.target.closest(".cm-line")) return;
      const index = lineAt(event.target);
      const line = window.lines()[index];
      if (line && line.kind !== "menu" && canPlaceCursor(line))
        controller?.openFromPointer(logicalSide, index, undefined, splitId);
    };
    const click = (event: MouseEvent) => {
      const press = pressed;
      pressed = undefined;
      if (event.detail >= 2 || event.button !== 0 || press === "cancelled") return;
      const heading =
        event.target instanceof Element ? event.target.closest<HTMLElement>(foldButton) : null;
      if (heading) {
        event.stopPropagation();
        const index = Number(heading.dataset.mdFold);
        const focused = heading === view.dom.ownerDocument.activeElement;
        if (!focused) view.focus();
        toggleHeading(view, index);
        if (focused)
          view.contentDOM.querySelectorAll<HTMLElement>(foldButton).forEach((button) => {
            if (Number(button.dataset.mdFold) === index) button.focus({ preventScroll: true });
          });
        return;
      }
      if (!controller) {
        if (!(event.target instanceof Element)) return;
        const button = event.target.closest<HTMLElement>(bufferDisclosure);
        if (!button) return;
        const id = button.dataset.bufferDisclosure;
        const line = view.state.field(bufferField).lines.find((line) => line.id === id);
        void line?.open?.();
        flushNow();
        Array.from(view.contentDOM.querySelectorAll<HTMLElement>(bufferDisclosure))
          .find((element) => element.dataset.bufferDisclosure === id)
          ?.focus();
        return;
      }
      const button = onButton(event);
      if (press && press.button !== button) return;
      if (!button) {
        if (event.target instanceof Node && view.contentDOM.contains(event.target))
          controller.focusFromPointer(logicalSide, splitId);
        return;
      }
      const index = lineAt(button);
      flushNow();
      if (press && !sameMenuButton(press.line, window.lines()[index])) {
        controller.focusFromPointer(logicalSide, splitId);
        return;
      }
      if (!controller.busy(logicalSide)) {
        const line = window.lines()[index];
        const action = button.matches(`.${QUOTE_BUTTON}`)
          ? (line?.inlineButton?.run ?? line?.openButton)
          : undefined;
        controller.openFromPointer(logicalSide, index, action, splitId);
      }
    };
    const handle: BufferHandle = {
      append(appendLines_, clearTail) {
        enqueue({ kind: "append" }, (base) => appendLines(base, appendLines_, clearTail ?? []));
      },
      prepend(prependLines_) {
        if (prependLines_.length === 0) return;
        enqueue({ kind: "prepend", count: prependLines_.length }, (base) =>
          prependLines(base, prependLines_),
        );
      },
      replace(from, to, replaceLines_) {
        enqueue({ kind: "replace", from, to, count: replaceLines_.length }, (base) =>
          replaceLines(base, from, to, replaceLines_),
        );
      },
      setTail(part, tailLines, breaks) {
        enqueue(
          (base) => ({ kind: "setTail", ...tailPartRange(base, part), count: tailLines.length }),
          (base) => setTailLines(base, part, tailLines, breaks),
        );
      },
      replaceAll(
        allLines,
        { ready = true, missingCursorTarget, position, topLine, followTail } = {},
      ) {
        enqueue(
          { kind: "replaceAll", missingCursorTarget, position, topLine, followTail },
          (base) => replaceAllLines(base, numberMenus(allLines, config.menuStart)),
          ready,
        );
      },
      position() {
        return window.position();
      },
      place(position, options) {
        topArmed = false;
        window.place(position, options);
      },
      setDisplay(extension) {
        if (viewRef.current === view) view.dispatch({ effects: display.reconfigure(extension) });
      },
      jumpTo(line, options) {
        if (viewRef.current !== view) return;
        topArmed = false;
        flushNow();
        if (options?.remember !== false) controller?.pushJump(logicalSide, window.position().line);
        const currentLines = view.state.field(bufferField).lines;
        if (currentLines.length === 0) return;
        const index = Math.max(0, Math.min(line, currentLines.length - 1));
        const target = canPlaceCursor(currentLines[index])
          ? index
          : placeCursor(currentLines, index, index);
        view.dispatch({
          selection: EditorSelection.single(
            lineStart(currentLines, target) +
              Math.min(options?.column ?? 0, currentLines[target].text.length),
          ),
          effects: EditorView.scrollIntoView(lineStart(currentLines, options?.topLine ?? target), {
            y: options?.topLine === undefined ? "nearest" : "start",
          }),
        });
        jumped = true;
        restored = false;
        alignTo(
          lineStart(currentLines, options?.topLine ?? target),
          options?.end === true ? "end" : options?.topLine === undefined ? "nearest" : "start",
        );
      },
      searchQuery() {
        const query = getCM(view)?.state.vim?.searchState_?.getQuery();
        return query instanceof RegExp ? query.source : "";
      },
      restoreSearch(query) {
        if (!query || viewRef.current !== view) return;
        const perform = () => {
          if (viewRef.current !== view) return;
          flushNow();
          const cm = getCM(view);
          const vim = cm?.state.vim;
          if (!cm || !vim) return;
          const regexp = new RegExp(query, /^[^A-Z]*$/.test(query) ? "im" : "m");
          const state = vim.searchState_ ?? createSearchState();
          vim.searchState_ = state;
          state.setQuery(regexp);
          state.setOverlay({ query: regexp });
          cm.addOverlay({ query: regexp });
          const text = view.state.doc.toString();
          const global = new RegExp(regexp.source, `${regexp.flags}g`);
          const from = view.state.selection.main.head;
          global.lastIndex = from;
          let match = global.exec(text);
          if (!match) {
            global.lastIndex = 0;
            match = global.exec(text);
          }
          if (match)
            view.dispatch({
              annotations: searchMatchAnnotation.of({ position: match.index, query: regexp }),
            });
        };
        if (!config.beforeSearch) {
          perform();
          return;
        }
        if (searchWaiting) return;
        searchWaiting = true;
        void config.beforeSearch().then(
          () => {
            searchWaiting = false;
            perform();
          },
          () => {
            searchWaiting = false;
          },
        );
      },
      cursorRevision: () => cursorRevision,
      pushJump(line, record) {
        flushNow();
        controller?.pushJump(logicalSide, line, record);
      },
      findSeq(seq, seqLine) {
        flushNow();
        return findSeqLine(view.state.field(bufferField).lines, seq, seqLine);
      },
      flash(range) {
        window.flash?.(range);
      },
    };
    const initialize = () => {
      topArmed = false;
      topCalled = false;
      config.onReady(handle);
      flushNow();
      const previous = previousAttachment.current;
      if (previous && !previous.restored) remountRestore = true;
      if (previous && (!jumped || previous.restored))
        window.place(previous.position, { restore: true });
    };
    const unregister = controller?.registerWindow(logicalSide, window, initialize, splitId);
    if (!controller) initialize();
    const searchToken = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return null;
      if (event.target !== view.contentDOM) return null;
      const token = eventKey(event);
      return token && ["/", "?", "n", "N", "*", "#"].includes(token) ? token : null;
    };
    const controllerHandles = (token: string) => {
      if (!controller) return false;
      const state = controller.snapshot();
      const vim = getCM(view)?.state.vim;
      const context = vim?.visualMode ? "visual" : "normal";
      const full = `${state.prefix}${token}`;
      const { matches, exact } = controller.matchInputKeys(
        context,
        viewName ?? side,
        full,
        false,
        context === "normal" ? controller.currentLine(logicalSide)?.kind : undefined,
      );
      if (exact || matches.length > 0) return true;
      if (
        state.prefixChoices.some(
          (choice) => choice.context === context && choice.keys.startsWith(full),
        )
      )
        return true;
      return state.prefix !== "";
    };
    const searchGuard = (event: KeyboardEvent) => {
      searching = false;
      if (controller) {
        const state = controller.snapshot();
        if (state.confirmation || state.resize !== null) return;
      }
      if (searchWaiting) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const token = searchToken(event);
      if (!token || !config.beforeSearch) return;
      if (controllerHandles(token)) return;
      const vimState = getCM(view)?.state.vim;
      if (vimState?.insertMode || vimState?.expectLiteralNext) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      searchWaiting = true;
      void config.beforeSearch().then(
        () => {
          searchWaiting = false;
          if (viewRef.current !== view) return;
          flushNow();
          const cm = getCM(view);
          if (!cm) return;
          searching = true;
          try {
            if (token === "/" || token === "?") {
              const vimState = cm.state.vim;
              if (vimState) vimState.status = `${vimState.status ?? ""}${token}`;
              Vim.handleKey(cm, token, "user");
            } else if (!foldMotion(view, token, "user")) {
              Vim.handleKey(cm, token, "user");
            }
          } finally {
            searching = false;
          }
        },
        () => {
          searchWaiting = false;
        },
      );
    };
    view.dom.addEventListener("keydown", searchGuard, true);
    const unmap = controller
      ? applyVim(view, controller, logicalSide, viewName ?? side, (key) => {
          if (/^[nN*#/?]$/.test(key) && !cm?.state.vim?.expectLiteralNext) startSearching();
          return foldMotion(view, key, "mapping");
        })
      : undefined;
    rememberSelection = () => {
      remember();
      controller?.update({});
    };
    view.dom.addEventListener("mousedown", pressLink, true);
    view.dom.addEventListener("mousedown", pressSelection, true);
    view.dom.addEventListener("mousedown", holdSelection);
    view.dom.ownerDocument.defaultView?.addEventListener("mouseup", releaseSelection);
    view.dom.addEventListener("mousemove", moveLink, true);
    view.dom.addEventListener("mouseup", releaseLink, true);
    view.dom.addEventListener("mouseleave", cancelLink);
    view.dom.ownerDocument.defaultView?.addEventListener("blur", cancelLink);
    view.dom.addEventListener("mousedown", pressFold, true);
    view.dom.addEventListener("keydown", keyFold, true);
    view.dom.addEventListener("focusin", focus);
    view.dom.addEventListener("selectstart", preventButtonSelection);
    view.dom.addEventListener("mousedown", pressButton, true);
    view.dom.addEventListener("mouseleave", leaveButton, true);
    view.dom.addEventListener("dblclick", doubleClick);
    view.dom.addEventListener("click", click);
    view.dom.addEventListener("keyup", remember);
    view.scrollDOM.addEventListener("scroll", remember);
    const reportScroll = () => config.onScroll?.(window.position().topLine);
    view.scrollDOM.addEventListener("scroll", reportScroll);
    const reportTop = () => {
      const topLine = window.position().topLine;
      if (topLine === 0) {
        if (!topCalled && topArmed) {
          topCalled = true;
          config.onTopReached?.();
        }
      } else topCalled = false;
    };
    const armTop = (callNow: boolean) => {
      topArmed = true;
      if (callNow) reportTop();
    };
    const onWheel = (event: WheelEvent) => {
      if (typeof event.deltaY === "number" && event.deltaY >= 0) return;
      armTop(true);
    };
    let touchY: number | null = null;
    const touchPoint = (event: TouchEvent) => event.touches[0] ?? event.changedTouches[0];
    const onTouchStart = (event: TouchEvent) => {
      touchY = touchPoint(event)?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const point = touchPoint(event);
      if (!point) return;
      if (touchY !== null && point.clientY > touchY) topArmed = true;
      touchY = point.clientY;
    };
    const onTouchEnd = () => {
      touchY = null;
    };
    const topUpKeys = new Set([
      "ArrowUp",
      "PageUp",
      "Home",
      "k",
      "g",
      "u",
      "b",
      "H",
      "{",
      "<C-u>",
      "<C-b>",
      "<C-y>",
    ]);
    const topDownKeys = new Set([
      "ArrowDown",
      "PageDown",
      "End",
      "j",
      "d",
      "f",
      "G",
      "L",
      "}",
      " ",
      "<C-d>",
      "<C-f>",
      "<C-e>",
    ]);
    const onScrollKey = (event: KeyboardEvent) => {
      if (event.target !== view.contentDOM || event.isComposing || event.metaKey || event.altKey)
        return;
      const key = event.ctrlKey ? `<C-${event.key.toLowerCase()}>` : event.key;
      if (topUpKeys.has(key)) armTop(true);
      else if (topDownKeys.has(key)) armTop(false);
    };
    view.scrollDOM.addEventListener("scroll", reportTop);
    view.scrollDOM.addEventListener("wheel", onWheel, { passive: true });
    view.scrollDOM.addEventListener("touchstart", onTouchStart, { passive: true });
    view.scrollDOM.addEventListener("touchmove", onTouchMove, { passive: true });
    view.scrollDOM.addEventListener("touchend", onTouchEnd);
    view.scrollDOM.addEventListener("touchcancel", onTouchEnd);
    view.dom.addEventListener("keydown", onScrollKey, true);

    return () => {
      if (!temporary) previousAttachment.current = { position: window.position(), restored };
      tailObserver.disconnect();
      unregister?.();
      unmap?.();
      cm?.off("vim-mode-change", updateCursorMode);
      view.dom.removeEventListener("focusin", focus);
      view.dom.removeEventListener("mousedown", pressLink, true);
      view.dom.removeEventListener("mousedown", pressSelection, true);
      view.dom.removeEventListener("mousedown", holdSelection);
      view.dom.ownerDocument.defaultView?.removeEventListener("mouseup", releaseSelection);
      view.dom.removeEventListener("mousemove", moveLink, true);
      view.dom.removeEventListener("mouseup", releaseLink, true);
      view.dom.removeEventListener("mouseleave", cancelLink);
      view.dom.ownerDocument.defaultView?.removeEventListener("blur", cancelLink);
      view.dom.removeEventListener("mousedown", pressFold, true);
      view.dom.removeEventListener("keydown", keyFold, true);
      view.dom.removeEventListener("selectstart", preventButtonSelection);
      view.dom.removeEventListener("mousedown", pressButton, true);
      view.dom.removeEventListener("mouseleave", leaveButton, true);
      view.dom.removeEventListener("dblclick", doubleClick);
      view.dom.removeEventListener("click", click);
      view.dom.removeEventListener("keyup", remember);
      view.scrollDOM.removeEventListener("scroll", remember);
      view.scrollDOM.removeEventListener("scroll", reportScroll);
      view.scrollDOM.removeEventListener("scroll", reportTop);
      view.scrollDOM.removeEventListener("wheel", onWheel);
      view.scrollDOM.removeEventListener("touchstart", onTouchStart);
      view.scrollDOM.removeEventListener("touchmove", onTouchMove);
      view.scrollDOM.removeEventListener("touchend", onTouchEnd);
      view.scrollDOM.removeEventListener("touchcancel", onTouchEnd);
      view.dom.removeEventListener("keydown", onScrollKey, true);
      view.dom.removeEventListener("keydown", searchGuard, true);
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      batchRef.current = null;
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: gutters.reconfigure(bufferMarks(marks, conversation)) });
    return marks?.subscribe(() => view.dispatch({ effects: refreshMarks.of(null) }));
  }, [gutters, marks, conversation]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {controller?.busy(windowId(side)) ? (
        <div
          role="progressbar"
          aria-label="操作の実行中"
          className="absolute right-3 top-2 z-10 h-4 w-4 animate-spin rounded-full border-2 border-line border-t-accent"
        />
      ) : null}
      <div ref={hostRef} className="flex min-h-0 flex-1 flex-col [&>.cm-editor]:flex-1" />
      {workingNode}
    </div>
  );
}
