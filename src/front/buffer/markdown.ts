import { EditorSelection, findClusterBreak, type EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  CodeMirror,
  getCM,
  Vim,
  type MotionArgs,
  type MotionArgsPartial,
  type Pos,
  type vimState,
} from "@replit/codemirror-vim";
import {
  blockedLines,
  changeFolds,
  foldField,
  isMarkdownLine,
  lineConcealed,
  markdownDisplay,
  messageSource,
  type MarkdownSource,
} from "../lib/files/markdown-decorations";
import { visibleStops } from "../lib/files/markdown-stops";
import { foldOpen, setFold } from "../lib/files/markdown-fold";
import { questionPrefix } from "../lib/conversation/lines";
import { bandOf } from "./band";
import { isBody } from "./decorate";
import { bufferField, characterAt, tagPosition } from "./state";
import { imageRun, type LineInfo } from "./line";
import { menuRun } from "./menu";
import { vimCount } from "./keymap/apply-vim";
import { eventKey } from "./keymap/notation";
import { canPlaceCursorAt } from "./no-cursor";
import {
  lineDisplayRows,
  linePositionAtPoint,
  lineRendered,
  type DisplayRowBox,
} from "./html-view";

function messages(state: EditorState) {
  const { lines, content } = state.field(bufferField);
  const sources: MarkdownSource[] = [];
  const counts = new Map<number | undefined, number>();
  for (let first = 0; first < lines.length;) {
    const line = lines[first];
    if (!line.markdown) {
      first++;
      continue;
    }
    let last = first;
    while (
      lines[last + 1]?.markdown &&
      lines[last + 1].seq === line.seq &&
      lines[last + 1].kind !== "ask" &&
      lines[last + 1].quoteCard?.itemId === line.quoteCard?.itemId
    )
      last++;
    const ordinal = counts.get(line.seq) ?? 0;
    counts.set(line.seq, ordinal + 1);
    const partial =
      first >= content.committed.length &&
      first < content.committed.length + content.tail.reply.length;
    const band = bandOf(lines, first);
    sources.push({
      first,
      last,
      partial: partial ? (content.replyEpoch ?? 0) : undefined,
      seq: ordinal === 0 && !partial ? line.seq : undefined,
      scope: partial
        ? JSON.stringify(["reply", content.replyEpoch ?? 0])
        : JSON.stringify([line.seq, line.id, ordinal]),
      prefix: questionPrefix(line),
      band,
      closesBand: band === "you" && !isBody(lines[last + 1]),
    });
    first = last + 1;
  }
  return sources;
}

export function sentMessages(state: EditorState) {
  const { doc } = state;
  const { committed } = state.field(bufferField).content;
  const ranges = [];
  for (let index = 0; index < committed.length; index++) {
    const line = committed[index];
    if (line.kind !== "text" || line.markdown || bandOf(committed, index) !== "you") continue;
    const from = doc.line(index + 1).from;
    while (
      committed[index + 1]?.kind === "text" &&
      committed[index + 1].seq === line.seq &&
      !committed[index + 1].markdown
    )
      index++;
    ranges.push({ from, to: doc.line(index + 1).to });
  }
  return ranges;
}

export const messageMarkdown = [
  messageSource.of({
    lines: messages,
    changed: (tr) => tr.startState.field(bufferField).lines !== tr.state.field(bufferField).lines,
  }),
  markdownDisplay,
  tagPosition,
];

export function toggleHeading(
  view: EditorView,
  index = view.state.doc.lineAt(view.state.selection.main.head).number - 1,
) {
  const { states, headings } = view.state.field(foldField);
  const fold = headings.get(index);
  if (!fold) return false;
  const head = view.state.doc.line(index + 1).from + Math.max(0, fold.column);
  view.dispatch({
    selection: EditorSelection.single(head),
    effects: [
      changeFolds.of(setFold(states, fold, !foldOpen(states, fold))),
      EditorView.scrollIntoView(head),
    ],
  });
  return true;
}

export const foldButton = "[data-md-fold]";

export function foldKeys(view: EditorView, event: KeyboardEvent) {
  if (event.altKey || event.metaKey || event.isComposing || event.defaultPrevented) return;
  if (event.target instanceof HTMLElement && event.target.matches(foldButton)) {
    if (!event.ctrlKey && (event.key === " " || event.key === "Enter")) {
      event.stopImmediatePropagation();
      event.preventDefault();
      event.target.click();
    }
    return;
  }
  if (event.target !== view.contentDOM) return;
  const key = eventKey(event);
  if (
    key &&
    (!event.ctrlKey || motionKeys[key] || scrollKeys.has(key)) &&
    foldMotion(view, key, "user")
  ) {
    event.stopImmediatePropagation();
    event.preventDefault();
  }
}

