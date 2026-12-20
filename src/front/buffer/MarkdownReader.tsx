import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  MarkdownBody,
  markdownImageUrl,
  useFontLoadVersion,
  type MarkdownBodyProps,
} from "../components/MarkdownBody";
import { decodeSourceText, lineStartsOf } from "../lib/files/markdown-document";
import {
  imageOf,
  imageSizesVersion,
  imageUrl,
  referenceImageTarget,
  referenceImageUrls,
  subscribeImageSizes,
} from "../lib/files/markdown-images";
import { linkParts } from "../lib/files/markdown-ranges";
import {
  measureDocumentWidth,
  tableImageDisplaySize,
  type TableMeasure,
} from "../lib/files/markdown-table";
import type { MarkdownFold } from "../lib/files/markdown-fold";
import {
  chunkLineCount,
  chunkOffsets,
  collectReferenceDefinitions,
  estimateChunkHeight,
  updateMarkdownChunkLayout,
  visibleChunks,
  type MarkdownChunk,
  type MarkdownChunkLayout,
} from "./markdown-viewport";

export type MarkdownReaderHandle = {
  scrollToSource(offset: number): void;
  visibleRange(): { start: number; end: number };
  remeasure(): void;
  resolveHeight(height: number): { source: number; top: number } | null;
};

export type MarkdownReaderProps = MarkdownBodyProps & {
  onReady?: (handle: MarkdownReaderHandle) => void;
  overscan?: number;
  maxLines?: number;
  virtualize?: boolean;
};

type ReaderAnchor = {
  element: HTMLElement;
  key: string;
  start: number;
  end: number;
  top: number;
};

function elementKey(element: HTMLElement): string {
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

function captureAnchor(root: HTMLElement, scroller: HTMLElement): ReaderAnchor | null {
  const scrollRect = scroller.getBoundingClientRect();
  const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-source-start]"));
  let containing: { element: HTMLElement; rect: DOMRect } | null = null;
  let below: { element: HTMLElement; rect: DOMRect } | null = null;
  for (const element of elements) {
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= scrollRect.top + 0.5) continue;
    if (rect.top <= scrollRect.top + 0.5) {
      if (
        !containing ||
        rect.top > containing.rect.top ||
        (rect.top === containing.rect.top && rect.height < containing.rect.height)
      )
        containing = { element, rect };
    } else if (!below || rect.top < below.rect.top) {
      below = { element, rect };
    }
  }
  const best = containing ?? below;
  if (!best) return null;
  const start = Number(best.element.dataset.sourceStart);
  const end = Number(best.element.dataset.sourceEnd);
  if (!Number.isFinite(start)) return null;
  return {
    element: best.element,
    key: elementKey(best.element),
    start,
    end: Number.isFinite(end) ? end : start,
    top: best.rect.top - scrollRect.top,
  };
}

