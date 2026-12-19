import {
  createContext,
  createElement,
  type CSSProperties,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { Element } from "hast";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import useSWR from "swr";
import {
  foldOpen,
  foldParts,
  visibleParts,
  type FoldStates,
  type MarkdownFold,
} from "../lib/files/markdown-fold";
import {
  markdownSanitizeSchema,
  rehypeAnnotate,
  remarkCjkEmphasis,
  remarkDisableAutolinkLiteral,
  remarkLiteralDetails,
  remarkRawEmphasis,
  type AnnotateContext,
} from "../lib/files/markdown-document";
import {
  imageLabel,
  imageSizesVersion,
  imageUrl,
  recordSize,
  subscribeImageSizes,
  type ImageBase,
} from "../lib/files/markdown-images";
import {
  hastTableRows,
  measureDocumentWidth,
  resolveTableWidths,
  tableContentWidths,
  tableImageDisplaySize,
} from "../lib/files/markdown-table";
import {
  diagramsInSource,
  mermaidBlocks,
  renderOnce,
  renderWithMermaid,
  type MermaidRender,
  type ModalDiagrams,
} from "../lib/files/markdown-mermaid";
import { openWebLink } from "../lib/browser";

export type ViewerImage = { url: string; alt: string };
export type OpenImages = (images: readonly ViewerImage[], index: number, kind?: "diagram") => void;

export const DiagramRenderer = createContext<MermaidRender>(renderWithMermaid);

type Settled = ReadonlyMap<string, { reason: string } | "drawn">;
type FrameState =
  | { status: "loading" }
  | { status: "error"; reason: string; code: string }
  | { status: "drawn"; url: string; name: string; found: ModalDiagrams };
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

type RenderContextValue = {
  base: ImageBase | null;
  failed: ReadonlySet<string>;
  failedCheck?: (url: string) => boolean;
  markFailed: (url: string) => void;
  onOpenImages?: OpenImages;
  onImageSelect?: (element: HTMLElement) => void;
  onLink: (url: string) => void;
  frames: ReadonlyMap<number, FrameState>;
  openDiagram: (state: Extract<FrameState, { status: "drawn" }>) => void;
  imageActivation: "click" | "doubleClick";
  onImageSettled?: () => void;
  inline: boolean;
  windowHeight?: number;
  query?: string | null;
  diagramFrame: "phone" | "pc";
  variant: "comment" | "document";
  tableMode: "pc" | "phone";
  linkMode: "raw" | "label";
  selection?: readonly { from: number; to: number }[];
  hideTableHeader?: boolean;
  tableWidths?: readonly number[];
  orderedListStart?: number;
};

const CellContext = createContext(false);
const OffsetContext = createContext(0);
const defaultOpenImages: OpenImages = () => {};
const RenderContext = createContext<RenderContextValue>({
  base: null,
  failed: new Set(),
  markFailed: () => {},
  onOpenImages: defaultOpenImages,
  onImageSelect: undefined,
  onLink: () => {},
  frames: new Map(),
  openDiagram: () => {},
  imageActivation: "click",
  inline: false,
  diagramFrame: "pc",
  variant: "comment",
  tableMode: "pc",
  linkMode: "label",
  selection: undefined,
  hideTableHeader: false,
  tableWidths: undefined,
  orderedListStart: undefined,
});

export function markdownImageUrl(src: string, base: ImageBase | null): string | null {
  if (/^https?:\/\//i.test(src)) return src;
  return imageUrl(src, base);
}

function withoutNode<T extends { node?: unknown }>(props: T): Omit<T, "node"> {
  const rest = { ...props };
  delete rest.node;
  return rest;
}

type ElementProps = Record<string, unknown> & { node?: unknown; children?: ReactNode };

function highlightedLabel(text: string, query: string | null | undefined): ReactNode {
  if (!query) return text;
  const sensitive = query !== query.toLowerCase();
  const haystack = sensitive ? text : text.toLowerCase();
  const needle = sensitive ? query : query.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (
    let found = haystack.indexOf(needle);
    found >= 0;
    found = haystack.indexOf(needle, found + needle.length)
  ) {
    if (found > cursor) parts.push(text.slice(cursor, found));
    parts.push(
      <mark key={found} className="bg-sel text-inherit">
        {text.slice(found, found + needle.length)}
      </mark>,
    );
    cursor = found + needle.length;
  }
  if (!parts.length) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function MdImage(props: ElementProps) {
  const context = useContext(RenderContext);
  const inCell = useContext(CellContext);
  const rawSourceStart =
    props["data-source-start"] ?? (props as Record<string, unknown>).dataSourceStart;
  const providedStart =
    typeof rawSourceStart === "string" ? Number(rawSourceStart) : rawSourceStart;
  const offsetBase = useContext(OffsetContext);
  const position = (
    props.node as
      | { position?: { start?: { offset?: number }; end?: { offset?: number } } }
      | undefined
  )?.position;
  const sourceStart =
    typeof providedStart === "number"
      ? providedStart
      : position?.start?.offset !== undefined
        ? offsetBase + position.start.offset
        : undefined;
  const sourceEnd =
    position?.end?.offset !== undefined ? offsetBase + position.end.offset : undefined;
  const src = typeof props.src === "string" ? props.src : "";
  const alt = typeof props.alt === "string" ? props.alt : "";
  const url = src ? markdownImageUrl(src, context.base) : null;
  const selected =
    typeof sourceStart === "number" &&
    typeof sourceEnd === "number" &&
    context.selection?.some((range) => range.from < sourceEnd && sourceStart < range.to) === true;
  const alreadyFailed =
    url !== null && (context.failed.has(url) || context.failedCheck?.(url) === true);
  const [state, setState] = useState<"loading" | "loaded" | "missing">(() =>
    alreadyFailed ? "missing" : "loading",
  );
  const onImageSettled = context.onImageSettled;
  useLayoutEffect(() => {
    if (state !== "loading") onImageSettled?.();
  }, [state, onImageSettled]);
  const rest = withoutNode(props);
  delete rest.src;
  delete rest.alt;
  delete rest.children;
  if (context.inline) {
    return <span {...rest}>{highlightedLabel(imageLabel(alt), context.query)}</span>;
  }
  if (url === null) {
    return (
      <span {...rest} className="text-accent">
        {highlightedLabel(imageLabel(alt), context.query)}
      </span>
    );
  }
  if (state === "missing" || alreadyFailed) {
    return (
      <span
        {...rest}
        role="img"
        aria-label={alt}
        className={`md-image-missing${selected ? " md-selected" : ""}`}
      >
        <span>画像が見つかりません</span>
        {alt ? <span> {alt}</span> : null}
      </span>
    );
  }
  const web = /^https?:\/\//i.test(url);
  const open = (event: { preventDefault(): void; currentTarget: HTMLElement }) => {
    event.preventDefault();
    const owner = event.currentTarget.ownerDocument;
    const selection = owner.getSelection();
    if (selection && selection.type === "Range" && !selection.isCollapsed) return;
    const root =
      event.currentTarget.closest(".cm-md-group") ?? event.currentTarget.closest("[data-md-root]");
    if (!root || !context.onOpenImages) return;
    const entries = [...root.querySelectorAll<HTMLElement>("[data-md-image-button]")].flatMap(
      (button) => {
        const target = button.dataset.mdImageUrl;
        if (!target || context.failed.has(target) || context.failedCheck?.(target) === true)
          return [];
        return [{ button, url: target, alt: button.getAttribute("aria-label") ?? "" }];
      },
    );
    const index = entries.findIndex((entry) => entry.button === event.currentTarget);
    if (index >= 0)
      context.onOpenImages(
        entries.map(({ url: target, alt: label }) => ({ url: target, alt: label })),
        index,
      );
  };
  return (
    <button
      type="button"
      {...rest}
      {...(typeof sourceStart === "number" ? { "data-source-start": sourceStart } : {})}
      {...(typeof sourceEnd === "number" ? { "data-source-end": sourceEnd } : {})}
      data-md-image-button=""
      data-md-image-url={url}
      aria-label={alt || "画像"}
      className={`md-image-button ${inCell ? "cm-md-cell-image" : "cm-md-images"}${selected ? " md-selected" : ""}`}
      onClick={
        context.imageActivation === "click"
          ? open
          : (event) => {
              const selection = event.currentTarget.ownerDocument.getSelection();
              if (selection && selection.type === "Range" && !selection.isCollapsed) return;
              context.onImageSelect?.(event.currentTarget);
            }
      }
      onDoubleClick={(event) => {
        if (context.imageActivation === "click") return;
        event.stopPropagation();
        open(event);
      }}
    >
      <img
        src={url}
        alt={alt}
        ref={(element) => {
          if (element && web) element.setAttribute("referrerpolicy", "no-referrer");
        }}
        onLoad={(event) => {
          recordSize(url, event.currentTarget);
          setState("loaded");
        }}
        onError={() => {
          context.markFailed(url);
          setState("missing");
        }}
      />
    </button>
  );
}

function MdLink(props: ElementProps) {
  const context = useContext(RenderContext);
  const href = typeof props.href === "string" ? props.href : "";
  const url = /^https?:\/\//i.test(href) && URL.canParse(href) ? href : null;
  const pressed = useRef<{ id: number; start: number; url: string; stop: () => void } | null>(null);
  const ready = useRef(false);
  const cancel = useCallback(() => {
    pressed.current?.stop();
    pressed.current = null;
    ready.current = false;
  }, []);
  const mounted = useCallback(() => cancel, [cancel]);
  const rest = withoutNode(props);
  delete rest.href;
  delete rest.children;
  if (!url) {
    return (
      <span {...rest} className="md-link-plain">
        {props.children as ReactNode}
      </span>
    );
  }
  if (context.linkMode === "raw") {
    return (
      <span
        {...rest}
        role="link"
        data-md-link={url}
        className="md-link cm-web-link cm-file-link underline"
      >
        {props.children as ReactNode}
      </span>
    );
  }
  const pointsHere = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const owner = event.currentTarget.ownerDocument;
    return (
      !owner.elementFromPoint ||
      event.currentTarget.contains(owner.elementFromPoint(event.clientX, event.clientY))
    );
  };
  return (
    <span
      {...rest}
      ref={mounted}
      role="link"
      data-md-link={url}
      className="md-link cm-web-link cm-file-link underline"
      onPointerDown={(event) => {
        cancel();
        const owner = event.currentTarget.ownerDocument;
        const selection = owner.getSelection();
        if (
          event.button !== 0 ||
          (selection && selection.type === "Range" && !selection.isCollapsed)
        )
          return;
        const listener = () => {
          const current = owner.getSelection();
          if (current && current.type === "Range" && !current.isCollapsed) cancel();
        };
        owner.addEventListener("selectionchange", listener);
        pressed.current = {
          id: event.pointerId,
          start: event.timeStamp,
          url,
          stop: () => owner.removeEventListener("selectionchange", listener),
        };
      }}
      onPointerMove={(event) => {
        if (pressed.current?.id === event.pointerId && !pointsHere(event)) cancel();
      }}
      onPointerCancel={cancel}
      onContextMenu={cancel}
      onPointerUp={(event) => {
        const press = pressed.current;
        cancel();
        if (
          !press ||
          press.id !== event.pointerId ||
          press.url !== url ||
          event.timeStamp - press.start >= 500
        )
          return;
        const selection = event.currentTarget.ownerDocument.getSelection();
        if (selection && selection.type === "Range" && !selection.isCollapsed) return;
        ready.current = pointsHere(event);
      }}
      onClick={(event) => {
        event.preventDefault();
        const tap = ready.current;
        cancel();
        const selection = event.currentTarget.ownerDocument.getSelection();
        if (selection && selection.type === "Range" && !selection.isCollapsed) return;
        if (tap && event.detail <= 1) context.onLink(url);
      }}
    >
      {props.children as ReactNode}
    </span>
  );
}

function MdTableScroller({
  children,
  boxRef,
}: {
  children: ReactNode;
  boxRef?: RefObject<HTMLDivElement | null>;
}) {
  const [edges, setEdges] = useState({ left: false, right: false });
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
    <div ref={boxRef} className="relative min-w-0 max-w-full">
      <div
        ref={observe}
        className="overflow-x-auto md-table-scroll"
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

const CELL_BORDER_X = 1;
const PHONE_CONTENT_CAP_EM = 16;
type TableMetrics = { available: number; fontSize: number; padding: number; border: number };

export function useFontLoadVersion(): number {
  const [version, setVersion] = useState(0);
  useLayoutEffect(() => {
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    if (!fonts || typeof fonts.addEventListener !== "function") return undefined;
    const bump = () => setVersion((value) => value + 1);
    fonts.addEventListener("loadingdone", bump);
    return () => fonts.removeEventListener("loadingdone", bump);
  }, []);
  return version;
}

function MdTable(props: ElementProps) {
  const context = useContext(RenderContext);
  const node = props.node as Element | undefined;
  const rest = withoutNode(props);
  delete rest.children;
  const shared = context.tableWidths;
  const fontVersion = useFontLoadVersion();
  const imageVersion = useSyncExternalStore(subscribeImageSizes, imageSizesVersion);
  const width = useMemo(
    () =>
      typeof document === "undefined"
        ? (text: string) => text.length
        : measureDocumentWidth(document),
    [],
  );
  const boxRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [metrics, setMetrics] = useState<TableMetrics | null>(null);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const read = () => {
      const available = box.clientWidth;
      if (available <= 0) return;
      const table = tableRef.current;
      const tableStyle = table ? getComputedStyle(table) : null;
      const cell = table?.querySelector<HTMLElement>("th, td") ?? table;
      const cellStyle = cell ? getComputedStyle(cell) : null;
      const fallbackFont = context.variant === "document" ? 16 : 14;
      const fontSize = Number.parseFloat(tableStyle?.fontSize ?? "") || fallbackFont;
      const paddingSide = (value: string | undefined) => {
        const parsed = Number.parseFloat(value ?? "");
        return parsed > 0 ? parsed : 13;
      };
      const padding = paddingSide(cellStyle?.paddingLeft) + paddingSide(cellStyle?.paddingRight);
      const borderSide = (value: string | undefined) => {
        const parsed = Number.parseFloat(value ?? "");
        return parsed > 0 ? parsed : CELL_BORDER_X;
      };
      const border =
        borderSide(cellStyle?.borderLeftWidth) + borderSide(cellStyle?.borderRightWidth);
      const next = { available, fontSize, padding, border };
      setMetrics((current) =>
        current &&
        current.available === next.available &&
        current.fontSize === next.fontSize &&
        current.padding === next.padding &&
        current.border === next.border
          ? current
          : next,
      );
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(box);
    return () => observer.disconnect();
  }, [context.variant]);
  const lineFont = metrics?.fontSize ?? (context.variant === "document" ? 16 : 14);
  const rootFont = useMemo(() => {
    if (typeof document === "undefined") return 16;
    return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  }, []);
  const ownContents = useMemo(() => {
    if (!node) return null;
    const fonts = { line: lineFont, root: rootFont };
    return tableContentWidths(hastTableRows(node), width, ({ src, alt }) => {
      const url = src ? markdownImageUrl(src, context.base) : null;
      return tableImageDisplaySize(
        url,
        alt,
        fonts,
        url !== null && (context.failed.has(url) || context.failedCheck?.(url) === true),
      );
    });
  }, [
    node,
    width,
    lineFont,
    rootFont,
    fontVersion,
    imageVersion,
    context.base,
    context.failed,
    context.failedCheck,
  ]);
  const contents = shared?.length ? shared : ownContents;
  const layout = useMemo(() => {
    if (!metrics || !contents?.length || metrics.available <= 0) return null;
    const contentsPx = contents.map((value) => value * metrics.fontSize);
    const cap = context.tableMode === "phone" ? PHONE_CONTENT_CAP_EM * metrics.fontSize : undefined;
    const available = Math.max(0, metrics.available - metrics.border / 2);
    return resolveTableWidths(contentsPx, available, {
      padding: metrics.padding,
      border: metrics.border,
      ...(cap === undefined ? {} : { cap }),
    });
  }, [contents, metrics, context.tableMode]);
  const restStyle =
    typeof rest.style === "object" && rest.style !== null
      ? (rest.style as CSSProperties)
      : undefined;
  const tableStyle =
    layout && metrics
      ? {
          ...restStyle,
          tableLayout: "fixed" as const,
          width: `${layout.width + metrics.border / 2}px`,
        }
      : restStyle;
  return (
    <MdTableScroller boxRef={boxRef}>
      <table {...rest} ref={tableRef} style={tableStyle}>
        <colgroup>
          {layout?.columns.map((column, index) => (
            <col key={index} style={{ width: `${column}px` }} />
          ))}
        </colgroup>
        {props.children as ReactNode}
      </table>
    </MdTableScroller>
  );
}

function MdTableHead(props: ElementProps) {
  const context = useContext(RenderContext);
  if (context.hideTableHeader) return null;
  const rest = withoutNode(props);
  delete rest.children;
  return <thead {...rest}>{props.children as ReactNode}</thead>;
}

const ListDepthContext = createContext(0);

function MdOrderedList(props: ElementProps) {
  const context = useContext(RenderContext);
  const depth = useContext(ListDepthContext);
  const rest = withoutNode(props);
  delete rest.children;
  const start =
    depth === 0 && context.orderedListStart !== undefined
      ? context.orderedListStart
      : (rest.start as number | undefined);
  delete rest.start;
  return (
    <ol {...rest} {...(start === undefined ? {} : { start })}>
      <ListDepthContext.Provider value={depth + 1}>
        {props.children as ReactNode}
      </ListDepthContext.Provider>
    </ol>
  );
}

function MdUnorderedList(props: ElementProps) {
  const depth = useContext(ListDepthContext);
  const rest = withoutNode(props);
  delete rest.children;
  return (
    <ul {...rest}>
      <ListDepthContext.Provider value={depth + 1}>
        {props.children as ReactNode}
      </ListDepthContext.Provider>
    </ul>
  );
}

function MdCell(props: ElementProps) {
  const rest = withoutNode(props);
  delete rest.children;
  const align = typeof rest.align === "string" ? rest.align : undefined;
  delete rest.align;
  const existing = (rest.style ?? {}) as Record<string, unknown>;
  return (
    <td
      {...rest}
      className={["cm-file-table-cell", rest.className].filter(Boolean).join(" ")}
      style={{ textAlign: (align ?? "left") as CSSProperties["textAlign"], ...existing }}
    >
      <CellContext.Provider value={true}>{props.children as ReactNode}</CellContext.Provider>
    </td>
  );
}

function MdHeaderCell(props: ElementProps) {
  const rest = withoutNode(props);
  delete rest.children;
  const align = typeof rest.align === "string" ? rest.align : undefined;
  delete rest.align;
  const existing = (rest.style ?? {}) as Record<string, unknown>;
  return (
    <th
      {...rest}
      className={["cm-file-table-cell", rest.className].filter(Boolean).join(" ")}
      style={{ textAlign: (align ?? "left") as CSSProperties["textAlign"], ...existing }}
    >
      <CellContext.Provider value={true}>{props.children as ReactNode}</CellContext.Provider>
    </th>
  );
}

function diagramImageMaxWidth(url: string, windowHeight?: number): number | undefined {
  if (!windowHeight) return undefined;
  const prefix = "data:image/svg+xml;charset=utf-8,";
  if (!url.startsWith(prefix)) return undefined;
  let svg: string;
  try {
    svg = decodeURIComponent(url.slice(prefix.length));
  } catch {
    return undefined;
  }
  const viewBox = /viewBox="([^"]+)"/
    .exec(svg)?.[1]
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (!viewBox || viewBox.length < 4 || !(viewBox[2] > 0) || !(viewBox[3] > 0)) return undefined;
  const [width, height] = [viewBox[2], viewBox[3]];
  return Math.min(width, ((windowHeight / 2) * width) / height);
}