const motionKeys: Record<string, string> = {
  "<Right>": "l",
  "<Space>": "l",
  "<Left>": "h",
  "<BS>": "h",
  "<C-Space>": "W",
  "<C-BS>": "B",
  "<S-Space>": "w",
  "<S-BS>": "b",
  "<C-n>": "j",
  "<C-p>": "k",
  "<Down>": "j",
  "<Up>": "k",
  "<Home>": "0",
  "<End>": "$",
};

const scrollKeys = new Set(["<C-d>", "<C-u>"]);
const firstStopKeys = new Set(["^", "G", "H", "M", "L", "{", "}"]);

function firstStop(state: EditorState, line: number) {
  const found = markdownStops(state, line);
  if (found)
    return found.stops.find(
      (stop, index) => found.marks[index] || !/\s/.test(found.text.slice(stop, found.ends[index])),
    );
  if (isMarkdownLine(state, line)) return /\S/.exec(state.doc.line(line + 1).text)?.index;
}

function toFirstStop(view: EditorView, token: string, origin: "user" | "mapping") {
  const cm = getCM(view);
  const vim = cm?.state.vim;
  if (!cm || !vim || vim.visualMode || vim.inputState.operator || vim.expectLiteralNext) return;
  const pending = vim.inputState.keyBuffer.join("");
  if (token === "g" ? !/^(?:[1-9]\d*)?g$/.test(pending) : pending !== vimCount(view)) return;
  Vim.handleKey(cm, token, origin);
  placeFirstStop(view);
  return true;
}

export function placeFirstStop(view: EditorView) {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const first = firstStop(view.state, line.number - 1);
  if (first !== undefined && line.from + first !== head)
    view.dispatch({ selection: EditorSelection.single(line.from + first) });
}

export function foldMotion(view: EditorView, token: string, origin: "user" | "mapping") {
  if (scrollKeys.has(token)) return toFirstStop(view, token, origin);
  const key = motionKeys[token] ?? token;
  const { headings, groups } = view.state.field(foldField);
  const right = key === "l";
  const left = key === "h";
  const wordEnd = key === "e" || key === "E";
  const word = /^[wWbBeE]$/.test(key);
  const step = key === "j" ? 1 : key === "k" ? -1 : 0;
  const htmlAny = step !== 0 && view.contentDOM.hasAttribute("data-html-buffer");
  if (!headings.size && !groups.length && !right && !left && !word && !htmlAny) return;
  const cm = getCM(view);
  const vim = cm?.state.vim;
  if (!cm || !vim || vim.expectLiteralNext) return;
  const linewiseHtml =
    htmlAny && (vim.visualMode ? vim.visualLine : vim.inputState.operator === "yank");
  const htmlStep = htmlAny && !linewiseHtml;
  const current = vim.visualMode ? vim.sel.head : cm.getCursor();
  const count = vimCount(view);
  const lines = view.state.field(bufferField).lines;
  const inRun = (line: number) => menuRun(lines, line) !== null || imageRun(lines, line) !== null;
  const vertical =
    headings.size > 0 ||
    htmlStep ||
    (!vim.visualMode &&
      step !== 0 &&
      (vim.lastMotion === moveByLines ||
        (count !== "" && groups.length > 0) ||
        markdownStops(view.state, current.line) !== undefined ||
        markdownStops(view.state, nextRow(view.state, current.line, step)) !== undefined ||
        inRun(current.line) ||
        inRun(nextRow(view.state, current.line, step))));
  const direction = vertical ? step : 0;
  const heading = headings.get(current.line);
  if (groups.length > 0 && !vim.visualMode && (firstStopKeys.has(key) || key === "g"))
    return toFirstStop(view, token, origin);
  const concealed =
    (right || left) &&
    !heading &&
    !vim.visualMode &&
    markdownStops(view.state, current.line) !== undefined;
  const yank = vim.inputState.operator === "yank";
  if (vim.inputState.operator && !(yank && (word || concealed || htmlStep))) return;
  const pending = vim.inputState.keyBuffer.join("");
  const previousEnd = wordEnd && /^(?:[1-9]\d*)?g$/.test(pending);
  if (pending && !count && !previousEnd) return;
  const match = view.state.field(tagPosition);
  const original =
    match && match.query === vim.searchState_?.getQuery() ? match.position : undefined;
  const search = (key === "n" || key === "N") && original !== undefined;
  const crossCluster =
    (right || left) &&
    !vim.visualBlock &&
    !vim.visualLine &&
    (count !== "" ||
      Math.abs(findClusterBreak(cm.getLine(current.line), current.ch, right) - current.ch) > 1);
  const lineStart = (key === "0" && !count) || key === "^";
  const horizontal =
    crossCluster ||
    concealed ||
    (heading && (right || left || lineStart)) ||
    (key === "$" && (heading || count));
  if (!direction && !search && !word && !horizontal) return;
  if (direction || horizontal || word) {
    const context = yank ? "operatorPending" : vim.visualMode ? "visual" : "normal";
    const binding = "<SukunaFoldMotion>";
    const command = previousEnd ? "g" + binding : binding;
    const motionArgs: MotionArgsPartial & { htmlRows?: boolean } = {
      forward: word
        ? key === "w" || key === "W" || (wordEnd && !previousEnd)
        : direction > 0 || right || key === "$",
      wordEnd: wordEnd || key === "$",
      bigWord: key === "W" || key === "E" || key === "B",
      toFirstChar: lineStart,
      ...(htmlStep ? { htmlRows: true } : {}),
    };
    Vim.mapCommand(
      command,
      "motion",
      word
        ? "sukunaFoldWords"
        : direction || key === "$"
          ? "sukunaFoldRows"
          : "sukunaFoldHorizontal",
      motionArgs,
      { context },
    );
    try {
      Vim.handleKey(cm, binding, origin);
    } finally {
      Vim.unmap(command, context);
    }
    return true;
  }
  if (original === undefined) return;
  cm.getCursor = () => cm.posFromIndex(original);
  try {
    Vim.handleKey(cm, key, origin);
  } finally {
    Reflect.deleteProperty(cm, "getCursor");
  }
  return true;
}

