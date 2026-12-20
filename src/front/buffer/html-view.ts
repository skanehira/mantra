import {
  EditorSelection,
  EditorState,
  findClusterBreak,
  StateEffect,
  type Text as DocText,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { CodeMirror } from "@replit/codemirror-vim";

export type HtmlViewListener = () => void;

export type HtmlSnapshot = { topLine: number; offset: number };

export type HtmlView = {
  state: EditorState;
  cm: CodeMirror | null;
  dom: HTMLElement;
  contentDOM: HTMLElement;
  scrollDOM: HTMLElement;
  defaultLineHeight: number;
  readonly hasFocus: boolean;
  dispatch(
    spec: TransactionSpec | readonly TransactionSpec[],
    options?: { scrollIntoView?: boolean },
  ): Transaction;
  focus(): void;
  posAtDOM(element: Node): number;
  lineBlockAtHeight(height: number): { from: number };
  scrollSnapshot(): unknown;
  requestMeasure<T>(request: {
    key?: unknown;
    read(view: HtmlView): T;
    write(value: T, view: HtmlView): void;
  }): void;
  coordsAtPos(pos: number): { left: number; right: number; top: number; bottom: number } | null;
  posAtCoords(coords: { x: number; y: number }): number;
  moveVertically(start: { head: number }, forward: boolean, pixels?: number): { head: number };
  measure(): void;
  subscribe(listener: HtmlViewListener): () => void;
  snapshot(): number;
  attach(cm: CodeMirror): void;
  setDialogHost(element: HTMLElement | null): void;
  setScrollHandler(handler: HtmlScrollHandler | null): void;
  setTopLineResolver(resolver: TopLineResolver | null): void;
  setPendingScroll(target: { pos: number; y: "nearest" | "start" } | null): void;
  takePendingScroll(): { pos: number; y: "nearest" | "start" } | null;
  syncDialog(): void;
  scrollToTopLine(topLine: number): void;
};

export type HtmlScrollHandler = (pos: number, y: "nearest" | "start") => void;
export type TopLineResolver = (height: number) => { from: number; top?: number } | null;
export type TopLine = { from: number; line: number; top: number };

const CONTENT_WRAPPER_SELECTOR =
  ".cm-md-group, [data-chunk], [data-markdown-reader], [data-md-root]";
const LINE_ELEMENT_SELECTOR = "[data-source-line], [data-line]";

function isLineElement(element: HTMLElement): boolean {
  if (element.matches(CONTENT_WRAPPER_SELECTOR)) return false;
  if (element.dataset.line !== undefined && !element.classList.contains("cm-line")) return false;
  return true;
}

function docLineElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(LINE_ELEMENT_SELECTOR)).filter(
    isLineElement,
  );
}

function elementLineIndex(element: HTMLElement, doc: DocText): number | null {
  const sourceLine = element.dataset.sourceLine;
  if (sourceLine !== undefined && sourceLine !== "") {
    const line = Number(sourceLine);
    if (Number.isInteger(line) && line >= 0 && line < doc.lines) return line;
  }
  const lineAttr = element.dataset.line;
  if (lineAttr !== undefined && lineAttr !== "") {
    const line = Number(lineAttr);
    if (Number.isInteger(line) && line >= 0 && line < doc.lines) return line;
  }
  const start = Number(element.dataset.sourceStart);
  if (Number.isFinite(start) && start >= 0 && start <= doc.length) {
    return doc.lineAt(start).number - 1;
  }
  return null;
}

export function resolveTopLineFromDom(
  root: HTMLElement,
  scroll: HTMLElement,
  doc: DocText,
  height: number,
): TopLine | null {
  const scrollRect = scroll.getBoundingClientRect();
  const liveTop = scroll.scrollTop;
  let containing: (TopLine & { height: number }) | null = null;
  let below: (TopLine & { height: number }) | null = null;
  for (const [line, extent] of renderedLineExtents(root, doc)) {
    if (extent.bottom <= extent.top) continue;
    const top = extent.top - scrollRect.top + liveTop;
    const bottom = extent.bottom - scrollRect.top + liveTop;
    const lineHeight = extent.height > 0 ? extent.height : bottom - top;
    const candidate = { from: doc.line(line + 1).from, line, top, height: lineHeight };
    if (top <= height && height < bottom) {
      if (
        !containing ||
        top > containing.top ||
        (top === containing.top && lineHeight < containing.height)
      )
        containing = candidate;
    } else if (top > height) {
      if (!below || top < below.top || (top === below.top && lineHeight < below.height))
        below = candidate;
    }
  }
  const best = containing ?? below;
  return best ? { from: best.from, line: best.line, top: best.top } : null;
}

export type DisplayRowBox = { top: number; bottom: number; left: number; right: number };

export function lineRendered(root: HTMLElement, doc: DocText, line: number): boolean {
  return docLineElements(root).some((element) => elementLineIndex(element, doc) === line);
}

