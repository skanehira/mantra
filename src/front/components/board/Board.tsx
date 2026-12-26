import {
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: ボードを画面の土台 (BufferController) にウィンドウとして登録し、離れたら外す
import { useEffect } from "react";
import { copyText } from "../../buffer/clipboard";
import { boardColumnsSaveFailureMessage } from "../../../shared/settings/board-columns";
import { decideColumnDrop, type ColumnGeometry, type DragRect } from "./board-drag";
import {
  BufferControllerContext,
  SplitWindowContext,
  ScreenOpeningContext,
  type BoardMarksStatus,
  type BufferController,
  type ItemKeyTarget,
  type WindowHandle,
} from "../../buffer/controller";
import { FrameContext } from "../../buffer/Frame";
import type { LineInfo } from "../../buffer/line";
import type { SavedPosition } from "../../buffer/position-store";
import { searchLine } from "../../items/motions";
import type { ConversationStatus } from "../../../shared/activity/stage";
import { moveMarkedCards } from "./board-actions";
import {
  canMove,
  edgeTarget,
  isMarkableCard,
  markCard,
  markMessages,
  moveResultMessage,
  moveStatus,
  noMarks,
  reconcileMarks,
  removeMarks,
  shiftTarget,
  type BoardMarks,
} from "./board-marks";
import {
  columnEdge,
  firstCursor,
  followCursor,
  horizontal,
  outerColumn,
  vertical,
  type BoardCursor,
  type BoardShape,
} from "./board-cursor";

export type BoardItem = {
  line: LineInfo & { id: string };
  copy: string;
  dashed?: boolean;
  content: (marked: boolean) => ReactNode;
  conversationId?: string;
  closed?: boolean;
  remainsUrgent?: boolean;
};
export type BoardColumnView = {
  name: string;
  label: string;
  count: number;
  hot?: boolean;
  empty: string | null;
  items: BoardItem[];
};
type DropLine = { left: number; top: number; height: number };
type DragView = {
  active: boolean;
  name: string;
  x: number;
  y: number;
  gap: number | null;
  line: DropLine | null;
  order: string[];
};
type ColumnDragSession = {
  name: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  gap: number | null;
  line: DropLine | null;
  order: string[];
  frame?: number;
  cleanup: () => void;
};

function orderedColumns(
  columns: BoardColumnView[],
  order: readonly string[] | null,
): BoardColumnView[] {
  if (!order) return columns;
  const byName = new Map(columns.map((column) => [column.name, column]));
  const result = order.flatMap((name) => {
    const column = byName.get(name);
    return column ? [column] : [];
  });
  for (const column of columns) if (!order.includes(column.name)) result.push(column);
  return result;
}

function measureBoard(host: HTMLElement) {
  const columns: ColumnGeometry[] = Array.from(
    host.querySelectorAll<HTMLElement>("[data-column]"),
  ).flatMap((element) => {
    const name = element.dataset.column;
    if (!name) return [];
    const rect = element.getBoundingClientRect();
    return [{ name, left: rect.left, width: rect.width, top: rect.top, height: rect.height }];
  });
  const board: DragRect = host.getBoundingClientRect();
  const row = host.querySelector<HTMLElement>("[data-board-row]");
  return { columns, board, row };
}

function dropLine(
  columns: readonly ColumnGeometry[],
  gap: number,
  row: HTMLElement | null,
): DropLine | null {
  if (!row || !columns.length) return null;
  const first = columns[0]!;
  const last = columns[columns.length - 1]!;
  const x =
    gap <= 0
      ? first.left - 5
      : gap >= columns.length
        ? last.left + last.width + 5
        : (columns[gap - 1]!.left + columns[gap - 1]!.width + columns[gap]!.left) / 2;
  const top = Math.min(...columns.map((column) => column.top));
  const bottom = Math.max(...columns.map((column) => column.top + column.height));
  const rect = row.getBoundingClientRect();
  return { left: x - rect.left, top: top - rect.top, height: Math.max(1, bottom - top) };
}

const COPY_FAILURE = "クリップボードに書けませんでした";
const SIDE = "main";
const noSubscribe = () => () => {};
const noSnapshot = () => null;

function scrollColumnHorizontally(element: HTMLElement, column: HTMLElement, first: boolean): void {
  const pad = 12;
  const left = column.offsetLeft - pad;
  const right = column.offsetLeft + column.offsetWidth + pad;
  if (first || left < element.scrollLeft) element.scrollLeft = Math.max(0, left);
  else if (right > element.scrollLeft + element.clientWidth)
    element.scrollLeft = right - element.clientWidth;
}

type BoardEnvironment = {
  controller: BufferController | null;
  changed: () => void;
  halfPage: (cursor: BoardCursor) => number;
  setStatus?: (id: string, status: ConversationStatus) => Promise<unknown>;
};
type BoardMove = (shape: BoardShape, at: BoardCursor, count: number) => BoardCursor;
type TargetMove = "left" | "right" | "first" | "last";

class BoardModel {
  columns: BoardColumnView[] = [];
  cursor: BoardCursor | null = null;
  pending = "";
  marks: BoardMarks = noMarks;
  moving = false;
  disposed = false;
  private searchOrigin: BoardCursor | null = null;
  private env: BoardEnvironment;
  constructor(env: BoardEnvironment) {
    this.env = env;
  }
  shape(): BoardShape {
    return this.columns.map((column) => column.items.length);
  }
  private columnKeys(): { name: string; keys: string[] }[] {
    return this.columns.map((column) => ({
      name: column.name,
      keys: column.items
        .filter((item) =>
          isMarkableCard({
            key: item.line.id,
            conversationId: item.conversationId,
            closed: item.closed,
          }),
        )
        .map((item) => item.line.id),
    }));
  }
  sync(columns: BoardColumnView[]): void {
    if (columns === this.columns) return;
    const keys = (value: BoardColumnView[]) =>
      value.map((column) => column.items.map((item) => item.line.id));
    const before = keys(this.columns);
    this.columns = columns;
    this.cursor =
      this.cursor === null
        ? firstCursor(this.shape())
        : followCursor(before, keys(columns), this.cursor);
    this.marks = reconcileMarks(this.marks, this.columnKeys());
  }
  mark(): void {
    if (this.moving) return;
    const at = this.cursor;
    const column = at === null ? undefined : this.columns[at.column];
    const item = column?.items[at?.index ?? -1];
    const result = markCard(
      item
        ? { key: item.line.id, conversationId: item.conversationId, closed: item.closed }
        : undefined,
      this.marks,
      column?.name ?? "",
    );
    this.marks = result.marks;
    if (result.message) this.env.controller?.notify(result.message);
    this.env.changed();
  }
  selectTarget(move: TargetMove, count: number): void {
    if (this.moving || this.marks.keys.length === 0) return;
    const order = this.columns.map((column) => column.name);
    const target =
      move === "first" || move === "last"
        ? edgeTarget(order, move === "last")
        : shiftTarget(order, this.marks, move === "left" ? -1 : 1, count);
    if (target === null || target === this.marks.target) return;
    this.marks = { ...this.marks, target };
    this.env.changed();
  }
  beforeOpen(): boolean {
    if (this.marks.keys.length === 0) return false;
    if (this.moving) return true;
    if (!canMove(this.marks)) {
      this.env.controller?.notify(markMessages.chooseTarget);
      return true;
    }
    void this.moveMarked();
    return true;
  }
  private async moveMarked(): Promise<void> {
    const status = moveStatus(this.marks);
    const setStatus = this.env.setStatus;
    if (status === null || !setStatus) return;
    const column = this.columns.find((value) => value.name === this.marks.column);
    const cards = this.marks.keys.flatMap((key) => {
      const item = column?.items.find((value) => value.line.id === key);
      return item?.conversationId === undefined
        ? []
        : [{ key, id: item.conversationId, remainsUrgent: item.remainsUrgent === true }];
    });
    this.moving = true;
    this.env.changed();
    try {
      const results = await moveMarkedCards(cards, status, setStatus);
      const succeeded = new Set(results.flatMap((result) => (result.ok ? [result.key] : [])));
      const firstFailure = results.find((result) => !result.ok);
      const remaining = cards.filter(
        (card) => succeeded.has(card.key) && card.remainsUrgent,
      ).length;
      this.marks = reconcileMarks(removeMarks(this.marks, succeeded), this.columnKeys());
      const message = moveResultMessage({
        failed: firstFailure !== undefined,
        message: firstFailure?.message ?? null,
        remaining,
      });
      if (message) this.env.controller?.notify(message.message, message.kind);
    } finally {
      this.moving = false;
      if (!this.disposed) this.env.changed();
    }
  }
  items(): BoardItem[] {
    return this.columns.flatMap((column) => column.items);
  }
  lines(): LineInfo[] {
    return this.columns.flatMap((column) =>
      column.items.map((item) => ({ ...item.line, group: column.name })),
    );
  }
  flatIndex(at: BoardCursor | null = this.cursor): number {
    if (at === null) return 0;
    return (
      this.columns.slice(0, at.column).reduce((total, column) => total + column.items.length, 0) +
      at.index
    );
  }
  cursorAt(line: number): BoardCursor | null {
    let rest = Math.max(0, Math.min(line, this.items().length - 1));
    for (const [column, value] of this.columns.entries()) {
      if (rest < value.items.length) return { column, index: rest };
      rest -= value.items.length;
    }
    return null;
  }
  move(next: BoardCursor | null): void {
    if (next === null) return;
    this.cursor = next;
    this.env.changed();
  }
  position(): SavedPosition {
    const line = this.flatIndex();
    const id = this.items()[line]?.line.id;
    return { line, column: 0, topLine: line, ...(id === undefined ? {} : { id }) };
  }
  place(position: SavedPosition): void {
    const byId = position.id ? this.items().findIndex((item) => item.line.id === position.id) : -1;
    this.move(this.cursorAt(byId >= 0 ? byId : position.line));
  }
  private searchTexts(): string[] {
    return this.items().map((item) => item.line.text);
  }
  search(query: string, direction: 1 | -1, preview: boolean): boolean {
    this.searchOrigin ??= this.cursor;
    const origin = this.searchOrigin;
    if (!preview) this.searchOrigin = null;
    const found = query
      ? searchLine(this.searchTexts(), this.flatIndex(origin), query, direction)
      : null;
    if (found) this.move(this.cursorAt(found.index));
    else if (preview) this.move(origin);
    else this.env.changed();
    if (!preview) this.notifySearch(query, direction, found);
    return found !== null;
  }
  endSearch(): void {
    if (this.searchOrigin !== null) this.move(this.searchOrigin);
    this.searchOrigin = null;
    this.env.changed();
  }
  private repeatSearch(reverse: boolean): void {
    const last = this.env.controller?.lastSearch;
    if (!last || this.cursor === null) return;
    const direction = (reverse ? -last.direction : last.direction) as 1 | -1;
    const found = searchLine(this.searchTexts(), this.flatIndex(), last.query, direction);
    if (found) this.move(this.cursorAt(found.index));
    else this.env.changed();
    this.notifySearch(last.query, direction, found);
  }
  private notifySearch(query: string, direction: 1 | -1, found: { wrapped: boolean } | null): void {
    const controller = this.env.controller;
    if (!found) controller?.notify(`見つかりません: ${query}`);
    else if (found.wrapped)
      controller?.notify(
        direction === 1
          ? "末尾まで検索したので先頭から続けます"
          : "先頭まで検索したので末尾から続けます",
      );
  }
  escape(): void {
    if (this.moving) return;
    this.pending = "";
    if (this.marks.keys.length > 0) this.marks = noMarks;
    this.env.changed();
  }
  builtin(key: string, count: number | undefined): boolean {
    const controller = this.env.controller;
    const done = (handled = true) => {
      this.pending = "";
      if (controller?.snapshot().number) controller.update({ number: "" });
      return handled;
    };
    const at = this.cursor;
    const shape = this.shape();
    if (this.pending) {
      const combo = this.pending + key;
      this.pending = "";
      if (combo === "gg") {
        if (at) this.move(columnEdge(shape, at, false));
        return done();
      }
      if (combo === "yy") {
        const item = at === null ? undefined : this.items()[this.flatIndex()];
        const clipboard = controller?.options.clipboard;
        if (item && clipboard) void copyText(item.copy, clipboard, COPY_FAILURE);
        return done();
      }
      done();
    }
    switch (key) {
      case "j":
      case "<Down>":
      case "k":
      case "<Up>": {
        const step = (count ?? 1) * (key === "j" || key === "<Down>" ? 1 : -1);
        if (at) this.move(vertical(shape, at, step));
        return done();
      }
      case "G":
        if (at) this.move(columnEdge(shape, at, true));
        return done();
      case "<C-d>":
      case "<C-u>":
        if (at) this.move(vertical(shape, at, this.env.halfPage(at) * (key === "<C-d>" ? 1 : -1)));
        return done();
      case "/":
      case "?":
        controller?.openItemSearch(SIDE, key === "/" ? 1 : -1);
        return done();
      case "n":
      case "N":
        this.repeatSearch(key === "N");
        return done();
      case "g":
      case "y":
        this.pending = key;
        return true;
      case "V":
      case "v":
      case "<C-v>":
        return done();
      default:
        return done(false);
    }
  }
}

export function registerBoardActions(controller: BufferController, views: string[]) {
  const move = (context: { window: string; line: number; count?: number }, next: BoardMove) => {
    const groups: string[] = [];
    const lines = controller.windowLines(context.window);
    const position = lines.map((line) => {
      const group = line.group ?? "";
      if (groups.at(-1) !== group) groups.push(group);
      return groups.length - 1;
    });
    const shape = groups.map((_, column) => position.filter((value) => value === column).length);
    const column = position[context.line];
    if (column === undefined) return;
    const index = context.line - position.indexOf(column);
    const to = next(shape, { column, index }, context.count ?? 1);
    const line = position.indexOf(to.column) + to.index;
    controller.place(context.window, line, 0);
  };
  const moves: [string, string, BoardMove][] = [
    ["board.left", "左のカラムのカードへ", (s, a, n) => horizontal(s, a, -1, n)],
    ["board.right", "右のカラムのカードへ", (s, a, n) => horizontal(s, a, 1, n)],
    ["board.first", "最初のカラムのカードへ", (s, a) => outerColumn(s, a, false)],
    ["board.last", "最後のカラムのカードへ", (s, a) => outerColumn(s, a, true)],
  ];
  const removers = moves.map(([name, label, next]) =>
    controller.actions.register({
      name,
      label,
      group: "そのほか",
      where: "一覧とプロジェクトのボード",
      views,
      run: (context) => move(context, next),
    }),
  );
  removers.push(
    controller.actions.register({
      name: "board.mark",
      label: "カーソルのカードのマークを付ける / 外す",
      group: "そのほか",
      where: "一覧とプロジェクトのボード",
      views,
      run: () => {},
    }),
  );
  return () => removers.forEach((remove) => remove());
}

function boardMarksStatus(marks: BoardMarks, columns: BoardColumnView[]): BoardMarksStatus | null {
  if (marks.keys.length === 0) return null;
  const targetLabel =
    marks.target !== null && marks.target !== marks.column
      ? (columns.find((column) => column.name === marks.target)?.label ?? marks.target)
      : null;
  return { count: marks.keys.length, targetLabel };
}

export function Board({
  label,
  viewName,
  posKey,
  columns,
  empty,
  onReorderColumns,
  setStatus,
}: {
  empty?: ReactNode;
  label: string;
  viewName: string;
  posKey: string;
  columns: BoardColumnView[];
  onReorderColumns?: (order: string[]) => Promise<void>;
  setStatus?: (id: string, status: ConversationStatus) => Promise<unknown>;
}) {
  const controller = useContext(BufferControllerContext);
  const frameTitle = useContext(FrameContext);
  const opening = useContext(ScreenOpeningContext);
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const [ownSplit] = useState(() => splitId ?? controller?.splitWindows.focused ?? "w1");
  const snapshot = useSyncExternalStore(
    controller?.subscribe ?? noSubscribe,
    controller?.snapshot ?? noSnapshot,
  );
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const host = useRef<HTMLDivElement | null>(null);
  const [model] = useState(
    () =>
      new BoardModel({
        controller,
        changed: () => rerender(),
        halfPage: (cursor) => halfPage(host.current, cursor),
        setStatus,
      }),
  );
  const [drag, setDrag] = useState<DragView | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const dragSession = useRef<ColumnDragSession | null>(null);
  const savingDrag = useRef(false);
  const visibleColumns = orderedColumns(columns, drag?.order ?? optimisticOrder);
  model.sync(visibleColumns);
  const [target] = useState<ItemKeyTarget>(() => ({
    visual: () => false,
    clearPending: () => {
      model.pending = "";
    },
    beforeOpen: () => model.beforeOpen(),
    builtin: (key, count) => model.builtin(key, count),
    escape: () => model.escape(),
    exitVisual: () => {},
    openField: () => false,
    editField: () => false,
    stepField: () => false,
    search: (query, direction, preview) => model.search(query, direction, preview),
    endSearch: () => model.endSearch(),
  }));
  const [identity] = useState(() => ({}));

  useEffect(() => {
    if (!controller) return;
    const moves: [string, TargetMove][] = [
      ["board.left", "left"],
      ["board.right", "right"],
      ["board.first", "first"],
      ["board.last", "last"],
    ];
    const removers = [
      controller.registerActionInterceptor("board.mark", {
        views: [viewName],
        splitId: ownSplit,
        run: () => {
          model.mark();
          return true;
        },
      }),
      ...moves.map(([name, move]) =>
        controller.registerActionInterceptor(name, {
          views: [viewName],
          splitId: ownSplit,
          run(context) {
            if (model.marks.keys.length === 0) return false;
            model.selectTarget(move, context.count ?? 1);
            return true;
          },
        }),
      ),
    ];
    return () => removers.forEach((remove) => remove());
  }, [controller, viewName, ownSplit, model]);

  useEffect(() => {
    if (!controller) return;
    controller.setBoardMarks(ownSplit, boardMarksStatus(model.marks, model.columns));
  }, [controller, ownSplit, model, model.marks, model.columns]);

  useEffect(() => {
    model.disposed = false;
    return () => {
      model.disposed = true;
      controller?.setBoardMarks(ownSplit, null);
    };
  }, [controller, ownSplit, model]);

  useEffect(() => {
    const element = host.current;
    const window: WindowHandle = {
      identity,
      ready: () => true,
      name: frameTitle ?? label,
      url: controller?.splitUrl(splitId) ?? "/",
      opening: opening ?? controller?.splitOpening(splitId),
      entry: controller?.splitEntry(splitId),
      view: viewName,
      posKey,
      focus: () => {
        element?.focus();
        controller?.update({ mode: "NORMAL" });
      },
      contains: (target) => target instanceof Node && !!element?.contains(target),
      lines: () => model.lines(),
      position: () => model.position(),
      place: (position) => model.place(position),
      moveCursor: (line) => model.move(model.cursorAt(line)),
      scrollCursor: () => rerender(),
      items: target,
    };
    const unregister = controller?.registerWindow(SIDE, window, undefined, splitId);
    return () => {
      dragSession.current?.cleanup();
      unregister?.();
    };
  }, []);

  const cursor = model.cursor;
  const marks = model.marks;
  const scrollState = useRef<{
    cursor: BoardCursor | null;
    target: string | null;
    marked: number;
  }>({ cursor: null, target: null, marked: 0 });
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const previous = scrollState.current;
    const marked = marks.keys.length;
    const target = marked > 0 ? marks.target : null;
    scrollState.current = { cursor, target, marked };
    if (target !== null && previous.marked > 0 && target !== previous.target) {
      const column = element.querySelector<HTMLElement>(`[data-column="${target}"]`);
      const index = model.columns.findIndex((value) => value.name === target);
      if (column) scrollColumnHorizontally(element, column, index === 0);
      return;
    }
    if (cursor === null) return;
    const card = element.querySelector<HTMLElement>(`[data-card="${model.flatIndex(cursor)}"]`);
    const column = card?.closest<HTMLElement>("[data-column]");
    if (!card || !column) return;
    const cleared = previous.marked > 0 && marked === 0;
    const moved =
      previous.cursor === null ||
      previous.cursor.column !== cursor.column ||
      previous.cursor.index !== cursor.index;
    if (!cleared && !moved && target !== null) return;
    scrollColumnHorizontally(element, column, cursor.column === 0);
    const head = column.querySelector<HTMLElement>("[data-column-head]")?.offsetHeight ?? 0;
    const top = cursor.index === 0 ? 0 : card.offsetTop - head - 6;
    const bottom = card.offsetTop + card.offsetHeight + 8;
    if (top < element.scrollTop) element.scrollTop = Math.max(0, top);
    else if (bottom > element.scrollTop + element.clientHeight)
      element.scrollTop = bottom - element.clientHeight;
  }, [cursor, marks, model]);

  const startColumnDrag = (event: ReactPointerEvent<HTMLDivElement>, name: string) => {
    if (
      event.button !== 0 ||
      !onReorderColumns ||
      savingDrag.current ||
      dragSession.current !== null
    )
      return;
    const hostElement = host.current;
    if (!hostElement) return;
    controller?.focusFromPointer(SIDE, splitId);
    event.preventDefault();
    const order = Array.from(hostElement.querySelectorAll<HTMLElement>("[data-column]")).flatMap(
      (element) => (element.dataset.column ? [element.dataset.column] : []),
    );
    const session: ColumnDragSession = {
      name,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      gap: null,
      line: null,
      order,
      cleanup: () => {},
    };
    const updateGap = () => {
      const element = host.current;
      if (!element) return;
      const geometry = measureBoard(element);
      const currentOrder = geometry.columns.map((column) => column.name);
      const decision = decideColumnDrop({
        order: currentOrder,
        dragged: session.name,
        columns: geometry.columns,
        board: geometry.board,
        pointer: { x: session.x, y: session.y },
      });
      const gap = decision.kind === "outside" ? null : decision.gap;
      session.gap = gap;
      session.line = gap === null ? null : dropLine(geometry.columns, gap, geometry.row);
      setDrag({
        active: true,
        name: session.name,
        x: session.x,
        y: session.y,
        gap,
        line: session.line,
        order: session.order,
      });
    };
    const startAutoScroll = () => {
      const tick = () => {
        if (!session.active || dragSession.current !== session) return;
        const element = host.current;
        if (element) {
          const rect = element.getBoundingClientRect();
          const edge = 48;
          const speed = 12;
          const delta =
            session.x < rect.left + edge ? -speed : session.x > rect.right - edge ? speed : 0;
          if (delta !== 0) {
            const before = element.scrollLeft;
            element.scrollLeft = Math.max(0, before + delta);
            if (element.scrollLeft !== before) updateGap();
          }
        }
        if (typeof requestAnimationFrame === "function")
          session.frame = requestAnimationFrame(tick);
      };
      if (typeof requestAnimationFrame === "function") session.frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      if (session.frame !== undefined && typeof cancelAnimationFrame === "function")
        cancelAnimationFrame(session.frame);
      session.cleanup = () => {};
      if (dragSession.current === session) dragSession.current = null;
    };
    const move = (next: PointerEvent) => {
      if (!session.active) {
        if (Math.hypot(next.clientX - session.startX, next.clientY - session.startY) < 4) return;
        session.active = true;
        startAutoScroll();
      }
      next.preventDefault();
      session.x = next.clientX;
      session.y = next.clientY;
      updateGap();
    };
    const up = (next: PointerEvent) => {
      const wasActive = session.active;
      const pointer = { x: next.clientX, y: next.clientY };
      stop();
      if (!wasActive) {
        setDrag(null);
        return;
      }
      const element = host.current;
      setDrag(null);
      if (!element) return;
      const geometry = measureBoard(element);
      const decision = decideColumnDrop({
        order: geometry.columns.map((column) => column.name),
        dragged: session.name,
        columns: geometry.columns,
        board: geometry.board,
        pointer,
      });
      if (decision.kind !== "move") return;
      setOptimisticOrder(decision.order);
      savingDrag.current = true;
      void onReorderColumns(decision.order)
        .then(() => setOptimisticOrder(null))
        .catch((error: unknown) => {
          setOptimisticOrder(null);
          controller?.notify(
            error instanceof Error ? error.message : boardColumnsSaveFailureMessage,
            "error",
          );
        })
        .finally(() => {
          savingDrag.current = false;
        });
    };
    const cancel = () => {
      stop();
      setDrag(null);
    };
    const key = (next: KeyboardEvent) => {
      if (next.key !== "Escape") return;
      next.preventDefault();
      next.stopPropagation();
      cancel();
    };
    session.cleanup = cancel;
    dragSession.current = session;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  };

  const active = snapshot
    ? (splitId === undefined || snapshot.splitId === splitId) && snapshot.active === SIDE
    : true;
  const markedKeys = new Set(model.marks.keys);
  const targetShown =
    model.marks.keys.length > 0 &&
    model.marks.target !== null &&
    model.marks.target !== model.marks.column;
  let flat = 0;
  return (
    <div
      ref={host}
      role={empty ? "group" : "listbox"}
      aria-label={label}
      tabIndex={0}
      className={`relative min-h-0 flex-1 overflow-auto px-3 pb-6 outline-none ${drag?.active ? "cursor-grabbing select-none" : ""}`}
      onMouseDown={(event) => {
        if (splitId !== undefined) return;
        if (controller?.commandOwnsWindow(SIDE, splitId)) event.preventDefault();
        controller?.focus(SIDE);
      }}
      onFocus={(event) => {
        if (event.target !== host.current) return;
        controller?.rememberActive(SIDE, splitId);
        if (splitId === undefined || controller?.snapshot().splitId === splitId)
          controller?.update({ active: SIDE, mode: "NORMAL", commandFocused: false });
      }}
      onKeyDown={(event) => {
        if (event.target !== host.current) return;
        controller?.receiveItemKey(event.nativeEvent, SIDE, viewName, target);
      }}
    >
      {empty}
      <div data-board-row="" className="relative flex items-start gap-[10px] pt-2">
        {drag?.active && drag.line ? (
          <div
            aria-hidden="true"
            data-column-drop-line=""
            className="pointer-events-none absolute z-20 w-[2px] bg-accent"
            style={{ left: drag.line.left, top: drag.line.top, height: drag.line.height }}
          />
        ) : null}
        {visibleColumns.map((column, columnIndex) => {
          const isTarget = targetShown && column.name === model.marks.target;
          return (
            <section
              key={column.name}
              role="group"
              aria-label={column.label}
              data-column={column.name}
              style={
                isTarget
                  ? { outline: "2px solid var(--color-accent)", outlineOffset: "-2px" }
                  : undefined
              }
              className={`min-w-[14rem] flex-[1_1_0] rounded-lg bg-ground px-1.5 pb-1.5 ${drag?.active && drag.name === column.name ? "opacity-40" : ""}`}
            >
              <div
                data-column-head=""
                onPointerDown={(event) => startColumnDrag(event, column.name)}
                className="sticky top-0 z-[1] flex items-baseline gap-2 rounded-t-lg bg-ground px-1 pt-2.5 pb-1 text-[13px] font-bold"
              >
                <span>{column.label}</span>
                <span
                  className={`font-mono text-[12px] ${column.hot ? "font-bold text-wait" : "font-normal text-muted"}`}
                >
                  {column.count}
                </span>
                {isTarget ? (
                  <span className="ml-auto text-[11px] font-bold text-accent">移動先</span>
                ) : null}
              </div>
              {column.items.map((item, index) => {
                const at = flat++;
                const here = cursor?.column === columnIndex && cursor.index === index;
                const marked = markedKeys.has(item.line.id);
                return (
                  <div
                    key={item.line.id}
                    role="option"
                    aria-selected={here}
                    data-card={at}
                    data-line={at}
                    className={`mt-2 rounded-md border px-2.5 pt-[9px] pb-2 text-[13px] leading-5 ${marked ? "bg-sel" : "bg-surface"} ${item.dashed ? "border-dashed" : ""} ${
                      here
                        ? active
                          ? "border-line outline-2 outline-offset-1 outline-accent"
                          : "border-muted"
                        : marked
                          ? "border-[color-mix(in_srgb,var(--color-accent)_35%,var(--color-line))]"
                          : "border-line"
                    }`}
                    onMouseDown={() => {
                      controller?.focusFromPointer(SIDE, splitId);
                      model.move({ column: columnIndex, index });
                    }}
                    onDoubleClick={() => controller?.openFromPointer(SIDE, at, undefined, splitId)}
                  >
                    {item.content(marked)}
                  </div>
                );
              })}
              {column.items.length === 0 && column.empty !== null ? (
                <div className="px-1 pt-2 pb-0.5 text-[12px] text-muted">{column.empty}</div>
              ) : null}
            </section>
          );
        })}
        <div aria-hidden="true" className="w-0.5 flex-none self-stretch" />
      </div>
      {drag?.active ? (
        <div
          aria-hidden="true"
          data-column-drag-badge=""
          className="pointer-events-none fixed z-50 flex items-baseline gap-2 rounded-md border border-line bg-surface/80 px-2 py-1 text-[13px] font-bold shadow-lg"
          style={{ left: drag.x + 12, top: drag.y + 12 }}
        >
          <span>{columns.find((column) => column.name === drag.name)?.label}</span>
          <span className="font-mono text-[12px] font-normal text-muted">
            {columns.find((column) => column.name === drag.name)?.count}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function halfPage(element: HTMLElement | null, cursor: BoardCursor | null): number {
  if (!element || cursor === null) return 1;
  const cards = [
    ...(element
      .querySelectorAll<HTMLElement>("[data-column]")
      [cursor.column]?.querySelectorAll<HTMLElement>("[data-card]") ?? []),
  ];
  const height =
    cards.reduce((total, card) => total + card.offsetHeight + 8, 0) / (cards.length || 1);
  return Math.max(1, Math.floor(element.clientHeight / 2 / (height || 1)));
}
