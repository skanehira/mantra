import {
  foldDisplay,
  foldOpen,
  parseFolds,
  retainFolds,
  setFold,
  type FoldStates,
  type MarkdownFold,
} from "../lib/files/markdown-fold";
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type PointerEvent,
} from "react";
import useSWR from "swr";
import {
  findImages,
  imageDescription,
  imageLabel,
  imageOf,
  type ImageBase,
} from "../lib/files/markdown-images";
import {
  diagramsInSource,
  mermaidBlocks,
  renderOnce,
  renderWithMermaid,
  type MermaidBlock,
  type MermaidRender,
  type ModalDiagrams,
} from "../lib/files/markdown-mermaid";
import {
  BLOCK_NAMES,
  markdownSpans,
  plainDoc,
  type InlineFormat,
  type MarkdownDoc,
  type MarkdownNode,
} from "../lib/files/markdown-ranges";
import { openWebLink } from "../lib/browser";
import { markdownLinks, linkAt, webMarkdown } from "../lib/files/markdown-links";
import { documentSelection } from "./stock";
import { aligns, rowCells, type Align } from "../lib/files/markdown-table";
import { highlightParts } from "../lib/conversation/search-picker";
import { strongestSymbol } from "../lib/stock/marks";
import { isExternalVideoUrl } from "../buffer/image-item";
import { ImageStrip } from "./images";
import { quoteLineAttribute } from "./quote";
import type { ViewerImage, ViewerKind } from "./routes";

type Interval = { from: number; to: number };
type Atom = Interval & ({ kind: "atom"; label: string; indent?: true } | { kind: "cell-break" });
type TextSegment = {
  kind: "text";
  from: number;
  text: string;
  formats: InlineFormat[];
};
type Segment =
  | TextSegment
  | Atom
  | {
      kind: "link";
      from: number;
      group: number;
      url: string;
      parts: TextSegment[];
    };
type LineStyle = { heading: number; code: boolean; rule: boolean; quote: boolean };
export type MarkdownLine = {
  text: string;
  segments: Segment[];
  prefix: string;
  style: LineStyle;
};
type TableRow = { line: number; head: boolean; cells: Segment[][] };
type MarkdownTable = {
  first: number;
  last: number;
  delimiter: number;
  align: Align[];
  prefix: Segment[];
  indent: string | null;
  quote: boolean;
  rows: TableRow[];
};
type MarkdownBlock =
  | { kind: "line"; index: number; line: MarkdownLine }
  | { kind: "table"; table: MarkdownTable };
type SourceRow = {
  line: number;
  head: boolean;
  start: number;
  cells: (Interval & { column: number })[];
};
type SourceTable = {
  first: number;
  last: number;
  delimiter: number;
  align: Align[];
  indentLine: number | null;
  rows: SourceRow[];
};

const formatClass: Record<Exclude<InlineFormat, "inline-code">, string> = {
  strong: "font-bold",
  emphasis: "italic",
  strike: "line-through",
  link: "text-accent",
  underline: "underline",
  sub: "",
  sup: "",
  kbd: "",
  "html-code": "",
  quote: "",
  ruby: "",
  rt: "",
  rp: "",
};
const inlineCodeClass = (bubble: boolean) =>
  `rounded ${bubble ? "bg-ground" : "bg-raised"} px-0.5 font-mono text-[13px]`;
const headingClass = [
  "",
  "text-[17px] font-bold",
  "text-[16px] font-bold",
  "text-[15px] font-bold",
];

const wideBlocks = new Set(["FencedCode", "CodeBlock", "Table", "Image"]);

export function hasWideBlock(text: string): boolean {
  let found = false;
  webMarkdown.parse(text).iterate({
    enter(ref) {
      if (wideBlocks.has(ref.name)) found = true;
      return !found;
    },
  });
  return found;
}

