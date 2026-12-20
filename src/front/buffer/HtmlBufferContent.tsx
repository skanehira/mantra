import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { EditorSelection, findClusterBreak } from "@codemirror/state";
import { blockedLines, changeFolds, foldField } from "../lib/files/markdown-decorations";
import { foldOpen, setFold, type MarkdownFold } from "../lib/files/markdown-fold";
import { FoldHeading, type OpenImages } from "../components/MarkdownBody";
import { MarkdownReader, type MarkdownReaderHandle } from "./MarkdownReader";
import { bufferColumns, bufferField } from "./state";
import { tailPartRange } from "./tail";
import { runVisualMotion } from "./keymap/apply-vim";
import type { EditorView } from "@codemirror/view";
import type { HtmlView } from "./html-view";
import {
  cursorBoxAt,
  nearestLineElement,
  resolveTopLineFromDom,
  scrollElementIntoView,
  scrollHtmlViewTo,
  scrollLinePositionIntoView,
  type CursorBox,
} from "./html-view";
import {
  BAND_AI,
  BAND_FIRST,
  BAND_LAST,
  BAND_YOU,
  COLUMN,
  COLUMN_HANG,
  KIND_CLASS,
  LINK_CLASS,
  MENU,
  MENU_BUTTON,
  MENU_BUTTON_DANGER,
  MENU_BUTTON_DONE,
  MENU_BUTTON_MAIN,
  MENU_CURSOR,
  MENU_DANGER,
  MENU_DESCRIPTION,
  MENU_DONE,
  MENU_GAP,
  MENU_MAIN,
  MENU_NAME,
  MENU_NUMBER,
  MENU_SELECTED,
  QUOTE_BUTTON,
  QUOTE_FIRST,
  QUOTE_HEAD,
  QUOTE_LAST,
  QUOTE_LINE,
  QUOTE_MORE,
  QUOTE_SOURCE,
  QUOTE_STALE,
  STRONG,
  TOOL_ELBOW,
  speakerTagClass,
  toneClass,
} from "./theme";
import { bandOf } from "./band";
import { imageRun, columnSpans, columnWidth, type ColumnDef, type LineInfo } from "./line";
import { menuRun } from "./menu";
import { isBody } from "./decorate";
import { flashField } from "./flash";
import { recordSize, type ImageBase } from "../lib/files/markdown-images";
import type { QuoteCardPart } from "./line";
import { stockLocation } from "../../shared/stock-message";
import type { BufferMarks } from "./marks";
import { isTailFollowing, lastPlaceableLine } from "./tail-follow";
import { markdownLinks } from "../lib/files/markdown-links";

export type HtmlBufferContentProps = {
  view: HtmlView;
  variant: "comment" | "document";
  base: ImageBase | null;
  onOpenImages?: OpenImages;
  failed?: ReadonlySet<string>;
  markFailed?: (url: string) => void;
  imageActivation?: "click" | "doubleClick";
  windowHeight?: number;
  diagramFrame?: "phone" | "pc";
  scrollPastEnd?: boolean;
  marks?: BufferMarks;
  linkMode?: "raw" | "label";
  working?: ReactNode;
  onLink?: (url: string) => void;
  followTail?: boolean;
};

const PAD: Partial<Record<LineInfo["kind"], number>> = { heading: 14, speaker: 4, section: 8 };

function lineStarts(lines: readonly LineInfo[]): number[] {
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.text.length + 1;
  }
  starts.push(Math.max(0, offset - 1));
  return starts;
}

type HtmlAnchor = {
  element: HTMLElement;
  key: string;
  start: number;
  end: number;
  top: number;
};

function htmlElementKey(element: HTMLElement): string {
  return [
    element.tagName,
    element.classList.contains("cm-line")
      ? "line"
      : element.hasAttribute("data-chunk")
        ? "chunk"
        : "block",
    element.getAttribute("data-line") ?? element.getAttribute("data-source-line") ?? "",
    element.getAttribute("data-source-start") ?? "",
    element.getAttribute("data-source-end") ?? "",
  ].join("|");
}

function captureHtmlAnchor(root: HTMLElement, scroll: HTMLElement): HtmlAnchor | null {
  const scrollRect = scroll.getBoundingClientRect();
  const owner = root.ownerDocument;
  let element: HTMLElement | null = null;
  const hasPoint = typeof owner.elementFromPoint === "function";
  if (hasPoint) {
    for (const offset of [8, 16, 32, 64]) {
      const hit = owner.elementFromPoint(scrollRect.left + 12, scrollRect.top + offset);
      const span =
        hit instanceof Element && root.contains(hit)
          ? hit.closest<HTMLElement>("[data-source-start]")
          : null;
      if (span && root.contains(span)) {
        element = span;
        break;
      }
    }
  }
  if (!element && !hasPoint) {
    const elements = Array.from(
      root.querySelectorAll<HTMLElement>(
        "[data-line][data-source-start], .markdown-body .cm-line[data-source-start], .cm-md-group [data-source-start], [data-chunk][data-source-start]",
      ),
    );
    let containing: { element: HTMLElement; rect: DOMRect } | null = null;
    let below: { element: HTMLElement; rect: DOMRect } | null = null;
    for (const candidate of elements) {
      const rect = candidate.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom <= scrollRect.top + 0.5) continue;
      if (rect.top <= scrollRect.top + 0.5) {
        if (
          !containing ||
          rect.top > containing.rect.top ||
          (rect.top === containing.rect.top && rect.height < containing.rect.height)
        )
          containing = { element: candidate, rect };
      } else if (!below || rect.top < below.rect.top) {
        below = { element: candidate, rect };
      }
    }
    element = (containing ?? below)?.element ?? null;
  }
  if (!element) return null;
  const start = Number(element.dataset.sourceStart);
  const end = Number(element.dataset.sourceEnd);
  if (!Number.isFinite(start)) return null;
  return {
    element,
    key: htmlElementKey(element),
    start,
    end: Number.isFinite(end) ? end : start,
    top: element.getBoundingClientRect().top - scrollRect.top,
  };
}

function restoreHtmlElement(root: HTMLElement, anchor: HtmlAnchor): HTMLElement | null {
  if (anchor.element.isConnected) return anchor.element;
  const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-source-start]"));
  return (
    elements.find(
      (element) =>
        htmlElementKey(element) === anchor.key &&
        Number(element.dataset.sourceStart) === anchor.start &&
        Number(element.dataset.sourceEnd) === anchor.end,
    ) ??
    elements.find(
      (element) =>
        Number(element.dataset.sourceStart) === anchor.start &&
        Number(element.dataset.sourceEnd) === anchor.end,
    ) ??
    null
  );
}

function quoteClasses(card: QuoteCardPart | undefined): string[] {
  if (!card) return [];
  const classes = [QUOTE_LINE];
  if (card.part === "head") classes.push(QUOTE_HEAD, QUOTE_FIRST);
  if (card.last) classes.push(QUOTE_LAST);
  if (card.part === "more") classes.push(QUOTE_MORE);
  if (card.part === "body" && card.quote.kind !== "conversation") classes.push(QUOTE_SOURCE);
  return classes;
}

function columnClasses(def: ColumnDef | undefined, index: number): string[] {
  const classes = [COLUMN];
  for (const name of def?.classes?.[index]?.split(" ") ?? []) {
    if (name !== "") classes.push(name);
  }
  return classes;
}

function columnStyle(def: ColumnDef | undefined, index: number): CSSProperties | undefined {
  const width = columnWidth(def?.widths ?? [], index);
  const align = def?.align?.[index];
  const style: Record<string, string> = {};
  if (width !== null) style.width = width;
  if (align === "right") style.textAlign = "right";
  if (def?.wrap) style.verticalAlign = "top";
  if (def?.wrap?.[index]) {
    style.whiteSpace = "pre-wrap";
    style.overflowWrap = "anywhere";
  }
  return Object.keys(style).length ? (style as CSSProperties) : undefined;
}