export function lineDisplayRows(root: HTMLElement, doc: DocText, line: number): DisplayRowBox[] {
  const elements = docLineElements(root).filter(
    (element) => elementLineIndex(element, doc) === line,
  );
  if (!elements.length) return [];
  const inline = elements.filter((element) => element.dataset.sourceLine !== undefined);
  const chosen = inline.length ? inline : elements;
  const fragments: DisplayRowBox[] = [];
  for (const element of chosen) {
    for (const box of lineFragments(element)) {
      if (box.width === 0 && box.height === 0) continue;
      if (box.height <= 0) continue;
      fragments.push({ top: box.top, bottom: box.bottom, left: box.left, right: box.right });
    }
  }
  if (!fragments.length) return [];
  fragments.sort((left, right) => left.top - right.top || left.left - right.left);
  type Row = DisplayRowBox & { centerSum: number; count: number };
  const rows: Row[] = [];
  for (const fragment of fragments) {
    const height = fragment.bottom - fragment.top;
    const center = (fragment.top + fragment.bottom) / 2;
    let best: Row | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const row of rows) {
      const rowHeight = row.bottom - row.top;
      const tolerance = Math.max(2, Math.min(height, rowHeight) * 0.5);
      const distance = Math.abs(center - row.centerSum / row.count);
      if (distance <= tolerance && distance < bestDistance) {
        best = row;
        bestDistance = distance;
      }
    }
    if (best) {
      const top = Math.min(best.top, fragment.top);
      const bottom = Math.max(best.bottom, fragment.bottom);
      const tolerance = Math.max(2, Math.min(height, best.bottom - best.top) * 0.5);
      if (bottom - top < Math.max(best.bottom - best.top, height) + tolerance) {
        best.top = top;
        best.bottom = bottom;
      }
      best.left = Math.min(best.left, fragment.left);
      best.right = Math.max(best.right, fragment.right);
      best.centerSum += center;
      best.count += 1;
    } else {
      rows.push({ ...fragment, centerSum: center, count: 1 });
    }
  }
  rows.sort((left, right) => left.top - right.top);
  return rows.map(({ top, bottom, left, right }) => ({ top, bottom, left, right }));
}

function caretPositionOnDocument(
  owner: Document,
  x: number,
  y: number,
): { node: Node; offset: number } | null {
  const document = owner as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof document.caretRangeFromPoint === "function") {
    const range = document.caretRangeFromPoint(x, y);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  if (typeof document.caretPositionFromPoint === "function") {
    const position = document.caretPositionFromPoint(x, y);
    if (position) return { node: position.offsetNode, offset: position.offset };
  }
  return null;
}

function offsetWithin(element: HTMLElement, node: Node, offset: number): number | null {
  if (node !== element && !element.contains(node)) return null;
  try {
    const range = element.ownerDocument.createRange();
    range.setStart(element, 0);
    range.setEnd(node, offset);
    return range.toString().length;
  } catch {
    return null;
  }
}

export function linePositionAtPoint(
  root: HTMLElement,
  line: number,
  row: DisplayRowBox,
  x: number,
): number | null {
  if (row.bottom <= row.top || row.right <= row.left) return null;
  const clampedX = Math.max(row.left + 0.5, Math.min(row.right - 0.5, x));
  const y = (row.top + row.bottom) / 2;
  const caret = caretPositionOnDocument(root.ownerDocument, clampedX, y);
  if (!caret) return null;
  const parent =
    caret.node.nodeType === Node.TEXT_NODE
      ? caret.node.parentElement
      : (caret.node as HTMLElement | null);
  const element = parent?.closest<HTMLElement>(
    "[data-source-line][data-source-start][data-source-end]",
  );
  if (!element || !root.contains(element)) return null;
  if (Number(element.dataset.sourceLine) !== line) return null;
  const start = Number(element.dataset.sourceStart);
  const end = Number(element.dataset.sourceEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const offset = offsetWithin(element, caret.node, caret.offset);
  if (offset === null) return null;
  const length = element.textContent?.length ?? 0;
  if (length === end - start) return start + Math.max(0, Math.min(length, offset));
  if (length <= 0) return start;
  return start + Math.round((offset / length) * (end - start));
}

export function findLineElement(root: HTMLElement, doc: DocText, line: number): HTMLElement | null {
  if (line < 0 || line >= doc.lines) return null;
  const from = doc.line(line + 1).from;
  const to = doc.line(line + 1).to;
  const elements = docLineElements(root);
  const exact = elements.find((element) => {
    const value = element.dataset.line ?? element.dataset.sourceLine;
    return value !== undefined && value !== "" && Number(value) === line;
  });
  if (exact) return exact;
  const starting = elements.filter((element) => {
    const start = Number(element.dataset.sourceStart);
    return Number.isFinite(start) && start >= from && start <= to;
  });
  if (starting.length) {
    return starting.reduce((best, element) => {
      const bestStart = Number(best.dataset.sourceStart);
      const start = Number(element.dataset.sourceStart);
      if (start !== bestStart) return start < bestStart ? element : best;
      return best.contains(element) ? element : best;
    });
  }
  return (
    elements.find((element) => {
      const start = Number(element.dataset.sourceStart);
      const end = Number(element.dataset.sourceEnd);
      return Number.isFinite(start) && Number.isFinite(end) && start <= from && from <= end;
    }) ?? null
  );
}

export const htmlScrollSnapshot = StateEffect.define<HtmlSnapshot>();

function asEffects(effects: unknown): StateEffect<unknown>[] {
  if (!effects) return [];
  if (Array.isArray(effects)) return effects as StateEffect<unknown>[];
  return [effects as StateEffect<unknown>];
}

function lineOf(doc: DocText, pos: number) {
  return doc.lineAt(Math.max(0, Math.min(pos, doc.length)));
}

function spanElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-source-start]"));
}

