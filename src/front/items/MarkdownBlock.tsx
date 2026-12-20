import { foldOpen, type FoldStates, type MarkdownFold } from "../lib/files/markdown-fold";
import {
  createContext,
  Fragment,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import useSWR from "swr";
import {
  findImages,
  imageLabel,
  imageOf,
  recordSize,
  type ImageBase,
} from "../lib/files/markdown-images";
import { inCell, isCellBreak } from "../lib/files/markdown-ranges";
import { bulletLabel, orderedLabel } from "../lib/files/markdown-blocks";
import { aligns, rowCells, type Align } from "../lib/files/markdown-table";
import { markdown } from "../lib/files/markdown-syntax";
import {
  diagramsInSource,
  fitDiagram,
  mermaidBlocks,
  renderOnce,
  renderWithMermaid,
  type MermaidBlock,
  type MermaidRender,
} from "../lib/files/markdown-mermaid";
import { highlighted } from "./highlighted";

type SyntaxNode = ReturnType<typeof markdown.parse>["topNode"];

const HIDDEN = new Set([
  "HeaderMark",
  "EmphasisMark",
  "CodeMark",
  "CodeInfo",
  "ListMark",
  "TaskMarker",
  "QuoteMark",
  "LinkMark",
  "LinkTitle",
  "LinkReference",
  "LinkLabel",
  "StrikethroughMark",
  "TableDelimiter",
]);

const LINK_PARENTS = new Set(["Link", "Image"]);
const WEB = /^https?:\/\//i;
const HeadingContext = createContext(false);
const LegacyInlineContext = createContext(false);

function InlineCode({
  node,
  source,
  query,
}: {
  node: SyntaxNode;
  source: string;
  query: string | null;
}) {
  const heading = useContext(HeadingContext);
  const legacy = useContext(LegacyInlineContext);
  if (legacy)
    return (
      <code className="rounded bg-raised px-1 font-mono text-[12px]">
        {children(node, source, query)}
      </code>
    );
  return (
    <code
      className={
        heading
          ? "rounded-[6px] bg-ground px-[0.2em] py-0 font-mono text-[1em]"
          : "rounded-[6px] bg-ground px-[0.4em] py-[0.2em] font-mono text-[0.85em]"
      }
    >
      {children(node, source, query)}
    </code>
  );
}

export type MarkdownImages = {
  base: ImageBase | null;
  onSettled: () => void;
  onOpen: (urls: string[], index: number, kind?: "diagram") => void;
  failed: (url: string) => boolean;
  markFailed: (url: string) => void;
  windowHeight?: number;
};
type ImagesContext = MarkdownImages & { source: string; diagrams: readonly MermaidBlock[] };

const noImages: MarkdownImages = {
  base: null,
  onSettled: () => {},
  onOpen: () => {},
  failed: () => false,
  markFailed: () => {},
};
const BlockOffset = createContext(0);
const ImagesOfBlock = createContext<ImagesContext>({ ...noImages, source: "", diagrams: [] });
export const DiagramRenderer = createContext<MermaidRender>(renderWithMermaid);

function openFrom(context: ImagesContext, from: number): void {
  const list = findImages(context.source, context.base).filter(
    (image): image is typeof image & { url: string } =>
      image.url !== null && !context.failed(image.url),
  );
  const index = list.findIndex((image) => image.from === from);
  if (index >= 0)
    context.onOpen(
      list.map(({ url }) => url),
      index,
    );
}

function BlockImage({
  url,
  alt,
  from,
  framed,
}: {
  url: string;
  alt: string;
  from: number;
  framed: boolean;
}) {
  const context = useContext(ImagesOfBlock);
  const offset = useContext(BlockOffset);
  const { onSettled, failed, markFailed } = context;
  const [state, setState] = useState<"loading" | "loaded" | "missing">(() =>
    failed(url) ? "missing" : "loading",
  );
  useLayoutEffect(() => {
    if (state !== "loading") onSettled();
  }, [state, onSettled]);
  const settle = (image: HTMLImageElement | null) => {
    if (image) recordSize(url, image);
    else markFailed(url);
    setState(image ? "loaded" : "missing");
  };
  const image = (
    <img
      src={url}
      alt={alt}
      referrerPolicy={WEB.test(url) ? "no-referrer" : undefined}
      onLoad={(event) => settle(event.currentTarget)}
      onError={() => settle(null)}
      onDoubleClick={(event) => {
        event.stopPropagation();
        openFrom(context, offset + from);
      }}
      className={
        framed
          ? `block max-h-[16rem] max-w-[calc(100cqw-18px)] object-contain ${state === "loading" ? "absolute" : ""}`
          : `${state === "loaded" ? "inline-block" : "hidden"} max-h-[16rem] max-w-full rounded-md border border-line align-top object-contain`
      }
    />
  );
  if (!framed)
    return (
      <>
        {state === "loaded" ? null : <span className="text-accent">{imageLabel(alt)}</span>}
        {state === "missing" ? null : image}
      </>
    );
  return (
    <span
      className={`relative mr-2 inline-block cursor-pointer overflow-hidden rounded-md border border-line align-top leading-none last:mr-4 ${state === "loading" ? "box-border h-16 w-24" : ""}`}
    >
      {state === "missing" ? (
        <span className="box-border inline-flex h-16 min-w-24 items-center px-3 text-[13px] leading-normal text-muted">
          画像が見つかりません
        </span>
      ) : (
        image
      )}
    </span>
  );
}

function ParagraphImages({ node, source }: { node: SyntaxNode; source: string }) {
  const { base } = useContext(ImagesOfBlock);
  const images: { url: string; alt: string; from: number }[] = [];
  const slice = (from: number, to: number) => source.slice(from, to);
  node.toTree().iterate({
    enter(ref) {
      if (ref.name !== "Image") return undefined;
      const { url, alt } = imageOf(
        ref.node,
        (from, to) => slice(from + node.from, to + node.from),
        base,
      );
      if (url !== null) images.push({ url, alt, from: ref.from + node.from });
      return false;
    },
  });
  if (images.length === 0) return null;
  return (
    <div className="overflow-x-auto overflow-y-hidden pt-1 pb-2 pl-4 leading-none whitespace-nowrap [container-type:inline-size]">
      {images.map((image) => (
        <BlockImage key={`${image.from}:${image.url}`} {...image} framed />
      ))}
    </div>
  );
}

function InlineImage({
  node,
  source,
  query,
}: {
  node: SyntaxNode;
  source: string;
  query: string | null;
}) {
  const { base } = useContext(ImagesOfBlock);
  const { url, alt } = imageOf(node, (from, to) => source.slice(from, to), base);
  if (url === null || !inCell(node))
    return <span className="text-accent">{highlighted(imageLabel(alt), query)}</span>;
  return <BlockImage url={url} alt={alt} from={node.from} framed={false} />;
}

const HEADING_CLASS = [
  "text-[2em] leading-[1.25] font-bold border-b border-line pb-[0.3em]",
  "text-[1.5em] leading-[1.25] font-bold border-b border-line pb-[0.3em]",
  "text-[1.25em] leading-[1.25] font-bold",
  "text-[1em] leading-[1.25] font-bold",
  "text-[0.875em] leading-[1.25] font-bold",
  "text-[0.85em] leading-[1.25] font-bold text-muted",
];

function MermaidFigure({ from, code }: { from: number; code: ReactNode }) {
  const render = useContext(DiagramRenderer);
  const context = useContext(ImagesOfBlock);
  const { onSettled, windowHeight = 0 } = context;
  const position = useContext(BlockOffset) + from;
  const block = context.diagrams.find((item) => item.from === position);
  const { data, error } = useSWR(
    block ? ["mermaid", block.code, render] : null,
    ([, source, renderer]) => renderOnce(renderer, source),
    { revalidateOnFocus: false },
  );
  useLayoutEffect(() => {
    if (data !== undefined) onSettled();
  }, [data, windowHeight, onSettled]);
  if (!block) return code;
  if (error)
    return (
      <div className="py-2 text-muted">
        Mermaid の図を描けませんでした: {error instanceof Error ? error.message : String(error)}
      </div>
    );
  if (data === undefined) return <div className="py-2 text-muted">Mermaid の図を描いています</div>;
  return (
    <div
      className="overflow-x-auto py-2 [&_svg]:h-auto [&_svg]:max-w-full"
      ref={(element) => {
        if (!element) return;
        element.innerHTML = data;
        const svg = element.querySelector("svg");
        if (svg) fitDiagram(svg, windowHeight);
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        const diagrams = diagramsInSource(
          context.source,
          render,
          (block) => block.from === position,
        );
        if (diagrams) context.onOpen(diagrams.urls, diagrams.index, "diagram");
      }}
    />
  );
}

function rawChildren(node: SyntaxNode, source: string, query: string | null): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > at) parts.push(source.slice(at, child.from));
    parts.push(element(child, source, query));
    at = child.to;
  }
  if (node.to > at) parts.push(source.slice(at, node.to));
  return parts;
}

