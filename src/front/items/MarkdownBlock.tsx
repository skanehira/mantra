import {
  foldOpen,
  foldParts,
  summaryInner,
  type FoldStates,
  type MarkdownFold,
} from "../lib/files/markdown-fold";
import {
  createContext,
  createElement,
  Fragment,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import useSWR from "swr";
import {
  findImages,
  imageDescription,
  imageLabel,
  imageOf,
  recordSize,
  type ImageBase,
} from "../lib/files/markdown-images";
import {
  EXTERNAL_VIDEO_MESSAGE,
  isExternalVideoUrl,
  isLocalVideoUrl,
  type FramedMedia,
} from "../buffer/image-item";
import {
  bulletLabel,
  bulletShape,
  listIndentBefore,
  orderedLabel,
  type BulletShape,
} from "../lib/files/markdown-blocks";
import { aligns, rowCells, type Align } from "../lib/files/markdown-table";
import { inlineMarkdown, markdown } from "../lib/files/markdown-syntax";
import { BLOCK_NAMES, inCell } from "../lib/files/markdown-ranges";
import {
  ALLOWED_TAGS,
  allowedAttrs,
  decodeEntities,
  parseHtmlTag,
  tagTokens,
  type HtmlAttr,
  type HtmlTagToken,
  type ParsedHtmlTag,
} from "../lib/files/markdown-html";
import { findEmoji, type EmojiMatch, type SkipRange } from "../lib/files/emoji";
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
const EmojiContext = createContext<readonly EmojiMatch[]>([]);

const BODY = "var(--md-body-size, 1em)";
const em = (value: number) => `calc(${value} * ${BODY})`;

type ElementOptions = {
  marginTop?: number;
  marginBottom?: number;
  tight?: boolean;
  task?: "open" | "done" | null;
  bullet?: BulletShape;
  leading?: ReactNode;
};

function marginStyle(options: ElementOptions): CSSProperties {
  return {
    marginTop: options.marginTop ? em(options.marginTop) : "0",
    marginBottom: options.marginBottom ? em(options.marginBottom) : "0",
  };
}

function blockKind(node: SyntaxNode): string {
  if (node.name.startsWith("ATXHeading") || node.name.startsWith("SetextHeading")) return "heading";
  if (node.name === "HorizontalRule") return "hr";
  if (node.name === "Paragraph" || node.name === "Task") return "paragraph";
  if (node.name === "Blockquote") return "quote";
  if (node.name === "BulletList" || node.name === "OrderedList") return "list";
  if (node.name === "Table") return "table";
  if (node.name === "FencedCode" || node.name === "CodeBlock") return "code";
  return "html";
}

function blockMargins(
  kind: string,
  options: {
    first: boolean;
    last: boolean;
    container: "root" | "quote" | "item";
    tight: boolean;
    nested: boolean;
  },
): { top: number; bottom: number } {
  let top = 0;
  let bottom = 0;
  if (kind === "heading") {
    top = 1.5;
    bottom = 1;
  } else if (kind === "hr") {
    top = 1.5;
    bottom = 1.5;
  } else if (
    kind === "paragraph" ||
    kind === "quote" ||
    kind === "table" ||
    kind === "code" ||
    kind === "html"
  ) {
    bottom = 1;
  } else if (kind === "list") {
    bottom = options.nested ? 0 : 1;
  }
  if (options.first) top = 0;
  if (options.last) bottom = 0;
  if (options.container === "item" && kind === "paragraph" && !options.first) top = 1;
  if (options.tight && kind === "paragraph") bottom = 0;
  return { top, bottom };
}

function hasBlankLine(source: string, from: number, to: number): boolean {
  return from < to && /\n[ \t]*\n/.test(source.slice(from, to));
}

function listIsLoose(list: SyntaxNode, source: string): boolean {
  const items = list.getChildren("ListItem");
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (index > 0 && hasBlankLine(source, items[index - 1].to, item.from)) return true;
    const blocks: SyntaxNode[] = [];
    for (let child = item.firstChild; child; child = child.nextSibling)
      if (BLOCK_NAMES.has(child.name)) blocks.push(child);
    for (let child = 1; child < blocks.length; child++)
      if (hasBlankLine(source, blocks[child - 1].to, blocks[child].from)) return true;
  }
  return false;
}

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
          ? "rounded-[6px] bg-ground px-[0.2em] py-0 font-mono text-[1em] leading-[inherit]"
          : "rounded-[6px] bg-ground px-[0.4em] py-[0.2em] font-mono text-[0.85em] leading-[1.5]"
      }
    >
      {children(node, source, query)}
    </code>
  );
}

function HtmlCode({ tag, children: content }: { tag: string; children: ReactNode }) {
  const heading = useContext(HeadingContext);
  return createElement(
    tag,
    {
      className: heading
        ? "rounded-[6px] bg-ground px-[0.2em] py-0 font-mono text-[1em] leading-[inherit]"
        : "rounded-[6px] bg-ground px-[0.4em] py-[0.2em] font-mono text-[0.85em] leading-[1.5]",
    },
    content,
  );
}