function structuralAtoms(tree: ReturnType<typeof webMarkdown.parse>, text: string): Atom[] {
  const atoms: Atom[] = [];
  const spacesAfter = (to: number, limit: number) => {
    let end = to;
    while (end - to < limit && (text[end] === " " || text[end] === "\t")) end += 1;
    return end;
  };
  tree.iterate({
    enter(ref) {
      const mark = text.slice(ref.from, ref.to);
      if (ref.name === "ListMark") {
        const ordered = ref.node.parent?.parent?.name === "OrderedList";
        atoms.push({
          kind: "atom",
          from: ref.from,
          to: spacesAfter(ref.to, Infinity),
          label: ordered ? mark : "•",
          indent: true,
        });
      } else if (ref.name === "TaskMarker") {
        atoms.push({
          kind: "atom",
          from: ref.from,
          to: spacesAfter(ref.to, Infinity),
          label: /x/i.test(mark) ? "☑" : "☐",
          indent: true,
        });
      } else if (ref.name === "QuoteMark") {
        atoms.push({
          kind: "atom",
          from: ref.from,
          to: spacesAfter(ref.to, 1),
          label: "",
          indent: true,
        });
      }
    },
  });
  return atoms;
}

function lastListItem(node: MarkdownNode): MarkdownNode | null {
  let found = node.name === "ListItem" ? node : null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const inner = lastListItem(child);
    if (inner !== null) found = inner;
  }
  return found;
}

function listIndentLine(node: MarkdownNode, lineOf: (pos: number) => number): number | null {
  let previous = node.prevSibling;
  while (previous && !BLOCK_NAMES.has(previous.name)) previous = previous.prevSibling;
  if (!previous || (previous.name !== "BulletList" && previous.name !== "OrderedList")) return null;
  const mark = lastListItem(previous)?.getChild("ListMark");
  return mark ? lineOf(mark.from) : null;
}

function sourceTables(
  tree: ReturnType<typeof webMarkdown.parse>,
  doc: MarkdownDoc,
  text: string,
): SourceTable[] {
  const tables: SourceTable[] = [];
  const lineOf = (pos: number) => doc.lineAt(pos).number - 1;
  const column = (pos: number) => pos - doc.lineAt(pos).from;
  tree.iterate({
    enter(ref) {
      if (ref.name !== "Table") return undefined;
      const table: SourceTable = {
        first: lineOf(ref.from),
        last: lineOf(ref.to),
        delimiter: -1,
        align: [],
        indentLine: listIndentLine(ref.node, lineOf),
        rows: [],
      };
      for (let child = ref.node.firstChild; child !== null; child = child.nextSibling) {
        if (child.name === "TableDelimiter") {
          table.align = aligns(text.slice(child.from, child.to));
          table.delimiter = lineOf(child.from);
        } else if (child.name === "TableHeader" || child.name === "TableRow")
          table.rows.push({
            line: lineOf(child.from),
            head: child.name === "TableHeader",
            start: column(child.from),
            cells: rowCells(child).map((cell) => ({
              from: column(cell.node.from),
              to: column(cell.node.to),
              column: cell.column,
            })),
          });
      }
      tables.push(table);
      return false;
    },
  });
  return tables;
}

function markdownBlocks(text: string, tree: ReturnType<typeof webMarkdown.parse>): MarkdownBlock[] {
  const doc = plainDoc(text);
  const tables = sourceTables(tree, doc, text);
  const lines = markdownLines(text, tree, doc, tables);
  const blocks: MarkdownBlock[] = [];
  for (let index = 0; index < lines.length; index++) {
    const source = tables.find((table) => table.first === index);
    if (!source) {
      blocks.push({ kind: "line", index, line: lines[index] });
      continue;
    }
    blocks.push({ kind: "table", table: markdownTable(source, lines) });
    index = source.last;
  }
  return blocks;
}

function markdownTable(source: SourceTable, lines: MarkdownLine[]): MarkdownTable {
  const columns = Math.max(
    source.align.length,
    ...source.rows.flatMap((row) => row.cells.map((cell) => cell.column + 1)),
  );
  const head = source.rows[0];
  return {
    first: source.first,
    last: source.last,
    delimiter: source.delimiter,
    align: source.align,
    prefix: lines[head.line].segments.filter((segment) => segment.from < head.start),
    indent: source.indentLine === null ? null : (lines[source.indentLine]?.prefix ?? null),
    quote: lines[head.line].style.quote,
    rows: source.rows.map((row) => ({
      line: row.line,
      head: row.head,
      cells: Array.from({ length: columns }, (_, column) => {
        const cell = row.cells.find((item) => item.column === column);
        return cell
          ? lines[row.line].segments.filter(
              (segment) => segment.from >= cell.from && segment.from < cell.to,
            )
          : [];
      }),
    })),
  };
}

