import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import useSWR from "swr";
import { Frame } from "../../buffer/Frame";
import { SIDE_FILE, type BufferController } from "../../buffer/controller";
import type { FileScope } from "../../lib/files/context";
import {
  fileSyntax,
  isMarkdown,
  sideFileViewName,
  singleLine,
  sizeLabel,
} from "../../lib/files/display";
import { markdownPreview } from "../../lib/files/markdown-decorations";
import { markdownImageBase } from "../../lib/files/markdown-images";
import { sidePositionKey, type SideFileStore } from "../../lib/files/side-file-store";
import { fileSource } from "../../lib/stock/quote";
import type { StockSession } from "../../lib/stock/session";
import { contentLines } from "./FileView";
import { FileBuffer } from "./FileBuffer";

const SIDE_MIN_WIDTH = 20;
const rootFontSize = (): number =>
  parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

export function clampSideRatio(ratio: number, width: number): number {
  if (width <= SIDE_MIN_WIDTH * 2) return 0.5;
  const min = SIDE_MIN_WIDTH / width;
  return Math.min(1 - min, Math.max(min, ratio));
}

function SideFileWindow({
  store,
  scope,
  stock,
}: {
  store: SideFileStore;
  scope: FileScope;
  stock?: StockSession;
}) {
  const view = useSyncExternalStore(store.subscribe, store.snapshot);
  const data = view.data;
  const path = data?.path ?? "";
  const markdown = isMarkdown(path);
  const { data: syntax } = useSWR(
    markdown || !path ? null : ["file-syntax", path],
    () => fileSyntax(path),
    { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false },
  );
  const lines = useMemo(
    () =>
      view.message
        ? [{ kind: "note" as const, text: singleLine(view.message) }]
        : contentLines(data),
    [data, view.message],
  );
  const imageBase = useMemo(() => ({ conversation: scope.id, file: path }), [scope.id, path]);
  const preview = useMemo(() => [markdownPreview, markdownImageBase.of(imageBase)], [imageBase]);
  const shown = data?.shownPath ?? path;
  const title = `${singleLine(shown)}  ${data && !view.message ? `${sizeLabel(data.size)}  ` : ""}読み取り専用`;
  return (
    <Frame
      title={title}
      side="side"
      aside={
        <button
          type="button"
          tabIndex={-1}
          aria-label="横のファイルを閉じる"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={store.close}
          className="rounded px-1.5 py-0.5 hover:bg-raised"
        >
          <span className="font-mono text-ink">q</span>
          <span className="ml-1">閉じる</span>
        </button>
      }
    >
      <FileBuffer
        key={view.revision}
        lines={lines}
        viewName={sideFileViewName(path)}
        side="side"
        posKey={sidePositionKey(view.conversation ?? scope.id, path)}
        display={markdown ? preview : syntax}
        html={
          markdown
            ? {
                variant: "document",
                filePreview: true,
                base: imageBase,
                imageActivation: "doubleClick",
              }
            : false
        }
        marks={stock?.bufferMarks((value) => fileSource(path, value))}
      />
    </Frame>
  );
}

export function ConversationSplit({
  store,
  scope,
  stock,
  controller,
  children,
}: {
  store: SideFileStore;
  scope?: FileScope;
  stock?: StockSession;
  controller: BufferController;
  children: ReactNode;
}) {
  const view = useSyncExternalStore(store.subscribe, store.snapshot);
  const shown =
    scope !== undefined &&
    view.data !== undefined &&
    (view.state.kind === "shown" || view.state.kind === "replacing");
  const [ratio, setRatio] = useState(() => controller.positions.sideRatio());
  const [dragging, setDragging] = useState(false);
  const row = useRef<HTMLDivElement | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  const remember = (next: number) => {
    const restore = controller.holdScroll(["main", SIDE_FILE]);
    flushSync(() => setRatio(next));
    restore();
    controller.positions.setSideRatio(next);
  };
  const endDragOnClose = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    return () => stopDrag.current?.();
  }, []);
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const box = row.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const follow = (move: PointerEvent) =>
      remember(clampSideRatio((move.clientX - box.left) / box.width, box.width / rootFontSize()));
    const stop = () => {
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerup", stop);
      stopDrag.current = null;
      setDragging(false);
    };
    window.addEventListener("pointermove", follow);
    window.addEventListener("pointerup", stop);
    stopDrag.current = stop;
    setDragging(true);
  };
  return (
    <div
      ref={row}
      className={`flex min-h-0 min-w-0 flex-1 flex-row ${dragging ? "cursor-col-resize select-none" : ""}`}
      data-conversation-split=""
    >
      <div
        className="flex min-h-0 min-w-0 flex-col"
        style={{ flex: shown ? `${ratio} 1 0` : "1 1 0" }}
      >
        {children}
      </div>
      {shown ? (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="会話と横のファイルの境目"
            className="group relative w-px shrink-0 cursor-col-resize bg-line"
            onPointerDown={startDrag}
            onMouseDown={(event) => event.preventDefault()}
            onDoubleClick={() => remember(0.5)}
          >
            <span className="absolute top-0 bottom-0 -left-1 z-10 w-2" aria-hidden="true">
              <span
                className={`absolute top-0 bottom-0 left-[3px] w-[2px] ${dragging ? "bg-accent" : "group-hover:bg-accent"}`}
              />
            </span>
          </div>
          <div
            ref={endDragOnClose}
            className="flex min-h-0 min-w-0 flex-col"
            style={{ flex: `${1 - ratio} 1 0` }}
          >
            <SideFileWindow store={store} scope={scope} stock={stock} />
          </div>
        </>
      ) : null}
    </div>
  );
}