export type MarkdownImages = {
  base: ImageBase | null;
  onSettled: () => void;
  onOpen: (
    urls: string[],
    index: number,
    kind?: "diagram",
    descriptions?: (string | undefined)[],
  ) => void;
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
      image.url !== null && !context.failed(image.url) && !isExternalVideoUrl(image.url),
  );
  const index = list.findIndex((image) => image.from === from);
  if (index >= 0)
    context.onOpen(
      list.map(({ url }) => url),
      index,
      undefined,
      list.map(({ alt }) => imageDescription(alt)),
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
  const external = isExternalVideoUrl(url);
  const [state, setState] = useState<"loading" | "loaded" | "missing">(() =>
    failed(url) || external ? "missing" : "loading",
  );
  useLayoutEffect(() => {
    if (state !== "loading") onSettled();
  }, [state, onSettled]);
  const settle = (media: FramedMedia | null) => {
    if (media) recordSize(url, media);
    else markFailed(url);
    setState(media ? "loaded" : "missing");
  };
  const mediaClass = framed
    ? `block max-h-[16rem] max-w-[calc(100cqw-18px)] object-contain ${state === "loading" ? "absolute" : ""}`
    : `${state === "loaded" ? "inline-block" : "hidden"} max-h-[16rem] max-w-full rounded-md border border-line align-top object-contain`;
  const onDoubleClick = (event: ReactMouseEvent) => {
    event.stopPropagation();
    openFrom(context, offset + from);
  };
  const image = isLocalVideoUrl(url) ? (
    <video
      src={url}
      autoPlay
      loop
      muted
      playsInline
      onLoadedMetadata={(event) => settle(event.currentTarget)}
      onError={() => settle(null)}
      onDoubleClick={onDoubleClick}
      className={mediaClass}
    />
  ) : (
    <img
      src={url}
      alt={alt}
      referrerPolicy={WEB.test(url) ? "no-referrer" : undefined}
      onLoad={(event) => settle(event.currentTarget)}
      onError={() => settle(null)}
      onDoubleClick={onDoubleClick}
      className={mediaClass}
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
          {external ? EXTERNAL_VIDEO_MESSAGE : "画像が見つかりません"}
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
  const task = node.name === "Task";
  let inBlock = task;
  for (let parent = node.parent; parent && !inBlock; parent = parent.parent)
    if (parent.name === "ListItem" || parent.name === "Blockquote") inBlock = true;
  return (
    <div
      className={`overflow-x-auto overflow-y-hidden pt-1 pb-2 ${inBlock ? "pl-0" : "pl-4"} leading-none whitespace-nowrap [container-type:inline-size]`}
      style={task ? { position: "relative", left: "calc(13px - 1.2em)" } : undefined}
    >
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
  "whitespace-pre-wrap text-[2em] leading-[1.25] font-semibold [overflow-wrap:break-word] border-b border-line pb-[0.3em]",
  "whitespace-pre-wrap text-[1.5em] leading-[1.25] font-semibold [overflow-wrap:break-word] border-b border-line pb-[0.3em]",
  "whitespace-pre-wrap text-[1.25em] leading-[1.25] font-semibold [overflow-wrap:break-word]",
  "whitespace-pre-wrap text-[1em] leading-[1.25] font-semibold [overflow-wrap:break-word]",
  "whitespace-pre-wrap text-[0.875em] leading-[1.25] font-semibold [overflow-wrap:break-word]",
  "whitespace-pre-wrap text-[0.85em] leading-[1.25] font-semibold [overflow-wrap:break-word] text-muted",
];
const SUMMARY_HEADING_CLASS = [
  "whitespace-pre-wrap text-[2em] leading-[1.25] font-semibold [overflow-wrap:break-word] inline",
  "whitespace-pre-wrap text-[1.5em] leading-[1.25] font-semibold [overflow-wrap:break-word] inline",
  "whitespace-pre-wrap text-[1.25em] leading-[1.25] font-semibold [overflow-wrap:break-word] inline",
  "whitespace-pre-wrap text-[1em] leading-[1.25] font-semibold [overflow-wrap:break-word] inline",
  "whitespace-pre-wrap text-[0.875em] leading-[1.25] font-semibold [overflow-wrap:break-word] inline",
  "whitespace-pre-wrap text-[0.85em] leading-[1.25] font-semibold [overflow-wrap:break-word] text-muted inline",
];
const KBD_CLASS =
  "inline-block rounded-[6px] border border-line p-[4px] font-mono text-[11px] leading-[10px] shadow-[inset_0_-1px_0_var(--color-line)] align-middle";
const FORMAT_CLASS: Record<string, string | undefined> = {
  b: "font-semibold",
  strong: "font-semibold",
  i: "italic",
  em: "italic",
  s: "line-through",
  strike: "line-through",
  del: "line-through",
  ins: "underline",
};

function MermaidFigure({
  from,
  code,
  style,
}: {
  from: number;
  code: ReactNode;
  style: CSSProperties;
}) {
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
  if (!block) return <>{code}</>;
  if (error)
    return (
      <div className="py-2 text-muted" style={style}>
        Mermaid の図を描けませんでした: {error instanceof Error ? error.message : String(error)}
      </div>
    );
  if (data === undefined)
    return (
      <div className="py-2 text-muted" style={style}>
        Mermaid の図を描いています
      </div>
    );
  return (
    <div
      className="overflow-x-auto py-2 [&_svg]:h-auto [&_svg]:max-w-full"
      style={style}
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
        if (diagrams) context.onOpen(diagrams.urls, diagrams.index, "diagram" as const);
      }}
    />
  );
}