function progressStyle(parts: readonly number[]): CSSProperties {
  let cursor = 0;
  const colors = ["done", "doing", "wait", "line"];
  const gradient = colors.map((color, index) => {
    const from = cursor;
    cursor = Math.min(100, cursor + Math.max(0, parts[index] ?? 0) * 100);
    return `var(--color-${color}) ${from}% ${cursor}%`;
  });
  return {
    background: `linear-gradient(to right,${gradient.join(",")}) center / 100% 6px no-repeat`,
  };
}

function lineStyle(line: LineInfo, def: ColumnDef | undefined): CSSProperties {
  const style: Record<string, string> = {};
  const pad = PAD[line.kind] ?? 0;
  if (pad) style.paddingTop = `${pad}px`;
  if (line.progress) Object.assign(style, progressStyle(line.progress));
  if (line.kind === "pair" && (def?.widths[0] ?? 0) > 0) {
    style.paddingLeft = `calc(${def?.widths[0]}rem + 16px)`;
    style.textIndent = `calc(-${def?.widths[0]}rem - 8px)`;
  }
  return style as CSSProperties;
}

function intervalsOnLine(
  ranges: readonly { from: number; to: number }[],
  lineStart: number,
  length: number,
): { from: number; to: number }[] {
  return ranges.flatMap((range) => {
    const from = Math.max(0, range.from - lineStart);
    const to = Math.max(0, Math.min(length, range.to - lineStart));
    if (range.from === range.to) return [];
    if (to <= from) return [];
    return [{ from, to }];
  });
}

function queryIntervals(text: string, query: string | null | undefined) {
  if (!query) return [];
  const sensitive = query !== query.toLowerCase();
  const haystack = sensitive ? text : text.toLowerCase();
  const needle = sensitive ? query : query.toLowerCase();
  const ranges: { from: number; to: number }[] = [];
  if (!needle) return ranges;
  for (
    let found = haystack.indexOf(needle);
    found >= 0;
    found = haystack.indexOf(needle, found + needle.length)
  )
    ranges.push({ from: found, to: found + needle.length });
  return ranges;
}

function renderTextSegments(
  text: string,
  lineStart: number,
  lineIndex: number,
  cursor: number | null,
  intervals: readonly { from: number; to: number }[],
  query?: string | null,
  links: readonly { from: number; to: number }[] = [],
): ReactNode {
  const searches = queryIntervals(text, query);
  const boundaries = new Set<number>([0, text.length]);
  for (const match of searches) {
    boundaries.add(match.from);
    boundaries.add(match.to);
  }
  for (const link of links) {
    boundaries.add(Math.max(0, Math.min(text.length, link.from)));
    boundaries.add(Math.max(0, Math.min(text.length, link.to)));
  }
  for (const interval of intervals) {
    boundaries.add(Math.max(0, Math.min(text.length, interval.from)));
    boundaries.add(Math.max(0, Math.min(text.length, interval.to)));
  }
  if (cursor !== null) {
    boundaries.add(Math.max(0, Math.min(text.length, cursor)));
    if (cursor < text.length) boundaries.add(cursor + 1);
  }
  const points = [...boundaries].sort((left, right) => left - right);
  const parts: ReactNode[] = [];
  for (let index = 0; index + 1 < points.length; index++) {
    const from = points[index];
    const to = points[index + 1];
    if (to <= from) continue;
    const selected = intervals.some((interval) => interval.from <= from && from < interval.to);
    const atCursor = cursor !== null && cursor === from;
    const matched = searches.some((match) => match.from <= from && from < match.to);
    const linked = links.some((link) => link.from <= from && from < link.to);
    const classes = [
      matched ? "md-search-match" : "",
      selected ? "md-selected cm-buffer-visual-selection" : "",
      atCursor ? "md-cursor cm-cursor-primary" : "",
      linked ? "md-link" : "",
    ]
      .filter(Boolean)
      .join(" ");
    parts.push(
      <span
        key={`${from}:${to}`}
        className={classes || undefined}
        data-source-start={lineStart + from}
        data-source-end={lineStart + to}
        data-source-line={lineIndex}
      >
        {text.slice(from, to)}
      </span>,
    );
  }
  if (cursor !== null && cursor >= text.length) {
    parts.push(
      <span
        key={`cursor-end:${text.length}`}
        className="md-cursor cm-cursor-primary"
        data-source-start={lineStart + text.length}
        data-source-end={lineStart + text.length}
        data-source-line={lineIndex}
      >
        {" "}
      </span>,
    );
  }
  if (parts.length === 0) return text;
  return parts;
}

function MenuRun({
  lines,
  starts,
  index,
  run,
  columns,
  cursorIndex,
  selectedLines,
}: {
  lines: readonly LineInfo[];
  starts: readonly number[];
  index: number;
  run: { start: number; end: number };
  columns: readonly ColumnDef[];
  cursorIndex: number;
  selectedLines: ReadonlySet<number>;
}) {
  const first = lines[run.start];
  const def = columns.find((column) => column.name === first.colDef);
  const inRunCursor = cursorIndex >= run.start && cursorIndex < run.end;
  const description = inRunCursor ? lines[cursorIndex].cols : undefined;
  return (
    <div
      className={`cm-line ${KIND_CLASS}menu ${MENU}`}
      data-line={index}
      data-source-start={starts[run.start]}
      data-source-end={starts[run.end - 1] + lines[run.end - 1].text.length}
      style={lineStyle(first, def)}
    >
      {lines.slice(run.start, run.end).map((line, offset) => {
        const lineIndex = run.start + offset;
        const [number, name] = columnSpans(line);
        if (number === undefined || name === undefined) return null;
        const [numberText, nameText] = line.cols ?? [
          line.text.slice(number.from, number.to),
          line.text.slice(name.from, name.to),
        ];
        const selected = selectedLines.has(lineIndex);
        const button = [MENU_BUTTON];
        if (line.main) button.push(MENU_BUTTON_MAIN);
        if (line.danger) button.push(MENU_BUTTON_DANGER);
        if (line.done && !line.danger) button.push(MENU_BUTTON_DONE);
        if (cursorIndex === lineIndex) button.push(MENU_CURSOR);
        if (selected) button.push(MENU_SELECTED);
        const nameClasses = [MENU_NAME];
        if (line.main) nameClasses.push(MENU_MAIN);
        if (line.danger) nameClasses.push(MENU_DANGER);
        if (line.done) nameClasses.push(MENU_DONE);
        return (
          <span key={lineIndex} className={button.join(" ")} data-menu-line={lineIndex}>
            <span className={[MENU_NUMBER, ...(line.main ? [MENU_MAIN] : [])].join(" ")}>
              {numberText}
            </span>
            <span className={MENU_GAP}>{"  "}</span>
            <span className={nameClasses.join(" ")}>{nameText}</span>
          </span>
        );
      })}
      {description?.[2] ? (
        <div className={MENU_DESCRIPTION}>{`${description[1]}: ${description[2]}`}</div>
      ) : null}
    </div>
  );
}

type ImageRowLine = LineInfo & { image?: { url: string; alt: string } };