function marked(parts: ReactNode[], query: string | null): ReactNode[] {
  return parts.map((part, index) =>
    typeof part === "string" ? (
      <Fragment key={`text:${index}`}>{highlighted(part, query)}</Fragment>
    ) : (
      part
    ),
  );
}

function children(node: SyntaxNode, source: string, query: string | null): ReactNode[] {
  return marked(rawChildren(node, source, query), query);
}

function trimmedChildren(node: SyntaxNode, source: string, query: string | null): ReactNode[] {
  const parts = rawChildren(node, source, query);
  const first = parts.findIndex((part) => part !== null && part !== "");
  if (first >= 0 && typeof parts[first] === "string")
    parts[first] = (parts[first] as string).replace(/^\s+/, "");
  return marked(parts, query);
}

function codeText(node: SyntaxNode, source: string): string {
  return node
    .getChildren("CodeText")
    .map((text) => source.slice(text.from, text.to))
    .join("");
}

function listDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let parent = node.parent; parent !== null; parent = parent.parent)
    if (parent.name === "BulletList" || parent.name === "OrderedList") depth += 1;
  return depth;
}

function listStart(list: SyntaxNode, source: string): number {
  const mark = list.getChild("ListItem")?.getChild("ListMark");
  const parsed = mark ? Number.parseInt(source.slice(mark.from, mark.to), 10) : 1;
  return Number.isFinite(parsed) ? parsed : 1;
}