export type MarkdownStops = { text: string; stops: number[]; ends: number[]; marks: boolean[] };

export function markdownStops(state: EditorState, line: number): MarkdownStops | undefined {
  const concealed = lineConcealed(state, line);
  if (!concealed.length) return;
  const text = state.doc.line(line + 1).text;
  const stops = visibleStops(text, concealed);
  const marks = stops.map((stop) => concealed.some((range) => range.mark && range.from === stop));
  const ends = stops.map(
    (stop, index) =>
      (marks[index]
        ? concealed.find((range) => range.mark && range.from === stop)?.to
        : undefined) ?? findClusterBreak(text, stop),
  );
  return { text, stops, ends, marks };
}

export function concealedCursorLetter(state: EditorState): string | undefined {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  const concealed = lineConcealed(state, line.number - 1);
  if (!concealed.length) return;
  if (!visibleStops(line.text, concealed).length) return "";
  const label = concealed.find((range) => range.from === head - line.from)?.label;
  return label?.slice(0, findClusterBreak(label, 0));
}

function stopIndex(stops: readonly number[], column: number) {
  return Math.max(
    0,
    stops.findLastIndex((stop) => stop <= column),
  );
}

function normalStops(cm: CodeMirror, line: number) {
  const view: EditorView = cm.cm6;
  return cm.state.vim?.visualMode ? undefined : markdownStops(view.state, line);
}

type WordLine = {
  text: string;
  at: (offset: number) => number;
  start: (offset: number) => number;
  offset: (column: number) => number;
};

function wordLine(text: string, column: number): WordLine {
  const at = (offset: number) => column + offset;
  return { text, at, start: at, offset: (ch) => ch - column };
}

function visibleWords({ text, stops, ends, marks }: MarkdownStops): WordLine {
  let shown = "";
  const starts = stops.map((stop, index) => {
    const at = shown.length;
    shown += marks[index] ? "\u2022" : text.slice(stop, ends[index]);
    return at;
  });
  const piece = (offset: number) =>
    Math.max(
      0,
      starts.findLastIndex((at) => at <= offset),
    );
  return {
    text: shown,
    at: (offset) => (offset >= shown.length ? text.length : (stops[piece(offset)] ?? 0)),
    start: (offset) => {
      const index = piece(offset);
      return index > 0 ? ends[index - 1] : 0;
    },
    offset: (ch) => starts[stopIndex(stops, ch)] ?? 0,
  };
}

function screenStop(cm: CodeMirror, line: number, stops: readonly number[], x: number) {
  const row = cm.charCoords({ line, ch: 0 }, "div");
  if (row.bottom <= row.top) return;
  const found = cm.coordsChar({ left: x, top: (row.top + row.bottom) / 2 }, "div");
  if (found.line !== line) return;
  const index = stopIndex(stops, found.ch);
  const left = cm.charCoords({ line, ch: stops[index] }, "div").left;
  return stops[left > x + 3 && index > 0 ? index - 1 : index];
}

export function wordColumns(text: string, bigWord: boolean, wordEnd: boolean) {
  if (!text) return wordEnd ? [] : [0];
  const stops: number[] = [];
  let previous = "space";
  let last = 0;
  for (let at = 0; at < text.length; at = findClusterBreak(text, at)) {
    const char = String.fromCodePoint(text.codePointAt(at)!);
    const kind = /\s/.test(char)
      ? "space"
      : bigWord || CodeMirror.isWordChar(char)
        ? "word"
        : "symbol";
    if (kind !== previous) {
      if (wordEnd && previous !== "space") stops.push(last);
      if (!wordEnd && kind !== "space") stops.push(at);
    }
    last = at;
    previous = kind;
  }
  if (wordEnd && previous !== "space") stops.push(last);
  return stops;
}