function MarkdownText({ text, from, query }: { text: string; from: number; query: string | null }) {
  const emoji = useContext(EmojiContext);
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const match of emoji) {
    if (match.from < from || match.to > from + text.length) continue;
    const start = match.from - from;
    const end = match.to - from;
    if (start < at) continue;
    if (start > at) nodes.push(highlighted(text.slice(at, start), query));
    nodes.push(match.emoji);
    at = end;
  }
  if (at < text.length) nodes.push(highlighted(text.slice(at), query));
  return <>{nodes}</>;
}

type RawPart = { kind: "text"; text: string; from: number } | { kind: "node"; node: SyntaxNode };

type HtmlRenderItem =
  | { kind: "node"; node: ReactNode }
  | { kind: "tag"; token: HtmlTagToken; raw: string };

function htmlElement(
  tag: ParsedHtmlTag,
  attrs: HtmlAttr,
  content: ReactNode[],
  key: string,
  summary = false,
): ReactNode {
  const name = tag.name;
  if (name === "span") return <Fragment key={key}>{content}</Fragment>;
  if (name === "a")
    return (
      <a
        key={key}
        href={attrs.href}
        className="text-accent underline"
        onClick={(event) => event.preventDefault()}
      >
        {content}
      </a>
    );
  if (["code", "tt", "samp", "var"].includes(name))
    return (
      <HtmlCode key={key} tag={name}>
        {content}
      </HtmlCode>
    );
  if (name === "kbd")
    return (
      <kbd key={key} className={KBD_CLASS}>
        {content}
      </kbd>
    );
  if (Object.hasOwn(FORMAT_CLASS, name))
    return createElement(name, { key, className: FORMAT_CLASS[name] }, content);
  if (name === "sub")
    return createElement(
      name,
      { key, className: "relative bottom-[-0.25em] text-[75%] leading-[0] align-baseline" },
      content,
    );
  if (name === "sup")
    return createElement(
      name,
      { key, className: "relative top-[-0.5em] text-[75%] leading-[0] align-baseline" },
      content,
    );
  if (["q", "ruby", "rt", "rp"].includes(name)) return createElement(name, { key }, content);
  if (name === "p" || name === "div")
    return createElement(
      name,
      {
        key,
        style: attrs.align ? { textAlign: attrs.align as CSSProperties["textAlign"] } : undefined,
      },
      content,
    );
  const heading = /^h([1-6])$/.exec(name);
  if (heading)
    return createElement(
      name,
      {
        key,
        className: (summary ? SUMMARY_HEADING_CLASS : HEADING_CLASS)[Number(heading[1]) - 1],
      },
      content,
    );
  if (name === "hr") return <hr key={key} className="border-t-[0.25em] border-line" />;
  return <Fragment key={key}>{content}</Fragment>;
}

function renderHtmlItems(items: readonly HtmlRenderItem[], summary = false): ReactNode[] {
  const result: ReactNode[] = [];
  let detailsDepth = 0;
  const stack: {
    tag: ParsedHtmlTag;
    attrs: HtmlAttr;
    children: ReactNode[];
    raw: string;
    from: number;
  }[] = [];
  const push = (node: ReactNode) => {
    const top = stack.at(-1);
    if (top) top.children.push(node);
    else result.push(node);
  };
  for (const item of items) {
    if (item.kind === "node") {
      push(item.node);
      continue;
    }
    const { tag } = item.token;
    if (tag.name === "details") {
      if (tag.closing) detailsDepth = Math.max(0, detailsDepth - 1);
      else if (!tag.selfClosing) detailsDepth += 1;
      push(item.raw);
      continue;
    }
    if (detailsDepth > 0 || !ALLOWED_TAGS.has(tag.name) || tag.name === "summary") {
      push(item.raw);
      continue;
    }
    if (tag.closing) {
      const top = stack.at(-1);
      if (top && top.tag.name === tag.name) {
        stack.pop();
        const element = htmlElement(top.tag, top.attrs, top.children, `html:${top.from}`, summary);
        push(element);
      } else push(item.raw);
      continue;
    }
    if (tag.name === "br") {
      if (Object.keys(tag.attrs).length === 0) push(<br key={`br:${item.token.from}`} />);
      else push(item.raw);
      continue;
    }
    if (tag.name === "hr") {
      push(htmlElement(tag, allowedAttrs(tag), [], `hr:${item.token.from}`, summary));
      continue;
    }
    if (tag.selfClosing) {
      push(item.raw);
      continue;
    }
    stack.push({
      tag,
      attrs: allowedAttrs(tag),
      children: [],
      raw: item.raw,
      from: item.token.from,
    });
  }
  let pending: ReactNode[] = [];
  for (let index = stack.length - 1; index >= 0; index--) {
    const frame = stack[index];
    const content = [...frame.children, ...pending];
    if ((frame.tag.name === "p" || frame.tag.name === "div") && frame.attrs.align !== undefined)
      pending = [htmlElement(frame.tag, frame.attrs, content, `html:${frame.from}`, summary)];
    else pending = [frame.raw, ...content];
  }
  result.push(...pending);
  return result;
}

function rawParts(node: SyntaxNode, source: string): RawPart[] {
  const parts: RawPart[] = [];
  let at = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > at) parts.push({ kind: "text", text: source.slice(at, child.from), from: at });
    parts.push({ kind: "node", node: child });
    at = child.to;
  }
  if (node.to > at) parts.push({ kind: "text", text: source.slice(at, node.to), from: at });
  return parts;
}