function sourceStart(element: HTMLElement): number | null {
  const value = Number(element.dataset.sourceStart);
  return Number.isFinite(value) ? value : null;
}

function sourceEnd(element: HTMLElement): number | null {
  const value = Number(element.dataset.sourceEnd);
  return Number.isFinite(value) ? value : null;
}

function textNodeAt(
  root: HTMLElement,
  pos: number,
): { node: Text; offset: number; start: number } | null {
  const candidates = spanElements(root).flatMap((element) => {
    const start = sourceStart(element);
    const end = sourceEnd(element);
    if (start === null || end === null) return [];
    if (pos < start || pos > end) return [];
    const width = end - start;
    const length = element.textContent?.length ?? 0;
    const depth = (() => {
      let depth = 0;
      for (let node: HTMLElement | null = element; node; node = node.parentElement) depth++;
      return depth;
    })();
    return [{ element, start, end, width, length, depth, exact: length === width }];
  });
  candidates.sort((left, right) => {
    const leftContain = left.start <= pos && pos < left.end ? 0 : 1;
    const rightContain = right.start <= pos && pos < right.end ? 0 : 1;
    if (leftContain !== rightContain) return leftContain - rightContain;
    if (left.exact !== right.exact) return left.exact ? -1 : 1;
    return right.depth - left.depth;
  });
  for (const candidate of candidates) {
    const { element, start, end, length, width } = candidate;
    let offset = Math.max(0, Math.min(pos - start, length));
    if (!candidate.exact && width > 0 && length > 0) {
      offset = Math.round(((pos - start) / width) * length);
    }
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let remaining = offset;
    let selected: globalThis.Text | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as unknown as globalThis.Text;
      if (remaining <= text.data.length) {
        selected = text;
        break;
      }
      remaining -= text.data.length;
    }
    if (!selected) {
      const last = element.lastChild;
      if (last && last.nodeType === Node.TEXT_NODE) {
        selected = last as unknown as globalThis.Text;
        remaining = selected.data.length;
      } else if (!element.firstChild) {
        const text = element.ownerDocument.createTextNode("");
        element.appendChild(text);
        selected = text;
        remaining = 0;
      }
    }
    if (selected) {
      if (pos === end && start === end) remaining = selected.data.length;
      return {
        node: selected,
        offset: Math.max(0, Math.min(remaining, selected.data.length)),
        start,
      };
    }
  }
  return null;
}