function markdownLines(
  text: string,
  tree: ReturnType<typeof webMarkdown.parse>,
  doc: MarkdownDoc,
  tables: SourceTable[],
): MarkdownLine[] {
  const spans = markdownSpans(doc, new Set(), 0, text.length, tree);
  const links = markdownLinks(text, { tree });
  const slice = (from: number, to: number) => text.slice(from, to);
  const hidden: Interval[] = [];
  const atoms: Atom[] = structuralAtoms(tree, text);
  const marks: (Interval & { format: InlineFormat })[] = [];
  const styles = new Map<number, Partial<LineStyle>>();
  const style = (number: number, patch: Partial<LineStyle>) =>
    styles.set(number, { ...styles.get(number), ...patch });
  for (const span of spans) {
    if (span.kind === "hide") {
      if (span.image)
        atoms.push({
          kind: "atom",
          from: span.from,
          to: span.to,
          label: imageLabel(imageOf(span.image, slice, null).alt),
        });
      else hidden.push(span);
    } else if (span.kind === "cell-break") atoms.push(span);
    else if (span.kind === "mark") marks.push(span);
    else if (span.kind === "line")
      style(
        span.number,
        span.format === "heading"
          ? { heading: span.level ?? 1 }
          : span.format === "code"
            ? { code: true }
            : { rule: true },
      );
  }
  const edges = new Map<number, number[]>();
  for (const row of tables.flatMap((table) => table.rows))
    edges.set(row.line, [row.start, ...row.cells.flatMap((cell) => [cell.from, cell.to])]);
  for (const atom of atoms) {
    if (atom.kind === "atom" && atom.label === "" && text.slice(atom.from, atom.to).startsWith(">"))
      style(doc.lineAt(atom.from).number, { quote: true });
  }
  return text.split("\n").map((lineText, index) => {
    const line = doc.line(index + 1);
    const local = <T extends Interval>(items: T[]) =>
      items
        .filter((item) => item.from < line.to && item.to > line.from)
        .map((item) => ({
          ...item,
          from: Math.max(item.from, line.from) - line.from,
          to: Math.min(item.to, line.to) - line.from,
        }));
    const lineAtoms = local(atoms);
    const lineHidden = local(hidden);
    const lineMarks = local(marks);
    const lineLinks = local(links);
    const lineEdges = new Set(edges.get(index));
    const cuts = new Set([0, lineText.length, ...lineEdges]);
    for (const item of [...lineAtoms, ...lineHidden, ...lineMarks, ...lineLinks]) {
      cuts.add(item.from);
      cuts.add(item.to);
    }
    const points = [...cuts].sort((a, b) => a - b);
    const segments: Segment[] = [];
    const placed = new Set<Atom>();
    for (let index = 0; index + 1 < points.length; index++) {
      const from = points[index];
      const to = points[index + 1];
      const atom = lineAtoms.find((item) => item.from <= from && to <= item.to);
      if (atom) {
        if (!placed.has(atom)) {
          placed.add(atom);
          segments.push(atom);
        }
        continue;
      }
      if (lineHidden.some((item) => item.from <= from && to <= item.to)) continue;
      const link = linkAt(lineLinks, from);
      const formats = lineMarks
        .filter((item) => item.from <= from && to <= item.to)
        .map((item) => item.format)
        .filter((format) => !link || format !== "link");
      const last = segments.at(-1);
      const part: TextSegment = { kind: "text", from, text: lineText.slice(from, to), formats };
      if (link) {
        const group = link.labelFrom ?? line.from + link.from;
        if (last?.kind === "link" && last.group === group && !lineEdges.has(from))
          last.parts.push(part);
        else segments.push({ kind: "link", from, group, url: link.url, parts: [part] });
      } else if (
        last?.kind === "text" &&
        last.from + last.text.length === from &&
        !lineEdges.has(from) &&
        last.formats.join() === formats.join()
      )
        last.text += part.text;
      else segments.push(part);
    }
    const found = styles.get(index + 1) ?? {};
    let contentStart = 0;
    for (;;) {
      while (contentStart < lineText.length && /\s/.test(lineText[contentStart])) contentStart += 1;
      const atom = lineAtoms.find(
        (item) => item.kind === "atom" && item.indent === true && item.from === contentStart,
      );
      if (!atom) break;
      contentStart = atom.to;
    }
    let prefix = "";
    for (const segment of segments) {
      if (segment.from >= contentStart) break;
      if (segment.kind === "text") prefix += segment.text.slice(0, contentStart - segment.from);
      else if (segment.kind === "atom") prefix += segment.label ? `${segment.label} ` : "";
    }
    return {
      text: lineText,
      segments,
      prefix,
      style: {
        heading: found.heading ?? 0,
        code: found.code ?? false,
        rule: found.rule ?? false,
        quote: found.quote ?? false,
      },
    };
  });
}