Vim.defineMotion("sukunaFoldWords", (cm, head, args, _vim, input) => {
  const view: EditorView = cm.cm6;
  const { headings, hidden } = view.state.field(foldField);
  const yank = input.operator === "yank";
  const forward = args.forward;
  // CodeMirror Vim は forward の移動でコピー範囲の末尾の改行を削る。語末は表示文字の直後までをそのまま使う。
  if (yank && args.wordEnd) args.forward = false;
  const lineOf = (line: number) => {
    const fold = headings.get(line);
    if (fold) return wordLine(fold.column < 0 ? "#" : fold.label, Math.max(0, fold.column));
    const stops = normalStops(cm, line);
    return stops ? visibleWords(stops) : wordLine(cm.getLine(line), 0);
  };
  const destination = (target: typeof head): typeof head | [typeof head, typeof head] => {
    if (!yank || forward || !args.wordEnd) return target;
    const fold = headings.get(head.line);
    if (fold?.column === -1) return [target, { line: head.line, ch: 0 }];
    const { text, at, offset } = lineOf(head.line);
    return [target, { line: head.line, ch: at(findClusterBreak(text, offset(head.ch))) }];
  };
  const direction = forward ? 1 : -1;
  let remaining = args.repeat;
  let edge = head;
  for (let line = head.line; line >= 0 && line < view.state.doc.lines; line += direction) {
    if (hidden.has(line)) continue;
    const fold = headings.get(line);
    const { text, at, start } = lineOf(line);
    const stops = !text && !forward ? [0] : wordColumns(text, !!args.bigWord, !!args.wordEnd);
    for (const offset of forward ? stops : stops.reverse()) {
      const ch = at(offset);
      if (line === head.line && direction * (ch - head.ch) <= 0) continue;
      if (--remaining === 0) {
        if (yank && forward && args.wordEnd && fold?.column !== -1)
          return { line, ch: at(findClusterBreak(text, offset)) };
        return destination({ line, ch: yank && !forward ? start(offset) : ch });
      }
    }
    if (yank && forward) {
      edge = { line, ch: fold?.column === -1 ? at(0) : at(text.length) };
      if (!args.wordEnd && remaining === 1 && text.length) return edge;
    } else {
      edge = { line, ch: forward ? at(characterAt(text, text.length)) : at(0) };
    }
  }
  if (yank && !forward && edge.line === head.line && edge.ch === head.ch) return;
  return destination(edge);
});

function markdownHorizontal(
  { text, stops, ends }: MarkdownStops,
  head: { line: number; ch: number },
  repeat: number,
  forward: boolean,
  yank: boolean,
) {
  const { line } = head;
  if (!stops.length) return { line, ch: 0 };
  const index = stopIndex(stops, head.ch);
  if (forward) {
    const target = index + repeat;
    if (target < stops.length) return { line, ch: stops[target] };
    return { line, ch: yank ? text.length : stops[stops.length - 1] };
  }
  const target = Math.max(0, index - repeat);
  if (!yank) return { line, ch: stops[target] };
  return target === index ? head : { line, ch: target > 0 ? ends[target - 1] : 0 };
}

Vim.defineMotion("sukunaFoldHorizontal", (cm, head, args, _vim, input) => {
  const view: EditorView = cm.cm6;
  const fold = view.state.field(foldField).headings.get(head.line);
  const stops = fold ? undefined : normalStops(cm, head.line);
  if (stops)
    return markdownHorizontal(stops, head, args.repeat, !!args.forward, input.operator === "yank");
  if (fold && fold.column < 0) return { line: head.line, ch: 0 };
  const label = fold?.label ?? cm.getLine(head.line);
  const column = fold?.column ?? 0;
  if (args.toFirstChar) return { line: head.line, ch: column };
  const allowBreak = !fold && cm.state.vim?.visualMode;
  let offset =
    allowBreak && head.ch === label.length ? head.ch : characterAt(label, head.ch - column);
  for (let n = 0; n < args.repeat; n++) {
    const next = findClusterBreak(label, offset, args.forward);
    if (next === offset || (next >= label.length && !allowBreak)) break;
    offset = next;
  }
  return { line: head.line, ch: column + offset };
});

const keepsColumn = new Set([
  "moveByLines",
  "moveByDisplayLines",
  "moveByScroll",
  "moveToColumn",
  "moveToEol",
]);

function rowStops(state: EditorState, line: number) {
  const found = markdownStops(state, line);
  if (found) return found;
  const text = state.doc.line(line + 1).text;
  const stops = visibleStops(text, []);
  return {
    text,
    stops,
    ends: stops.map((stop) => findClusterBreak(text, stop)),
    marks: stops.map(() => false),
  };
}

function nextRow(state: EditorState, line: number, direction: number) {
  const { lines } = state.field(bufferField);
  const { hidden } = state.field(foldField);
  let next = line + direction;
  while (lines[next] && (hidden.has(next) || !canPlaceCursorAt(state, lines, next)))
    next += direction;
  return next;
}

type FoldHeading = { column: number; label: string };