function ImageItem({
  image,
  number: order,
  line,
  cursor,
  selected,
  onSelect,
  onSettled,
  itemRef,
}: {
  image: { url: string; alt: string };
  number: number;
  line: number;
  cursor: boolean;
  selected: boolean;
  onSelect: () => void;
  onSettled?: () => void;
  itemRef: (element: HTMLElement | null) => void;
}) {
  const [state, setState] = useState<"loading" | "loaded" | "missing">("loading");
  useLayoutEffect(() => {
    if (state !== "loading") onSettled?.();
  }, [state, onSettled]);
  const web = /^https?:\/\//i.test(image.url);
  return (
    <span
      ref={itemRef}
      data-image-line={line}
      className={[
        "cm-image-frame",
        "cm-image-item",
        state === "loading" ? "cm-image-loading" : "",
        state === "missing" ? "cm-image-missing" : "",
        cursor ? "cm-image-cursor" : "",
        selected ? "cm-image-selected" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
    >
      {state === "missing" ? (
        <span>画像が見つかりません</span>
      ) : (
        <img
          src={image.url}
          alt={image.alt}
          ref={(element) => {
            if (element && web) element.setAttribute("referrerpolicy", "no-referrer");
          }}
          onLoad={(event) => {
            recordSize(image.url, event.currentTarget);
            setState("loaded");
          }}
          onError={() => setState("missing")}
        />
      )}
      <span className="cm-image-number">{order}</span>
    </span>
  );
}

function ImageRow({
  view,
  lines,
  starts,
  index,
  run,
  band,
  cursor,
  cursorPos,
  selectionLines,
  onSelectLine,
  onSettled,
}: {
  view: HtmlView;
  lines: readonly ImageRowLine[];
  starts: readonly number[];
  index: number;
  run: { start: number; end: number };
  band: "you" | "ai" | null;
  cursor: number;
  cursorPos: number;
  selectionLines: ReadonlySet<number>;
  onSelectLine: (line: number) => void;
  onSettled?: () => void;
}) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<number, HTMLElement>());
  const previous = useRef<{ head: number; line: number; started: boolean }>({
    head: cursorPos,
    line: cursor,
    started: false,
  });
  const skipScroll = useRef<number | null>(null);
  const classes = ["cm-line", `${KIND_CLASS}image`];
  if (band !== null) classes.push(band === "you" ? BAND_YOU : BAND_AI);
  if (!isBody(lines[index - 1])) classes.push(BAND_FIRST);
  if (!isBody(lines[run.end])) classes.push(BAND_LAST);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { head: cursorPos, line: cursor, started: true };
    if (!before.started) return;
    if (cursor < run.start || cursor >= run.end) return;
    if (before.line >= run.start && before.line < run.end) return;
    const vim = view.cm?.state.vim;
    const motion = vim?.lastMotion;
    const name = typeof motion === "function" ? motion.name : "";
    if (!vim?.visualMode && !["moveByLines", "moveByDisplayLines"].includes(name)) return;
    const row = rowRef.current;
    if (!row) return;
    const x = view.coordsAtPos(before.head)?.left;
    const items = Array.from(itemRefs.current.entries()).map(([line, element]) => ({
      line,
      rect: element.getBoundingClientRect(),
    }));
    if (!items.length) return;
    const box = row.getBoundingClientRect();
    const left = box.left + row.clientLeft;
    const right = left + row.clientWidth;
    const shown = items.filter(
      ({ rect }) =>
        Math.min(rect.right, right) - Math.max(rect.left, left) >= Math.min(rect.width, 32),
    );
    const distance = ({ rect }: { rect: DOMRect }) =>
      x === undefined ? 0 : x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    const chosen = (shown.length ? shown : items).reduce((best, item) =>
      distance(item) < distance(best) ? item : best,
    );
    if (chosen.line === cursor) return;
    skipScroll.current = cursor;
    const target = chosen.line;
    const carriedVim = (state: typeof vim) => state as typeof vim & { sukunaRowsHead?: number };
    const savedHPos = vim?.lastHPos;
    const savedHSPos = vim?.lastHSPos;
    if (view.cm?.state.vim?.visualMode) {
      const visual = view.cm.state.vim;
      const ch = visual.sel.head.ch;
      runVisualMotion(view as unknown as EditorView, () => ({ line: target, ch }));
      carriedVim(visual).sukunaRowsHead = starts[target] + ch;
    } else {
      view.dispatch({
        selection: EditorSelection.single(starts[target]),
      });
      if (vim) carriedVim(vim).sukunaRowsHead = starts[target];
    }
    if (vim && savedHPos !== undefined) vim.lastHPos = savedHPos;
    if (vim && savedHSPos !== undefined) vim.lastHSPos = savedHSPos;
  }, [cursor, cursorPos, run.start, run.end, starts, view]);
  useLayoutEffect(() => {
    if (skipScroll.current === cursor) {
      skipScroll.current = null;
      return;
    }
    const row = rowRef.current;
    const item = itemRefs.current.get(cursor);
    if (!row || !item) return;
    const pad = parseFloat(getComputedStyle(row).paddingLeft) || 0;
    const box = row.getBoundingClientRect();
    const left = box.left + row.clientLeft + pad;
    const right = box.left + row.clientLeft + row.clientWidth - pad;
    const rect = item.getBoundingClientRect();
    const shift =
      rect.left < left || rect.width > right - left
        ? rect.left - left
        : rect.right > right
          ? rect.right - right
          : 0;
    if (shift !== 0) row.scrollLeft += shift;
  }, [cursor]);
  return (
    <div ref={rowRef} className={classes.join(" ")} data-line={index}>
      {lines.slice(run.start, run.end).map((line, offset) => {
        const lineIndex = run.start + offset;
        if (!line.image) return null;
        return (
          <ImageItem
            key={`${lineIndex}:${line.image.url}`}
            image={line.image}
            number={offset + 1}
            line={lineIndex}
            cursor={cursor === lineIndex}
            selected={selectionLines.has(lineIndex)}
            onSelect={() => onSelectLine(lineIndex)}
            onSettled={onSettled}
            itemRef={(element) => {
              if (element) itemRefs.current.set(lineIndex, element);
              else itemRefs.current.delete(lineIndex);
            }}
          />
        );
      })}
    </div>
  );
}

function QuoteParts({
  line,
  index,
  lineStart,
}: {
  line: LineInfo;
  index: number;
  lineStart: number;
}) {
  const card = line.quoteCard;
  if (!card) return <>{line.text}</>;
  if (card.part === "more")
    return (
      <span
        data-source-line={index}
        data-source-start={lineStart}
        data-source-end={lineStart + line.text.length}
      >
        {line.text}
      </span>
    );
  const located = card.quote.kind !== "conversation";
  if (card.part === "body") {
    const drop = located && line.text.startsWith("> ") ? 2 : 0;
    return (
      <span
        className={QUOTE_SOURCE}
        data-source-line={index}
        data-source-start={lineStart + drop}
        data-source-end={lineStart + line.text.length}
      >
        {line.text.slice(drop)}
      </span>
    );
  }
  const label = located ? (stockLocation(card.quote) ?? "") : line.text;
  const end = line.text.startsWith(label) ? label.length : line.text.length;
  return (
    <>
      <span
        className={located ? QUOTE_SOURCE : undefined}
        data-source-line={index}
        data-source-start={lineStart}
        data-source-end={lineStart + end}
      >
        {line.text.slice(0, end)}
      </span>
      {card.stale ? <span className={QUOTE_STALE}>箇所が古くなっています</span> : null}
      {card.quote.kind !== "terminal" ? (
        <button type="button" tabIndex={-1} className={QUOTE_BUTTON}>
          元の箇所へ
        </button>
      ) : null}
    </>
  );
}

