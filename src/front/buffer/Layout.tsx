import {
  createContext,
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: キー設定の配信と、ページ全体のキー入力・ポインターの購読を開始し、Layout の破棄時に解除する。溜めたキーを渡す DOM のフォーカスの場所は、子の部品の effect の登録で決まるので、その後に次のキーを渡す
import { useEffect } from "react";
import {
  BufferController,
  BufferControllerContext,
  SIDE_FILE,
  SplitWindowContext,
  type BufferSnapshot,
  type LayoutChangeKind,
} from "./controller";
import { layoutIds, layoutRects, type LayoutNode } from "./window-layout";
import type { RightView } from "./right-window";
import { WhichKey } from "./WhichKey";
import { StatusLine } from "./StatusLine";
import { PromptEditor } from "./PromptEditor";
import { ImageModal } from "./ImageModal";
import { CommandShellModal } from "./CommandShellModal";
import { RIGHT_WIDTH, shownRightWidth } from "./right-width";
import { MessageLine } from "../shell/MessageLine";
const TREE_WIDTH = 15;
const rootFontSize = (): number =>
  parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
const RESIZED_WINDOWS = ["main", "right"];
const LAYOUT_WINDOWS = ["main", SIDE_FILE, "right", "tree"];
const focusNowhere = (target: EventTarget | null): boolean => target === document.body;
type SavedScroll = { element: Element; top: number; left: number };
const saveSplitScroll = (root: HTMLElement | null): SavedScroll[] => {
  if (!root) return [];
  const saved: SavedScroll[] = [];
  for (const element of root.querySelectorAll("[data-split-window], [data-split-window] *")) {
    if (element.scrollTop === 0 && element.scrollLeft === 0) continue;
    saved.push({ element, top: element.scrollTop, left: element.scrollLeft });
  }
  return saved;
};
const restoreSplitScroll = (saved: readonly SavedScroll[]): void => {
  for (const { element, top, left } of saved) {
    if (!element.isConnected) continue;
    element.scrollTop = top;
    element.scrollLeft = left;
  }
};
export const MainFooterContext = createContext<HTMLElement | null>(null);
export type LayoutProps = {
  tree?: ReactNode;
  main: ReactNode;
  right?: ReactNode;
  controller?: BufferController;
  renderRight?: (view: RightView) => ReactNode;
  disconnected?: boolean;
  notifications?: ReactNode;
  statusText?: string;
  renderSplit?: (splitId: string) => ReactNode;
};
export function Layout({
  tree,
  main,
  right,
  controller: supplied,
  renderRight,
  disconnected,
  notifications,
  statusText = "",
  renderSplit,
}: LayoutProps) {
  const [local] = useState(() => new BufferController());
  const controller = supplied ?? local;
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot,
  );
  useEffect(() => controller.start(), [controller]);
  const edge = useRef<HTMLDivElement | null>(null);
  const [renders, setRenders] = useState(0);
  const afterRender = useRef<(() => void)[]>([]);
  useEffect(() => {
    afterRender.current.splice(0).forEach((run) => run());
  }, [renders]);
  useEffect(() => {
    const unregister = controller.registerKeyDelivery({
      deliver: (key) =>
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true }),
        ),
      focusInField: () => document.activeElement instanceof HTMLInputElement,
      afterRender: (run) => {
        afterRender.current.push(run);
        setRenders((count) => count + 1);
      },
    });
    const keydown = (event: KeyboardEvent) => {
      if (!controller.holdKey(event, focusNowhere(event.target))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const pointerdown = (event: PointerEvent) => {
      if (!(event.target instanceof Node && edge.current?.contains(event.target)))
        controller.discardHeldKeys();
    };
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("pointerdown", pointerdown, true);
    return () => {
      unregister();
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("pointerdown", pointerdown, true);
    };
  }, [controller]);
  const hasTree = tree !== undefined;
  const treeShown = hasTree && state.treeOpen;
  const treeWidth = treeShown ? TREE_WIDTH : 0;
  const remembered = state.rightWidth;
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const [rowWidth, setRowWidth] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const row = useRef<HTMLDivElement | null>(null);
  const rowWidthRef = useRef<number | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  const pane = useRef<HTMLDivElement | null>(null);
  const sideShown = controller.sideWindowShown();
  const shown =
    rowWidth === null ? remembered : shownRightWidth(remembered, rowWidth, treeWidth, sideShown);
  const resizeKeepingScroll = useCallback(
    (sides: readonly string[], resize: () => void) => {
      const restore = controller.holdScroll(sides);
      flushSync(resize);
      restore();
    },
    [controller],
  );
  const moveKeepingScroll = useCallback(
    (sides: readonly string[], move: () => void) => {
      const saved = saveSplitScroll(row.current);
      const restore = controller.holdScroll(sides);
      flushSync(move);
      restore();
      restoreSplitScroll(saved);
    },
    [controller],
  );
  const remember = (width: number) => controller.setRightWidth(width);
  const observeRow = useCallback(
    (element: HTMLDivElement | null) => {
      row.current = element;
      if (!element) return;
      let last: number | null = null;
      const report = (width: number) => {
        rowWidthRef.current = width;
        controller.setRowMetrics(width, hasTree && controller.snapshot().treeOpen ? TREE_WIDTH : 0);
      };
      const observer = new ResizeObserver(() => {
        const width = element.getBoundingClientRect().width / rootFontSize();
        report(width);
        if (last === null || width === last || !pane.current) setRowWidth(width);
        else resizeKeepingScroll(["right"], () => setRowWidth(width));
        last = width;
      });
      observer.observe(element);
      const unregister = controller.registerTreeResize((change) =>
        resizeKeepingScroll(RESIZED_WINDOWS, () => {
          change();
          if (rowWidthRef.current === null) controller.setRowMetrics(null, 0);
          else report(rowWidthRef.current);
        }),
      );
      return () => {
        observer.disconnect();
        unregister();
        rowWidthRef.current = null;
        controller.setRowMetrics(null, 0);
      };
    },
    [controller, resizeKeepingScroll, hasTree],
  );
  useEffect(
    () =>
      controller.registerLayoutResize((change, kind: LayoutChangeKind) => {
        if (kind === "move") moveKeepingScroll(LAYOUT_WINDOWS, change);
        else resizeKeepingScroll(LAYOUT_WINDOWS, change);
      }),
    [controller, moveKeepingScroll, resizeKeepingScroll],
  );
  const endDragOnClose = useCallback((element: HTMLDivElement | null) => {
    pane.current = element;
    if (!element) return;
    return () => stopDrag.current?.();
  }, []);
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = shown;
    const rem = rootFontSize();
    let moved = false;
    const follow = (move: PointerEvent) => {
      if (!moved && move.clientX === startX) return;
      moved = true;
      const rowRem = (row.current?.getBoundingClientRect().width ?? 0) / rem;
      const width = shownRightWidth(
        startWidth + (startX - move.clientX) / rem,
        rowRem,
        tree !== undefined && controller.snapshot().treeOpen ? TREE_WIDTH : 0,
        controller.sideWindowShown(),
      );
      resizeKeepingScroll(RESIZED_WINDOWS, () => remember(width));
    };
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
  const editor =
    state.prompt && !state.prompt.registration ? (
      <PromptEditor
        key={state.promptId}
        controller={controller}
        spec={state.prompt}
        active={state.active === "prompt"}
        selectedImage={state.promptImage}
      />
    ) : null;
  const blockedPress = useRef(false);
  const focused = useRef<EventTarget | null>(null);
  const blockConfirmationClick = (event: ReactMouseEvent) => {
    if (!controller.snapshot().confirmation && !(blockedPress.current && event.detail)) return;
    if (event.target instanceof Element && event.target.closest("[data-workspace-toggle]")) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const rightNode = controller.rightClosed
    ? null
    : controller.right.current && renderRight
      ? renderRight(controller.right.current)
      : right;
  const promptNode =
    state.prompt?.registration && !state.prompt.embedded ? state.prompt.registration() : editor;
  const promptInRight =
    state.prompt !== null &&
    controller.promptOpenedFrom() === "right" &&
    rightNode !== undefined &&
    rightNode !== null;
  const splitPrompt = (splitId: string) => {
    const prompt = controller.splitPromptsFor(splitId);
    if (!prompt) return null;
    const active = splitId === state.splitId;
    if (active && controller.promptOpenedFrom() === "right" && rightNode != null) return null;
    if (prompt.spec.embedded) return null;
    if (prompt.spec.registration) return active ? prompt.spec.registration() : null;
    return (
      <PromptEditor
        key={`${splitId}:${prompt.promptId}`}
        controller={controller}
        spec={prompt.spec}
        active={active && state.active === "prompt"}
        selectedImage={active ? state.promptImage : prompt.image}
        splitId={splitId}
      />
    );
  };
  return (
    <BufferControllerContext value={controller}>
      <div
        className={`relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface ${dragging ? "cursor-col-resize select-none" : ""}`}
        onFocusCapture={(event) => {
          const inCommandLine =
            event.target instanceof Element && event.target.closest("[data-command-line]") !== null;
          if (inCommandLine) {
            if (!controller.snapshot().commandFocused) controller.syncCommandFocus();
          } else if (controller.snapshot().commandFocused) controller.clearCommandFocus();
          if (
            focused.current !== event.target &&
            event.target.matches("input, textarea, select, button")
          )
            controller.changeKeymapInput();
          focused.current = event.target;
        }}
        onPointerDownCapture={(event) => {
          controller.leaveResize();
          blockedPress.current = !!controller.snapshot().confirmation;
          if (blockedPress.current) return blockConfirmationClick(event);
          if (!(event.target instanceof Node && edge.current?.contains(event.target)))
            controller.recordInteraction();
        }}
        onMouseDownCapture={(event) => {
          blockConfirmationClick(event);
          if (event.defaultPrevented) return;
          const owner = controller.windowOf(event.target);
          if (owner && controller.commandOwnsWindow(owner.side, owner.splitId))
            event.preventDefault();
        }}
        onClickCapture={blockConfirmationClick}
        onDoubleClickCapture={blockConfirmationClick}
        onKeyDownCapture={(event) => {
          controller.recordInteraction();
          controller.clearMessage(event.nativeEvent);
          if (controller.receiveCommandShellKey(event.nativeEvent)) {
            event.preventDefault();
            event.stopPropagation();
          } else if (controller.answer(event.nativeEvent)) {
            event.preventDefault();
            event.stopPropagation();
          } else if (
            controller.receiveImageModalKey(event.nativeEvent) ||
            controller.receiveModalKey(event.nativeEvent)
          )
            event.stopPropagation();
        }}
      >
        <div ref={observeRow} className="relative flex min-h-0 flex-1 overflow-hidden">
          {!treeShown && state.workspaceMenu ? (
            <div className="absolute top-0 left-0 w-60 z-40">
              {controller.options.workspace?.picker}
            </div>
          ) : null}
          {treeShown ? (
            <div
              data-tree-panel=""
              className="flex min-h-0 shrink-0 flex-col bg-ground"
              style={{ width: `${TREE_WIDTH}rem` }}
            >
              <div className="flex h-9 shrink-0 items-center px-3">
                <img src="/logo.png" alt="mantra" className="h-6 w-auto" />
              </div>
              {controller.options.workspace?.picker}
              {tree}
            </div>
          ) : null}
          <div
            className={`flex min-h-0 min-w-0 flex-1 flex-col ${treeShown ? "border-l border-line" : ""}`}
          >
            <MainFooterContext value={footer}>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {renderSplit ? (
                  <SplitLayout
                    node={state.layout}
                    renderSplit={renderSplit}
                    renderPrompt={splitPrompt}
                    controller={controller}
                    state={state}
                  />
                ) : (
                  <div data-main-window="" className="flex min-h-0 min-w-0 flex-1 flex-col">
                    {main}
                    {promptNode !== null && !promptInRight ? promptNode : null}
                    <MessageLine controller={controller} state={state} owner={state.splitId} />
                  </div>
                )}
              </div>
              <div ref={setFooter} data-main-footer="" className="shrink-0" />
            </MainFooterContext>
          </div>
          {rightNode === undefined || rightNode === null ? null : (
            <div
              ref={endDragOnClose}
              className="relative flex min-h-0 shrink-0 flex-col border-l border-line"
              style={{ width: `${shown}rem` }}
            >
              <div
                ref={edge}
                role="separator"
                aria-orientation="vertical"
                aria-label="右のウィンドウの幅"
                className="group absolute top-0 bottom-0 -left-1 z-10 w-2 cursor-col-resize"
                onPointerDown={startDrag}
                onMouseDown={(event) => event.preventDefault()}
                onDoubleClick={() =>
                  resizeKeepingScroll(RESIZED_WINDOWS, () => remember(RIGHT_WIDTH.base))
                }
              >
                <span
                  className={`absolute top-0 bottom-0 left-[3px] w-[2px] ${dragging ? "bg-accent" : "group-hover:bg-accent"}`}
                  aria-hidden="true"
                />
              </div>
              {rightNode}
              {promptNode !== null && promptInRight ? promptNode : null}
              <MessageLine controller={controller} state={state} owner="right" />
            </div>
          )}
          {notifications}
        </div>
        {state.prefix ? <WhichKey controller={controller} prefix={state.prefix} /> : null}
        {state.confirmation?.workspaceDetails}
        {state.imageModal ? <ImageModal controller={controller} modal={state.imageModal} /> : null}
        {state.commandShell ? (
          <CommandShellModal controller={controller} state={state.commandShell} />
        ) : null}
        {state.modal?.content ?? null}
        <StatusLine
          state={state}
          workspaceName={controller.options.workspace?.name}
          disconnected={disconnected}
          text={statusText}
        />
      </div>
    </BufferControllerContext>
  );
}

function SplitLayout({
  node,
  renderSplit,
  renderPrompt,
  controller,
  state,
}: {
  node: LayoutNode;
  renderSplit: (splitId: string) => ReactNode;
  renderPrompt: (splitId: string) => ReactNode;
  controller: BufferController;
  state: BufferSnapshot;
}) {
  const rects = layoutRects(node);
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {layoutIds(node).map((id) => {
        const rect = rects.get(id)!;
        const border = `${rect.left > 1e-9 ? " border-l border-line" : ""}${rect.top > 1e-9 ? " border-t border-line" : ""}`;
        return (
          <div
            key={id}
            data-split-window={id}
            data-main-window=""
            className={`absolute box-border flex min-h-0 min-w-0 flex-col${border}`}
            style={{
              left: `${rect.left * 100}%`,
              top: `${rect.top * 100}%`,
              width: `${(rect.right - rect.left) * 100}%`,
              height: `${(rect.bottom - rect.top) * 100}%`,
            }}
          >
            <SplitWindowContext value={id}>
              {renderSplit(id)}
              {renderPrompt(id)}
              <MessageLine controller={controller} state={state} owner={id} />
            </SplitWindowContext>
          </div>
        );
      })}
    </div>
  );
}