export function createHtmlView(
  dom: HTMLElement,
  contentDOM: HTMLElement,
  scrollDOM: HTMLElement,
  state: EditorState,
  { defaultLineHeight = 22 }: { defaultLineHeight?: number } = {},
): HtmlView {
  let current = state;
  let version = 0;
  const listeners = new Set<HtmlViewListener>();
  let scrollHandler: HtmlScrollHandler | null = null;
  let topLineResolver: TopLineResolver | null = null;
  let pendingScroll: { pos: number; y: "nearest" | "start" } | null = null;
  let dialogHost: HTMLElement | null = null;
  const lineTop = (line: number): number | undefined => {
    const element = findLineElement(contentDOM, current.doc, line);
    if (!element) return undefined;
    return (
      element.getBoundingClientRect().top -
      scrollDOM.getBoundingClientRect().top +
      scrollDOM.scrollTop
    );
  };
  const resolveLineAtHeight = (height: number): TopLine => {
    const resolved = topLineResolver?.(height);
    if (resolved) {
      const clamped = Math.max(0, Math.min(resolved.from, current.doc.length));
      const line = current.doc.lineAt(clamped);
      const top = resolved.top ?? lineTop(line.number - 1) ?? (line.number - 1) * defaultLineHeight;
      return { from: line.from, line: line.number - 1, top };
    }
    const dom = resolveTopLineFromDom(contentDOM, scrollDOM, current.doc, height);
    if (dom) return dom;
    const last = Math.max(0, current.doc.lines - 1);
    const index = Math.max(0, Math.min(last, Math.floor(height / Math.max(1, defaultLineHeight))));
    const line = current.doc.line(index + 1);
    return { from: line.from, line: index, top: index * defaultLineHeight };
  };

  const view: HtmlView = {
    get state() {
      return current;
    },
    set state(value: EditorState) {
      current = value;
    },
    cm: null,
    dom,
    contentDOM,
    scrollDOM,
    defaultLineHeight,
    get hasFocus() {
      return dom.ownerDocument.activeElement === contentDOM;
    },
    dispatch(spec, _options) {
      const startState = current;
      const specs = Array.isArray(spec) ? (spec as TransactionSpec[]) : [spec as TransactionSpec];
      const tr = startState.update(...specs);
      current = tr.state;
      const selectionSet =
        tr.selection !== undefined || !tr.startState.selection.eq(tr.newSelection);
      const cm = view.cm;
      if (cm) {
        if (tr.docChanged) cm.onChange({ changes: tr.changes, transactions: [tr] } as never);
        if (selectionSet) cm.onSelectionChange();
        if (cm.curOp && !cm.curOp.isVimOp) cm.onBeforeEndOperation();
      }
      let scrollTarget: { pos: number; y: "nearest" | "start" } | null = null;
      let snapshot: HtmlSnapshot | null = null;
      const effects = specs.flatMap((item) => asEffects(item.effects));
      for (const effect of effects) {
        const value = effect.value as
          | { range?: { head?: number; main?: { head: number } }; y?: string }
          | undefined;
        if (effect.is(htmlScrollSnapshot)) snapshot = effect.value as HtmlSnapshot;
        else if (
          value &&
          typeof value === "object" &&
          value.range &&
          typeof value.range === "object"
        ) {
          const head =
            typeof value.range.head === "number"
              ? value.range.head
              : typeof value.range.main?.head === "number"
                ? value.range.main.head
                : undefined;
          if (head !== undefined)
            scrollTarget = { pos: head, y: value.y === "start" ? "start" : "nearest" };
        }
      }
      if (specs.some((item) => item.scrollIntoView)) {
        scrollTarget = { pos: tr.state.selection.main.head, y: "nearest" };
      }
      if (snapshot) {
        requestAnimationFrame(() => {
          view.scrollToTopLine(snapshot!.topLine);
          scrollDOM.scrollTop += snapshot!.offset;
        });
      }
      if (scrollTarget) {
        pendingScroll = scrollTarget;
        if (scrollHandler) scrollHandler(scrollTarget.pos, scrollTarget.y);
      }
      version += 1;
      for (const listener of listeners) listener();
      return tr;
    },
    focus() {
      contentDOM.focus({ preventScroll: true });
    },
    posAtDOM(element) {
      if (element === contentDOM) return 0;
      let node: Element | null =
        element.nodeType === Node.ELEMENT_NODE ? (element as Element) : element.parentElement;
      const sourceNode = node?.closest<HTMLElement>("[data-source-start]");
      if (sourceNode && contentDOM.contains(sourceNode)) {
        const start = sourceStart(sourceNode);
        if (start !== null) {
          if (sourceNode.dataset.line !== undefined) return start;
          const end = sourceEnd(sourceNode);
          if (end !== null && start <= end) return start;
        }
      }
      const lineNode = node?.closest<HTMLElement>("[data-line]");
      if (lineNode && contentDOM.contains(lineNode)) {
        const index = Number(lineNode.dataset.line);
        if (Number.isFinite(index) && index >= 0 && index < current.doc.lines) {
          return current.doc.line(index + 1).from;
        }
      }
      const rect = (element as HTMLElement).getBoundingClientRect?.();
      if (rect && typeof document.elementFromPoint === "function") {
        const found = document.elementFromPoint(rect.left + 1, rect.top + 1);
        const span = found?.closest<HTMLElement>("[data-source-start]");
        const start = span ? sourceStart(span) : null;
        if (start !== null) return start;
      }
      const chunks = Array.from(contentDOM.querySelectorAll<HTMLElement>("[data-source-start]"));
      if (!chunks.length) return 0;
      const first = sourceStart(chunks[0]);
      return first ?? 0;
    },
    lineBlockAtHeight(height) {
      return { from: resolveLineAtHeight(height).from };
    },
    scrollSnapshot() {
      const height = scrollDOM.scrollTop;
      const resolved = resolveLineAtHeight(height);
      return htmlScrollSnapshot.of({
        topLine: resolved.line,
        offset: height - resolved.top,
      });
    },
    requestMeasure(request) {
      const run = () => {
        const value = request.read(view);
        request.write(value, view);
      };
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
      else queueMicrotask(run);
    },
    coordsAtPos(pos) {
      const located = textNodeAt(contentDOM, pos);
      if (!located) return null;
      const range = contentDOM.ownerDocument.createRange();
      const length = located.node.data.length;
      const at = Math.max(0, Math.min(located.offset, length));
      if (length > 0) {
        range.setStart(located.node, Math.min(at, length - 1));
        range.setEnd(located.node, Math.min(at + 1, length));
      } else {
        range.selectNode(located.node);
      }
      const box = range.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    },
    posAtCoords(coords) {
      const owner = contentDOM.ownerDocument;
      const hit =
        typeof owner.elementFromPoint === "function"
          ? owner.elementFromPoint(coords.x, coords.y)
          : null;
      if (hit) {
        const span = hit.closest<HTMLElement>("[data-source-start]");
        if (span && contentDOM.contains(span)) {
          const start = sourceStart(span);
          const end = sourceEnd(span);
          if (start !== null && end !== null) {
            const length = span.textContent?.length ?? 0;
            if (length <= 0) return start;
            const range = owner.createRange();
            range.selectNodeContents(span);
            const rects = Array.from(range.getClientRects());
            const rect =
              rects.find((item) => item.left <= coords.x && coords.x <= item.right) ?? rects[0];
            if (rect) {
              const ratio = rect.width > 0 ? (coords.x - rect.left) / rect.width : 0;
              const offset = Math.max(0, Math.min(length, Math.round(ratio * length)));
              return start + Math.max(0, Math.min(end - start, offset));
            }
            return start;
          }
        }
        const lineNode = hit.closest<HTMLElement>("[data-line]");
        if (lineNode && contentDOM.contains(lineNode)) {
          const index = Number(lineNode.dataset.line);
          if (Number.isFinite(index) && index >= 0 && index < current.doc.lines) {
            return current.doc.line(index + 1).from;
          }
        }
      }
      return 0;
    },
    moveVertically(start, forward, pixels) {
      const { doc } = current;
      const head = start.head;
      const line = doc.lineAt(head);
      const delta = pixels
        ? Math.max(1, Math.round(Math.abs(pixels) / Math.max(1, defaultLineHeight)))
        : 1;
      const target = Math.max(1, Math.min(doc.lines, line.number + (forward ? delta : -delta)));
      const row = doc.line(target);
      const column = Math.min(head - line.from, row.length);
      return EditorSelection.cursor(row.from + column) as unknown as { head: number };
    },
    measure() {},
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => version,
    attach(cm) {
      view.cm = cm;
      cm.on("dialog", () => view.syncDialog());
    },
    setDialogHost(element) {
      dialogHost = element;
      view.syncDialog();
    },
    setScrollHandler(handler) {
      scrollHandler = handler;
    },
    setTopLineResolver(resolver) {
      topLineResolver = resolver;
    },
    setPendingScroll(target) {
      pendingScroll = target;
    },
    takePendingScroll() {
      const target = pendingScroll;
      pendingScroll = null;
      return target;
    },
    syncDialog() {
      const cm = view.cm;
      const dialog = cm?.state.dialog as HTMLElement | null | undefined;
      if (!dialogHost) return;
      if (dialog) {
        if (!dialogHost.contains(dialog)) dialogHost.replaceChildren(dialog);
      } else {
        dialogHost.replaceChildren();
      }
    },
    scrollToTopLine(topLine) {
      const extent = renderedLineExtent(contentDOM, current.doc, topLine);
      if (extent) {
        scrollDOM.scrollTop += extent.top - scrollDOM.getBoundingClientRect().top;
        return;
      }
      const target = findLineElement(contentDOM, current.doc, topLine);
      if (target) {
        const offset = target.getBoundingClientRect().top - scrollDOM.getBoundingClientRect().top;
        scrollDOM.scrollTop += offset;
        return;
      }
      if (topLine < 0 || topLine >= current.doc.lines) return;
      const pos = current.doc.line(topLine + 1).from;
      const readers = Array.from(
        contentDOM.querySelectorAll<HTMLElement>("[data-markdown-reader]"),
      );
      for (const reader of readers) {
        const start = Number(reader.dataset.readerStart);
        const end = Number(reader.dataset.readerEnd);
        if (!Number.isFinite(start) || !Number.isFinite(end) || pos < start || pos > end) continue;
        const handle = (
          reader as unknown as { __markdownReader?: { scrollToSource(pos: number): void } }
        ).__markdownReader;
        if (handle) {
          handle.scrollToSource(pos);
          return;
        }
      }
    },
  };
  return view;
}