function taskMarker(item: SyntaxNode, source: string): string | null {
  const marker = item.getChild("Task")?.getChild("TaskMarker");
  if (!marker) return null;
  return /x/i.test(source.slice(marker.from, marker.to)) ? "☑" : "☐";
}

const LIST_ITEM_CLASS =
  "relative pl-[2em] before:absolute before:right-[calc(100%_-_2em)] before:whitespace-nowrap before:pr-[0.35em] before:content-[attr(data-marker)]";

function TableRowCells({
  row,
  head,
  columns,
  align,
  source,
  query,
}: {
  row: SyntaxNode | null;
  head: boolean;
  columns: number;
  align: Align[];
  source: string;
  query: string | null;
}) {
  const cells = new Map<number, SyntaxNode>();
  if (row) for (const cell of rowCells(row)) cells.set(cell.column, cell.node);
  const Tag = head ? "th" : "td";
  return (
    <>
      {Array.from({ length: columns }, (_, column) => {
        const cell = cells.get(column);
        const side = align[column];
        return (
          <Tag
            key={column}
            className={`border border-line px-[13px] py-[6px] align-middle tabular-nums ${
              head ? "font-bold text-center" : "text-left"
            }`}
            style={side === undefined ? undefined : { textAlign: side }}
          >
            {cell ? children(cell, source, query) : null}
          </Tag>
        );
      })}
    </>
  );
}