function renderParts(
  parts: readonly RawPart[],
  source: string,
  query: string | null,
  summary = false,
): ReactNode[] {
  const items: HtmlRenderItem[] = [];
  for (const part of parts) {
    if (part.kind === "text") {
      if (part.text !== "")
        items.push({
          kind: "node",
          node: (
            <MarkdownText key={`t:${part.from}`} text={part.text} from={part.from} query={query} />
          ),
        });
      continue;
    }
    const { node } = part;
    const key = `${node.name}:${node.from}`;
    if (HIDDEN.has(node.name)) continue;
    if (node.name === "Entity") {
      const raw = source.slice(node.from, node.to);
      const decoded = decodeEntities(raw);
      items.push({
        kind: "node",
        node:
          decoded !== raw ? (
            <Fragment key={key}>{highlighted(decoded, query)}</Fragment>
          ) : (
            <MarkdownText key={key} text={raw} from={node.from} query={query} />
          ),
      });
      continue;
    }
    if (node.name === "HTMLTag") {
      const raw = source.slice(node.from, node.to);
      const tag = parseHtmlTag(raw);
      if (!tag) {
        items.push({
          kind: "node",
          node: <MarkdownText key={key} text={raw} from={node.from} query={query} />,
        });
        continue;
      }
      items.push({ kind: "tag", token: { from: node.from, to: node.to, tag }, raw });
      continue;
    }
    const rendered = element(node, source, query);
    if (rendered === null || rendered === undefined) continue;
    items.push({
      kind: "node",
      node:
        typeof rendered === "string" ? (
          <MarkdownText key={key} text={rendered} from={node.from} query={query} />
        ) : (
          <Fragment key={key}>{rendered}</Fragment>
        ),
    });
  }
  return renderHtmlItems(items, summary);
}

function children(
  node: SyntaxNode,
  source: string,
  query: string | null,
  legacy = false,
): ReactNode[] {
  if (legacy) return legacyChildren(node, source, query);
  return renderParts(rawParts(node, source), source, query);
}

function trimmedChildren(
  node: SyntaxNode,
  source: string,
  query: string | null,
  legacy = false,
): ReactNode[] {
  if (legacy) return legacyTrimmedChildren(node, source, query);
  const parts = rawParts(node, source);
  const first = parts.find((part) => part.kind === "text" && part.text !== "");
  if (first && first.kind === "text") {
    const trimmed = first.text.replace(/^\s+/, "");
    first.from += first.text.length - trimmed.length;
    first.text = trimmed;
  }
  const lastIndex = parts.findLastIndex((part) => part.kind === "text" && part.text !== "");
  if (lastIndex >= 0) {
    const last = parts[lastIndex];
    const trailingHidden = parts
      .slice(lastIndex + 1)
      .every((part) => part.kind === "node" && HIDDEN.has(part.node.name));
    if (last.kind === "text" && trailingHidden) last.text = last.text.replace(/\s+$/, "");
  }
  return renderParts(parts, source, query);
}

function legacyChildren(node: SyntaxNode, source: string, query: string | null): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = node.from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > at) parts.push(source.slice(at, child.from));
    parts.push(element(child, source, query, undefined, {}, true));
    at = child.to;
  }
  if (node.to > at) parts.push(source.slice(at, node.to));
  return marked(parts, query);
}