export function scrollElementIntoView(
  view: HtmlView,
  element: HTMLElement,
  y: "nearest" | "start",
): void {
  const box = element.getBoundingClientRect();
  const viewport = view.scrollDOM.getBoundingClientRect();
  if (y === "start") {
    view.scrollDOM.scrollTop += box.top - viewport.top;
    return;
  }
  if (box.top < viewport.top) view.scrollDOM.scrollTop -= viewport.top - box.top;
  else if (box.bottom > viewport.bottom) view.scrollDOM.scrollTop += box.bottom - viewport.bottom;
}

export function scrollHtmlViewTo(view: HtmlView, pos: number, y: "nearest" | "start"): boolean {
  const doc = view.state.doc;
  const line = lineOf(doc, pos);
  const extent = renderedLineExtent(view.contentDOM, doc, line.number - 1);
  if (extent) {
    const viewport = view.scrollDOM.getBoundingClientRect();
    if (y === "start") {
      view.scrollDOM.scrollTop += extent.top - viewport.top;
      return true;
    }
    if (extent.top < viewport.top) view.scrollDOM.scrollTop -= viewport.top - extent.top;
    else if (extent.bottom > viewport.bottom)
      view.scrollDOM.scrollTop += extent.bottom - viewport.bottom;
    return true;
  }
  const element = findLineElement(view.contentDOM, doc, line.number - 1);
  if (!element) return false;
  scrollElementIntoView(view, element, y);
  return true;
}