const quoteClass = "border-l-2 border-line pl-2 text-muted";

const segmentsText = (segments: Segment[]) => {
  let text = "";
  for (const segment of segments) {
    if (segment.kind === "text") text += segment.text;
    else if (segment.kind === "atom") text += segment.label ? `${segment.label} ` : "";
  }
  return text;
};

function lineClass({ heading, code, rule, quote }: LineStyle, bubble: boolean): string {
  if (code)
    return `whitespace-pre overflow-x-auto ${bubble ? "bg-ground" : "bg-raised"} px-2 font-mono text-[13px]`;
  if (rule) return "my-2 h-px bg-line";
  return [
    "min-h-[1em] whitespace-pre-wrap break-words",
    heading ? (headingClass[heading] ?? "font-bold") : "",
    quote ? quoteClass : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function pointsAtLink(event: PointerEvent<HTMLSpanElement>) {
  const link = event.currentTarget;
  const doc = link.ownerDocument;
  return !doc.elementFromPoint || link.contains(doc.elementFromPoint(event.clientX, event.clientY));
}

function LinkText({ url, children }: { url: string; children: ReactNode }) {
  const pressed = useRef<{ id: number; start: number; stop: () => void } | null>(null);
  const ready = useRef(false);
  const cancel = useCallback(() => {
    pressed.current?.stop();
    pressed.current = null;
    ready.current = false;
  }, []);
  const mounted = useCallback(() => cancel, [cancel]);
  return (
    <span
      ref={mounted}
      role="link"
      className="text-accent underline underline-offset-2 cursor-pointer select-text"
      onPointerDown={(event) => {
        cancel();
        const selection = documentSelection(event.currentTarget.ownerDocument);
        if (event.button !== 0 || selection.current()?.collapsed === false) return;
        const stop = selection.subscribe(() => {
          if (selection.current()?.collapsed === false) cancel();
        });
        pressed.current = { id: event.pointerId, start: event.timeStamp, stop };
      }}
      onPointerMove={(event) => {
        if (pressed.current?.id === event.pointerId && !pointsAtLink(event)) cancel();
      }}
      onPointerCancel={cancel}
      onContextMenu={cancel}
      onPointerUp={(event) => {
        const press = pressed.current;
        cancel();
        if (!press || press.id !== event.pointerId || event.timeStamp - press.start >= 500) return;
        const doc = event.currentTarget.ownerDocument;
        if (doc.getSelection()?.type === "Range") return;
        ready.current = pointsAtLink(event);
      }}
      onClick={(event) => {
        const tap = ready.current;
        cancel();
        const doc = event.currentTarget.ownerDocument;
        if (tap && event.detail <= 1 && doc.getSelection()?.type !== "Range" && doc.defaultView)
          openWebLink(doc.defaultView, url);
      }}
    >
      {children}
    </span>
  );
}

const markStyle = {
  backgroundColor: "color-mix(in srgb, var(--color-accent) 25%, transparent)",
};

function SegmentView({
  segment,
  highlight,
  bubble,
}: {
  segment: Segment;
  highlight?: readonly string[];
  bubble: boolean;
}) {
  if (segment.kind === "cell-break")
    return <br data-col={segment.from} data-col-end={segment.to} />;
  if (segment.kind === "atom")
    return (
      <span data-col={segment.from} data-col-end={segment.to} className="select-none text-muted">
        {segment.label ? `${segment.label} ` : ""}
      </span>
    );
  if (segment.kind === "link")
    return (
      <LinkText key={segment.url} url={segment.url}>
        {segment.parts.map((part) => (
          <SegmentView key={part.from} segment={part} highlight={highlight} bubble={bubble} />
        ))}
      </LinkText>
    );
  const { from, text, formats } = segment;
  const className = formats
    .map((format) => (format === "inline-code" ? inlineCodeClass(bubble) : formatClass[format]))
    .join(" ");
  return (
    <span data-col={from} className={className}>
      {highlight?.length
        ? highlightParts(text, highlight).map((part, index) =>
            part.match ? (
              <mark key={index} className="text-inherit" style={markStyle}>
                {part.text}
              </mark>
            ) : (
              <Fragment key={index}>{part.text}</Fragment>
            ),
          )
        : text}
    </span>
  );
}

export function rawLinkLines(lines: string[], source: "sent" | "file") {
  const plain = source === "sent";
  const links = markdownLinks(lines.join("\n"), { plain });
  let offset = 0;
  let index = 0;
  return lines.map((text) => {
    const start = offset;
    const end = start + text.length;
    offset = end + 1;
    const parts: ReactNode[] = [];
    const sourceText = (from: number, to: number) =>
      plain ? (
        text.slice(from, to)
      ) : (
        <span key={from} data-col={from}>
          {text.slice(from, to)}
        </span>
      );
    let column = 0;
    while (index < links.length && links[index].from < end) {
      const link = links[index];
      const from = Math.max(0, link.from - start);
      const to = Math.min(text.length, link.to - start);
      if (column < from) parts.push(sourceText(column, from));
      parts.push(
        <LinkText key={`${from}:${link.url}`} url={link.url}>
          {sourceText(from, to)}
        </LinkText>,
      );
      column = to;
      if (link.to > end) break;
      index++;
    }
    if (column < text.length || parts.length === 0) parts.push(sourceText(column, text.length));
    return parts;
  });
}

export function MarkdownLineView({
  line,
  quoteLine,
  mark,
  highlight,
  bubble = false,
}: {
  line: MarkdownLine;
  quoteLine?: number;
  mark?: string;
  highlight?: readonly string[];
  bubble?: boolean;
}) {
  return (
    <div
      className={`relative ${lineClass(line.style, bubble)}`}
      {...(quoteLine === undefined ? {} : { [quoteLineAttribute]: quoteLine })}
    >
      {mark ? (
        <span aria-hidden="true" className="absolute -left-4 text-accent select-none">
          {mark}
        </span>
      ) : null}
      {line.segments.map((segment) => (
        <SegmentView key={segment.from} segment={segment} highlight={highlight} bubble={bubble} />
      ))}
    </div>
  );
}

type Edges = { left: boolean; right: boolean };
const noEdges: Edges = { left: false, right: false };

function TableScroller({ children }: { children: ReactNode }) {
  const [edges, setEdges] = useState(noEdges);
  const update = useCallback((element: HTMLElement) => {
    const next = {
      left: element.scrollLeft >= 1,
      right: element.scrollWidth - element.clientWidth - element.scrollLeft >= 1,
    };
    setEdges((current) =>
      current.left === next.left && current.right === next.right ? current : next,
    );
  }, []);
  const observe = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return undefined;
      const observer = new ResizeObserver(() => update(element));
      observer.observe(element);
      if (element.firstElementChild) observer.observe(element.firstElementChild);
      return () => observer.disconnect();
    },
    [update],
  );
  return (
    <div className="relative min-w-0 flex-1">
      <div
        ref={observe}
        className="overflow-x-auto"
        onScroll={(event) => update(event.currentTarget)}
      >
        {children}
      </div>
      {edges.left ? (
        <div
          aria-hidden
          data-shadow="left"
          className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-black/15 to-transparent"
        />
      ) : null}
      {edges.right ? (
        <div
          aria-hidden
          data-shadow="right"
          className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-black/15 to-transparent"
        />
      ) : null}
    </div>
  );
}