function MermaidFigure({
  state,
  open,
  attributes,
  windowHeight,
  diagramFrame,
}: {
  state: FrameState;
  open: () => void;
  attributes?: Record<string, unknown>;
  windowHeight?: number;
  diagramFrame: "phone" | "pc";
}) {
  const extra = (attributes?.className as string | string[] | undefined) ?? [];
  const className = [
    "md-mermaid",
    "md-mermaid-frame",
    diagramFrame === "phone" ? "md-mermaid-phone" : "",
    ...(Array.isArray(extra) ? extra.map(String) : typeof extra === "string" ? [extra] : []),
  ]
    .filter(Boolean)
    .join(" ");
  if (state.status === "loading") {
    return (
      <div {...attributes} className={className}>
        Mermaid の図を描いています
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div {...attributes} className={className}>
        <div className="md-mermaid-error">Mermaid の図を描けませんでした: {state.reason}</div>
        <pre className="md-mermaid-source">{state.code}</pre>
      </div>
    );
  }
  const maxWidth = diagramImageMaxWidth(state.url, windowHeight);
  return (
    <div {...attributes} className={className}>
      <button
        type="button"
        aria-label={state.name}
        className="md-mermaid-button"
        onClick={diagramFrame === "phone" ? open : undefined}
        onDoubleClick={(event) => {
          event.stopPropagation();
          open();
        }}
      >
        <img src={state.url} alt="" style={maxWidth ? { maxWidth: `${maxWidth}px` } : undefined} />
      </button>
    </div>
  );
}