type LineExtent = { left: number; top: number; bottom: number; height: number };

function lineFragments(element: HTMLElement): DOMRect[] {
  const rects = Array.from(element.getClientRects());
  return rects.length ? rects : [element.getBoundingClientRect()];
}

function mergeExtent(extents: Map<number, LineExtent>, index: number, box: DOMRect) {
  if (box.height <= 0 && box.top === 0 && box.bottom === 0) return;
  const height = box.height > 0 ? box.height : Number.POSITIVE_INFINITY;
  const current = extents.get(index);
  if (!current) {
    extents.set(index, { left: box.left, top: box.top, bottom: box.bottom, height });
    return;
  }
  current.left = Math.min(current.left, box.left);
  current.top = Math.min(current.top, box.top);
  current.bottom = Math.max(current.bottom, box.bottom);
  current.height = Math.min(current.height, height);
}

function finishExtents(extents: Map<number, LineExtent>): Map<number, LineExtent> {
  for (const extent of extents.values()) {
    if (!Number.isFinite(extent.height)) extent.height = 0;
  }
  return extents;
}

function renderedLineExtents(root: HTMLElement, doc: DocText): Map<number, LineExtent> {
  const extents = new Map<number, LineExtent>();
  for (const element of docLineElements(root)) {
    const index = elementLineIndex(element, doc);
    if (index === null) continue;
    for (const box of lineFragments(element)) mergeExtent(extents, index, box);
  }
  return finishExtents(extents);
}

function renderedLineExtent(root: HTMLElement, doc: DocText, line: number): LineExtent | null {
  const extents = new Map<number, LineExtent>();
  for (const element of docLineElements(root)) {
    if (elementLineIndex(element, doc) !== line) continue;
    for (const box of lineFragments(element)) mergeExtent(extents, line, box);
  }
  return finishExtents(extents).get(line) ?? null;
}

function neighborExtents(extents: Map<number, LineExtent>, line: number) {
  let previous: LineExtent | null = null;
  let previousIndex = -Infinity;
  let next: LineExtent | null = null;
  let nextIndex = Infinity;
  for (const [index, extent] of extents) {
    if (index < line && index > previousIndex) {
      previous = extent;
      previousIndex = index;
    } else if (index > line && index < nextIndex) {
      next = extent;
      nextIndex = index;
    }
  }
  return { previous, next };
}

export function linePositionBox(
  root: HTMLElement,
  doc: DocText,
  line: number,
): { top: number; bottom: number; height: number } | null {
  const rootStyle = getComputedStyle(root);
  let lineHeight = Number.parseFloat(rootStyle.lineHeight);
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) lineHeight = 21;
  const { previous, next } = neighborExtents(renderedLineExtents(root, doc), line);
  if (previous) {
    const height = previous.height > 0 ? previous.height : lineHeight;
    return { top: previous.bottom, bottom: previous.bottom + height, height };
  }
  if (next) {
    const height = next.height > 0 ? next.height : lineHeight;
    return { top: next.top - height, bottom: next.top, height };
  }
  return null;
}

export function scrollLinePositionIntoView(
  view: HtmlView,
  pos: number,
  y: "nearest" | "start",
  scope: HTMLElement = view.contentDOM,
): boolean {
  const doc = view.state.doc;
  const line = lineOf(doc, pos);
  const index = line.number - 1;
  const frame = Array.from(scope.querySelectorAll<HTMLElement>(".md-mermaid-frame")).find(
    (element) => {
      const start = Number(element.dataset.sourceStart);
      const end = Number(element.dataset.sourceEnd);
      return (
        Number.isFinite(start) && Number.isFinite(end) && start <= line.from && line.from <= end
      );
    },
  );
  if (frame) {
    scrollElementIntoView(view, frame, y);
    return true;
  }
  const box = linePositionBox(scope, doc, index);
  if (!box) return false;
  const viewport = view.scrollDOM.getBoundingClientRect();
  if (y === "start") {
    view.scrollDOM.scrollTop += box.top - viewport.top;
    return true;
  }
  if (box.top < viewport.top) view.scrollDOM.scrollTop -= viewport.top - box.top;
  else if (box.bottom > viewport.bottom) view.scrollDOM.scrollTop += box.bottom - viewport.bottom;
  return true;
}