function element(
  node: SyntaxNode,
  source: string,
  query: string | null,
  marker?: string,
): ReactNode {
  const key = `${node.name}:${node.from}`;
  const name = node.name;
  if (HIDDEN.has(name)) return null;
  const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
  if (heading) {
    const level = Number(heading[1]);
    const Tag = `h${level}` as "h1";
    return (
      <HeadingContext key={key} value={true}>
        <Tag className={HEADING_CLASS[level - 1]}>{trimmedChildren(node, source, query)}</Tag>
      </HeadingContext>
    );
  }
  switch (name) {
    case "HTMLTag": {
      const tag = source.slice(node.from, node.to);
      return isCellBreak(node, tag) ? <br key={key} /> : tag;
    }
    case "Paragraph":
      return (
        <Fragment key={key}>
          <p className="whitespace-pre-wrap">{children(node, source, query)}</p>
          <ParagraphImages node={node} source={source} />
        </Fragment>
      );
    case "Image":
      return <InlineImage key={key} node={node} source={source} query={query} />;
    case "Emphasis":
      return <em key={key}>{children(node, source, query)}</em>;
    case "StrongEmphasis":
      return <strong key={key}>{children(node, source, query)}</strong>;
    case "Strikethrough":
      return <del key={key}>{children(node, source, query)}</del>;
    case "InlineCode":
      return <InlineCode key={key} node={node} source={source} query={query} />;
    case "FencedCode":
    case "CodeBlock": {
      const info = node.getChild("CodeInfo");
      const language = info ? source.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
      const code = (
        <pre
          key={key}
          className="overflow-x-auto rounded-[6px] bg-ground p-[16px] font-mono text-[0.85em] leading-[1.45]"
        >
          <code>{highlighted(codeText(node, source), query)}</code>
        </pre>
      );
      if (name === "FencedCode" && language.toLowerCase() === "mermaid")
        return <MermaidFigure key={key} from={node.from} code={code} />;
      return code;
    }
    case "BulletList":
    case "OrderedList": {
      const depth = listDepth(node);
      const ordered = name === "OrderedList";
      const start = ordered ? listStart(node, source) : 1;
      const ListTag = ordered ? "ol" : "ul";
      return (
        <ListTag
          key={key}
          start={ordered ? start : undefined}
          className="m-0 list-none p-0 [&>li+li]:mt-[0.25em]"
        >
          {node.getChildren("ListItem").map((item, index) => {
            const task = taskMarker(item, source);
            const itemMarker =
              task ?? (ordered ? orderedLabel(depth, start + index) : bulletLabel(depth));
            return element(item, source, query, itemMarker);
          })}
        </ListTag>
      );
    }
    case "ListItem":
      return (
        <li key={key} data-marker={marker} className={LIST_ITEM_CLASS}>
          {trimmedChildren(node, source, query)}
        </li>
      );
    case "Task":
      return <Fragment key={key}>{trimmedChildren(node, source, query)}</Fragment>;
    case "Blockquote":
      return (
        <blockquote key={key} className="border-l-[0.25em] border-line pl-[1em] text-muted">
          {trimmedChildren(node, source, query)}
        </blockquote>
      );
    case "HorizontalRule":
      return <hr key={key} className="my-2 border-t-[0.25em] border-line" />;
    case "Link":
      return (
        <span key={key} className="text-accent underline">
          {children(node, source, query)}
        </span>
      );
    case "URL":
      return LINK_PARENTS.has(node.parent?.name ?? "") ? null : (
        <span key={key} className="text-accent">
          {highlighted(source.slice(node.from, node.to), query)}
        </span>
      );
    case "Escape":
      return source.slice(node.from + 1, node.to);
    case "Table": {
      const head = node.getChild("TableHeader");
      const delimiter = node.getChild("TableDelimiter");
      const align = delimiter ? aligns(source.slice(delimiter.from, delimiter.to)) : [];
      const rows = node.getChildren("TableRow");
      const cellColumns = (row: SyntaxNode) =>
        rowCells(row).reduce((max, cell) => Math.max(max, cell.column + 1), 0);
      const columns = Math.max(
        align.length,
        head ? cellColumns(head) : 0,
        ...rows.map(cellColumns),
      );
      return (
        <table key={key} className="my-1 max-w-full border-collapse">
          {head ? (
            <thead>
              <tr>
                <TableRowCells
                  row={head}
                  head
                  columns={columns}
                  align={align}
                  source={source}
                  query={query}
                />
              </tr>
            </thead>
          ) : null}
          <tbody>
            {rows.map((row, index) => (
              <tr
                key={row.from}
                style={
                  index % 2 === 1
                    ? { backgroundColor: "color-mix(in srgb, var(--color-ink) 3.5%, transparent)" }
                    : undefined
                }
              >
                <TableRowCells
                  row={row}
                  head={false}
                  columns={columns}
                  align={align}
                  source={source}
                  query={query}
                />
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    default:
      return node.firstChild ? (
        <span key={key}>{children(node, source, query)}</span>
      ) : (
        source.slice(node.from, node.to)
      );
  }
}

type FoldOptions = {
  headings?: Map<number, MarkdownFold>;
  states?: FoldStates;
  toggle?: (fold: MarkdownFold) => void;
};

function blocks(
  source: string,
  query: string | null,
  { headings, states, toggle }: FoldOptions,
): ReactNode[] {
  const parts: ReactNode[] = [];
  let first = 0;
  const through = (to: number) => {
    const section = source.slice(first, to);
    if (section.trim()) {
      const body: ReactNode[] = [];
      const tree = markdown.parse(section);
      for (let child = tree.topNode.firstChild; child; child = child.nextSibling)
        body.push(element(child, section, query));
      parts.push(
        <BlockOffset key={first} value={first}>
          {marked(body, query)}
        </BlockOffset>,
      );
    }
    first = to;
  };
  if (headings && states) {
    let at = 0;
    const ends = new Set([...headings.values()].map((fold) => fold.end));
    const lines = source.split("\n");
    for (const [index, line] of lines.entries()) {
      if (ends.has(index)) through(at);
      const fold = headings.get(index);
      if (fold) {
        through(at);
        const open = foldOpen(states, fold);
        parts.push(
          <button
            key={fold.key}
            type="button"
            aria-expanded={open}
            className="flex w-full cursor-pointer items-baseline gap-2 rounded py-1 text-left font-bold [overflow-wrap:anywhere] hover:bg-raised focus-visible:outline-accent"
            onMouseDown={(event) => event.preventDefault()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              if (event.detail <= 1) toggle?.(fold);
            }}
          >
            <span aria-hidden="true" className="shrink-0 select-none text-accent">
              {open ? "▾" : "▸"}
            </span>
            <strong>{highlighted(fold.label, query)}</strong>
          </button>,
        );
      }
      at += line.length + 1;
    }
  }
  through(source.length);
  return marked(parts, query);
}

const inlineMarkdown = markdown.configure({
  parseBlock: [
    {
      name: "InlineText",
      before: "IndentedCode",
      parse(context, { text }) {
        const from = context.lineStart;
        const parts = context.parser.parseInline(text, from);
        context.addElement(context.elt("Paragraph", from, from + text.length, parts));
        context.nextLine();
        return true;
      },
    },
  ],
});

export function MarkdownInline({ source }: { source: string }) {
  const text = source.replace(/\r\n?|\n/g, " ");
  const line = inlineMarkdown.parse(text).topNode.firstChild;
  return (
    <span>
      <LegacyInlineContext value={true}>
        {line ? children(line, text, null) : text}
      </LegacyInlineContext>
    </span>
  );
}

export function MarkdownBlock({
  source,
  query = null,
  images,
  ...folds
}: FoldOptions & {
  source: string;
  query?: string | null;
  images?: MarkdownImages;
}) {
  const failures = useRef(new Set<string>());
  const [own] = useState<MarkdownImages>(() => ({
    ...noImages,
    failed: (url) => failures.current.has(url),
    markFailed: (url) => {
      failures.current.add(url);
    },
  }));
  const context = useMemo(
    () => ({ ...(images ?? own), source, diagrams: mermaidBlocks(source) }),
    [images, own, source],
  );
  return (
    <ImagesOfBlock value={context}>
      <div className="flex flex-col gap-1 py-0.5">{blocks(source, query, folds)}</div>
    </ImagesOfBlock>
  );
}