function LineRow({
  view,
  lines,
  starts,
  index,
  columns,
  cursorPos,
  cursorIndex,
  selectionRanges,
  selectionLines,
  flashLines,
  onSelectLine,
  onSettled,
  query,
  hideActive = false,
}: {
  view: HtmlView;
  lines: readonly LineInfo[];
  starts: readonly number[];
  index: number;
  columns: readonly ColumnDef[];
  cursorPos: number;
  cursorIndex: number;
  selectionRanges: readonly { from: number; to: number }[];
  selectionLines: ReadonlySet<number>;
  flashLines: ReadonlySet<number>;
  onSelectLine: (line: number) => void;
  onSettled?: () => void;
  query?: string | null;
  hideActive?: boolean;
}) {
  const line = lines[index] as ImageRowLine;
  if (line.kind === "image") {
    const run = imageRun(lines, index);
    if (!run || run.start !== index) return null;
    return (
      <ImageRow
        view={view}
        lines={lines as readonly ImageRowLine[]}
        starts={starts}
        index={index}
        run={run}
        band={bandOf(lines, index)}
        cursor={cursorIndex}
        cursorPos={cursorPos}
        selectionLines={selectionLines}
        onSelectLine={onSelectLine}
        onSettled={onSettled}
      />
    );
  }
  const def = columns.find((column) => column.name === line.colDef);
  const lineStart = starts[index];
  const length = line.text.length;
  const band = bandOf(lines, index);
  const classes = [`cm-line`, `${KIND_CLASS}${line.kind}`];
  if (line.kind === "menu") classes.push(MENU);
  else if (isBody(line) && band !== null) {
    classes.push(band === "you" ? BAND_YOU : BAND_AI);
    if (!isBody(lines[index - 1])) classes.push(BAND_FIRST);
    if (!isBody(lines[index + 1])) classes.push(BAND_LAST);
  }
  classes.push(...quoteClasses(line.quoteCard));
  if (line.strong === true) classes.push(STRONG);
  if (line.link === true) classes.push(LINK_CLASS);
  if (line.tone !== undefined) classes.push(toneClass(line.tone));
  if (line.kind === "pair" && (def?.widths[0] ?? 0) > 0) classes.push(COLUMN_HANG);
  if (flashLines.has(index)) classes.push("cm-quote-flash");
  const active = cursorIndex === index && selectionRanges.length === 0 && !hideActive;
  if (active && line.kind !== "menu") classes.push("cm-activeLine");
  const disclosure = line.disclosure !== undefined && line.id !== undefined;
  if (disclosure) classes.push("cursor-pointer");
  const style = lineStyle(line, def);
  if (line.kind === "queued") (style as Record<string, string>).color = "var(--color-muted)";
  const attrs: Record<string, unknown> = {
    "data-line": index,
    "data-source-start": lineStart,
    "data-source-end": lineStart + length,
  };
  if (disclosure) {
    attrs.role = "button";
    attrs.tabIndex = 0;
    attrs["aria-expanded"] = String(line.disclosure);
    attrs["data-buffer-disclosure"] = line.id!;
  }
  if (active && line.kind !== "menu") attrs["data-active-line"] = "true";
  if (cursorIndex === index) attrs["data-cursor-line"] = "true";
  const intervals =
    selectionRanges.length > 0 ? intervalsOnLine(selectionRanges, lineStart, length) : [];
  const cursorColumn =
    active && line.kind !== "menu" && line.kind !== "speaker" && selectionRanges.length > 0
      ? Math.max(0, cursorPos - lineStart)
      : null;
  let content: ReactNode;
  if (line.kind === "speaker" && band !== null) {
    content = (
      <span className={speakerTagClass(band)}>
        {renderTextSegments(line.text, lineStart, index, cursorColumn, intervals, query)}
      </span>
    );
  } else if (line.quoteCard) {
    content = <QuoteParts line={line} index={index} lineStart={lineStart} />;
  } else if (line.kind === "tool" && line.text.startsWith("  ⎿")) {
    content = (
      <>
        <span
          data-source-line={index}
          data-source-start={lineStart}
          data-source-end={lineStart + 2}
        >
          {"  "}
        </span>
        <span
          className={TOOL_ELBOW}
          data-source-line={index}
          data-source-start={lineStart + 2}
          data-source-end={lineStart + 3}
        >
          ⎿
        </span>
        {renderTextSegments(
          line.text.slice(3),
          lineStart + 3,
          index,
          cursorColumn === null ? null : cursorColumn - 3,
          intervals
            .map((item) => ({ from: item.from - 3, to: item.to - 3 }))
            .filter((item) => item.to > 0 && item.from < length - 3),
          query,
        )}
      </>
    );
  } else if (line.cols) {
    const spans = columnSpans(line);
    content = spans.map((span, columnIndex) => {
      const isLast = columnIndex === spans.length - 1;
      const slice = line.text.slice(span.from, span.to);
      return (
        <span
          key={columnIndex}
          className={columnClasses(def, columnIndex).join(" ")}
          style={columnStyle(def, columnIndex)}
        >
          {renderTextSegments(
            slice,
            lineStart + span.from,
            index,
            cursorColumn === null
              ? null
              : cursorColumn >= span.from && cursorColumn <= span.to
                ? cursorColumn - span.from
                : null,
            intervals
              .map((item) => ({ from: item.from - span.from, to: item.to - span.from }))
              .filter((item) => item.to > 0 && item.from < slice.length),
            query,
          )}
          {isLast ? null : (
            <span
              data-source-line={index}
              data-source-start={lineStart + span.to}
              data-source-end={lineStart + span.to + 2}
            >
              {"  "}
            </span>
          )}
        </span>
      );
    });
  } else if (line.kind === "speaker") {
    content = renderTextSegments(line.text, lineStart, index, cursorColumn, intervals, query);
  } else {
    const plainLinks =
      line.kind === "text" && !line.markdown && band === "you"
        ? markdownLinks(line.text, { plain: true, mode: "pc" }).map(({ from, to }) => ({
            from,
            to,
          }))
        : [];
    content = (
      <>
        {renderTextSegments(
          line.text,
          lineStart,
          index,
          cursorColumn,
          intervals,
          query,
          plainLinks,
        )}
      </>
    );
  }
  return (
    <div {...attrs} className={classes.join(" ")} style={style}>
      {content}
    </div>
  );
}