function htmlLineStops(
  state: EditorState,
  line: number,
  headings: ReadonlyMap<number, FoldHeading>,
): MarkdownStops {
  const fold = headings.get(line);
  if (!fold) return rowStops(state, line);
  if (fold.column < 0 || !fold.label) return { text: "", stops: [], ends: [], marks: [] };
  const stops: number[] = [];
  const ends: number[] = [];
  for (let at = 0; at < fold.label.length; at = findClusterBreak(fold.label, at)) {
    stops.push(fold.column + at);
    ends.push(fold.column + Math.max(at + 1, findClusterBreak(fold.label, at)));
  }
  return { text: fold.label, stops, ends, marks: stops.map(() => false) };
}

function htmlLineHasRows(
  state: EditorState,
  lines: readonly LineInfo[],
  view: EditorView,
  line: number,
  hidden: { has(line: number): boolean },
  headings: ReadonlyMap<number, FoldHeading>,
  visual: boolean,
  blocked: ReadonlySet<number>,
): boolean {
  if (line < 0 || line >= lines.length) return false;
  if (hidden.has(line)) return false;
  if (!visual && !canPlaceCursorAt(state, lines, line)) return false;
  if (visual && blocked.has(line)) return false;
  if (headings.has(line)) return true;
  if (menuRun(lines, line) || imageRun(lines, line)) return true;
  if (isMarkdownLine(state, line)) return rowStops(state, line).stops.length > 0;
  return lineRendered(view.contentDOM, state.doc, line);
}