function TableRowView({
  row,
  align,
  quoteLine,
  mark,
  highlight,
  bubble,
}: {
  row: TableRow;
  align: Align[];
  quoteLine?: number;
  mark?: string;
  highlight?: readonly string[];
  bubble: boolean;
}) {
  const Cell = row.head ? "th" : "td";
  return (
    <tr {...(quoteLine === undefined ? {} : { [quoteLineAttribute]: quoteLine })}>
      {row.cells.map((segments, column) => (
        <Cell
          key={column}
          className={`border border-line px-2 py-1 align-top ${row.head ? `${bubble ? "bg-ground" : "bg-raised"} font-bold` : ""}`}
          style={{ textAlign: align[column] ?? "left" }}
        >
          {column === 0 && mark ? (
            <span
              aria-hidden="true"
              className="absolute -left-4 font-normal text-accent select-none"
            >
              {mark}
            </span>
          ) : null}
          <div className="w-max max-w-[16em] whitespace-pre-wrap break-words">
            {segments.map((segment) => (
              <SegmentView
                key={segment.from}
                segment={segment}
                highlight={highlight}
                bubble={bubble}
              />
            ))}
          </div>
        </Cell>
      ))}
    </tr>
  );
}

function IndentSpacer({ text }: { text: string }) {
  return (
    <span
      aria-hidden="true"
      className="invisible block shrink-0 whitespace-pre select-none"
      style={{ maxWidth: "50%", overflow: "hidden" }}
    >
      {text}
    </span>
  );
}