function MdPre(props: ElementProps) {
  const context = useContext(RenderContext);
  const offsetBase = useContext(OffsetContext);
  const position = (
    props.node as
      | { position?: { start?: { offset?: number }; end?: { offset?: number } } }
      | undefined
  )?.position;
  const start = typeof props["data-source-start"] === "number" ? props["data-source-start"] : NaN;
  const frame = Number.isFinite(start) ? context.frames.get(start) : undefined;
  const rest = withoutNode(props);
  delete rest.children;
  if (typeof position?.start?.offset === "number")
    rest["data-source-start"] = offsetBase + position.start.offset;
  if (typeof position?.end?.offset === "number")
    rest["data-source-end"] = offsetBase + position.end.offset;
  const blockStart =
    typeof position?.start?.offset === "number"
      ? offsetBase + position.start.offset
      : typeof rest["data-source-start"] === "number"
        ? (rest["data-source-start"] as number)
        : undefined;
  const blockEnd =
    typeof position?.end?.offset === "number"
      ? offsetBase + position.end.offset
      : typeof rest["data-source-end"] === "number"
        ? (rest["data-source-end"] as number)
        : undefined;
  const selecting =
    blockStart !== undefined &&
    blockEnd !== undefined &&
    context.selection?.some((range) => range.from < blockEnd && blockStart < range.to) === true;
  if (frame && !selecting)
    return (
      <MermaidFigure
        state={frame}
        attributes={rest}
        windowHeight={context.windowHeight}
        diagramFrame={context.diagramFrame}
        open={() => {
          if (frame.status === "drawn") context.openDiagram(frame);
        }}
      />
    );
  delete rest["data-quote-line"];
  return (
    <pre {...rest}>
      <PreContext.Provider value={true}>{props.children as ReactNode}</PreContext.Provider>
    </pre>
  );
}