function MarkdownGroup({
  view,
  state,
  lines,
  starts,
  source,
  sourceIndex,
  group,
  base,
  variant,
  onOpenImages,
  imageActivation,
  windowHeight,
  diagramFrame,
  selectionRanges,
  cursorIndex,
  onLink,
  onImageSelect,
  failed,
  markFailed,
  flashLines,
  query,
  tailFollowing,
  onImageSettled,
  linkMode,
  hideActiveLine,
  quoteActive,
  quoteFlash,
}: {
  view: HtmlView;
  state: HtmlView["state"];
  lines: readonly LineInfo[];
  starts: readonly number[];
  source: { first: number; last: number; prefix?: number };
  sourceIndex: number;
  group: { band?: "you" | "ai" | null; closesBand?: boolean } | undefined;
  base: ImageBase | null;
  variant: "comment" | "document";
  onOpenImages?: OpenImages;
  imageActivation: "click" | "doubleClick";
  windowHeight?: number;
  diagramFrame: "phone" | "pc";
  selectionRanges: readonly { from: number; to: number }[];
  cursorIndex: number;
  linkMode: "raw" | "label";
  hideActiveLine?: boolean;
  quoteActive?: readonly { top: number; height: number }[] | null;
  quoteFlash?: readonly { top: number; height: number }[] | null;
  onLink?: (url: string) => void;
  onImageSelect?: (element: HTMLElement) => void;
  failed?: ReadonlySet<string>;
  markFailed?: (url: string) => void;
  flashLines?: ReadonlySet<number>;
  query?: string | null;
  tailFollowing?: boolean;
  onImageSettled?: () => void;
}) {
  const layout = state.field(foldField);
  const groupLines = lines.slice(source.first, source.last + 1);
  const groupSource = useMemo(
    () =>
      lines
        .slice(source.first, source.last + 1)
        .map((line) => line.text)
        .join("\n"),
    [lines, source.first, source.last],
  );
  const sourceStart = starts[source.first];
  const sourceEnd = starts[source.last] + lines[source.last].text.length;
  const foldsByStart = useMemo(
    () =>
      new Map(
        layout.all
          .filter((fold) => fold.start >= source.first && fold.end <= source.last)
          .map((fold) => [fold.start, fold]),
      ),
    [layout.all, source.first, source.last],
  );
  const toggle = useCallback(
    (fold: MarkdownFold) => {
      const open = foldOpen(layout.states, fold);
      view.dispatch({ effects: changeFolds.of(setFold(layout.states, fold, !open)) });
    },
    [layout.states, view],
  );
  const quoteLines = useMemo(() => {
    const map = new Map<
      number,
      { part: "head" | "body" | "more"; last: boolean; quoteKind?: string }
    >();
    for (let index = source.first; index <= source.last; index++) {
      const card = lines[index]?.quoteCard;
      if (card)
        map.set(index, {
          part: card.part,
          last: card.last,
          quoteKind: card.quote.kind,
        });
    }
    return map;
  }, [lines, source.first, source.last]);
  const hasQuoteCard = quoteLines.size > 0;
  const quoteEnd = hasQuoteCard && [...quoteLines.values()].some((entry) => entry.last);
  const band = group?.band ?? bandOf(lines, source.first);
  const bandClasses = band ? [band === "you" ? BAND_YOU : BAND_AI] : [];
  const kind = groupLines.some((line) => line.kind === "ask") ? "ask" : "text";
  const className = [
    "cm-md-group",
    ...(hasQuoteCard ? ["md-quote-card"] : []),
    ...(quoteEnd ? ["md-quote-end"] : []),
    `${KIND_CLASS}${kind}`,
    ...bandClasses,
    isBody(lines[source.first - 1]) ? "" : BAND_FIRST,
    isBody(lines[source.last + 1]) ? "" : BAND_LAST,
  ]
    .filter(Boolean)
    .join(" ");
  const onFold = useCallback(
    (fold: MarkdownFold) => {
      const original = layout.all.find(
        (candidate) =>
          candidate.start === fold.start + source.first &&
          candidate.heading === fold.heading + source.first,
      );
      if (original) toggle(original);
      else toggle(fold);
    },
    [layout.all, source.first, toggle],
  );
  const renderSegment = (first: number, last: number): ReactNode => {
    const segmentSource =
      first === source.first && last === source.last
        ? groupSource
        : lines
            .slice(first, last + 1)
            .map((line) => line.text)
            .join("\n");
    return (
      <div
        key={`md:${first}:${last}`}
        data-line={first}
        data-source-start={starts[first]}
        data-source-end={starts[last] + lines[last].text.length}
      >
        <MarkdownReader
          source={segmentSource}
          variant={variant}
          base={base}
          sourceBase={starts[first]}
          lineBase={first}
          query={query}
          selection={selectionRanges.length ? selectionRanges : undefined}
          cursor={null}
          cursorLine={cursorIndex}
          onOpenImages={onOpenImages}
          onImageSelect={onImageSelect}
          failed={failed}
          markFailed={markFailed}
          flashLines={flashLines}
          quoteLines={quoteLines}
          onLink={onLink}
          imageActivation={imageActivation}
          windowHeight={windowHeight}
          diagramFrame={diagramFrame}
          tailFollowing={tailFollowing}
          onImageSettled={onImageSettled}
          linkMode={linkMode}
          hideActiveLine={hideActiveLine}
        />
      </div>
    );
  };
  const renderRange = (from: number, to: number): ReactNode[] => {
    const nodes: ReactNode[] = [];
    let line = from;
    while (line <= to) {
      const fold = foldsByStart.get(line);
      if (fold && fold.end <= to) {
        const relativeFold = {
          ...fold,
          start: fold.start - source.first,
          heading: fold.heading - source.first,
          end: fold.end - source.first,
        };
        const labelStart =
          fold.column >= 0 && starts[fold.heading] !== undefined
            ? starts[fold.heading] + fold.column
            : undefined;
        const labelEnd = labelStart === undefined ? undefined : labelStart + fold.label.length;
        nodes.push(
          <FoldHeading
            key={`fold:${fold.key}`}
            fold={relativeFold}
            states={layout.states}
            toggle={onFold}
            index={fold.heading}
            sourceStart={labelStart}
            sourceEnd={labelEnd}
            sourceLine={fold.heading}
            selected={
              labelStart !== undefined &&
              labelEnd !== undefined &&
              selectionRanges.some((range) => range.from < labelEnd && labelStart < range.to)
            }
          />,
        );
        if (foldOpen(layout.states, fold))
          nodes.push(...renderRange(fold.heading + 1, fold.end - 1));
        line = fold.end + 1;
        continue;
      }
      let end = line;
      while (end + 1 <= to && !foldsByStart.has(end + 1)) end++;
      nodes.push(renderSegment(line, end));
      line = end + 1;
    }
    return nodes;
  };
  return (
    <div
      className={className}
      data-md-group={sourceIndex}
      data-line={source.first}
      data-source-start={sourceStart}
      data-source-end={sourceEnd}
    >
      {quoteFlash?.map((row, rowIndex) => (
        <span
          key={`flash:${rowIndex}`}
          className="md-quote-flash-row"
          style={{ top: `${row.top}px`, height: `${row.height}px` }}
          aria-hidden="true"
        />
      ))}
      {quoteActive?.map((row, rowIndex) => (
        <span
          key={`active:${rowIndex}`}
          className="md-quote-active"
          style={{ top: `${row.top}px`, height: `${row.height}px` }}
          aria-hidden="true"
        />
      ))}
      {renderRange(source.first, source.last)}
    </div>
  );
}