function MarkdownTableView({
  table,
  quoteLine,
  markOf,
  highlight,
  bubble,
}: {
  table: MarkdownTable;
  quoteLine?: (line: number) => number | undefined;
  markOf?: (line: number) => string | undefined;
  highlight?: readonly string[];
  bubble: boolean;
}) {
  const row = (item: TableRow) => (
    <TableRowView
      key={item.line}
      row={item}
      align={table.align}
      quoteLine={quoteLine?.(item.line)}
      mark={
        item.head
          ? strongestSymbol([markOf?.(item.line), markOf?.(table.delimiter)])
          : markOf?.(item.line)
      }
      highlight={highlight}
      bubble={bubble}
    />
  );
  return (
    <div className={`flex ${table.quote ? quoteClass : ""}`}>
      {table.indent !== null ? (
        <IndentSpacer text={table.indent} />
      ) : table.prefix.length ? (
        <span className="whitespace-pre">
          {table.prefix.map((segment) => (
            <SegmentView key={segment.from} segment={segment} bubble={bubble} />
          ))}
        </span>
      ) : null}
      <TableScroller>
        <table className="w-max border-collapse text-[14px] leading-snug">
          <thead>{table.rows.filter((item) => item.head).map(row)}</thead>
          <tbody>{table.rows.filter((item) => !item.head).map(row)}</tbody>
        </table>
      </TableScroller>
    </div>
  );
}

type LineImage = ViewerImage & { line: number };

function markdownImages(
  text: string,
  tree: ReturnType<typeof webMarkdown.parse>,
  base: ImageBase | null,
): LineImage[] {
  const doc = plainDoc(text);
  return findImages(text, base, tree).flatMap(({ url, alt, to }) => {
    if (url === null) return [];
    const description = imageDescription(alt);
    return [
      {
        url,
        alt,
        line: doc.lineAt(to).number - 1,
        ...(description === undefined ? {} : { description }),
      },
    ];
  });
}

export type OpenImages = (images: readonly ViewerImage[], index: number, kind?: ViewerKind) => void;

export const DiagramRenderer = createContext<MermaidRender>(renderWithMermaid);

type Settled = ReadonlyMap<string, { reason: string } | "drawn">;
type FrameState = { reason: string } | { url: string; name: string; found: ModalDiagrams };
type LineDiagram = MermaidBlock & { first: number; last: number };

const noneSettled: Settled = new Map();
const settledBy = new WeakMap<MermaidRender, Settled>();
const settledListeners = new Set<() => void>();

function settle(render: MermaidRender, code: string, outcome: { reason: string } | "drawn") {
  const current = settledBy.get(render) ?? noneSettled;
  if (current.has(code)) return;
  settledBy.set(render, new Map(current).set(code, outcome));
  for (const listener of settledListeners) listener();
}

function subscribeSettled(listener: () => void) {
  settledListeners.add(listener);
  return () => {
    settledListeners.delete(listener);
  };
}

function drawAll(render: MermaidRender, codes: readonly string[]) {
  return Promise.all(
    codes.map((code) =>
      renderOnce(render, code).then(
        () => settle(render, code, "drawn"),
        (error: unknown) =>
          settle(render, code, {
            reason: error instanceof Error ? error.message : String(error),
          }),
      ),
    ),
  );
}

function lineDiagrams(text: string): LineDiagram[] {
  const doc = plainDoc(text);
  return mermaidBlocks(text).map((block) => ({
    ...block,
    first: doc.lineAt(block.from).number - 1,
    last: doc.lineAt(block.end).number - 1,
  }));
}

const frameClass = "h-64 w-full rounded-md border border-line bg-ground text-[13px] text-muted";