function legacyTrimmedChildren(
  node: SyntaxNode,
  source: string,
  query: string | null,
): ReactNode[] {
  const parts = rawParts(node, source);
  const first = parts.find((part) => part.kind === "text" && part.text !== "");
  if (first && first.kind === "text") {
    const trimmed = first.text.replace(/^\s+/, "");
    first.from += first.text.length - trimmed.length;
    first.text = trimmed;
  }
  return marked(
    parts.map((part) =>
      part.kind === "text" ? part.text : element(part.node, source, query, undefined, {}, true),
    ),
    query,
  );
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

function taskState(item: SyntaxNode, source: string): "open" | "done" | null {
  const marker = item.getChild("Task")?.getChild("TaskMarker");
  if (!marker) return null;
  return /x/i.test(source.slice(marker.from, marker.to)) ? "done" : "open";
}

const LIST_ITEM_BASE = "relative pl-[2em]";
const LIST_MARKER_BASE =
  "inline-block box-border whitespace-nowrap text-right [font-size:var(--md-body-size,1em)]";
const LIST_MARKER_INLINE = "ml-[-2em]";
const LIST_MARKER_ABSOLUTE = "absolute left-0 whitespace-nowrap";
const HEADING_SIZE_CLASS = [
  "text-[2em]",
  "text-[1.5em]",
  "text-[1.25em]",
  "text-[1em]",
  "text-[0.875em]",
  "text-[0.85em]",
];
const LEADING_TARGET = {
  body: `${LIST_MARKER_ABSOLUTE} top-0`,
  fence: `${LIST_MARKER_ABSOLUTE} top-0 h-[16px] leading-[16px] font-mono`,
  code: `${LIST_MARKER_ABSOLUTE} top-[16px] font-mono text-[0.85em] leading-[1.45]`,
  table: `${LIST_MARKER_ABSOLUTE} top-[0.5px]`,
  heading: (level: number) =>
    `${LIST_MARKER_ABSOLUTE} top-0 ${HEADING_SIZE_CLASS[level - 1]} leading-[1.25]`,
};
const TABLE_STRUT = "inline-block h-[calc(13px+1lh)] w-0 align-middle";
const BULLET_PADDING: Record<BulletShape, string> = {
  disc: "pr-[0.78125em]",
  circle: "pr-[0.71875em]",
  square: "pr-[0.78125em]",
};
const BULLET_SHAPE_CLASS: Record<BulletShape, string> = {
  disc: "inline-block align-middle box-border h-[0.3125em] w-[0.3125em] rounded-full bg-current",
  circle:
    "inline-block align-middle box-border h-[0.4375em] w-[0.4375em] rounded-full border border-current",
  square: "inline-block align-middle box-border h-[0.3125em] w-[0.3125em] bg-current",
};

type Leading = { kind: "inline" } | { kind: "absolute"; className: string; strut?: string };

function ListMarker({
  label,
  bullet,
  task,
  leading,
}: {
  label?: string;
  bullet?: BulletShape;
  task?: "open" | "done";
  leading: Leading;
}) {
  const position = leading.kind === "inline" ? `${LIST_MARKER_INLINE} ` : "";
  const fit = leading.kind === "absolute" ? " leading-[0]" : "";
  const marker =
    task !== undefined ? (
      <span
        data-list-marker=""
        className={`inline-block box-border whitespace-nowrap text-left [font-size:var(--md-body-size,1em)] ${position}w-[calc(0.8em+13px)] pl-[0.6em]${fit}`}
      >
        <input
          type="checkbox"
          disabled
          checked={task === "done"}
          style={{
            accentColor: "var(--color-accent)",
            margin: "0 0.2em 0 0",
            verticalAlign: "middle",
          }}
        />
      </span>
    ) : bullet !== undefined ? (
      <span
        data-list-marker=""
        className={`${LIST_MARKER_BASE} ${position}w-[2em] ${BULLET_PADDING[bullet]}${fit}`}
      >
        <span className={BULLET_SHAPE_CLASS[bullet]} />
      </span>
    ) : (
      <span
        data-list-marker=""
        data-marker={label}
        className={`${LIST_MARKER_BASE} ${position}w-[2em] pr-[0.375em] before:content-[attr(data-marker)]${fit}`}
      />
    );
  if (leading.kind === "inline") return marker;
  return (
    <span className={leading.className}>
      {leading.strut ? <span className={leading.strut} /> : null}
      {marker}
    </span>
  );
}

function firstBlock(node: SyntaxNode): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (BLOCK_NAMES.has(child.name)) return child;
  return null;
}

function leadingTarget(node: SyntaxNode | null, inline: boolean): Leading {
  if (node === null) return { kind: "absolute", className: LEADING_TARGET.body };
  const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
  if (heading)
    return inline
      ? { kind: "inline" }
      : { kind: "absolute", className: LEADING_TARGET.heading(Number(heading[1])) };
  if (node.name === "Paragraph" || node.name === "Task")
    return inline ? { kind: "inline" } : { kind: "absolute", className: LEADING_TARGET.body };
  if (node.name === "FencedCode") return { kind: "absolute", className: LEADING_TARGET.fence };
  if (node.name === "CodeBlock") return { kind: "absolute", className: LEADING_TARGET.code };
  if (node.name === "Table")
    return { kind: "absolute", className: LEADING_TARGET.table, strut: TABLE_STRUT };
  if (node.name === "Blockquote") return leadingTarget(firstBlock(node), false);
  if (node.name === "BulletList" || node.name === "OrderedList") {
    const item = node.getChild("ListItem");
    return leadingTarget(item ? firstBlock(item) : null, false);
  }
  return { kind: "absolute", className: LEADING_TARGET.body };
}

function renderBlocks(
  parent: SyntaxNode,
  source: string,
  query: string | null,
  options: {
    container: "root" | "quote" | "item";
    tight?: boolean;
    task?: "open" | "done" | null;
    leading?: ReactNode;
  },
): ReactNode[] {
  const all: SyntaxNode[] = [];
  for (let child = parent.firstChild; child; child = child.nextSibling) all.push(child);
  const blocks = all.filter((child) => BLOCK_NAMES.has(child.name));
  const indexOf = new Map(blocks.map((node, index) => [node, index]));
  const nodes: ReactNode[] = [];
  for (const child of all) {
    if (HIDDEN.has(child.name)) continue;
    const index = indexOf.get(child);
    if (index === undefined) {
      const rendered = element(child, source, query);
      if (rendered !== null && rendered !== undefined)
        nodes.push(<Fragment key={`${child.name}:${child.from}`}>{rendered}</Fragment>);
      continue;
    }
    const kind = blockKind(child);
    const nested = kind === "list" && child.parent?.name === "ListItem";
    const margins = blockMargins(kind, {
      first: index === 0,
      last: index === blocks.length - 1,
      container: options.container,
      tight: options.tight ?? false,
      nested,
    });
    nodes.push(
      element(child, source, query, undefined, {
        marginTop: margins.top,
        marginBottom: margins.bottom,
        tight: options.tight ?? false,
        task: options.task,
        leading: index === 0 ? options.leading : undefined,
      }),
    );
  }
  return nodes;
}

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
              head ? "font-semibold text-center" : "text-left"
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