function restoreElement(root: HTMLElement, anchor: ReaderAnchor): HTMLElement | null {
  if (anchor.element.isConnected) return anchor.element;
  const elements = Array.from(root.querySelectorAll<HTMLElement>("[data-source-start]"));
  return (
    elements.find(
      (element) =>
        elementKey(element) === anchor.key &&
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

function chunkSource(
  chunk: MarkdownChunk,
  source: string,
): { text: string; sourceOffset: number; lineOffset: number } {
  if (chunk.kind === "code" && chunk.fence && chunk.text !== undefined) {
    const opening = `${chunk.fence.marker}${chunk.fence.info}\n`;
    return {
      text: `${opening}${chunk.text}\n${chunk.fence.marker}`,
      sourceOffset: (chunk.contentFrom ?? chunk.from) - opening.length,
      lineOffset: chunk.firstLine - 1,
    };
  }
  if (chunk.prefix) {
    const prefixLines = chunk.prefix.split("\n").length - 1;
    return {
      text: `${chunk.prefix}${source.slice(chunk.from, chunk.to)}`,
      sourceOffset: chunk.from - chunk.prefix.length,
      lineOffset: chunk.firstLine - prefixLines,
    };
  }
  return {
    text: source.slice(chunk.from, chunk.to),
    sourceOffset: chunk.from,
    lineOffset: chunk.firstLine,
  };
}

export function MarkdownReader({
  source,
  onReady,
  overscan = 400,
  maxLines,
  virtualize = true,
  folds,
  headings,
  sourceBase = 0,
  lineBase = 0,
  tailFollowing = false,
  ...body
}: MarkdownReaderProps & { sourceBase?: number; lineBase?: number; tailFollowing?: boolean }) {
  const tailFollowingRef = useRef(false);
  tailFollowingRef.current = tailFollowing;
  const foldList = useMemo(
    () => folds ?? (headings && headings.size ? [...headings.values()] : undefined),
    [folds, headings],
  );
  const definitions = useMemo(() => collectReferenceDefinitions(source), [source]);
  const references = useMemo(() => referenceImageUrls(definitions), [definitions]);
  const whole = !virtualize;
  const fontVersion = useFontLoadVersion();
  const imageVersion = useSyncExternalStore(subscribeImageSizes, imageSizesVersion);
  const failedRef = useRef<Set<string>>(new Set());
  const [failureVersion, setFailureVersion] = useState(0);
  const handleMarkFailed = useCallback(
    (url: string) => {
      if (!failedRef.current.has(url)) {
        failedRef.current.add(url);
        setFailureVersion((value) => value + 1);
      }
      body.markFailed?.(url);
    },
    [body.markFailed],
  );
  const failedCheck = useCallback(
    (url: string) =>
      failedRef.current.has(url) ||
      body.failed?.has(url) === true ||
      body.failedCheck?.(url) === true,
    [body.failed, body.failedCheck],
  );
  const linkMode = body.linkMode === "raw" ? "raw" : "label";
  const tableVersion = source.includes("|")
    ? `${body.variant ?? "comment"}:${linkMode}:${fontVersion}:${imageVersion}:${failureVersion}`
    : "";
  const measureWidth = useMemo(() => measureDocumentWidth(document), []);
  const tableMeasure = useMemo<TableMeasure>(() => {
    const line = body.variant === "document" ? 16 : 14;
    const root =
      (typeof document !== "undefined" &&
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) ||
      16;
    const fonts = { line, root };
    const base = body.base ?? null;
    return {
      width: measureWidth,
      linkMode,
      image: ({ src, alt }) =>
        tableImageDisplaySize(src || null, alt, fonts, src !== "" && failedCheck(src)),
      resolveImage: (image, slice) => {
        const { alt, url } = imageOf(image, slice, base);
        const decodedAlt = decodeSourceText(alt).text;
        if (url !== null) return { src: url, alt: decodedAlt };
        if (linkParts(image).destination) return { src: "", alt: decodedAlt };
        const target = referenceImageTarget(image, slice, references);
        if (target === null) return null;
        return { src: imageUrl(target, base) ?? "", alt: decodedAlt };
      },
      resolveHtmlImage: (src, alt) => ({
        src: src ? (markdownImageUrl(src, base) ?? "") : "",
        alt,
      }),
    };
  }, [measureWidth, references, body.variant, body.base, linkMode, failedCheck]);
  const chunksCache = useRef<MarkdownChunkLayout | null>(null);
  const chunks = useMemo(() => {
    if (whole) return [];
    const layout = updateMarkdownChunkLayout(chunksCache.current, source, {
      maxLines,
      folds: foldList,
      definitions,
      tableMeasure,
      tableVersion,
    });
    chunksCache.current = layout;
    return layout.chunks;
  }, [whole, source, maxLines, foldList, definitions, tableMeasure, tableVersion]);
  const heights = useRef(new Map<string, number>());
  const [measured, setMeasured] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onImageSettledRef = useRef(body.onImageSettled);
  onImageSettledRef.current = body.onImageSettled;
  const handleSettled = useCallback(() => {
    setMeasured((value) => value + 1);
    onImageSettledRef.current?.();
  }, []);
  const anchorRef = useRef<ReaderAnchor | null>(null);
  const pendingAnchorRef = useRef<ReaderAnchor | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);
  const programmaticScroll = useRef<number | null>(null);
  const heightList = useMemo(
    () =>
      chunks.map((chunk) => {
        void measured;
        return heights.current.get(chunk.id) ?? estimateChunkHeight(chunk);
      }),
    [chunks, measured],
  );
  const visible = useMemo(
    () => visibleChunks(chunks, heightList, scrollTop, viewport, overscan),
    [chunks, heightList, scrollTop, viewport, overscan],
  );
  const measure = useCallback((chunk: MarkdownChunk, element: HTMLElement | null) => {
    if (!element) return;
    const height = element.getBoundingClientRect().height;
    if (height > 0 && Math.abs((heights.current.get(chunk.id) ?? 0) - height) > 0.5) {
      if (!tailFollowingRef.current && !pendingAnchorRef.current)
        pendingAnchorRef.current = anchorRef.current;
      heights.current.set(chunk.id, height);
      setMeasured((value) => value + 1);
    }
  }, []);
  const observeViewport = useCallback((element: HTMLDivElement | null) => {
    if (!element) return undefined;
    const ancestor = element.closest<HTMLElement>(".html-buffer-scroll");
    if (ancestor) {
      const update = () => {
        const ancestorRect = ancestor.getBoundingClientRect();
        const readerRect = element.getBoundingClientRect();
        const hasLayout =
          ancestorRect.height !== 0 ||
          readerRect.height !== 0 ||
          ancestorRect.top !== 0 ||
          readerRect.top !== 0;
        if (!hasLayout && programmaticScroll.current !== null) {
          setScrollTop(programmaticScroll.current);
          return;
        }
        const readerTop = readerRect.top - ancestorRect.top + ancestor.scrollTop;
        setScrollTop(ancestor.scrollTop - readerTop);
        setViewport(ancestor.clientHeight || 600);
        if (tailFollowingRef.current) return;
        const anchor = captureAnchor(element, ancestor);
        if (anchor) anchorRef.current = anchor;
      };
      update();
      ancestor.addEventListener("scroll", update, { passive: true });
      const observer = new ResizeObserver(update);
      observer.observe(ancestor);
      observer.observe(element);
      return () => {
        ancestor.removeEventListener("scroll", update);
        observer.disconnect();
      };
    }
    const resize = () => {
      setViewport(element.clientHeight || 600);
      if (tailFollowingRef.current) return;
      const anchor = captureAnchor(element, element);
      if (anchor) anchorRef.current = anchor;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    if (tailFollowingRef.current) return;
    const root = rootRef.current;
    if (!root) return;
    const scroller = root.closest<HTMLElement>(".html-buffer-scroll") ?? root;
    const element = restoreElement(root, anchor);
    if (!element) return;
    const scrollRect = scroller.getBoundingClientRect();
    const current = element.getBoundingClientRect().top - scrollRect.top;
    const delta = current - anchor.top;
    if (delta !== 0) {
      if (scroller === root) {
        root.scrollTop += delta;
        setScrollTop(root.scrollTop);
      } else {
        scroller.scrollTop += delta;
      }
    }
    anchorRef.current = { ...anchor, element, top: anchor.top };
  }, [measured]);
  useLayoutEffect(() => {
    if (pendingAnchorRef.current || tailFollowingRef.current) return;
    const root = rootRef.current;
    if (!root) return;
    const scroller = root.closest<HTMLElement>(".html-buffer-scroll") ?? root;
    const anchor = captureAnchor(root, scroller);
    if (anchor) anchorRef.current = anchor;
  }, [chunks, measured, visible.start, visible.end]);
  const handle = useMemo<MarkdownReaderHandle>(
    () => ({
      scrollToSource(absolute: number) {
        if (whole) return;
        const offset = Math.max(0, absolute - sourceBase);
        let index = chunks.findIndex((chunk) => chunk.from <= offset && offset <= chunk.to);
        if (index < 0) index = chunks.findLastIndex((chunk) => chunk.from <= offset);
        if (index < 0) index = 0;
        const offsets = chunkOffsets(chunks, heightList);
        const next = Math.max(0, (offsets[index] ?? 0) - 32);
        const element = scrollRef.current;
        const ancestor = element?.closest<HTMLElement>(".html-buffer-scroll");
        if (element && ancestor) {
          const readerTop =
            element.getBoundingClientRect().top -
            ancestor.getBoundingClientRect().top +
            ancestor.scrollTop;
          programmaticScroll.current = next;
          setScrollTop(next);
          ancestor.scrollTop = readerTop + next;
          return;
        }
        setScrollTop(next);
        if (element) element.scrollTop = next;
      },
      visibleRange: () => ({ start: visible.start, end: visible.end }),
      remeasure: () => setMeasured((value) => value + 1),
      resolveHeight(height: number) {
        if (whole || !chunks.length) return null;
        const offsets = chunkOffsets(chunks, heightList);
        const total = offsets[offsets.length - 1] ?? 0;
        const clamped = Math.max(0, Math.min(Math.max(0, total - 0.001), height));
        let index = 0;
        while (index < chunks.length - 1 && offsets[index + 1] <= clamped) index++;
        const chunk = chunks[index];
        const lineCount = Math.max(1, chunkLineCount(chunk));
        const estimated = heightList[index] ?? estimateChunkHeight(chunk);
        const within = Math.max(0, clamped - (offsets[index] ?? 0));
        const lineInChunk = Math.max(
          0,
          Math.min(lineCount - 1, Math.floor((within / Math.max(1, estimated)) * lineCount)),
        );
        const line = chunk.firstLine + lineInChunk;
        const starts = lineStartsOf(source);
        const sourceOffset = starts[line] ?? chunk.from;
        const lineHeight = estimated / lineCount;
        return {
          source: sourceBase + sourceOffset,
          top: (offsets[index] ?? 0) + lineInChunk * lineHeight,
        };
      },
    }),
    [whole, chunks, heightList, visible, sourceBase, source],
  );
  useLayoutEffect(() => {
    onReady?.(handle);
  }, [onReady, handle]);
  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    (element as unknown as { __markdownReader?: MarkdownReaderHandle }).__markdownReader = handle;
    return () => {
      delete (element as unknown as { __markdownReader?: MarkdownReaderHandle }).__markdownReader;
    };
  }, [handle]);
  let content: ReactNode;
  if (whole) {
    content = (
      <MarkdownBody
        source={source}
        folds={folds}
        headings={headings}
        sourceOffset={sourceBase}
        lineOffset={lineBase}
        {...body}
      />
    );
  } else {
    const definitionPrefix = definitions ? `${definitions}\n\n` : "";
    const definitionLines = definitionPrefix ? definitionPrefix.split("\n").length - 1 : 0;
    const shown: ReactNode[] = [];
    if (visible.top > 0)
      shown.push(
        <div key="top-spacer" aria-hidden="true" style={{ height: `${visible.top}px` }} />,
      );
    for (let index = visible.start; index < visible.end; index++) {
      const chunk = chunks[index];
      const part = chunkSource(chunk, source);
      const firstCursorLine = lineBase + chunk.firstLine;
      const lastCursorLine = lineBase + chunk.lastLine;
      const chunkFolds = chunk.folds;
      const onToggleFold = body.onToggleFold
        ? (fold: MarkdownFold) => {
            body.onToggleFold?.({
              ...fold,
              start: fold.start + chunk.firstLine,
              heading: fold.heading + chunk.firstLine,
              end: fold.end + chunk.firstLine,
            });
          }
        : undefined;
      shown.push(
        <div
          key={chunk.id}
          data-chunk={index}
          data-source-start={sourceBase + chunk.from}
          data-source-end={sourceBase + chunk.to}
          ref={(element) => measure(chunk, element)}
        >
          <MarkdownBody
            source={`${definitionPrefix}${part.text}`}
            sourceOffset={sourceBase + part.sourceOffset - definitionPrefix.length}
            lineOffset={lineBase + part.lineOffset - definitionLines}
            {...body}
            failedCheck={failedCheck}
            markFailed={handleMarkFailed}
            onImageSettled={handleSettled}
            {...(chunkFolds ? { folds: chunkFolds, onToggleFold } : {})}
            {...(chunk.hideTableHeader ? { hideTableHeader: true } : {})}
            {...(chunk.tableWidths ? { tableWidths: chunk.tableWidths } : {})}
            {...(chunk.orderedStart !== undefined ? { orderedListStart: chunk.orderedStart } : {})}
            cursorLine={
              body.cursorLine !== undefined &&
              body.cursorLine !== null &&
              body.cursorLine >= firstCursorLine &&
              body.cursorLine <= lastCursorLine
                ? body.cursorLine
                : null
            }
          />
        </div>,
      );
    }
    if (visible.bottom > 0)
      shown.push(
        <div key="bottom-spacer" aria-hidden="true" style={{ height: `${visible.bottom}px` }} />,
      );
    content = shown;
  }
  return (
    <div
      ref={(element) => {
        scrollRef.current = element;
        rootRef.current = element;
        return observeViewport(element);
      }}
      data-markdown-reader=""
      data-reader-start={sourceBase}
      data-reader-end={sourceBase + source.length}
      data-reader-virtual={whole ? undefined : ""}
      className="min-h-0 flex-1 overflow-y-auto"
      style={whole ? undefined : { position: "relative" }}
      onScroll={
        whole
          ? undefined
          : (event) => {
              if (!event.currentTarget.closest(".html-buffer-scroll"))
                setScrollTop(event.currentTarget.scrollTop);
            }
      }
    >
      {content}
    </div>
  );
}