function DiagramFrame({
  state,
  mark,
  onOpen,
}: {
  state: FrameState | undefined;
  mark: string | undefined;
  onOpen: (found: ModalDiagrams) => void;
}) {
  return (
    <div className="relative py-1 select-none">
      {mark ? (
        <span aria-hidden="true" className="absolute -left-4 text-accent select-none">
          {mark}
        </span>
      ) : null}
      {state === undefined ? (
        <div className={`grid place-items-center ${frameClass}`}>Mermaid の図を描いています</div>
      ) : "reason" in state ? (
        <div className={`overflow-y-auto px-3 py-2 ${frameClass}`}>
          Mermaid の図を描けませんでした: {state.reason}
        </div>
      ) : (
        <button
          type="button"
          aria-label={state.name}
          className={`flex items-center justify-center overflow-hidden ${frameClass}`}
          onClick={() => onOpen(state.found)}
        >
          <img src={state.url} alt="" className="max-h-full max-w-full" />
        </button>
      )}
    </div>
  );
}

export function FoldHeading({
  fold,
  states,
  toggle,
  position,
  mark,
}: {
  fold: MarkdownFold;
  states: FoldStates;
  toggle: (fold: MarkdownFold) => void;
  position?: number;
  mark?: string;
}) {
  const expanded = foldOpen(states, fold);
  return (
    <button
      type="button"
      aria-expanded={expanded}
      className="relative flex min-h-11 w-full items-baseline gap-2 rounded py-2.5 text-left font-bold [overflow-wrap:anywhere] focus-visible:outline-accent"
      {...(position === undefined ? {} : { [quoteLineAttribute]: position })}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (event.detail <= 1) toggle(fold);
      }}
    >
      {mark ? (
        <span aria-hidden="true" className="absolute -left-4 select-none text-accent">
          {mark}
        </span>
      ) : null}
      <span aria-hidden="true" className="shrink-0 select-none text-accent">
        {expanded ? "▾" : "▸"}
      </span>
      <strong
        data-col={fold.column < 0 ? undefined : fold.column}
        className={fold.column < 0 ? "select-none" : "whitespace-pre-wrap"}
      >
        {fold.label}
      </strong>
    </button>
  );
}

export function useFoldStates(folds: readonly MarkdownFold[], initial?: FoldStates) {
  const [view, setView] = useState(() => ({
    folds,
    states: retainFolds(initial ?? new Map(), folds),
  }));
  if (view.folds !== folds)
    setView((current) => ({ folds, states: retainFolds(current.states, folds) }));
  const toggle = (fold: MarkdownFold) =>
    setView((current) => ({
      ...current,
      states: setFold(current.states, fold, !foldOpen(current.states, fold)),
    }));
  return { states: view.states, toggle };
}

export function useMarkdownDocument(text: string) {
  return useMemo(() => {
    const lines = text.split(/\r?\n/);
    return { lines, folds: parseFolds(lines), raw: text };
  }, [text]);
}

type MarkdownProps = {
  imageConversation: string | null;
  onOpenImages: OpenImages;
  quoteLine?: (line: number) => number | undefined;
  markOf?: (line: number) => string | undefined;
  highlight?: readonly string[];
  className?: string;
  bubble?: boolean;
};

export function Markdown({
  text,
  initialFolds,
  hidden,
  ...props
}: MarkdownProps & {
  text: string;
  initialFolds?: FoldStates;
  hidden?: boolean;
}) {
  const document = useMarkdownDocument(text);
  const view = useFoldStates(document.folds, initialFolds);
  return hidden ? null : <MarkdownContent {...props} document={document} {...view} />;
}