function MdDel(props: ElementProps) {
  const rest = withoutNode(props);
  delete rest.children;
  const existing = rest.className;
  rest.className = [
    "line-through",
    ...(Array.isArray(existing)
      ? existing.map(String)
      : typeof existing === "string"
        ? [existing]
        : []),
  ];
  return <del {...rest}>{props.children as ReactNode}</del>;
}

function MdInput(props: ElementProps) {
  const rest = withoutNode(props);
  delete rest.children;
  return <input {...rest} type="checkbox" disabled readOnly />;
}

const PreContext = createContext(false);

function MdCode(props: ElementProps) {
  const inPre = useContext(PreContext);
  const rest = withoutNode(props);
  delete rest.children;
  const existing = rest.className;
  const classes = [
    inPre ? "cm-file-code-line md-code-block" : "cm-file-inline-code",
    ...(Array.isArray(existing)
      ? existing.map(String)
      : typeof existing === "string" && existing
        ? [existing]
        : []),
  ];
  return (
    <code {...rest} className={classes.join(" ")}>
      {props.children as ReactNode}
    </code>
  );
}

function styled(tag: string, className: string) {
  return function Styled(props: ElementProps) {
    const rest = withoutNode(props);
    delete rest.children;
    const existing = rest.className;
    const classes = [
      className,
      ...(Array.isArray(existing)
        ? existing.map(String)
        : typeof existing === "string" && existing
          ? [existing]
          : []),
    ];
    return createElement(
      tag,
      { ...rest, className: classes.join(" ") },
      props.children as ReactNode,
    );
  };
}