export function nearestLineElement(
  root: HTMLElement,
  doc: DocText,
  line: number,
): HTMLElement | null {
  const elements = docLineElements(root);
  let best: { element: HTMLElement; index: number } | null = null;
  for (const element of elements) {
    const index = elementLineIndex(element, doc);
    if (index === null) continue;
    if (index === line) return element;
    const before = index < line;
    if (!best) {
      best = { element, index };
      continue;
    }
    const bestBefore = best.index < line;
    if (before && !bestBefore) {
      best = { element, index };
      continue;
    }
    if (before === bestBefore) {
      const distance = Math.abs(index - line);
      const bestDistance = Math.abs(best.index - line);
      if (distance < bestDistance || (distance === bestDistance && before && index > best.index))
        best = { element, index };
    }
  }
  return best?.element ?? null;
}

function textOffsetIn(element: HTMLElement, node: Node, offset: number): number {
  try {
    const range = element.ownerDocument.createRange();
    range.setStart(element, 0);
    range.setEnd(node, offset);
    return range.toString().length;
  } catch {
    return 0;
  }
}

export function docOffsetAtDomPoint(root: HTMLElement, node: Node, offset: number): number | null {
  let element: HTMLElement | null =
    node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  if (!element || (!root.contains(element) && element !== root)) return null;
  const sourceElement = element.closest<HTMLElement>("[data-source-start]");
  if (sourceElement && root.contains(sourceElement)) {
    const start = sourceStart(sourceElement);
    const end = sourceEnd(sourceElement);
    if (start !== null) {
      if (node !== sourceElement && sourceElement.contains(node)) {
        const within = textOffsetIn(sourceElement, node, offset);
        if (end === null || end <= start) return start;
        const length = sourceElement.textContent?.length ?? 0;
        if (length === end - start) {
          return start + Math.max(0, Math.min(end - start, within));
        }
        const ratio = length > 0 ? within / length : 0;
        return start + Math.round(ratio * (end - start));
      }
      if (end === null || end <= start) return start;
      return start;
    }
  }
  const lineElement = element.closest<HTMLElement>("[data-line]");
  if (lineElement && root.contains(lineElement)) {
    const line = Number(lineElement.dataset.line);
    if (Number.isFinite(line) && line >= 0) {
      const start = sourceStart(lineElement);
      if (start !== null) {
        const within = textOffsetIn(lineElement, node, offset);
        return start + within;
      }
    }
  }
  return null;
}

export function domSelectionToDoc(
  view: HtmlView,
  root: HTMLElement,
  selection: Selection,
): { anchor: number; head: number } | null {
  if (!selection.anchorNode || !selection.focusNode) return null;
  const anchor = docOffsetAtDomPoint(root, selection.anchorNode, selection.anchorOffset);
  const head = docOffsetAtDomPoint(root, selection.focusNode, selection.focusOffset);
  if (anchor === null || head === null) return null;
  const max = view.state.doc.length;
  return {
    anchor: Math.max(0, Math.min(max, anchor)),
    head: Math.max(0, Math.min(max, head)),
  };
}

export type CursorBox = {
  left: number;
  top: number;
  width: number;
  height: number;
  char: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
};

type FontStyle = {
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
};

function fontStyleOf(root: HTMLElement, element: HTMLElement | null): FontStyle {
  const rootStyle = getComputedStyle(root);
  const style = element ? getComputedStyle(element) : rootStyle;
  return {
    fontFamily: style.fontFamily || rootStyle.fontFamily || "",
    fontSize: style.fontSize || rootStyle.fontSize || "",
    fontWeight: style.fontWeight || rootStyle.fontWeight || "400",
    fontStyle: style.fontStyle || rootStyle.fontStyle || "normal",
  };
}

type VisibleChar = {
  element: HTMLElement;
  char: string;
  sourceStart: number;
  sourceEnd: number;
  node?: globalThis.Text;
  startOffset?: number;
  endOffset?: number;
  box?: DOMRect;
};

type UnitNode = { node: globalThis.Text; offset: number };