export function MarkdownContent({
  document: { raw, lines, folds },
  states,
  toggle,
  imageConversation,
  onOpenImages,
  quoteLine,
  markOf,
  highlight,
  className = "text-[15px] leading-relaxed",
  bubble = false,
}: MarkdownProps & {
  document: ReturnType<typeof useMarkdownDocument>;
  states: FoldStates;
  toggle: (fold: MarkdownFold) => void;
}) {
  const display = useMemo(
    () => (folds.length ? foldDisplay(lines, folds, states) : null),
    [lines, folds, states],
  );
  const text = display?.source ?? raw;
  const tree = useMemo(() => webMarkdown.parse(text), [text]);
  const blocks = useMemo(() => markdownBlocks(text, tree), [text, tree]);
  const render = useContext(DiagramRenderer);
  const diagrams = useMemo(() => lineDiagrams(text), [text]);
  const codes = diagrams.map(({ code }) => code);
  useSWR(
    codes.length ? ["phone-mermaid", render, ...codes] : null,
    ([, renderer, ...list]) => drawAll(renderer, list),
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );
  const settled = useSyncExternalStore(
    subscribeSettled,
    () => settledBy.get(render) ?? noneSettled,
  );
  const frames = useMemo(
    () =>
      new Map(
        diagrams.map((diagram): [LineDiagram, FrameState | undefined] => {
          const found = diagramsInSource(text, render, (block) => block.from === diagram.from);
          if (found)
            return [
              diagram,
              {
                url: found.urls[found.index],
                name: `図 ${found.index + 1} / ${found.urls.length}`,
                found,
              },
            ];
          const outcome = settled.get(diagram.code);
          return [diagram, typeof outcome === "object" ? outcome : undefined];
        }),
      ),
    [diagrams, text, render, settled],
  );
  const openDiagram = (found: ModalDiagrams) =>
    onOpenImages(
      found.urls.map((url, index) => ({ url, alt: `図 ${index + 1} / ${found.urls.length}` })),
      found.index,
      "diagram",
    );
  const images = useMemo(
    () =>
      markdownImages(
        text,
        tree,
        imageConversation === null ? null : { conversation: imageConversation },
      ),
    [text, tree, imageConversation],
  );
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const open = (image: LineImage) => {
    const shown = images.filter(({ url }) => !failed.has(url) && !isExternalVideoUrl(url));
    const index = shown.indexOf(image);
    if (index >= 0)
      onOpenImages(
        shown.map(({ url, alt, description }) => ({
          url,
          alt,
          ...(description === undefined ? {} : { description }),
        })),
        index,
      );
  };
  const strip = (row: LineImage[], prefix = "", quote = false, capped = false) => {
    if (!row.length) return null;
    const strip = (
      <ImageStrip
        images={row}
        numbered={false}
        onOpen={(at) => open(row[at])}
        onFailed={(url) => setFailed((current) => new Set(current).add(url))}
      />
    );
    if (!prefix && !quote) return strip;
    return (
      <div className={`flex ${quote ? quoteClass : ""}`}>
        {prefix ? (
          capped ? (
            <IndentSpacer text={prefix} />
          ) : (
            <span aria-hidden="true" className="invisible whitespace-pre select-none">
              {prefix}
            </span>
          )
        ) : null}
        <div className="min-w-0 flex-1">{strip}</div>
      </div>
    );
  };
  return (
    <div className={className}>
      {blocks.map((block) => {
        if (block.kind === "table")
          return (
            <Fragment key={block.table.first}>
              <MarkdownTableView
                table={block.table}
                quoteLine={quoteLine}
                markOf={markOf}
                highlight={highlight}
                bubble={bubble}
              />
              {strip(
                images.filter(
                  (image) => image.line >= block.table.first && image.line <= block.table.last,
                ),
                block.table.indent ?? segmentsText(block.table.prefix),
                block.table.quote,
                block.table.indent !== null,
              )}
            </Fragment>
          );
        const { index, line } = block;
        const fold = display?.headings.get(index);
        if (fold)
          return (
            <FoldHeading
              key={fold.key}
              fold={fold}
              states={states}
              toggle={toggle}
              position={fold.column < 0 ? undefined : quoteLine?.(fold.heading)}
              mark={markOf?.(fold.heading)}
            />
          );
        if (display && !display.shown.has(index)) return null;
        const diagram = diagrams.find(({ first, last }) => first <= index && index <= last);
        if (diagram) {
          if (diagram.first !== index) return null;
          let mark: string | undefined;
          for (let at = diagram.first; at <= diagram.last && !mark; at++) mark = markOf?.(at);
          return (
            <DiagramFrame
              key={index}
              state={frames.get(diagram)}
              mark={mark}
              onOpen={openDiagram}
            />
          );
        }
        return (
          <Fragment key={index}>
            <MarkdownLineView
              line={line}
              quoteLine={quoteLine?.(index)}
              mark={markOf?.(index)}
              highlight={highlight}
              bubble={bubble}
            />
            {strip(
              images.filter((image) => image.line === index),
              line.prefix,
              line.style.quote,
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