export function HtmlBufferContent({
  view,
  variant,
  base,
  onOpenImages,
  failed,
  markFailed,
  imageActivation = "doubleClick",
  windowHeight,
  diagramFrame = "pc",
  scrollPastEnd = false,
  marks,
  linkMode = "raw",
  working,
  onLink,
  followTail = false,
}: HtmlBufferContentProps) {
  const subscribe = useCallback((listener: () => void) => view.subscribe(listener), [view]);
  const snapshot = useCallback(() => view.snapshot(), [view]);
  const version = useSyncExternalStore(subscribe, snapshot);
  const state = view.state;
  const lines = state.field(bufferField).lines;
  const layout = state.field(foldField, false);
  const starts = useMemo(() => lineStarts(lines), [lines]);
  const subscribeMarks = useCallback(
    (listener: () => void) => (marks ? marks.subscribe(listener) : () => {}),
    [marks],
  );
  const marksSnapshot = useCallback(() => (marks ? marks.snapshot() : 0), [marks]);
  const markVersion = useSyncExternalStore(subscribeMarks, marksSnapshot);
  const markMap = useMemo(
    () => (marks ? marks.read(lines) : new Map<number, string>()),
    [marks, lines, markVersion],
  );
  const anchorRef = useRef<HtmlAnchor | null>(null);
  const bodyHeightRef = useRef<number | null>(null);
  const followingRef = useRef(false);
  const isTailing = useCallback(() => {
    const vimNow = view.cm?.state.vim;
    const busy = Boolean(vimNow && (vimNow.visualMode || vimNow.insertMode || vimNow.status));
    return isTailFollowing(view.state, busy, followTail);
  }, [view, followTail]);
  const revealTail = useCallback(() => {
    const root = view.contentDOM;
    const scroll = view.scrollDOM;
    const body = root.querySelector<HTMLElement>(".html-buffer-body");
    const last = body?.lastElementChild as HTMLElement | null;
    const bottom = last?.getBoundingClientRect().bottom ?? 0;
    const overflow = bottom - scroll.getBoundingClientRect().bottom;
    if (overflow > 0) scroll.scrollTop += overflow;
    else if (!scrollPastEnd && scroll.scrollHeight > scroll.clientHeight)
      scroll.scrollTop = scroll.scrollHeight - scroll.clientHeight;
    const anchor = captureHtmlAnchor(root, scroll);
    if (anchor) anchorRef.current = anchor;
  }, [view, scrollPastEnd]);
  const applyHeightChange = useCallback(
    (allowTail: boolean) => {
      if (allowTail && isTailing()) {
        revealTail();
        return;
      }
      const root = view.contentDOM;
      const scroll = view.scrollDOM;
      const anchor = anchorRef.current;
      if (!anchor) return;
      const element = restoreHtmlElement(root, anchor);
      if (!element) return;
      const scrollRect = scroll.getBoundingClientRect();
      const current = element.getBoundingClientRect().top - scrollRect.top;
      const delta = current - anchor.top;
      if (delta !== 0) scroll.scrollTop += delta;
      anchorRef.current = { ...anchor, element, top: anchor.top };
    },
    [view, isTailing, revealTail],
  );
  const handleImageSettled = useCallback(() => applyHeightChange(true), [applyHeightChange]);
  useLayoutEffect(() => {
    const root = view.contentDOM;
    const scroll = view.scrollDOM;
    const body = root.querySelector<HTMLElement>(".html-buffer-body");
    const height = body ? body.getBoundingClientRect().height : root.scrollHeight;
    const initial = bodyHeightRef.current === null;
    const changed = !initial && Math.abs(bodyHeightRef.current! - height) > 0.5;
    if (changed) applyHeightChange(true);
    bodyHeightRef.current = height;
    followingRef.current = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48;
    if (changed || initial) {
      const anchor = captureHtmlAnchor(root, scroll);
      if (anchor) anchorRef.current = anchor;
    }
  }, [view, version, working, applyHeightChange]);
  useLayoutEffect(() => {
    const scroll = view.scrollDOM;
    const update = () => {
      followingRef.current = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48;
      const anchor = captureHtmlAnchor(view.contentDOM, scroll);
      if (anchor) anchorRef.current = anchor;
    };
    scroll.addEventListener("scroll", update, { passive: true });
    return () => scroll.removeEventListener("scroll", update);
  }, [view]);
  const [cursorBox, setCursorBox] = useState<CursorBox | null>(null);
  const selection = state.selection;
  const vimState = view.cm?.state.vim;
  const visualCursor = (): number | null => {
    if (!vimState?.visualMode) return null;
    if (!vimState.visualLine && !vimState.visualBlock && vimState.sel?.head) {
      const head = vimState.sel.head;
      if (head.line >= 0 && head.line < state.doc.lines) {
        const line = state.doc.line(head.line + 1);
        const last = line.text.length ? findClusterBreak(line.text, line.text.length, false) : 0;
        if (head.ch >= last && head.ch < line.text.length) return line.from + last;
      }
    }
    const { anchor, head } = selection.main;
    if (anchor < head) {
      if (head < state.doc.length && state.doc.sliceString(head, head + 1) === "\n") return head;
      let pos = Math.max(0, head - 1);
      const line = state.doc.lineAt(pos);
      const offset = pos - line.from;
      if (offset > 0 && offset < line.text.length) {
        const unit = line.text.charCodeAt(offset);
        if (unit >= 0xdc00 && unit <= 0xdfff) pos -= 1;
      }
      return pos;
    }
    return head;
  };
  const cursorPos = visualCursor() ?? selection.main.head;
  const searchQuery = vimState?.searchState_?.getQuery?.()?.source ?? null;
  const [viewportHeight, setViewportHeight] = useState<number | undefined>(windowHeight);
  useLayoutEffect(() => {
    const element = view.scrollDOM;
    const update = () => {
      const height = element.clientHeight || windowHeight || 0;
      setViewportHeight(height);
      view.contentDOM.style.paddingBottom = scrollPastEnd
        ? `${Math.max(0, height - view.defaultLineHeight)}px`
        : "";
      if (isTailing()) revealTail();
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [view, windowHeight, scrollPastEnd, isTailing, revealTail]);
  const previousViewportHeight = useRef<number | undefined>(viewportHeight);
  useLayoutEffect(() => {
    if (previousViewportHeight.current === viewportHeight) return;
    previousViewportHeight.current = viewportHeight;
    if (isTailing()) revealTail();
  }, [viewportHeight, isTailing, revealTail]);
  const effectiveWindowHeight = windowHeight ?? viewportHeight;
  const cursorLine = state.doc.lineAt(cursorPos);
  const cursorIndex = cursorLine.number - 1;
  const tailing =
    followTail &&
    !(vimState && (vimState.visualMode || vimState.insertMode || vimState.status)) &&
    selection.main.empty &&
    lines.length > 0 &&
    cursorIndex === lastPlaceableLine(lines, layout?.hidden, blockedLines(state));
  const selectionRanges = useMemo(
    () =>
      selection.ranges
        .filter((range) => !range.empty)
        .map((range) => ({ from: range.from, to: range.to })),
    [selection],
  );
  const flashDecorations = state.field(flashField, false);
  const flashLines = useMemo(() => {
    const set = new Set<number>();
    const decorations = flashDecorations;
    if (!decorations) return set;
    const cursor = decorations.iter();
    while (cursor.value !== null) {
      set.add(state.doc.lineAt(cursor.from).number - 1);
      cursor.next();
    }
    return set;
  }, [flashDecorations, state]);
  const columns = state.facet(bufferColumns);
  const selectionLines = useMemo(() => {
    const set = new Set<number>();
    if (selection.ranges.length === 1 && selection.main.empty) return set;
    for (const range of selection.ranges) {
      const first = state.doc.lineAt(range.from).number - 1;
      const last = state.doc.lineAt(Math.max(range.from, range.to - 1)).number - 1;
      for (let line = first; line <= last; line++) set.add(line);
    }
    return set;
  }, [selection, state]);
  const sources = layout?.sources ?? [];
  const sourceByFirst = useMemo(() => {
    const map = new Map<number, { source: (typeof sources)[number]; index: number }>();
    sources.forEach((source, index) => map.set(source.first, { source, index }));
    return map;
  }, [sources]);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const [markPositions, setMarkPositions] = useState<
    { line: number; top: number; symbol: string }[]
  >([]);
  const [activeLineRects, setActiveLineRects] = useState<
    { top: number; left: number; width: number; height: number; you: boolean }[]
  >([]);
  const [quoteActive, setQuoteActive] = useState<{
    line: number;
    rows: { top: number; height: number }[];
  } | null>(null);
  const [quoteFlash, setQuoteFlash] = useState<
    { line: number; rows: { top: number; height: number }[] }[]
  >([]);
  const activePreRef = useRef<HTMLElement[]>([]);
  useLayoutEffect(() => {
    if (!marks) {
      setMarkPositions([]);
      return;
    }
    const root = view.contentDOM;
    const gutter = gutterRef.current;
    if (!root || !gutter) return;
    const rootBox = root.getBoundingClientRect();
    const seen = new Map<number, number>();
    const elements = root.querySelectorAll<HTMLElement>("[data-line], [data-source-line]");
    for (const element of elements) {
      const line = Number(element.dataset.line ?? element.dataset.sourceLine);
      if (!Number.isFinite(line) || line < 0) continue;
      if (seen.has(line)) continue;
      const box = element.getBoundingClientRect();
      seen.set(line, box.top - rootBox.top);
    }
    const positions = [...seen.entries()]
      .sort(([left], [right]) => left - right)
      .map(([line, top]) => ({ line, top, symbol: markMap.get(line) ?? "" }));
    setMarkPositions(positions);
  }, [markMap, marks, lines, version, layout]);
  useLayoutEffect(() => {
    for (const pre of activePreRef.current) {
      pre.removeAttribute("data-active-pre");
      pre.style.removeProperty("--md-pre-active-top");
      pre.style.removeProperty("--md-pre-active-height");
    }
    activePreRef.current = [];
    const root = view.contentDOM;
    const spans = Array.from(
      root.querySelectorAll<HTMLElement>(
        view.cm?.state.vim?.visualMode
          ? ".markdown-body .cm-line.cm-activeLine"
          : ".markdown-body .cm-line.cm-activeLine, .markdown-body [data-cursor-line='true']",
      ),
    );
    if (!spans.length) {
      setActiveLineRects([]);
      return;
    }
    const rootBox = root.getBoundingClientRect();
    const rows = new Map<
      number,
      { top: number; bottom: number; left: number; right: number; you: boolean }
    >();
    const preRows = new Map<HTMLElement, { top: number; bottom: number }>();
    for (const span of spans) {
      const group = span.closest<HTMLElement>(".cm-md-group");
      const pre = span.closest<HTMLElement>(".markdown-body pre");
      const preBox = pre?.getBoundingClientRect();
      const box = group?.getBoundingClientRect() ?? span.getBoundingClientRect();
      const you = group?.classList.contains(BAND_YOU) ?? false;
      for (const rect of Array.from(span.getClientRects())) {
        if (rect.width === 0 && rect.height === 0) continue;
        const key = Math.round(rect.top);
        const row = rows.get(key);
        if (row) {
          row.top = Math.min(row.top, rect.top);
          row.bottom = Math.max(row.bottom, rect.bottom);
          row.left = Math.min(row.left, box.left);
          row.right = Math.max(row.right, box.right);
          row.you ||= you;
        } else {
          rows.set(key, {
            top: rect.top,
            bottom: rect.bottom,
            left: box.left,
            right: box.right,
            you,
          });
        }
        if (pre && preBox) {
          const origin = preBox.top + pre.clientTop;
          const top = rect.top - origin;
          const bottom = rect.bottom - origin;
          const current = preRows.get(pre);
          if (current) {
            current.top = Math.min(current.top, top);
            current.bottom = Math.max(current.bottom, bottom);
          } else {
            preRows.set(pre, { top, bottom });
          }
        }
      }
    }
    for (const [pre, row] of preRows) {
      pre.setAttribute("data-active-pre", "true");
      pre.style.setProperty("--md-pre-active-top", `${row.top}px`);
      pre.style.setProperty("--md-pre-active-height", `${Math.max(0, row.bottom - row.top)}px`);
      activePreRef.current.push(pre);
    }
    setActiveLineRects(
      [...rows.values()].map((row) => ({
        top: row.top - rootBox.top,
        left: row.left - rootBox.left,
        width: Math.max(0, row.right - row.left),
        height: Math.max(0, row.bottom - row.top),
        you: row.you,
      })),
    );
  }, [view, version, cursorIndex, selectionRanges.length, layout]);
  useLayoutEffect(() => {
    const root = view.contentDOM;
    type GroupRows = {
      active: Map<number, { top: number; bottom: number }>;
      flash: Map<number, { top: number; bottom: number }>;
    };
    const groups = new Map<HTMLElement, GroupRows>();
    const collect = (spans: readonly HTMLElement[], kind: "active" | "flash") => {
      for (const span of spans) {
        const group = span.closest<HTMLElement>(".cm-md-group.md-quote-card");
        if (!group) continue;
        let entry = groups.get(group);
        if (!entry) {
          entry = { active: new Map(), flash: new Map() };
          groups.set(group, entry);
        }
        const rows = entry[kind];
        for (const rect of Array.from(span.getClientRects())) {
          if (rect.width === 0 && rect.height === 0) continue;
          const key = Math.round(rect.top);
          const current = rows.get(key);
          if (current) {
            current.top = Math.min(current.top, rect.top);
            current.bottom = Math.max(current.bottom, rect.bottom);
          } else {
            rows.set(key, { top: rect.top, bottom: rect.bottom });
          }
        }
      }
    };
    collect(
      Array.from(
        root.querySelectorAll<HTMLElement>(
          view.cm?.state.vim?.visualMode
            ? ".md-quote-card .markdown-body .cm-line.cm-activeLine"
            : ".md-quote-card .markdown-body .cm-line.cm-activeLine, .md-quote-card .markdown-body [data-cursor-line='true']",
        ),
      ),
      "active",
    );
    if (flashLines?.size) {
      collect(
        Array.from(
          root.querySelectorAll<HTMLElement>(".md-quote-card .markdown-body .cm-line"),
        ).filter((span) => {
          const line = Number(span.dataset.sourceLine);
          return Number.isFinite(line) && flashLines.has(line);
        }),
        "flash",
      );
    }
    let nextActive: { line: number; rows: { top: number; height: number }[] } | null = null;
    const nextFlash: { line: number; rows: { top: number; height: number }[] }[] = [];
    const relativeRows = (rows: Map<number, { top: number; bottom: number }>, top: number) =>
      [...rows.values()]
        .sort((left, right) => left.top - right.top)
        .map((row) => ({ top: row.top - top, height: row.bottom - row.top }));
    for (const [group, entry] of groups) {
      const box = group.getBoundingClientRect();
      const line = Number(group.dataset.line);
      if (entry.active.size && nextActive === null) {
        nextActive = { line, rows: relativeRows(entry.active, box.top) };
      }
      if (entry.flash.size) {
        nextFlash.push({ line, rows: relativeRows(entry.flash, box.top) });
      }
    }
    setQuoteActive((previous) =>
      JSON.stringify(previous) === JSON.stringify(nextActive) ? previous : nextActive,
    );
    setQuoteFlash((previous) =>
      JSON.stringify(previous) === JSON.stringify(nextFlash) ? previous : nextFlash,
    );
  }, [view, version, cursorIndex, selectionRanges.length, layout, flashLines]);
  const scrollToTarget = useCallback(
    (pos: number, y: "nearest" | "start") => {
      if (y === "nearest" && isTailing()) {
        revealTail();
        return;
      }
      if (scrollHtmlViewTo(view, pos, y)) return;
      const line =
        view.state.doc.lineAt(Math.max(0, Math.min(pos, view.state.doc.length))).number - 1;
      const reader = Array.from(
        view.contentDOM.querySelectorAll<HTMLElement>("[data-markdown-reader]"),
      ).find((element) => {
        const start = Number(element.dataset.readerStart);
        const end = Number(element.dataset.readerEnd);
        return Number.isFinite(start) && Number.isFinite(end) && start <= pos && pos <= end;
      });
      const chunkRendered = () => {
        if (!reader) return true;
        const chunks = Array.from(reader.querySelectorAll<HTMLElement>("[data-chunk]"));
        if (!chunks.length) return !reader.hasAttribute("data-reader-virtual");
        const ranges = chunks
          .map((chunk) => [Number(chunk.dataset.sourceStart), Number(chunk.dataset.sourceEnd)])
          .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end));
        if (ranges.some(([start, end]) => start! <= pos && pos <= end!)) return true;
        const doc = view.state.doc;
        const line = doc.lineAt(Math.max(0, Math.min(pos, doc.length)));
        if (line.text.trim() !== "") return false;
        const blankBetween = (from: number, to: number) => {
          for (let number = from; number <= to; number++)
            if (doc.line(number).text.trim() !== "") return false;
          return true;
        };
        return ranges.some(([start, end]) => {
          if (end! < pos) {
            const endLine = doc.lineAt(Math.max(0, Math.min(end!, doc.length))).number;
            return endLine < line.number && blankBetween(endLine + 1, line.number);
          }
          if (start! > pos) {
            const startLine = doc.lineAt(start!).number;
            return startLine > line.number && blankBetween(line.number, startLine - 1);
          }
          return false;
        });
      };
      const alignNearest = () => {
        const scope = reader ?? view.contentDOM;
        if (scrollLinePositionIntoView(view, pos, y, scope)) return true;
        const element = nearestLineElement(scope, view.state.doc, line);
        if (!element) return false;
        scrollElementIntoView(view, element, y);
        return true;
      };
      if (chunkRendered()) {
        alignNearest();
        return;
      }
      const handle = (reader as unknown as { __markdownReader?: MarkdownReaderHandle } | undefined)
        ?.__markdownReader;
      if (!handle) {
        alignNearest();
        return;
      }
      handle.scrollToSource(pos);
      let attempts = 0;
      const retry = () => {
        if (chunkRendered()) {
          if (!scrollHtmlViewTo(view, pos, y)) alignNearest();
          return;
        }
        attempts += 1;
        if (attempts < 6) requestAnimationFrame(retry);
        else alignNearest();
      };
      requestAnimationFrame(retry);
    },
    [view, isTailing, revealTail],
  );
  useLayoutEffect(() => {
    view.setScrollHandler(scrollToTarget);
    return () => view.setScrollHandler(null);
  }, [view, scrollToTarget]);
  useLayoutEffect(() => {
    const pending = view.takePendingScroll();
    if (!pending) return;
    scrollToTarget(pending.pos, pending.y);
  });
  const lastCursorScroll = useRef<number | null>(null);
  useLayoutEffect(() => {
    const previous = lastCursorScroll.current;
    lastCursorScroll.current = cursorPos;
    if (previous === null || previous === cursorPos) return;
    scrollToTarget(cursorPos, "nearest");
  }, [cursorPos, scrollToTarget]);
  const cursorInfo = lines[cursorIndex];
  const showCursorOverlay =
    cursorInfo !== undefined &&
    !["menu", "image", "speaker", "separator", "colhead"].includes(cursorInfo.kind);
  useLayoutEffect(() => {
    if (!showCursorOverlay) {
      setCursorBox(null);
      return;
    }
    setCursorBox(cursorBoxAt(view.contentDOM, view.state, cursorPos));
  }, [showCursorOverlay, view, version, cursorPos, lines, layout]);
  const topLineResolver = useCallback(
    (height: number) => {
      const root = view.contentDOM;
      const scroll = view.scrollDOM;
      const currentState = view.state;
      const resolved = resolveTopLineFromDom(root, scroll, currentState.doc, height);
      if (resolved) return { from: resolved.from, top: resolved.top };
      const scrollRect = scroll.getBoundingClientRect();
      const liveTop = scroll.scrollTop;
      const readers = Array.from(root.querySelectorAll<HTMLElement>("[data-markdown-reader]"));
      for (const reader of readers) {
        const box = reader.getBoundingClientRect();
        const top = box.top - scrollRect.top + liveTop;
        if (height < top || height >= top + box.height) continue;
        const handle = (reader as unknown as { __markdownReader?: MarkdownReaderHandle })
          .__markdownReader;
        const partial = handle?.resolveHeight(height - top);
        if (!partial) continue;
        const clamped = Math.max(0, Math.min(partial.source, currentState.doc.length));
        const line = currentState.doc.lineAt(clamped);
        return { from: line.from, top: top + partial.top };
      }
      return null;
    },
    [view],
  );
  useLayoutEffect(() => {
    view.setTopLineResolver(topLineResolver);
    return () => view.setTopLineResolver(null);
  }, [view, topLineResolver]);
  const selectLine = useCallback(
    (line: number) => {
      view.focus();
      view.dispatch({
        selection: EditorSelection.single(starts[line]),
        userEvent: "select.pointer",
      });
    },
    [view, starts],
  );
  const selectImage = useCallback(
    (element: HTMLElement) => {
      const pos = view.posAtDOM(element);
      view.focus();
      view.dispatch({
        selection: EditorSelection.single(pos),
        userEvent: "select.pointer",
      });
    },
    [view],
  );
  const content = state.field(bufferField).content;
  const workingIndex = working ? Math.min(lines.length, tailPartRange(content, "queue").from) : -1;
  const workingElement =
    working !== null && working !== undefined && working !== false ? (
      <div key="working" className="cm-working">
        {working}
      </div>
    ) : null;
  let workingRendered = false;
  const rendered: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    if (!workingRendered && workingElement && index >= workingIndex) {
      rendered.push(workingElement);
      workingRendered = true;
    }
    const sourceEntry = sourceByFirst.get(index);
    if (sourceEntry && layout) {
      const { source, index: sourceIndex } = sourceEntry;
      const group = layout.groups[sourceIndex];
      if (source.last >= index) {
        rendered.push(
          <MarkdownGroup
            key={`md:${source.first}:${source.scope}`}
            view={view}
            onImageSelect={selectImage}
            state={state}
            lines={lines}
            starts={starts}
            source={source}
            sourceIndex={sourceIndex}
            group={group}
            base={base}
            variant={variant}
            onOpenImages={onOpenImages}
            failed={failed}
            markFailed={markFailed}
            flashLines={flashLines}
            query={searchQuery}
            imageActivation={imageActivation}
            windowHeight={effectiveWindowHeight}
            diagramFrame={diagramFrame}
            selectionRanges={selectionRanges}
            cursorIndex={cursorIndex}
            hideActiveLine={vimState?.visualMode === true}
            quoteActive={quoteActive?.line === source.first ? quoteActive.rows : null}
            quoteFlash={quoteFlash.find((entry) => entry.line === source.first)?.rows ?? null}
            onLink={onLink}
            tailFollowing={tailing}
            linkMode={linkMode}
            onImageSettled={handleImageSettled}
          />,
        );
        index = source.last + 1;
        continue;
      }
    }
    if (lines[index].kind === "image") {
      const run = imageRun(lines, index);
      if (run && run.start === index) {
        rendered.push(
          <LineRow
            key={`line:${index}`}
            view={view}
            lines={lines}
            starts={starts}
            index={index}
            columns={[]}
            cursorPos={cursorPos}
            cursorIndex={cursorIndex}
            selectionRanges={selectionRanges}
            selectionLines={selectionLines}
            flashLines={flashLines}
            onSelectLine={selectLine}
            onSettled={handleImageSettled}
            query={searchQuery}
            hideActive={vimState?.visualMode === true}
          />,
        );
        index = run.end;
        continue;
      }
    }
    if (lines[index].kind === "menu") {
      const run = menuRun(lines, index);
      if (run && run.start === index) {
        rendered.push(
          <MenuRun
            key={`menu:${run.start}`}
            lines={lines}
            starts={starts}
            index={index}
            run={run}
            columns={columns}
            cursorIndex={cursorIndex}
            selectedLines={selectionLines}
          />,
        );
        index = run.end;
        continue;
      }
    }
    rendered.push(
      <LineRow
        key={`line:${index}`}
        view={view}
        lines={lines}
        starts={starts}
        index={index}
        columns={columns}
        cursorPos={cursorPos}
        cursorIndex={cursorIndex}
        selectionRanges={selectionRanges}
        selectionLines={selectionLines}
        flashLines={flashLines}
        onSelectLine={selectLine}
        onSettled={handleImageSettled}
        query={searchQuery}
        hideActive={vimState?.visualMode === true}
      />,
    );
    index += 1;
  }
  if (!workingRendered && workingElement) rendered.push(workingElement);
  return (
    <>
      {marks ? (
        <div ref={gutterRef} className="cm-gutter cm-mark-gutter" aria-hidden="true">
          {markPositions.map((mark) => (
            <span
              key={mark.line}
              className="cm-gutterElement"
              style={{
                position: "absolute",
                top: `${mark.top}px`,
                left: 0,
                width: "100%",
                textAlign: "center",
              }}
            >
              {mark.symbol}
            </span>
          ))}
        </div>
      ) : null}
      {activeLineRects.length ? (
        <div className="md-active-line-layer" aria-hidden="true">
          {activeLineRects.map((rect, index) => (
            <span
              key={index}
              className={rect.you ? "md-active-line-bg md-active-line-you" : "md-active-line-bg"}
              style={{
                top: `${rect.top}px`,
                left: `${rect.left}px`,
                width: `${rect.width}px`,
                height: `${rect.height}px`,
              }}
            />
          ))}
        </div>
      ) : null}
      <div className="html-buffer-body">{rendered}</div>
      <span className="cm-vimCursorLayer" aria-hidden="true">
        {cursorBox ? (
          <span
            className="cm-cursor-primary md-cursor-overlay"
            data-char={cursorBox.char}
            style={{
              left: `${cursorBox.left}px`,
              top: `${cursorBox.top}px`,
              width: `${cursorBox.width}px`,
              height: `${cursorBox.height}px`,
              fontFamily: cursorBox.fontFamily,
              fontSize: cursorBox.fontSize,
              fontWeight: cursorBox.fontWeight,
              fontStyle: cursorBox.fontStyle,
              lineHeight: `${cursorBox.height}px`,
            }}
          />
        ) : null}
      </span>
    </>
  );
}