const components = {
  img: MdImage,
  a: MdLink,
  table: MdTable,
  thead: MdTableHead,
  ol: MdOrderedList,
  ul: MdUnorderedList,
  pre: MdPre,
  input: MdInput,
  del: MdDel,
  td: MdCell,
  th: MdHeaderCell,
  code: MdCode,
  strong: styled("strong", "cm-file-strong"),
  em: styled("em", "cm-file-emphasis"),
  h1: styled("h1", "cm-file-heading cm-file-heading-1"),
  h2: styled("h2", "cm-file-heading cm-file-heading-2"),
  h3: styled("h3", "cm-file-heading cm-file-heading-3"),
  h4: styled("h4", "cm-file-heading cm-file-heading-4"),
  h5: styled("h5", "cm-file-heading cm-file-heading-5"),
  h6: styled("h6", "cm-file-heading cm-file-heading-6"),
} as Components;

const InlineSourceContext = createContext<string | null>(null);

function InlineRawBlock(props: ElementProps) {
  const source = useContext(InlineSourceContext);
  const rest = withoutNode(props);
  delete rest.children;
  const position = (
    props.node as
      | { position?: { start?: { offset?: number }; end?: { offset?: number } } }
      | undefined
  )?.position;
  const start = position?.start?.offset;
  const end = position?.end?.offset;
  const raw =
    source !== null && typeof start === "number" && typeof end === "number"
      ? source.slice(start, end)
      : null;
  return <span {...rest}>{raw ?? (props.children as ReactNode)}</span>;
}

const inlineHeading = styled("strong", "cm-file-strong");

const inlineComponents = {
  ...components,
  p: "span",
  h1: inlineHeading,
  h2: inlineHeading,
  h3: inlineHeading,
  h4: inlineHeading,
  h5: inlineHeading,
  h6: inlineHeading,
  blockquote: InlineRawBlock,
  ul: InlineRawBlock,
  ol: InlineRawBlock,
  table: InlineRawBlock,
  pre: InlineRawBlock,
} as Components;

export function highlightLines(
  lines: readonly string[],
  folds: readonly MarkdownFold[],
  states: FoldStates,
): { masked: string; visible: boolean[] } {
  if (!folds.length)
    return { masked: lines.join("\n"), visible: Array.from({ length: lines.length }, () => true) };
  const parts = visibleParts(foldParts(lines.length, folds), states);
  const visible = Array.from({ length: lines.length }, () => false);
  for (const part of parts) {
    if (part.heading) continue;
    for (let line = part.first; line <= part.last; line++) visible[line] = true;
  }
  const masked = lines
    .map((line, index) => (visible[index] ? line : " ".repeat(line.length)))
    .join("\n");
  return { masked, visible };
}

