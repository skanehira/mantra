import {
  foldOpen,
  parseFolds,
  retainFolds,
  setFold,
  type FoldStates,
  type MarkdownFold,
} from "../lib/files/markdown-fold";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { openWebLink } from "../lib/browser";
import { markdownLinks } from "../lib/files/markdown-links";
import { webMarkdown } from "../lib/files/markdown-links";
import { documentSelection } from "./stock";
import { MarkdownBody, FoldHeading as BodyFoldHeading } from "../components/MarkdownBody";
import type { OpenImages } from "../components/MarkdownBody";

export { DiagramRenderer } from "../components/MarkdownBody";
export type { OpenImages } from "../components/MarkdownBody";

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

const quoteClass = "border-l-2 border-line pl-2 text-muted";

function pointsAtLink(event: { currentTarget: HTMLElement; clientX: number; clientY: number }) {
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
  return (
    <BodyFoldHeading
      fold={fold}
      states={states}
      toggle={toggle}
      quoteLine={position}
      markOf={mark}
    />
  );
}

export function useFoldStates(
  folds: readonly MarkdownFold[],
  initial?: FoldStates,
  revealLine?: number,
) {
  const [view, setView] = useState(() => {
    let states = retainFolds(initial ?? new Map(), folds);
    if (revealLine !== undefined)
      for (const fold of folds)
        if (fold.heading < revealLine && revealLine < fold.end)
          states = setFold(states, fold, true);
    return { folds, states };
  });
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

export const ImageSettledContext = createContext<(() => void) | undefined>(undefined);

type MarkdownProps = {
  imageConversation: string | null;
  onOpenImages: OpenImages;
  quoteLine?: (line: number) => number | undefined;
  markOf?: (line: number) => string | undefined;
  onImageSettled?: () => void;
  quoteTarget?: { from: number; to: number } | null;
};

export function Markdown({
  text,
  initialFolds,
  revealLine,
  hidden,
  ...props
}: MarkdownProps & {
  text: string;
  initialFolds?: FoldStates;
  revealLine?: number;
  hidden?: boolean;
}) {
  const document = useMarkdownDocument(text);
  const view = useFoldStates(document.folds, initialFolds, revealLine);
  return hidden ? null : <MarkdownContent {...props} document={document} {...view} />;
}

export function MarkdownContent({
  document: { folds, raw },
  states,
  toggle,
  imageConversation,
  onOpenImages,
  quoteLine,
  markOf,
  onImageSettled,
  quoteTarget,
}: MarkdownProps & {
  document: ReturnType<typeof useMarkdownDocument>;
  states: FoldStates;
  toggle: (fold: MarkdownFold) => void;
}) {
  const settledFromConversation = useContext(ImageSettledContext);
  return (
    <MarkdownBody
      source={raw}
      variant="comment"
      diagramFrame="phone"
      tableMode="phone"
      base={imageConversation === null ? null : { conversation: imageConversation }}
      folds={folds}
      foldStates={states}
      onToggleFold={toggle}
      onOpenImages={onOpenImages}
      onImageSettled={onImageSettled ?? settledFromConversation}
      quoteLine={quoteLine}
      markOf={markOf}
      targetRange={quoteTarget}
    />
  );
}

export { quoteClass };