function directTextNodes(element: HTMLElement): globalThis.Text[] {
  const nodes: globalThis.Text[] = [];
  for (const child of Array.from(element.childNodes))
    if (child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").length > 0)
      nodes.push(child as globalThis.Text);
  return nodes;
}

function measureRange(
  owner: Document,
  node: globalThis.Text,
  start: number,
  end: number,
): DOMRect | null {
  try {
    const range = owner.createRange();
    range.setStart(node, start);
    range.setEnd(node, Math.min(node.data.length, Math.max(start, end)));
    const box = range.getBoundingClientRect();
    if (box.width > 0 || box.height > 0) return box;
  } catch {}
  return null;
}

function lineVisibleChars(root: HTMLElement, lineIndex: number): VisibleChar[] {
  const chars: VisibleChar[] = [];
  const elements = Array.from(
    root.querySelectorAll<HTMLElement>(
      `[data-source-line="${lineIndex}"][data-source-start][data-source-end]`,
    ),
  );
  for (const element of elements) {
    if (element.hasAttribute("data-md-image-button")) continue;
    const start = Number(element.dataset.sourceStart);
    const end = Number(element.dataset.sourceEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const nodes = directTextNodes(element);
    if (!nodes.length) continue;
    const content = nodes.map((node) => node.data).join("");
    if (!content) continue;
    if (content.length === end - start) {
      const units: UnitNode[] = [];
      for (const node of nodes)
        for (let offset = 0; offset < node.data.length; offset++) units.push({ node, offset });
      for (let at = 0; at < content.length;) {
        const next = Math.max(at + 1, findClusterBreak(content, at));
        const first = units[at]!;
        const last = units[Math.min(next, units.length) - 1]!;
        const sourceStart = start + at;
        const sourceEnd = start + next;
        const box =
          first.node === last.node
            ? measureRange(element.ownerDocument, first.node, first.offset, last.offset + 1)
            : measureRange(element.ownerDocument, first.node, first.offset, first.offset + 1);
        chars.push({
          element,
          char: content.slice(at, next),
          sourceStart,
          sourceEnd,
          node: first.node,
          startOffset: first.offset,
          endOffset: last.node === first.node ? last.offset + 1 : first.offset + 1,
          ...(box ? { box } : {}),
        });
        at = next;
      }
      continue;
    }
    const first = nodes[0]!;
    let offset = 0;
    for (const node of nodes) {
      const box = measureRange(element.ownerDocument, node, 0, node.data.length);
      chars.push({
        element,
        char: node.data,
        sourceStart: start,
        sourceEnd: end,
        node,
        startOffset: offset,
        endOffset: offset + node.data.length,
        ...(box ? { box } : {}),
      });
      offset += node.data.length;
      if (node !== first) break;
    }
  }
  return chars;
}

function boxFor(root: HTMLElement, char: VisibleChar): CursorBox | null {
  const rootRect = root.getBoundingClientRect();
  let box = char.box;
  if (!box && char.node) {
    box =
      measureRange(
        char.element.ownerDocument,
        char.node,
        char.startOffset ?? 0,
        char.endOffset ?? 1,
      ) ?? undefined;
  }
  if (!box) {
    const rect = char.element.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) box = rect;
  }
  if (!box) return null;
  return {
    left: box.left - rootRect.left,
    top: box.top - rootRect.top,
    width: box.width || 8,
    height: box.height || 21,
    char: char.char,
    ...fontStyleOf(root, char.element),
  };
}

function blankLineBox(root: HTMLElement, doc: DocText, lineIndex: number): CursorBox {
  const rootRect = root.getBoundingClientRect();
  const rootStyle = getComputedStyle(root);
  const fontSize = Number.parseFloat(rootStyle.fontSize) || 14;
  let lineHeight = Number.parseFloat(rootStyle.lineHeight);
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) lineHeight = 21;
  const { previous, next } = neighborExtents(renderedLineExtents(root, doc), lineIndex);
  let top = 0;
  let left = 0;
  if (previous) {
    top = previous.bottom - rootRect.top;
    left = previous.left - rootRect.left;
  } else if (next) {
    top = next.top - rootRect.top - lineHeight;
    left = next.left - rootRect.left;
  }
  return {
    left,
    top,
    width: Math.max(1, fontSize * 0.55),
    height: lineHeight,
    char: " ",
    ...fontStyleOf(root, null),
  };
}

function rightEdgeBox(root: HTMLElement, char: VisibleChar): CursorBox | null {
  const box = boxFor(root, char);
  if (!box) return null;
  const measured = char.box;
  if (measured) {
    const rootRect = root.getBoundingClientRect();
    return { ...box, left: measured.right - rootRect.left, char: " " };
  }
  return { ...box, left: box.left + box.width, char: " " };
}

export function cursorBoxAt(root: HTMLElement, state: EditorState, pos: number): CursorBox | null {
  if (!state.doc.length && state.doc.lines === 0) return null;
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  const line = state.doc.lineAt(clamped);
  const lineIndex = line.number - 1;
  const chars = lineVisibleChars(root, lineIndex);
  if (!chars.length) return blankLineBox(root, state.doc, lineIndex);
  const column = clamped - line.from;
  if (column >= line.length && line.length > 0) {
    const last = [...chars].reverse().find((char) => char.sourceStart < line.to);
    if (last) {
      const box = rightEdgeBox(root, last);
      if (box) return box;
    }
  }
  const atPosition = chars.find((char) => char.sourceStart <= clamped && clamped < char.sourceEnd);
  if (atPosition) {
    const box = boxFor(root, atPosition);
    if (box) return box;
  }
  const previous = [...chars].reverse().find((char) => char.sourceStart < clamped);
  if (previous) {
    const box = rightEdgeBox(root, previous);
    if (box) return box;
  }
  const next = chars.find((char) => char.sourceStart > clamped);
  if (next) {
    const box = boxFor(root, next);
    if (box) return box;
  }
  const fallback = chars[0];
  if (fallback) {
    const box = boxFor(root, fallback);
    if (box) return box;
  }
  return blankLineBox(root, state.doc, lineIndex);
}