function foldLineOffsets(source: string): number[] {
  const offsets = [0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === "\n") offsets.push(index + 1);
  }
  return offsets;
}

export type MarkdownBodyProps = {
  source: string;
  variant?: "comment" | "document";
  base?: ImageBase | null;
  query?: string | null;
  quoteLine?: (line: number) => number | undefined;
  markOf?: (line: number) => string | undefined;
  folds?: readonly MarkdownFold[];
  headings?: ReadonlyMap<number, MarkdownFold>;
  foldStates?: FoldStates;
  onToggleFold?: (fold: MarkdownFold) => void;
  onOpenImages?: OpenImages;
  onImageSelect?: (element: HTMLElement) => void;
  onLink?: (url: string) => void;
  failed?: ReadonlySet<string>;
  failedCheck?: (url: string) => boolean;
  markFailed?: (url: string) => void;
  onImageSettled?: () => void;
  imageActivation?: "click" | "doubleClick";
  inline?: boolean;
  windowHeight?: number;
  diagramFrame?: "phone" | "pc";
  sourceOffset?: number;
  lineOffset?: number;
  selection?: readonly { from: number; to: number }[];
  cursor?: number | null;
  cursorLine?: number | null;
  flashLines?: ReadonlySet<number>;
  quoteLines?: ReadonlyMap<
    number,
    { part: "head" | "body" | "more"; last: boolean; quoteKind?: string }
  >;
  targetRange?: { from: number; to: number } | null;
  hideTableHeader?: boolean;
  tableWidths?: readonly number[];
  orderedListStart?: number;
  tableMode?: "pc" | "phone";
  linkMode?: "raw" | "label";
  hideActiveLine?: boolean;
  className?: string;
};

export function FoldHeading({
  fold,
  states,
  toggle,
  quoteLine,
  markOf,
  index,
  sourceStart,
  sourceEnd,
  sourceLine,
  highlighted,
  selected,
}: {
  fold: MarkdownFold;
  states: FoldStates;
  toggle?: (fold: MarkdownFold) => void;
  quoteLine?: number;
  markOf?: string;
  index?: number;
  sourceStart?: number;
  sourceEnd?: number;
  sourceLine?: number;
  highlighted?: boolean;
  selected?: boolean;
}) {
  const open = foldOpen(states, fold);
  return (
    <button
      type="button"
      aria-expanded={open}
      data-md-fold-heading=""
      className="md-fold-heading"
      {...(index === undefined ? {} : { "data-md-fold": String(index) })}
      {...(quoteLine === undefined ? {} : { "data-quote-line": quoteLine })}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (event.detail <= 1) toggle?.(fold);
      }}
    >
      {markOf ? (
        <span aria-hidden="true" className="md-fold-mark">
          {markOf}
        </span>
      ) : null}
      <span aria-hidden="true" className="md-fold-triangle">
        {open ? "▾" : "▸"}
      </span>
      <strong
        data-col={fold.column < 0 ? undefined : fold.column}
        {...(sourceStart === undefined ? {} : { "data-source-start": sourceStart })}
        {...(sourceEnd === undefined ? {} : { "data-source-end": sourceEnd })}
        {...(sourceLine === undefined ? {} : { "data-source-line": sourceLine })}
        className={[
          fold.column < 0 ? "select-none" : "md-fold-label",
          highlighted ? "phone-quote-target" : "",
          selected ? "md-selected" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {fold.label}
      </strong>
    </button>
  );
}

function MarkdownFragment({
  source,
  baseOffset,
  lineOffset,
  query,
  quoteLine,
  markOf,
  inline,
  linkMode,
  hideActiveLine,
  selection,
  cursor,
  cursorLine,
  flashLines,
  quoteLines,
  targetRange,
}: {
  source: string;
  baseOffset: number;
  lineOffset: number;
  query?: string | null;
  quoteLine?: (line: number) => number | undefined;
  markOf?: (line: number) => string | undefined;
  inline?: boolean;
  linkMode?: "raw" | "label";
  hideActiveLine?: boolean;
  selection?: readonly { from: number; to: number }[];
  cursor?: number | null;
  cursorLine?: number | null;
  flashLines?: ReadonlySet<number>;
  quoteLines?: ReadonlyMap<
    number,
    { part: "head" | "body" | "more"; last: boolean; quoteKind?: string }
  >;
  targetRange?: { from: number; to: number } | null;
}) {
  const remarkPlugins = useMemo<NonNullable<Options["remarkPlugins"]>>(
    () =>
      [
        remarkGfm,
        remarkDisableAutolinkLiteral,
        remarkCjkEmphasis,
        remarkLiteralDetails,
        ...(linkMode === "raw" ? [remarkRawEmphasis] : []),
      ] as unknown as NonNullable<Options["remarkPlugins"]>,
    [linkMode],
  );
  const rehypePlugins = useMemo<NonNullable<Options["rehypePlugins"]>>(() => {
    const context: AnnotateContext = {
      source,
      baseOffset,
      lineOffset,
      query,
      quoteLine,
      markOf,
      linkMode,
      hideActiveLine,
      plainText: inline,
      selection,
      cursor,
      cursorLine,
      flashLines,
      quoteLines,
      targetRange,
    };
    return [rehypeRaw, [rehypeSanitize, markdownSanitizeSchema], () => rehypeAnnotate(context)];
  }, [
    source,
    baseOffset,
    lineOffset,
    query,
    quoteLine,
    markOf,
    inline,
    linkMode,
    hideActiveLine,
    selection,
    cursor,
    cursorLine,
    flashLines,
    quoteLines,
    targetRange,
  ]);
  return (
    <OffsetContext.Provider value={baseOffset}>
      <InlineSourceContext.Provider value={inline ? source : null}>
        <Markdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          components={inline ? inlineComponents : components}
        >
          {source}
        </Markdown>
      </InlineSourceContext.Provider>
    </OffsetContext.Provider>
  );
}