function htmlRowIndexAt(view: EditorView, rows: readonly DisplayRowBox[], pos: number): number {
  if (rows.length <= 1) return 0;
  const box = view.coordsAtPos(pos);
  if (!box || (box.right <= box.left && box.bottom <= box.top)) return 0;
  const center = (box.top + box.bottom) / 2;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  rows.forEach((row, index) => {
    const distance = Math.abs((row.top + row.bottom) / 2 - center);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

function htmlIndexOnRow(
  view: EditorView,
  state: EditorState,
  line: number,
  stops: MarkdownStops,
  row: DisplayRowBox,
  vim: { lastHPos: number; lastHSPos: number },
): number | undefined {
  const lineFrom = state.doc.line(line + 1).from;
  const contentLeft = view.contentDOM.getBoundingClientRect().left;
  const goalX = contentLeft + vim.lastHSPos;
  let best: number | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < stops.stops.length; index++) {
    const box = view.coordsAtPos(lineFrom + stops.stops[index]);
    if (!box || (box.right <= box.left && box.bottom <= box.top)) continue;
    const center = (box.top + box.bottom) / 2;
    if (center < row.top - 2 || center > row.bottom + 2) continue;
    if (vim.lastHPos === Infinity) {
      best = index;
      continue;
    }
    const distance = Math.abs((box.left + box.right) / 2 - goalX);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

function htmlColumnIndex(stops: MarkdownStops, lastHPos: number): number {
  if (!stops.stops.length) return -1;
  if (lastHPos === Infinity) return stops.stops.length - 1;
  return stopIndex(stops.stops, characterAt(stops.text, lastHPos));
}

function htmlPositionOnRow(
  state: EditorState,
  view: EditorView,
  line: number,
  stops: MarkdownStops,
  row: DisplayRowBox | null,
  headings: ReadonlyMap<number, FoldHeading>,
  vim: { lastHPos: number; lastHSPos: number },
): Pos {
  const fold = headings.get(line);
  if (fold && fold.column < 0) return { line, ch: 0 };
  if (!stops.stops.length) return { line, ch: 0 };
  const lineFrom = state.doc.line(line + 1).from;
  let index: number | undefined;
  if (row) {
    const contentLeft = view.contentDOM.getBoundingClientRect().left;
    const goalX = contentLeft + vim.lastHSPos;
    const x = vim.lastHPos === Infinity ? row.right - 0.5 : goalX;
    const position = linePositionAtPoint(view.contentDOM, line, row, x);
    if (position !== null) {
      index = stopIndex(stops.stops, position - lineFrom);
      const box = view.coordsAtPos(lineFrom + stops.stops[index]);
      if (box && (box.right > box.left || box.bottom > box.top)) {
        const center = (box.top + box.bottom) / 2;
        if (center < row.top - 2 || center > row.bottom + 2) index = undefined;
        else if (vim.lastHPos !== Infinity && box.left > goalX + 0.01 && index > 0) index -= 1;
      }
    }
  }
  if (index === undefined && row) index = htmlIndexOnRow(view, state, line, stops, row, vim);
  if (index === undefined) {
    if (
      !fold &&
      markdownStops(state, line) === undefined &&
      vim.lastHPos !== Infinity &&
      stops.text.length > 0 &&
      vim.lastHPos >= stops.text.length
    )
      return { line, ch: stops.text.length };
    index = htmlColumnIndex(stops, vim.lastHPos);
  }
  const clamped = Math.max(0, Math.min(stops.stops.length - 1, index));
  return { line, ch: stops.stops[clamped] };
}

function htmlMoveByRows(
  cm: CodeMirror,
  view: EditorView,
  head: Pos,
  args: MotionArgs,
  vim: vimState,
): Pos {
  const state = view.state;
  const { lines } = state.field(bufferField);
  const { hidden, headings } = state.field(foldField);
  const direction = args.forward ? 1 : -1;
  const cursorPos = state.doc.line(head.line + 1).from + head.ch;
  const carried = (vim as vimState & { sukunaRowsHead?: number }).sukunaRowsHead;
  const headStops = htmlLineStops(state, head.line, headings);
  const atLineEnd =
    headStops.stops.length > 0
      ? head.ch >= headStops.stops[headStops.stops.length - 1]
      : head.ch === 0;
  const lastMotionName = vim.lastMotion?.name ?? "";
  const keepEol = vim.lastHPos === Infinity && lastMotionName === "moveToEol" && atLineEnd;
  const continued =
    keepEol ||
    ((vim.lastMotion === moveByLines || keepsColumn.has(lastMotionName)) && carried === cursorPos);
  if (args.wordEnd) {
    vim.lastHPos = Infinity;
    vim.lastHSPos = cm.charCoords(head, "div").left;
  } else if (!continued) {
    vim.lastHPos = Math.max(0, head.ch - Math.max(0, headings.get(head.line)?.column ?? 0));
    vim.lastHSPos = cm.charCoords(head, "div").left;
  }
  const blocked = blockedLines(state);
  const rowCache = new Map<number, DisplayRowBox[]>();
  const rowsOf = (line: number) => {
    let rows = rowCache.get(line);
    if (!rows) {
      rows = lineDisplayRows(view.contentDOM, state.doc, line);
      rowCache.set(line, rows);
    }
    return rows;
  };
  const visible = (line: number) =>
    htmlLineHasRows(state, lines, view, line, hidden, headings, !!vim.visualMode, blocked);
  const menuLineAtX = (run: { start: number; end: number }): number | null => {
    const container = view.contentDOM.querySelector<HTMLElement>(
      `.cm-line.cm-menu[data-line="${run.start}"]`,
    );
    if (!container) return null;
    const items = Array.from(container.querySelectorAll<HTMLElement>("[data-menu-line]"))
      .map((element) => ({
        line: Number(element.dataset.menuLine),
        rect: element.getBoundingClientRect(),
      }))
      .filter(
        (item) =>
          Number.isFinite(item.line) &&
          item.line >= run.start &&
          item.line < run.end &&
          (item.rect.width > 0 || item.rect.height > 0),
      );
    if (!items.length) return null;
    const rows: { center: number; items: typeof items }[] = [];
    for (const item of items) {
      const center = (item.rect.top + item.rect.bottom) / 2;
      const row = rows.find((candidate) => Math.abs(candidate.center - center) <= 2);
      if (row) row.items.push(item);
      else rows.push({ center, items: [item] });
    }
    rows.sort((left, right) => left.center - right.center);
    const chosenRow = rows[direction > 0 ? 0 : rows.length - 1]!;
    const goalX = view.contentDOM.getBoundingClientRect().left + vim.lastHSPos;
    const distance = (rect: DOMRect) =>
      goalX < rect.left ? rect.left - goalX : goalX > rect.right ? goalX - rect.right : 0;
    const chosen = chosenRow.items.reduce((best, item) =>
      distance(item.rect) < distance(best.rect) ? item : best,
    );
    return chosen.line;
  };
  const positionOn = (line: number, row: DisplayRowBox | null) =>
    htmlPositionOnRow(state, view, line, htmlLineStops(state, line, headings), row, headings, vim);
  let current: Pos = args.wordEnd ? positionOn(head.line, null) : { line: head.line, ch: head.ch };
  for (let n = args.wordEnd ? 1 : 0; n < args.repeat; n++) {
    const run = vim.visualMode
      ? null
      : (menuRun(lines, current.line) ?? imageRun(lines, current.line));
    let next = current.line + direction;
    if (run) {
      const moved = cm.findPosV(current, direction, "line", vim.lastHSPos);
      if (
        moved.line >= run.start &&
        moved.line < run.end &&
        moved.line !== current.line &&
        cm.charCoords(moved, "div").top !== cm.charCoords(current, "div").top
      ) {
        current = moved;
        continue;
      }
      next = direction > 0 ? run.end : run.start - 1;
      while (next >= 0 && next < lines.length && !visible(next)) next += direction;
    } else if (!args.wordEnd) {
      const currentRows = visible(current.line) ? rowsOf(current.line) : [];
      const rowIndex = currentRows.length
        ? htmlRowIndexAt(view, currentRows, state.doc.line(current.line + 1).from + current.ch)
        : -1;
      const targetIndex = rowIndex + direction;
      if (rowIndex >= 0 && targetIndex >= 0 && targetIndex < currentRows.length) {
        current = positionOn(current.line, currentRows[targetIndex]);
        continue;
      }
      while (next >= 0 && next < lines.length && !visible(next)) next += direction;
    } else {
      while (next >= 0 && next < lines.length && !visible(next)) next += direction;
    }
    if (next < 0 || next >= lines.length) break;
    const destination = vim.visualMode ? null : (menuRun(lines, next) ?? imageRun(lines, next));
    if (destination) {
      const menu = menuRun(lines, next);
      const menuLine = menu ? menuLineAtX(menu) : null;
      if (menuLine !== null) {
        current = { line: menuLine, ch: 0 };
        continue;
      }
      const moved = cm.findPosV(current, direction, "line", vim.lastHSPos);
      current =
        moved.line >= destination.start && moved.line < destination.end
          ? moved
          : { line: destination.start, ch: 0 };
      continue;
    }
    if (args.wordEnd) {
      current = positionOn(next, null);
      continue;
    }
    const nextRows = rowsOf(next);
    const row = nextRows.length
      ? nextRows[
          vim.lastHPos === Infinity ? nextRows.length - 1 : direction > 0 ? 0 : nextRows.length - 1
        ]
      : null;
    current = positionOn(next, row);
  }
  (vim as vimState & { sukunaRowsHead?: number }).sukunaRowsHead =
    state.doc.line(current.line + 1).from + current.ch;
  return current;
}

const moveByLines: Parameters<typeof Vim.defineMotion>[1] = function moveByLines(
  cm,
  head,
  args,
  vim,
) {
  const view: EditorView = cm.cm6;
  if (
    view.contentDOM.hasAttribute("data-html-buffer") &&
    (args as MotionArgs & { htmlRows?: boolean }).htmlRows
  )
    return htmlMoveByRows(cm, view, head, args, vim);
  const lines = view.state.field(bufferField).lines;
  const { hidden, headings } = view.state.field(foldField);
  const direction = args.forward ? 1 : -1;
  if (args.wordEnd) {
    vim.lastHPos = Infinity;
    vim.lastHSPos = cm.charCoords(head, "div").left;
  } else if (vim.lastMotion !== moveByLines && !keepsColumn.has(vim.lastMotion?.name ?? "")) {
    vim.lastHPos = Math.max(0, head.ch - Math.max(0, headings.get(head.line)?.column ?? 0));
    vim.lastHSPos = cm.charCoords(head, "div").left;
  }
  const position = (line: number) => {
    const stops = headings.has(line) || vim.visualMode ? undefined : rowStops(view.state, line);
    if (stops) {
      if (!stops.stops.length) return { line, ch: 0 };
      if (vim.lastHPos === Infinity) return { line, ch: stops.stops[stops.stops.length - 1] };
      return {
        line,
        ch:
          screenStop(cm, line, stops.stops, vim.lastHSPos) ??
          stops.stops[stopIndex(stops.stops, characterAt(stops.text, vim.lastHPos))],
      };
    }
    const fold = headings.get(line);
    const column = Math.max(0, fold?.column ?? 0);
    const text = fold ? (fold.column < 0 ? "" : fold.label) : lines[line].text;
    return { line, ch: column + characterAt(text, vim.lastHPos) };
  };
  let current = args.wordEnd ? position(head.line) : head;
  for (let n = args.wordEnd ? 1 : 0; n < args.repeat; n++) {
    const run = vim.visualMode
      ? null
      : (menuRun(lines, current.line) ?? imageRun(lines, current.line));
    let next = current.line + direction;
    if (run) {
      const moved = cm.findPosV(current, direction, "line", vim.lastHSPos);
      if (
        moved.line >= run.start &&
        moved.line < run.end &&
        moved.line !== current.line &&
        cm.charCoords(moved, "div").top !== cm.charCoords(current, "div").top
      ) {
        current = moved;
        continue;
      }
      next = direction > 0 ? run.end : run.start - 1;
    }
    while (
      lines[next] &&
      (hidden.has(next) || (!vim.visualMode && !canPlaceCursorAt(view.state, lines, next)))
    )
      next += direction;
    if (!lines[next]) break;
    const destination = vim.visualMode ? null : (menuRun(lines, next) ?? imageRun(lines, next));
    if (destination) {
      const moved = cm.findPosV(current, direction, "line", vim.lastHSPos);
      current =
        moved.line >= destination.start && moved.line < destination.end
          ? moved
          : { line: destination.start, ch: 0 };
      continue;
    }
    current = position(next);
  }
  return current;
};

Vim.defineMotion("sukunaFoldRows", moveByLines);

type Position = { line: number; ch: number };
type CharacterSearch = {
  character: string;
  forward: boolean;
  till: boolean;
  repeat: number;
  repeated: boolean;
};

function markdownCharacter(
  { text, stops, ends, marks }: MarkdownStops,
  head: Position,
  { character, forward, till, repeat, repeated }: CharacterSearch,
  yank: boolean,
): Position | null {
  const { line } = head;
  const index = stopIndex(stops, head.ch);
  const skip = till && repeated ? 1 : 0;
  const matches = stops.flatMap((stop, at) =>
    !marks[at] && text.slice(stop, ends[at]) === character ? [at] : [],
  );
  const found = (
    forward
      ? matches.filter((at) => at > index + skip)
      : matches.filter((at) => at < index - skip).reverse()
  )[repeat - 1];
  if (found === undefined) return null;
  if (forward && till) return { line, ch: stops[yank ? found : found - 1] };
  if (forward) return { line, ch: !yank ? stops[found] : (stops[found + 1] ?? text.length) };
  if (till) return { line, ch: yank ? ends[found] : stops[found + 1] };
  return { line, ch: !yank ? stops[found] : found > 0 ? ends[found - 1] : 0 };
}

function rawCharacter(
  cm: CodeMirror,
  repeat: number,
  forward: boolean,
  character: string | undefined,
  head: Position,
): Position | undefined {
  if (!character) return;
  let start = head.ch;
  let index: number | undefined;
  for (let n = 0; n < repeat; n++) {
    const line = cm.getLine(head.line);
    index = forward ? line.indexOf(character, start + 1) : line.lastIndexOf(character, start - 1);
    if (index === -1) return;
    start = index;
  }
  if (index !== undefined) return { line: cm.getCursor().line, ch: index };
}

function recordCharacterSearch(
  increment: number,
  { forward, selectedCharacter }: { forward?: boolean; selectedCharacter?: string },
) {
  Object.assign(Vim.getVimGlobalState_().lastCharacterSearch, {
    increment,
    forward,
    selectedCharacter,
  });
}

Vim.defineMotion("moveToCharacter", (cm, head, args, _vim, input) => {
  recordCharacterSearch(0, args);
  const stops = normalStops(cm, head.line);
  if (!stops)
    return rawCharacter(cm, args.repeat, !!args.forward, args.selectedCharacter, head) ?? head;
  const yank = input.operator === "yank";
  if (yank && args.forward) args.inclusive = false;
  const search = {
    character: args.selectedCharacter ?? "",
    forward: !!args.forward,
    till: false,
    repeat: args.repeat,
    repeated: false,
  };
  return markdownCharacter(stops, head, search, yank) ?? head;
});

Vim.defineMotion("moveTillCharacter", (cm, head, args, _vim, input) => {
  const increment = args.forward ? -1 : 1;
  const stops = normalStops(cm, head.line);
  if (!stops) {
    const end = rawCharacter(cm, args.repeat, !!args.forward, args.selectedCharacter, head);
    recordCharacterSearch(increment, args);
    return end ? { line: end.line, ch: end.ch + increment } : null;
  }
  recordCharacterSearch(increment, args);
  const yank = input.operator === "yank";
  if (yank && args.forward) args.inclusive = false;
  const search = {
    character: args.selectedCharacter ?? "",
    forward: !!args.forward,
    till: true,
    repeat: args.repeat,
    repeated: false,
  };
  return markdownCharacter(stops, head, search, yank);
});

Vim.defineMotion("repeatLastCharacterSearch", (cm, head, args, _vim, input) => {
  const last = Vim.getVimGlobalState_().lastCharacterSearch;
  const forward = args.forward === last.forward;
  const increment = (last.increment ? 1 : 0) * (forward ? -1 : 1);
  args.inclusive = forward;
  const stops = normalStops(cm, head.line);
  if (!stops) {
    const from = { line: head.line, ch: head.ch - increment };
    const end = rawCharacter(cm, args.repeat, forward, last.selectedCharacter, from);
    return end ? { line: end.line, ch: end.ch + increment } : head;
  }
  const yank = input.operator === "yank";
  if (yank && forward) args.inclusive = false;
  const search = {
    character: last.selectedCharacter,
    forward,
    till: last.increment !== 0,
    repeat: args.repeat,
    repeated: true,
  };
  return markdownCharacter(stops, head, search, yank) ?? head;
});

export function visibleSelection(state: EditorState): EditorSelection | undefined {
  const { doc, selection } = state;
  const { from, to, anchor, head } = selection.main;
  if (selection.ranges.length > 1 || from === to) return;
  const edge = (position: number, start: boolean) => {
    const line = doc.lineAt(position);
    const found = markdownStops(state, line.number - 1);
    if (!found) return position;
    const column = position - line.from;
    if (start) {
      const index = found.ends.findIndex((end) => column < end);
      return index < 0 ? line.to : line.from + Math.max(column, found.stops[index]);
    }
    const index = found.stops.findLastIndex((stop) => stop < column);
    return index < 0 ? line.from : line.from + Math.min(column, found.ends[index]);
  };
  const start = edge(from, true);
  const end = Math.max(start, edge(to, false));
  if (start === from && end === to) return;
  return EditorSelection.single(anchor <= head ? start : end, anchor <= head ? end : start);
}