function renderHtmlText(text: string, from: number, query: string | null): ReactNode {
  const nodes: ReactNode[] = [];
  const pattern = /&(?:#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g;
  let at = 0;
  for (let found; (found = pattern.exec(text));) {
    if (found.index > at)
      nodes.push(
        <MarkdownText
          key={`t:${from + at}`}
          text={text.slice(at, found.index)}
          from={from + at}
          query={query}
        />,
      );
    const raw = found[0];
    const decoded = decodeEntities(raw);
    nodes.push(
      decoded !== raw ? (
        <Fragment key={`e:${from + found.index}`}>{highlighted(decoded, query)}</Fragment>
      ) : (
        <MarkdownText
          key={`e:${from + found.index}`}
          text={raw}
          from={from + found.index}
          query={query}
        />
      ),
    );
    at = found.index + raw.length;
  }
  if (at < text.length)
    nodes.push(
      <MarkdownText key={`t:${from + at}`} text={text.slice(at)} from={from + at} query={query} />,
    );
  return nodes.length === 1 ? nodes[0] : <Fragment>{nodes}</Fragment>;
}

function renderHtmlBlock(
  node: SyntaxNode,
  source: string,
  query: string | null,
  options: ElementOptions,
): ReactNode {
  const raw = source.slice(node.from, node.to);
  const rawItems: (
    | { kind: "text"; text: string; from: number }
    | { kind: "tag"; token: HtmlTagToken; raw: string }
  )[] = [];
  let cursor = 0;
  for (const range of tagTokens(raw)) {
    if (range.from > cursor)
      rawItems.push({
        kind: "text",
        text: raw.slice(cursor, range.from),
        from: node.from + cursor,
      });
    const tag = parseHtmlTag(raw.slice(range.from, range.to));
    if (tag)
      rawItems.push({
        kind: "tag",
        token: { from: node.from + range.from, to: node.from + range.to, tag },
        raw: raw.slice(range.from, range.to),
      });
    else
      rawItems.push({
        kind: "text",
        text: raw.slice(range.from, range.to),
        from: node.from + range.from,
      });
    cursor = range.to;
  }
  if (cursor < raw.length)
    rawItems.push({ kind: "text", text: raw.slice(cursor), from: node.from + cursor });
  const items: HtmlRenderItem[] = [];
  for (const item of rawItems) {
    if (item.kind === "tag") {
      items.push({ kind: "tag", token: item.token, raw: item.raw });
      continue;
    }
    const text = item.text.replace(/^\n/, "").replace(/\n$/, "");
    if (text !== "") items.push({ kind: "node", node: renderHtmlText(text, item.from, query) });
  }
  return (
    <div
      key={`HTMLBlock:${node.from}`}
      className="whitespace-pre-wrap"
      style={marginStyle(options)}
    >
      {renderHtmlItems(items)}
    </div>
  );
}

function element(
  node: SyntaxNode,
  source: string,
  query: string | null,
  marker?: string,
  options: ElementOptions = {},
  legacy = false,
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
        <Tag className={HEADING_CLASS[level - 1]} style={marginStyle(options)}>
          {options.leading}
          {trimmedChildren(node, source, query, legacy)}
        </Tag>
      </HeadingContext>
    );
  }
  switch (name) {
    case "HTMLTag":
      return source.slice(node.from, node.to);
    case "HTMLBlock":
      return renderHtmlBlock(node, source, query, options);
    case "Paragraph":
      return (
        <Fragment key={key}>
          <p className="whitespace-pre-wrap" style={marginStyle(options)}>
            {options.leading}
            {children(node, source, query, legacy)}
          </p>
          {legacy ? null : <ParagraphImages node={node} source={source} />}
        </Fragment>
      );
    case "Task":
      return (
        <Fragment key={key}>
          <div className="whitespace-pre-wrap" style={marginStyle(options)}>
            {options.leading}
            {trimmedChildren(node, source, query, legacy)}
          </div>
          {legacy ? null : <ParagraphImages node={node} source={source} />}
        </Fragment>
      );
    case "Image": {
      if (legacy) {
        const { alt } = imageOf(node, (from, to) => source.slice(from, to), null);
        return (
          <span key={key} className="text-accent">
            {highlighted(imageLabel(alt), query)}
          </span>
        );
      }
      return <InlineImage key={key} node={node} source={source} query={query} />;
    }
    case "Emphasis":
      return <em key={key}>{children(node, source, query, legacy)}</em>;
    case "StrongEmphasis":
      return (
        <strong key={key} className={legacy ? undefined : "font-semibold"}>
          {children(node, source, query, legacy)}
        </strong>
      );
    case "Strikethrough":
      return <del key={key}>{children(node, source, query, legacy)}</del>;
    case "InlineCode":
      return <InlineCode key={key} node={node} source={source} query={query} />;
    case "FencedCode":
    case "CodeBlock": {
      const info = node.getChild("CodeInfo");
      const language = info ? source.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
      const style = marginStyle(options);
      const code = (
        <pre
          key={key}
          style={style}
          className="overflow-x-auto rounded-[6px] bg-ground p-[16px] font-mono text-[0.85em] leading-[1.45]"
        >
          <code>{highlighted(codeText(node, source), query)}</code>
        </pre>
      );
      if (name === "FencedCode" && language.toLowerCase() === "mermaid")
        return <MermaidFigure key={key} from={node.from} code={code} style={style} />;
      return code;
    }
    case "BulletList":
    case "OrderedList": {
      const depth = listDepth(node);
      const ordered = name === "OrderedList";
      const start = ordered ? listStart(node, source) : 1;
      const loose = listIsLoose(node, source);
      const ListTag = ordered ? "ol" : "ul";
      return (
        <ListTag
          key={key}
          start={ordered ? start : undefined}
          style={marginStyle(options)}
          className={`m-0 list-none p-0 ${
            loose ? "[&>li+li]:mt-[calc(1*var(--md-body-size,1em))]" : "[&>li+li]:mt-[0.25em]"
          }`}
        >
          {node.getChildren("ListItem").map((item, index) => {
            const task = taskState(item, source);
            const itemMarker =
              task !== null
                ? undefined
                : ordered
                  ? orderedLabel(depth, start + index)
                  : bulletLabel(depth);
            const bullet = task === null && !ordered ? bulletShape(depth) : undefined;
            return element(item, source, query, itemMarker, { tight: !loose, task, bullet });
          })}
        </ListTag>
      );
    }
    case "ListItem": {
      const task = options.task ?? null;
      const target = leadingTarget(firstBlock(node), true);
      const leading =
        task !== null ? (
          <ListMarker task={task} leading={target} />
        ) : marker !== undefined ? (
          <ListMarker label={marker} bullet={options.bullet} leading={target} />
        ) : null;
      return (
        <li key={key} data-marker={marker} className={LIST_ITEM_BASE}>
          {target.kind === "absolute" && leading !== null ? leading : null}
          {renderBlocks(node, source, query, {
            container: "item",
            tight: options.tight ?? false,
            task,
            leading: target.kind === "inline" ? leading : undefined,
          })}
        </li>
      );
    }
    case "Blockquote":
      return (
        <blockquote
          key={key}
          className="border-l-[0.25em] border-line pl-[1em] text-muted"
          style={marginStyle(options)}
        >
          {renderBlocks(node, source, query, { container: "quote" })}
        </blockquote>
      );
    case "HorizontalRule":
      return (
        <hr key={key} className="border-t-[0.25em] border-line" style={marginStyle(options)} />
      );
    case "Link":
      return (
        <span key={key} className="text-accent underline">
          {children(node, source, query, legacy)}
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
      const indent = listIndentBefore(node) * 2;
      const style: CSSProperties = marginStyle(options);
      if (indent > 0) {
        style.marginLeft = em(indent);
        style.maxWidth = `calc(100% - ${em(indent)})`;
      }
      return (
        <table key={key} style={style} className="max-w-full border-collapse">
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
        <span key={key}>{children(node, source, query, legacy)}</span>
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

function emojiRanges(source: string, tree: ReturnType<typeof markdown.parse>): EmojiMatch[] {
  const skip: SkipRange[] = [];
  tree.iterate({
    enter(ref) {
      const name = ref.name;
      if (name === "InlineCode" || name === "FencedCode" || name === "CodeBlock") {
        skip.push({ from: ref.from, to: ref.to });
        return false;
      }
      if (name === "HTMLBlock") {
        const raw = source.slice(ref.from, ref.to);
        for (const range of tagTokens(raw))
          skip.push({ from: ref.from + range.from, to: ref.from + range.to });
        return false;
      }
      if (name === "Image") {
        skip.push({ from: ref.from, to: ref.to });
        return false;
      }
      if (
        [
          "Escape",
          "HTMLTag",
          "LinkReference",
          "LinkTitle",
          "LinkLabel",
          "LinkMark",
          "CodeMark",
          "CodeInfo",
          "HeaderMark",
          "EmphasisMark",
          "StrikethroughMark",
          "TableDelimiter",
          "ListMark",
          "TaskMarker",
          "QuoteMark",
        ].includes(name)
      )
        skip.push({ from: ref.from, to: ref.to });
      if (
        name === "URL" &&
        ["Link", "Image", "Autolink", "LinkReference"].includes(ref.node.parent?.name ?? "")
      )
        skip.push({ from: ref.from, to: ref.to });
      return undefined;
    },
  });
  return findEmoji(source, skip);
}

type BlockEntry = {
  top: number;
  bottom: number;
  block: boolean;
  render: (margins: { top: number; bottom: number }) => ReactNode;
};

function rawBlockMargins(kind: string): { top: number; bottom: number } {
  if (kind === "heading") return { top: 1.5, bottom: 1 };
  if (kind === "hr") return { top: 1.5, bottom: 1.5 };
  return { top: 0, bottom: 1 };
}

function summaryLabel(fold: MarkdownFold, query: string | null): ReactNode {
  const { headingLevel, inner } = summaryInner(fold);
  const tree = inlineMarkdown.parse(inner);
  const emoji = emojiRanges(inner, tree);
  const node = tree.topNode.firstChild;
  const content = (
    <EmojiContext.Provider value={emoji}>
      {node ? renderParts(rawParts(node, inner), inner, query, true) : highlighted(inner, query)}
    </EmojiContext.Provider>
  );
  if (headingLevel === undefined) return <strong>{content}</strong>;
  const Tag = `h${headingLevel}` as "h1";
  return <Tag className={SUMMARY_HEADING_CLASS[headingLevel - 1]}>{content}</Tag>;
}

function topLevelEntries(
  parent: SyntaxNode,
  source: string,
  query: string | null,
  offset: number,
  emoji: readonly EmojiMatch[],
): BlockEntry[] {
  const entries: BlockEntry[] = [];
  const wrap = (key: string, node: ReactNode) => (
    <EmojiContext.Provider key={key} value={emoji}>
      <BlockOffset.Provider value={offset}>{node}</BlockOffset.Provider>
    </EmojiContext.Provider>
  );
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (HIDDEN.has(child.name)) continue;
    const key = `${offset}:${child.name}:${child.from}`;
    if (!BLOCK_NAMES.has(child.name)) {
      const rendered = element(child, source, query);
      if (rendered !== null && rendered !== undefined)
        entries.push({
          top: 0,
          bottom: 0,
          block: false,
          render: () => wrap(key, <Fragment key={key}>{rendered}</Fragment>),
        });
      continue;
    }
    const kind = blockKind(child);
    const raw = rawBlockMargins(kind);
    entries.push({
      top: raw.top,
      bottom: raw.bottom,
      block: true,
      render: ({ top, bottom }) =>
        wrap(
          key,
          <Fragment key={key}>
            {element(child, source, query, undefined, {
              marginTop: top,
              marginBottom: bottom,
              tight: false,
            })}
          </Fragment>,
        ),
    });
  }
  return entries;
}

function blocks(
  source: string,
  query: string | null,
  { headings, states, toggle }: FoldOptions,
): ReactNode[] {
  const lines = source.split("\n");
  const offsets: number[] = [];
  let cursor = 0;
  for (const line of lines) {
    offsets.push(cursor);
    cursor += line.length + 1;
  }
  const sliceOf = (first: number, last: number) => {
    const from = offsets[first] ?? 0;
    const to = (offsets[last] ?? 0) + (lines[last]?.length ?? 0);
    return { text: source.slice(from, to), offset: from };
  };
  type BlockNode =
    | { kind: "prose"; first: number; last: number }
    | { kind: "fold"; fold: MarkdownFold; open: boolean; children: BlockNode[] };
  const root: BlockNode[] = [];
  if (headings && states) {
    const folds = [...headings.values()].sort((a, b) => a.start - b.start);
    const parts = foldParts(lines.length, folds);
    const stack: { node: BlockNode & { kind: "fold" }; visible: boolean }[] = [];
    for (const part of parts) {
      while (stack.length > part.parents.length) stack.pop();
      const parent = stack.at(-1);
      const visible = stack.every((entry) => entry.visible);
      if (part.heading) {
        const open = foldOpen(states, part.heading);
        const node = { kind: "fold" as const, fold: part.heading, open, children: [] };
        if (visible) (parent ? parent.node.children : root).push(node);
        stack.push({ node, visible: visible && open });
      } else if (visible) {
        const node = { kind: "prose" as const, first: part.first, last: part.last };
        (parent ? parent.node.children : root).push(node);
      }
    }
  } else {
    root.push({ kind: "prose", first: 0, last: lines.length - 1 });
  }
  const renderContainer = (nodes: BlockNode[]): BlockEntry[] => {
    const entries: BlockEntry[] = [];
    for (const node of nodes) {
      if (node.kind === "prose") {
        const { text, offset } = sliceOf(node.first, node.last);
        if (!text.trim()) continue;
        const tree = markdown.parse(text);
        const emoji = emojiRanges(text, tree);
        entries.push(...topLevelEntries(tree.topNode, text, query, offset, emoji));
        continue;
      }
      const fold = node.fold;
      const open = node.open;
      const inner = open ? renderContainer(node.children) : [];
      const hasInner = inner.length > 0;
      if (hasInner) {
        const innerBlocks = inner.filter((entry) => entry.block);
        if (innerBlocks.length > 0) {
          innerBlocks[0].top = 0;
          innerBlocks[innerBlocks.length - 1].bottom = 1;
        }
      }
      entries.push({
        top: 0,
        bottom: hasInner ? 0 : 1,
        block: true,
        render: ({ top, bottom }) => (
          <button
            key={`fold:${fold.key}`}
            type="button"
            aria-expanded={open}
            className="flex w-full cursor-pointer items-baseline gap-2 rounded py-1 text-left font-bold [overflow-wrap:anywhere] hover:bg-raised focus-visible:outline-accent"
            style={marginStyle({ marginTop: top, marginBottom: bottom })}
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
            {summaryLabel(fold, query)}
          </button>
        ),
      });
      if (hasInner) entries.push(...inner);
    }
    const blocksInContainer = entries.filter((entry) => entry.block);
    if (blocksInContainer.length > 0) {
      blocksInContainer[0].top = 0;
      blocksInContainer[blocksInContainer.length - 1].bottom = 0;
    }
    return entries;
  };
  return renderContainer(root).map((entry) =>
    entry.render({ top: entry.top, bottom: entry.bottom }),
  );
}

export function MarkdownInline({ source }: { source: string }) {
  const text = source.replace(/\r\n?|\n/g, " ");
  const line = inlineMarkdown.parse(text).topNode.firstChild;
  return (
    <span>
      <LegacyInlineContext value={true}>
        {line ? legacyChildren(line, text, null) : text}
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
      <div>{blocks(source, query, folds)}</div>
    </ImagesOfBlock>
  );
}