export const MarkdownBody = memo(function MarkdownBody({
  source,
  variant = "comment",
  base = null,
  query,
  quoteLine,
  markOf,
  folds,
  headings,
  foldStates,
  onToggleFold,
  onOpenImages,
  onImageSelect,
  onLink,
  failed: externalFailed,
  failedCheck,
  markFailed: externalMarkFailed,
  onImageSettled,
  imageActivation = "click",
  inline = false,
  windowHeight,
  diagramFrame = "pc",
  sourceOffset = 0,
  lineOffset = 0,
  selection,
  cursor,
  cursorLine,
  flashLines,
  quoteLines,
  targetRange,
  hideTableHeader,
  tableWidths,
  orderedListStart,
  tableMode = "pc",
  linkMode = "label",
  hideActiveLine = false,
  className,
}: MarkdownBodyProps) {
  const [ownFailed, setOwnFailed] = useState<ReadonlySet<string>>(() => new Set());
  const ownMarkFailed = useCallback((url: string) => {
    setOwnFailed((current) => (current.has(url) ? current : new Set(current).add(url)));
  }, []);
  const failed = externalFailed ?? ownFailed;
  const markFailed = externalMarkFailed ?? ownMarkFailed;
  const render = useContext(DiagramRenderer);
  const lines = useMemo(() => source.split("\n"), [source]);
  const states = foldStates ?? new Map();
  const { masked, visible } = useMemo(
    () => highlightLines(lines, folds ?? [], states),
    [lines, folds, states],
  );
  const offsets = useMemo(() => foldLineOffsets(source), [source]);
  const blocks = useMemo(() => mermaidBlocks(masked), [masked]);
  const codes = blocks.map((block) => block.code);
  useSWR(
    codes.length ? ["markdown-mermaid", render, ...codes] : null,
    async ([, renderer, ...list]) => {
      const result = await drawAll(renderer as MermaidRender, list as string[]);
      onImageSettled?.();
      return result;
    },
    { revalidateOnFocus: false, revalidateOnReconnect: false },
  );
  const settled = useSyncExternalStore(
    subscribeSettled,
    () => settledBy.get(render) ?? noneSettled,
  );
  const frames = useMemo(() => {
    const map = new Map<number, FrameState>();
    for (const block of blocks) {
      const outcome = settled.get(block.code);
      if (outcome === undefined) {
        map.set(sourceOffset + block.from, { status: "loading" });
        continue;
      }
      if (typeof outcome === "object") {
        map.set(sourceOffset + block.from, {
          status: "error",
          reason: outcome.reason,
          code: block.code,
        });
        continue;
      }
      const found = diagramsInSource(masked, render, (item) => item.from === block.from);
      if (found) {
        const name = `図 ${found.index + 1} / ${found.urls.length}`;
        map.set(sourceOffset + block.from, {
          status: "drawn",
          url: found.urls[found.index],
          name,
          found,
        });
      } else {
        map.set(sourceOffset + block.from, { status: "loading" });
      }
    }
    return map;
  }, [blocks, settled, masked, render, sourceOffset]);
  const openDiagram = useCallback(
    (state: Extract<FrameState, { status: "drawn" }>) => {
      const { found } = state;
      const images = found.urls.map((url, index) => ({
        url,
        alt: `図 ${index + 1} / ${found.urls.length}`,
      }));
      onOpenImages?.(images, found.index, "diagram");
    },
    [onOpenImages],
  );
  const context = useMemo<RenderContextValue>(
    () => ({
      base,
      failed,
      failedCheck,
      markFailed,
      onOpenImages,
      onImageSelect,
      onLink: (url) =>
        onLink ? onLink(url) : typeof window !== "undefined" && openWebLink(window, url),
      frames,
      openDiagram,
      imageActivation,
      onImageSettled,
      inline,
      windowHeight,
      query,
      diagramFrame,
      variant,
      tableMode,
      linkMode,
      selection,
      hideTableHeader,
      tableWidths,
      orderedListStart,
    }),
    [
      base,
      failed,
      failedCheck,
      markFailed,
      onOpenImages,
      onImageSelect,
      onLink,
      frames,
      openDiagram,
      imageActivation,
      onImageSettled,
      inline,
      windowHeight,
      query,
      diagramFrame,
      variant,
      tableMode,
      linkMode,
      selection,
      hideTableHeader,
      tableWidths,
      orderedListStart,
    ],
  );
  const foldList = folds ?? [];
  const parts = useMemo(
    () => (foldList.length ? visibleParts(foldParts(lines.length, foldList), states) : []),
    [foldList, lines.length, states],
  );
  const overlapsTarget = (start: number | undefined, end: number | undefined) =>
    Boolean(
      targetRange &&
      start !== undefined &&
      end !== undefined &&
      start < targetRange.to &&
      end > targetRange.from,
    );
  const fragments: ReactNode[] = [];
  if (headings && headings.size) {
    const entries = [...headings.entries()].sort(([left], [right]) => left - right);
    let next = 0;
    for (const [line, fold] of entries) {
      if (line > next) {
        const start = offsets[next];
        const end = line - 1 + 1 < offsets.length ? offsets[line] - 1 : masked.length;
        if (end > start)
          fragments.push(
            <MarkdownFragment
              key={`lines:${next}:${line - 1}`}
              source={masked.slice(start, end)}
              baseOffset={sourceOffset + start}
              lineOffset={lineOffset + next}
              query={query}
              quoteLine={quoteLine}
              markOf={markOf}
              linkMode={linkMode}
              hideActiveLine={hideActiveLine}
              selection={selection}
              cursor={cursor}
              cursorLine={cursorLine}
              flashLines={flashLines}
              quoteLines={quoteLines}
              targetRange={targetRange}
            />,
          );
      }
      const baseOffset = offsets[fold.heading] ?? offsets[line];
      const labelOffset =
        fold.column >= 0 && baseOffset !== undefined ? baseOffset + fold.column : undefined;
      const sourceStart = labelOffset === undefined ? undefined : sourceOffset + labelOffset;
      const sourceEnd =
        labelOffset === undefined ? undefined : sourceOffset + labelOffset + fold.label.length;
      fragments.push(
        <FoldHeading
          key={`fold:${fold.key}`}
          fold={fold}
          states={states}
          toggle={onToggleFold}
          quoteLine={quoteLine?.(lineOffset + line)}
          markOf={markOf?.(lineOffset + line)}
          index={lineOffset + line}
          sourceStart={sourceStart}
          sourceEnd={sourceEnd}
          sourceLine={lineOffset + fold.heading}
          highlighted={overlapsTarget(sourceStart, sourceEnd)}
          selected={
            selection?.some(
              (range) =>
                sourceStart !== undefined &&
                sourceEnd !== undefined &&
                range.from < sourceEnd &&
                sourceStart < range.to,
            ) === true
          }
        />,
      );
      next = line + 1;
    }
    if (next < lines.length) {
      const start = offsets[next];
      fragments.push(
        <MarkdownFragment
          key={`lines:${next}:${lines.length - 1}`}
          source={masked.slice(start)}
          baseOffset={sourceOffset + start}
          lineOffset={lineOffset + next}
          query={query}
          quoteLine={quoteLine}
          markOf={markOf}
          linkMode={linkMode}
          hideActiveLine={hideActiveLine}
          selection={selection}
          cursor={cursor}
          cursorLine={cursorLine}
          flashLines={flashLines}
          quoteLines={quoteLines}
          targetRange={targetRange}
        />,
      );
    }
  } else if (parts.length) {
    for (const part of parts) {
      if (part.heading) {
        const fold = part.heading;
        const line = fold.heading;
        const baseOffset = offsets[fold.heading];
        const labelOffset =
          fold.column >= 0 && baseOffset !== undefined ? baseOffset + fold.column : undefined;
        const sourceStart = labelOffset === undefined ? undefined : sourceOffset + labelOffset;
        const sourceEnd =
          labelOffset === undefined ? undefined : sourceOffset + labelOffset + fold.label.length;
        fragments.push(
          <FoldHeading
            key={`fold:${fold.key}`}
            fold={fold}
            states={states}
            toggle={onToggleFold}
            quoteLine={quoteLine?.(lineOffset + line)}
            markOf={markOf?.(lineOffset + line)}
            index={lineOffset + line}
            sourceStart={sourceStart}
            sourceEnd={sourceEnd}
            sourceLine={lineOffset + fold.heading}
            highlighted={overlapsTarget(sourceStart, sourceEnd)}
            selected={
              selection?.some(
                (range) =>
                  sourceStart !== undefined &&
                  sourceEnd !== undefined &&
                  range.from < sourceEnd &&
                  sourceStart < range.to,
              ) === true
            }
          />,
        );
        continue;
      }
      let last = part.last;
      while (last > part.first && !visible[last]) last--;
      if (last < part.first) continue;
      const start = offsets[part.first];
      const end = last + 1 < offsets.length ? offsets[last + 1] - 1 : masked.length;
      fragments.push(
        <MarkdownFragment
          key={`lines:${part.first}:${part.last}`}
          source={masked.slice(start, end)}
          baseOffset={sourceOffset + start}
          lineOffset={lineOffset + part.first}
          query={query}
          quoteLine={quoteLine}
          markOf={markOf}
          linkMode={linkMode}
          hideActiveLine={hideActiveLine}
          selection={selection}
          cursor={cursor}
          cursorLine={cursorLine}
          flashLines={flashLines}
          quoteLines={quoteLines}
          targetRange={targetRange}
        />,
      );
    }
  } else {
    fragments.push(
      <MarkdownFragment
        key="all"
        source={inline ? masked.replace(/\r\n?|\n/g, " ") : masked}
        baseOffset={sourceOffset}
        lineOffset={lineOffset}
        query={query}
        quoteLine={quoteLine}
        markOf={markOf}
        inline={inline}
        linkMode={linkMode}
        hideActiveLine={hideActiveLine}
        selection={selection}
        cursor={cursor}
        cursorLine={cursorLine}
        flashLines={flashLines}
        quoteLines={quoteLines}
        targetRange={targetRange}
      />,
    );
  }
  const props = {
    ...(inline ? {} : { "data-md-root": "" }),
    className: `markdown-body md-${variant}${inline ? " md-inline" : ""} ${className ?? ""}`.trim(),
  };
  return (
    <RenderContext.Provider value={context}>
      {inline ? <span {...props}>{fragments}</span> : <div {...props}>{fragments}</div>}
    </RenderContext.Provider>
  );
});
