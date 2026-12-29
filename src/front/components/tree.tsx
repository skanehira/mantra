import { reviewCount, type ImprovementsStore } from "../lib/improvements-api";
import { improvementWork } from "../lib/improvement-work";
import {
  useContext,
  useSyncExternalStore,
  useLayoutEffect,
  useState,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: ツリーを離れたらドラッグ中の window の listener を外す
import { useEffect } from "react";
import type { ProjectsResponse, TreeConversationSign } from "../../shared/inbox/schema";
import { projectOrderSaveFailureMessage } from "../../shared/api/project";
import { BufferControllerContext, type BufferController } from "../buffer/controller";
import { formatElapsed } from "../../shared/inbox/elapsed";
import { controls, focusKey, moveFocus, useFocusWindow } from "../buffer/focus-keys";
import { highlighted } from "../items/highlighted";
import { treeContents, treeParent } from "./tree-state";
import { placeTreeTip } from "./tree-tip";
import { eventKey } from "../buffer/keymap/notation";
import { decideProjectDrop, type DragRect, type ProjectBlockGeometry } from "./tree-drag";

import { ConversationApiError } from "../lib/conversation/api";
import type { InboxStore } from "../lib/inbox-store";
import { projectColor } from "../lib/project-color";
import type { ProjectRemoval } from "../lib/projects/removal";
import { routeUrl, type Route } from "../lib/routes";
import type { RowActions } from "../pages/inbox";
import { NfIcon, type NfIconName } from "./NfIcon";

import { WorkingMark, WorkProgressBar, type MotionPreference, type Schedule } from "./working-line";

const treeSigns: Record<TreeConversationSign, { mark: string; word: string; tone: string }> = {
  decision: { mark: "?", word: "判断待ち", tone: "text-wait" },
  instruction: { mark: "›", word: "指示待ち", tone: "text-accent" },
  working: { mark: "✻", word: "作業中", tone: "text-doing" },
  waiting: { mark: "○", word: "待ち", tone: "text-muted" },
  done: { mark: "✓", word: "完了", tone: "text-done" },
  merge_approval: { mark: "", word: "マージ承認待ち", tone: "text-muted" },
};
const counted = [
  ["decision", "判断待ち"],
  ["instruction", "指示待ち"],
  ["working", "作業中"],
] as const;
const otherSplitLabel = "別の分割ウィンドウで開いています";

type TreeMotion = { motion: MotionPreference; schedule: Schedule };
type ProjectDragView = {
  active: boolean;
  projectId: string;
  name: string;
  x: number;
  y: number;
  gap: number | null;
  lineTop: number | null;
  orderIds: string[];
  maxWidth: number;
};
type ProjectDragSession = {
  projectId: string;
  name: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  orderIds: string[];
  maxWidth: number;
  frame?: number;
  cleanup: () => void;
};

function orderedProjects<T extends { id: string }>(
  projects: readonly T[],
  order: readonly string[] | null,
): T[] {
  if (!order) return [...projects];
  const byId = new Map(projects.map((project) => [project.id, project]));
  const result = order.flatMap((id) => {
    const project = byId.get(id);
    return project ? [project] : [];
  });
  for (const project of projects) if (!order.includes(project.id)) result.push(project);
  return result;
}

function measureProjects(list: HTMLElement) {
  const blocks: ProjectBlockGeometry[] = Array.from(
    list.querySelectorAll<HTMLElement>("[data-project-block]"),
  ).flatMap((element) => {
    const id = element.dataset.projectBlock;
    if (!id) return [];
    const rect = element.getBoundingClientRect();
    return [{ id, top: rect.top, height: rect.height }];
  });
  const rect = list.getBoundingClientRect();
  const area: DragRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  return { blocks, area };
}

function projectDropLine(
  blocks: readonly ProjectBlockGeometry[],
  gap: number,
  list: HTMLElement,
): number | null {
  if (!blocks.length) return null;
  const first = blocks[0]!;
  const last = blocks[blocks.length - 1]!;
  const y =
    gap <= 0
      ? first.top - 2
      : gap >= blocks.length
        ? last.top + last.height + 2
        : (blocks[gap - 1]!.top + blocks[gap - 1]!.height + blocks[gap]!.top) / 2;
  return y - list.getBoundingClientRect().top;
}

function Sign({ sign, motion }: { sign: TreeConversationSign; motion: TreeMotion }) {
  const still = useSyncExternalStore(motion.motion.subscribe, motion.motion.snapshot);
  const spinning = sign === "working";
  return (
    <span
      role="img"
      aria-label={treeSigns[sign].word}
      className={`inline-block w-[1em] text-center font-mono font-bold ${treeSigns[sign].tone}`}
    >
      {spinning ? (
        <WorkingMark still={still} schedule={motion.schedule} />
      ) : sign === "merge_approval" ? (
        <NfIcon name="git_pull_request" size={13} />
      ) : (
        treeSigns[sign].mark
      )}
    </span>
  );
}

type TerminalTarget = {
  projectId: string | null;
  projectName: string | null;
  worktreeId: string | null;
};
export type TreeTerminalActions = {
  open(target: TerminalTarget, beforeShow: () => void): Promise<void>;
  end(id: string): Promise<void>;
};

async function reloadWhenMissing(store: InboxStore, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    if (error instanceof ConversationApiError && error.status === 404) await store.reload();
    throw error;
  }
}

function titleNodes(item: HTMLElement) {
  const nodes: Node[] = [];
  let atStart = true;
  for (const node of Array.from(item.childNodes)) {
    if (
      node instanceof Element &&
      (node.classList.contains("nf") || node.querySelector(".nf") !== null)
    )
      continue;
    const clone = node.cloneNode(true);
    if (atStart && clone.nodeType === Node.TEXT_NODE) {
      const text = clone as Text;
      text.data = text.data.replace(/^\s+/, "");
      if (!text.data) continue;
    }
    atStart = false;
    nodes.push(clone);
  }
  return nodes;
}

function FullTitle({ button }: { button: HTMLElement }) {
  const popup = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const lineArrow = useRef<HTMLSpanElement>(null);
  const surfaceArrow = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = popup.current!;
    const content = body.current!;
    const outerArrow = lineArrow.current!;
    const innerArrow = surfaceArrow.current!;
    const panel = button.closest("section");
    const list = button.closest("[data-tree-list]");
    if (!panel || !list) return;
    const page = button.ownerDocument.defaultView!;
    const update = () => {
      el.hidden = true;
      if (!button.isConnected) return;
      const rect = button.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) return;
      const clipped = [...button.querySelectorAll<HTMLElement>("[data-clip]")].filter(
        (item) => item.scrollWidth > item.clientWidth,
      );
      if (!clipped.length) return;
      content.replaceChildren(...titleNodes(clipped[0]));
      if (clipped.length > 1) {
        const sub = button.ownerDocument.createElement("span");
        sub.className = "mt-1 block text-[12px] leading-[17px] text-muted";
        sub.append(...titleNodes(clipped[1]));
        content.append(sub);
      }
      const treeRight = panel.getBoundingClientRect().right;
      const rem = parseFloat(page.getComputedStyle(page.document.documentElement).fontSize) || 16;
      const spot = placeTreeTip({
        treeRight,
        buttonTop: rect.top,
        buttonHeight: rect.height,
        cardHeight: 0,
        screenWidth: page.innerWidth,
        screenHeight: page.innerHeight,
        rem,
      });
      el.style.left = `${spot.left}px`;
      el.style.maxWidth = `${spot.width}px`;
      el.hidden = false;
      const placed = placeTreeTip({
        treeRight,
        buttonTop: rect.top,
        buttonHeight: rect.height,
        cardHeight: el.offsetHeight,
        screenWidth: page.innerWidth,
        screenHeight: page.innerHeight,
        rem,
      });
      el.style.top = `${placed.top}px`;
      outerArrow.style.top = `${placed.arrow - 8}px`;
      innerArrow.style.top = `${placed.arrow - 7}px`;
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(button);
    observer?.observe(list);
    page.addEventListener("resize", update);
    list.addEventListener("scroll", update);
    return () => {
      observer?.disconnect();
      page.removeEventListener("resize", update);
      list.removeEventListener("scroll", update);
    };
  });
  return (
    <div
      role="tooltip"
      ref={popup}
      hidden
      className="pointer-events-none fixed z-[15] w-fit rounded-lg border border-line bg-surface px-3 py-2 text-[13px] leading-[19px] font-medium text-ink wrap-anywhere shadow-lg"
    >
      <div ref={body} />
      <span
        ref={lineArrow}
        aria-hidden="true"
        data-tree-tip-arrow=""
        className="pointer-events-none absolute"
        style={{
          left: -9,
          width: 0,
          height: 0,
          borderTop: "7px solid transparent",
          borderBottom: "7px solid transparent",
          borderRight: "9px solid var(--color-line)",
        }}
      />
      <span
        ref={surfaceArrow}
        aria-hidden="true"
        className="pointer-events-none absolute"
        style={{
          left: -8,
          width: 0,
          height: 0,
          borderTop: "6px solid transparent",
          borderBottom: "6px solid transparent",
          borderRight: "8px solid var(--color-surface)",
        }}
      />
    </div>
  );
}

function Dot({ colorIndex }: { colorIndex: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-2 shrink-0 rounded-[2px]"
      style={{ background: projectColor(colorIndex) }}
    />
  );
}

function OtherSplitNote() {
  return <span className="sr-only">{otherSplitLabel}</span>;
}

const treeIcons = {
  統計: { name: "graph", size: 15 },
  改善案: { name: "lightbulb_sparkle", size: 15 },
  設定: { name: "settings_gear", size: 15 },
  ヘルプ: { name: "question", size: 15 },
  定期タスク: { name: "clock", size: 15 },
  検索: { name: "search", size: 15 },
  会話: { name: "comment", size: 15 },
} as const satisfies Record<string, { name: NfIconName; size: number }>;

function Icon({
  name,
  scheduleTaskCount = 0,
}: {
  name: keyof typeof treeIcons;
  scheduleTaskCount?: number;
}) {
  if (name === "会話") {
    const clock = scheduleTaskCount > 0;
    return (
      <span
        role="img"
        aria-label={clock ? `定期タスク ${scheduleTaskCount} 件` : "会話"}
        className="inline-block shrink-0 align-[-2px]"
      >
        <NfIcon name={clock ? "clock" : "comment"} size={15} />
      </span>
    );
  }
  const icon = treeIcons[name];
  return (
    <span className="inline-block shrink-0 align-[-2px]">
      <NfIcon name={icon.name} size={icon.size} />
    </span>
  );
}

function ImprovementsLink({
  store,
  link,
  motion,
  accent,
  other,
}: {
  store: ImprovementsStore;
  link: Record<string, unknown>;
  motion: TreeMotion;
  accent: boolean;
  other: boolean;
}) {
  const { data, round } = useSyncExternalStore(store.subscribe, store.snapshot);
  const still = useSyncExternalStore(motion.motion.subscribe, motion.motion.snapshot);
  const items = data?.improvements ?? [];
  const count = reviewCount(items);
  const work = improvementWork(round?.state ?? null, items, data?.lastApply?.replying ?? false);
  const chip = count > 0 ? <span className="ml-auto text-accent">{count}</span> : null;
  const label = [
    "改善案",
    work?.text,
    work?.count,
    count > 0 ? `レビューを待つ改善案 ${count} 件` : null,
    other ? otherSplitLabel : null,
  ]
    .filter(Boolean)
    .join("、");
  if (!work)
    return (
      <button
        type="button"
        aria-label={label}
        className={"flex w-full items-center gap-1.5 px-1 py-1" + (accent ? " text-accent" : "")}
        {...link}
      >
        <Icon name="改善案" />
        改善案
        {chip}
      </button>
    );
  return (
    <button
      type="button"
      aria-label={label}
      className="flex w-full flex-col !items-stretch !gap-0 px-1 !py-1.5"
      {...link}
    >
      <span className={"flex items-center gap-1.5" + (accent ? " text-accent" : "")}>
        <span
          aria-hidden="true"
          className={
            "inline-block w-[15px] shrink-0 text-center font-mono font-bold " +
            (accent ? "text-accent" : "text-doing")
          }
        >
          <WorkingMark still={still} schedule={motion.schedule} />
        </span>
        改善案
        {chip}
      </span>
      <span className="pl-[21px] text-left text-[12px] leading-5 font-normal text-doing">
        {work.text}
      </span>
      {work.count === null ? null : (
        <>
          <span className="pl-[21px] text-left text-[12px] leading-5 font-normal text-muted tabular-nums">
            {work.count}
          </span>
          <WorkProgressBar percent={work.percent ?? 0} className="mt-[3px] ml-[21px]" />
        </>
      )}
    </button>
  );
}

export function Tree({
  store,
  route,
  routes,
  terminals,
  motion,
  schedule,
  improvements,
  openStats,
}: {
  store: InboxStore;
  route: Route;
  routes?: readonly Route[];
  terminals: Pick<TreeTerminalActions, "open">;
  improvements?: ImprovementsStore;
  openStats?: () => void;
} & TreeMotion) {
  const controller = useContext(BufferControllerContext)!;
  const state = useSyncExternalStore(store.projects.subscribe, store.projects.snapshot);
  const [expanded, setExpanded] = useState(() => controller.positions.expansion());
  const [query, setQuery] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [focused, setFocused] = useState<HTMLElement | null>(null);
  const term = query?.trim().toLowerCase() ?? null;
  const contents = treeContents(state.data, query ?? "", expanded);
  const { host, onFocus, request } = useFocusWindow(controller, "tree", {
    key: "tree",
    initial: "home",
    ready: !!state.data,
    fallback: treeParent,
    remember: (id) => (id === "filter" || id === "clear" ? "search" : id),
  });
  const search = useRef<HTMLInputElement>(null);
  const projectColors = new Map(
    (state.data?.projects ?? []).map((project) => [project.id, project.colorIndex]),
  );
  const [drag, setDrag] = useState<ProjectDragView | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const dragSession = useRef<ProjectDragSession | null>(null);
  const savingDrag = useRef(false);
  const suppressClick = useRef(false);
  const suppressClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const releaseClickCleanup = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      dragSession.current?.cleanup();
      releaseClickCleanup.current?.();
      releaseClickCleanup.current = null;
      if (suppressClickTimer.current !== null) clearTimeout(suppressClickTimer.current);
    },
    [],
  );
  const endClickSuppression = () => {
    if (suppressClickTimer.current !== null) clearTimeout(suppressClickTimer.current);
    suppressClickTimer.current = setTimeout(() => {
      suppressClick.current = false;
      suppressClickTimer.current = null;
    }, 0);
  };

  const startProjectDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    project: { id: string; name: string },
  ) => {
    if (
      event.button !== 0 ||
      contents.filtering ||
      savingDrag.current ||
      dragSession.current !== null
    )
      return;
    const hostElement = host.current;
    const list = hostElement?.querySelector<HTMLElement>("[data-project-list]");
    if (!hostElement || !list) return;
    suppressClick.current = false;
    releaseClickCleanup.current?.();
    releaseClickCleanup.current = null;
    event.currentTarget.focus();
    const orderIds = Array.from(list.querySelectorAll<HTMLElement>("[data-project-block]")).flatMap(
      (element) => (element.dataset.projectBlock ? [element.dataset.projectBlock] : []),
    );
    const maxWidth =
      hostElement.closest<HTMLElement>("[data-tree-panel]")?.getBoundingClientRect().width ??
      hostElement.getBoundingClientRect().width ??
      240;
    const session: ProjectDragSession = {
      projectId: project.id,
      name: project.name,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false,
      orderIds,
      maxWidth,
      cleanup: () => {},
    };
    const updateGap = () => {
      const currentList = host.current?.querySelector<HTMLElement>("[data-project-list]");
      if (!currentList) return;
      const { blocks, area } = measureProjects(currentList);
      const order = blocks.map((block) => block.id);
      const decision = decideProjectDrop({
        order,
        dragged: session.projectId,
        blocks,
        list: area,
        pointer: { x: session.x, y: session.y },
      });
      const gap = decision.kind === "outside" ? null : decision.gap;
      setDrag({
        active: true,
        projectId: session.projectId,
        name: session.name,
        x: session.x,
        y: session.y,
        gap,
        lineTop: gap === null ? null : projectDropLine(blocks, gap, currentList),
        orderIds: session.orderIds,
        maxWidth: session.maxWidth,
      });
    };
    const startAutoScroll = () => {
      const tick = () => {
        if (!session.active || dragSession.current !== session) return;
        const scroller = host.current?.querySelector<HTMLElement>("[data-tree-list]");
        if (scroller) {
          const rect = scroller.getBoundingClientRect();
          const edge = 48;
          const speed = 12;
          const delta =
            session.y < rect.top + edge ? -speed : session.y > rect.bottom - edge ? speed : 0;
          if (delta !== 0) {
            const before = scroller.scrollTop;
            scroller.scrollTop = Math.max(0, before + delta);
            if (scroller.scrollTop !== before) updateGap();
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
      window.removeEventListener("pointercancel", cancelPointer);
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
        suppressClick.current = true;
        host.current?.ownerDocument.getSelection()?.removeAllRanges();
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
      endClickSuppression();
      const currentList = host.current?.querySelector<HTMLElement>("[data-project-list]");
      setDrag(null);
      if (!currentList) return;
      const { blocks, area } = measureProjects(currentList);
      const decision = decideProjectDrop({
        order: blocks.map((block) => block.id),
        dragged: session.projectId,
        blocks,
        list: area,
        pointer,
      });
      if (decision.kind !== "move") return;
      setOptimisticOrder(decision.order);
      savingDrag.current = true;
      void store
        .saveProjectOrder(decision.order)
        .then(() => setOptimisticOrder(null))
        .catch((error: unknown) => {
          setOptimisticOrder(null);
          controller.notify(
            error instanceof Error ? error.message : projectOrderSaveFailureMessage,
            "error",
          );
        })
        .finally(() => {
          savingDrag.current = false;
        });
    };
    const cancel = (cause: "escape" | "pointer") => {
      const wasActive = session.active;
      stop();
      setDrag(null);
      if (!wasActive) return;
      suppressClick.current = true;
      if (cause === "escape") {
        const onRelease = () => {
          releaseClickCleanup.current = null;
          window.removeEventListener("pointerup", onRelease);
          endClickSuppression();
        };
        releaseClickCleanup.current = () => window.removeEventListener("pointerup", onRelease);
        window.addEventListener("pointerup", onRelease);
        return;
      }
      endClickSuppression();
    };
    const cancelPointer = () => cancel("pointer");
    const key = (next: KeyboardEvent) => {
      if (next.key !== "Escape") return;
      next.preventDefault();
      next.stopPropagation();
      cancel("escape");
    };
    session.cleanup = cancelPointer;
    dragSession.current = session;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancelPointer);
    window.addEventListener("keydown", key, true);
  };
  const toggle = (id: string, open: boolean) => {
    if (contents.filtering) return;
    const project = id.slice("project:".length);
    const next =
      id === "urgent"
        ? { ...expanded, urgent: open }
        : {
            ...expanded,
            projects: open
              ? [...new Set([...expanded.projects, project])]
              : expanded.projects.filter((value) => value !== project),
          };
    setExpanded(next);
    controller.positions.setExpansion(next);
  };
  useLayoutEffect(() => {
    const data = state.data;
    if (!data) return;
    const projects = expanded.projects.filter((id) => data.projects.some((p) => p.id === id));
    if (projects.length !== expanded.projects.length) {
      const next = { ...expanded, projects };
      setExpanded(next);
      controller.positions.setExpansion(next);
    }
  }, [expanded, state.data, controller]);
  const openRoutes = routes ?? [route];
  const multiple = openRoutes.length > 1;
  const itemKey = (item: Route) =>
    item.kind === "improvements"
      ? "/improvements"
      : item.kind === "schedule"
        ? "/schedule"
        : routeUrl({ kind: item.kind, id: item.id });
  const focusedKey = itemKey(route);
  const openKeys = new Set(openRoutes.map(itemKey));
  const marks = (url: string) => {
    const open = openKeys.has(url);
    const focused = focusedKey === url;
    return {
      open,
      focused,
      accent: multiple && focused,
      other: multiple && open && !focused,
    };
  };
  const link = (id: string, url: string) => {
    const item = marks(url);
    return {
      "data-focus": id,
      "data-open": item.open ? "" : undefined,
      "aria-current": item.focused ? ("page" as const) : undefined,
      onClick: () => {
        controller.pushJump("tree", 0);
        void controller.navigate(url);
      },
    };
  };
  const improvementsLink = link("improvements", "/improvements");
  const improvementsMark = marks("/improvements");
  const scheduleLink = link("schedule", "/schedule");
  const scheduleMark = marks("/schedule");
  const statsLink = link("stats", "/stats");
  const statsMark = marks("/stats");
  const settingsLink = link("settings", "/settings");
  const settingsMark = marks("/settings");
  const helpLink = link("help", "/help");
  const helpMark = marks("/help");
  const homeMark = marks("/");
  const close = () => {
    setQuery(null);
    request("search");
  };
  const find = () => {
    if (search.current) search.current.focus();
    else {
      setQuery("");
      request("filter");
    }
  };
  const local = (key: string) => {
    if (key === "/") return find();
    if (key === "<Esc>") {
      if (query !== null) close();
      return;
    }
    const root = host.current!;
    const target = root.ownerDocument.activeElement as HTMLElement;
    const id = target.dataset.focus ?? "";
    if (["h", "l", "<Left>", "<Right>"].includes(key)) {
      const right = key === "l" || key === "<Right>";
      const parent = treeParent(id);
      if (parent) {
        if (!right)
          controls(root)
            .find((button) => button.dataset.focus === parent)
            ?.focus();
      } else if (id === "urgent" || id.startsWith("project:") || id.startsWith("toggle:"))
        toggle(id.replace(/^toggle:/, "project:"), right);
      return;
    }
    if (id === "home" && (key === "<S-Tab>" || key === "k" || key === "<Up>")) {
      root
        .closest("[data-tree-panel]")
        ?.querySelector<HTMLElement>("[data-workspace-toggle]")
        ?.focus();
      return;
    }
    moveFocus(root, key, target);
  };
  const dot = (
    <span role="img" aria-label="未読" className="size-1.5 shrink-0 rounded-full bg-accent" />
  );
  const entry = (
    id: string,
    title: string,
    item: {
      id: string;
      sign: TreeConversationSign;
      unread: boolean;
      scheduleTaskCount?: number;
    },
    urgent?: ProjectsResponse["urgent"][number],
  ) => {
    const url = "/conversations/" + encodeURIComponent(item.id);
    const mark = marks(url);
    return (
      <button
        type="button"
        key={id}
        {...link(id, url)}
        data-conversation-id={item.id}
        data-removable=""
        data-result=""
        className={
          "w-full text-left " +
          (urgent ? "!items-start !py-2 " : "") +
          (item.unread ? "font-bold" : "")
        }
      >
        <span className="flex shrink-0 flex-col items-center gap-1">
          <Sign sign={item.sign} motion={{ motion, schedule }} />
          {urgent && item.unread ? dot : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className={"flex min-w-0 items-center gap-1" + (mark.accent ? " text-accent" : "")}>
            <Icon name="会話" scheduleTaskCount={item.scheduleTaskCount} />{" "}
            <span data-clip="" className={"min-w-0 truncate" + (mark.accent ? " text-accent" : "")}>
              {highlighted(title, term)}
            </span>
          </span>
          {urgent ? (
            <span className="mt-1 flex items-center gap-1.5 text-[11px] font-normal text-muted">
              <Dot colorIndex={projectColors.get(urgent.project.id) ?? 0} />
              <span data-clip="" className="min-w-0 flex-1 truncate">
                {highlighted(urgent.project.name, term)}
              </span>
              <span>{formatElapsed(urgent.lastActivityAt, { now: () => state.now })}</span>
            </span>
          ) : null}
        </span>
        {!urgent && item.unread ? dot : null}
        {mark.other ? <OtherSplitNote /> : null}
      </button>
    );
  };
  const terminal = (item: ProjectsResponse["homeTerminals"][number], target: TerminalTarget) => {
    const mark = marks(routeUrl({ kind: "terminal", id: item.id }));
    return (
      <button
        key={item.id}
        type="button"
        aria-label={"ターミナル " + item.name + (mark.other ? "、" + otherSplitLabel : "")}
        data-focus={
          (target.projectId ? "project:" + target.projectId : "home") + ":terminal:" + item.id
        }
        data-removable=""
        data-result=""
        data-open={mark.open ? "" : undefined}
        aria-current={mark.focused ? "page" : undefined}
        onClick={() =>
          void controller.runMenu("tree", async () => {
            try {
              await reloadWhenMissing(store, () =>
                terminals.open(target, () => controller.pushJump("tree", 0)),
              );
            } catch (error) {
              controller.notify(
                error instanceof Error ? error.message : "開けませんでした",
                "error",
              );
            }
          })
        }
      >
        <span
          role="img"
          aria-label="ターミナル"
          className={"font-mono " + (mark.accent ? "text-accent" : "text-muted")}
        >
          $
        </span>
        <span className={"truncate" + (mark.accent ? " text-accent" : "")} data-clip="">
          {highlighted(item.name, term)}
        </span>
      </button>
    );
  };
  const hovered =
    hover === null
      ? null
      : (Array.from(
          host.current?.querySelectorAll<HTMLElement>("[data-tree-list] button[data-focus]") ?? [],
        ).find((button) => button.dataset.focus === hover) ?? null);
  const tooltip = drag?.active ? null : (hovered ?? (focused?.isConnected ? focused : null));
  const projects = orderedProjects(
    contents.projects,
    drag?.active ? drag.orderIds : optimisticOrder,
  );
  return (
    <section
      aria-label="mantra"
      className="flex min-h-0 flex-1 flex-col"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) controller.focus("tree");
      }}
    >
      <div
        ref={host}
        className={`flex min-h-0 flex-1 flex-col text-[13px] text-ink [&_button]:flex [&_button]:min-h-7 [&_button]:cursor-pointer [&_button]:items-center [&_button]:gap-1.5 [&_button]:rounded-md [&_button]:px-1.5 [&_button:hover]:bg-raised [&_button:focus]:outline-2 [&_button:focus]:-outline-offset-2 [&_button:focus]:outline-accent [&_button[data-open]]:bg-sel [&_button[data-open]]:font-bold ${drag?.active ? "cursor-grabbing select-none [&_button]:cursor-grabbing" : ""}`}
        onFocus={(event) => {
          onFocus(event);
          setFocused(event.target.closest("[data-tree-list] button"));
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(null);
        }}
        onKeyDown={(e) => focusKey(controller, e, "tree", local)}
      >
        <div className="flex shrink-0 gap-2 px-3 py-1 font-bold">
          <button
            type="button"
            className={"flex-1" + (homeMark.accent ? " text-accent" : "")}
            {...link("home", "/")}
          >
            一覧
            {homeMark.other ? <OtherSplitNote /> : null}
          </button>
          <button
            type="button"
            data-focus="search"
            aria-label="ツリーを検索"
            aria-expanded={query !== null}
            onClick={query === null ? find : close}
          >
            <Icon name="検索" />
          </button>
        </div>
        {query !== null ? (
          <div className="mx-3 my-1 flex gap-1 rounded-md border border-line bg-surface pl-2 focus-within:outline-2 focus-within:outline-accent">
            <input
              data-1p-ignore=""
              data-focus="filter"
              ref={search}
              className="min-w-0 flex-1 outline-none"
              aria-label="題名・プロジェクト名"
              placeholder="題名・プロジェクト名"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                const key = eventKey(e);
                if (key === "<Esc>") {
                  e.preventDefault();
                  close();
                }
                if (key === "<CR>" || key === "<Down>") {
                  e.preventDefault();
                  host.current?.querySelector<HTMLElement>("[data-result]")?.focus();
                }
              }}
            />
            <button type="button" data-focus="clear" aria-label="検索を閉じる" onClick={close}>
              ×
            </button>
          </div>
        ) : null}
        <div
          data-tree-list=""
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 [scroll-padding-block:4px]"
          onMouseOver={(e) =>
            setHover((e.target as HTMLElement).closest("button")?.dataset.focus ?? null)
          }
          onMouseLeave={() => setHover(null)}
        >
          <button
            type="button"
            data-focus="urgent"
            aria-expanded={contents.expanded}
            aria-disabled={contents.filtering}
            aria-label={"要対応 " + contents.urgent.length + " 件"}
            onClick={() => toggle("urgent", !contents.expanded)}
            className="mt-1 w-full font-bold"
          >
            <span aria-hidden="true">{contents.expanded ? "▾" : "▸"}</span>要対応
            <span className="ml-auto min-w-5 rounded-md bg-[#f9dfe7] px-1.5 text-xs text-wait">
              {contents.urgent.length}
            </span>
          </button>
          {contents.expanded ? (
            contents.urgent.length ? (
              contents.urgent.map((item) => entry("urgent:" + item.key, item.title, item, item))
            ) : (
              <div className="px-3 py-2 text-xs text-muted">要対応はありません</div>
            )
          ) : null}
          <div className="mt-2 flex items-center justify-between border-t border-line px-1.5 pt-2 font-bold">
            プロジェクト
            {controller.options.workspace ? (
              <button
                type="button"
                data-focus="register"
                className="text-lg text-accent"
                aria-label="プロジェクトを登録する"
                onClick={controller.options.workspace.register}
              >
                ＋
              </button>
            ) : null}
          </div>
          <div data-project-list="" className="relative pt-1 pb-2">
            {drag?.active && drag.lineTop !== null ? (
              <div
                aria-hidden="true"
                data-project-drop-line=""
                className="pointer-events-none absolute right-0 left-0 z-20 h-[2px] bg-accent"
                style={{ top: drag.lineTop }}
              />
            ) : null}
            {projects.map((project) => {
              const id = "project:" + project.id;
              const url = "/projects/" + encodeURIComponent(project.id);
              const navigation = link(id, url);
              const mark = marks(url);
              return (
                <div
                  key={id}
                  data-project-block={project.id}
                  className={drag?.active && drag.projectId === project.id ? "opacity-40" : ""}
                >
                  <div className="flex items-start">
                    <button
                      type="button"
                      data-tab-only=""
                      data-focus={"toggle:" + project.id}
                      aria-label={project.name + " を開閉"}
                      aria-expanded={project.expanded}
                      aria-disabled={contents.filtering}
                      onClick={() => toggle(id, !project.expanded)}
                    >
                      {project.expanded ? "▾" : "▸"}
                    </button>
                    <button
                      type="button"
                      {...navigation}
                      data-removable=""
                      onClick={(event) => {
                        if (suppressClick.current) {
                          suppressClick.current = false;
                          event.preventDefault();
                          event.stopPropagation();
                          return;
                        }
                        navigation.onClick();
                      }}
                      onPointerDown={(event) =>
                        startProjectDrag(event, { id: project.id, name: project.name })
                      }
                      data-result={project.match ? "" : undefined}
                      className="min-w-0 flex-1 flex-col !items-start justify-center !gap-0 text-left font-bold"
                    >
                      <span className="flex w-full min-w-0 items-center gap-1.5">
                        <Dot colorIndex={project.colorIndex} />
                        <span
                          className={
                            "min-w-0 flex-1 truncate" + (mark.accent ? " text-accent" : "")
                          }
                          data-clip=""
                        >
                          {highlighted(project.name, term)}
                        </span>
                        {counted.map(([sign, word]) =>
                          project.counts[sign] ? (
                            <span
                              key={sign}
                              role="img"
                              aria-label={word + " " + project.counts[sign] + " 件"}
                              title={word + " " + project.counts[sign] + " 件"}
                              className={"font-mono text-[11.5px] " + treeSigns[sign].tone}
                            >
                              {treeSigns[sign].mark}
                              {project.counts[sign]}
                            </span>
                          ) : null,
                        )}
                      </span>
                      {mark.other ? <OtherSplitNote /> : null}
                    </button>
                  </div>
                  {project.expanded ? (
                    <div className="ml-3 border-l border-line pl-1 [&>button]:w-full">
                      {project.conversations.map((c) =>
                        entry(id + ":conversation:" + c.id, c.title || "(題名なし)", c),
                      )}
                      {project.terminals.map((t) =>
                        terminal(t, {
                          projectId: project.id,
                          projectName: project.name,
                          worktreeId: t.worktreeId,
                        }),
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          {contents.home.length ? (
            <>
              <div className="p-2 font-bold">ホーム</div>
              {contents.home.map((t) =>
                terminal(t, { projectId: null, projectName: null, worktreeId: null }),
              )}
            </>
          ) : null}
        </div>
        {state.error ? (
          <div role="alert" className="p-2 text-xs text-wait">
            {state.error.message}
          </div>
        ) : null}
        {improvements ? (
          <div className="shrink-0 border-t border-line px-2 pt-2">
            <ImprovementsLink
              store={improvements}
              motion={{ motion, schedule }}
              accent={improvementsMark.accent}
              other={improvementsMark.other}
              link={{
                ...improvementsLink,
                onClick: () => {
                  improvementsLink.onClick();
                  controller.focus("main");
                },
              }}
            />
          </div>
        ) : null}
        <div
          className={`flex shrink-0 gap-1 px-2 pt-2 ${improvements ? "" : "border-t border-line"}`}
        >
          <button
            type="button"
            aria-label={scheduleMark.other ? `定期タスク、${otherSplitLabel}` : "定期タスク"}
            {...scheduleLink}
            className={
              "flex w-full items-center gap-1.5 px-1 py-1" +
              (scheduleMark.accent ? " text-accent" : "")
            }
            onClick={() => {
              scheduleLink.onClick();
              controller.focus("main");
            }}
          >
            <Icon name="定期タスク" />
            定期タスク
          </button>
        </div>
        <div className="flex shrink-0 gap-1 p-2 [&_button]:flex-1 [&_button]:justify-center">
          <button
            type="button"
            {...statsLink}
            className={statsMark.accent ? "text-accent" : undefined}
            onClick={() => {
              if (openStats && route.kind === "stats") openStats();
              else statsLink.onClick();
              controller.focus("main");
            }}
          >
            <Icon name="統計" />
            統計
            {statsMark.other ? <OtherSplitNote /> : null}
          </button>
          <button
            type="button"
            {...settingsLink}
            className={settingsMark.accent ? "text-accent" : undefined}
          >
            <Icon name="設定" />
            設定
            {settingsMark.other ? <OtherSplitNote /> : null}
          </button>
          <button
            type="button"
            {...helpLink}
            className={helpMark.accent ? "text-accent" : undefined}
          >
            <Icon name="ヘルプ" />
            ヘルプ
            {helpMark.other ? <OtherSplitNote /> : null}
          </button>
        </div>
        {drag?.active ? (
          <div
            aria-hidden="true"
            data-project-drag-badge=""
            className="pointer-events-none fixed z-50 rounded-md border border-line bg-surface/85 px-2 py-1 text-[13px] font-bold wrap-anywhere shadow-lg"
            style={{
              left: drag.x + 12,
              top: drag.y + 12,
              maxWidth: drag.maxWidth,
            }}
          >
            {drag.name}
          </div>
        ) : null}
        {tooltip ? <FullTitle button={tooltip} /> : null}
      </div>
    </section>
  );
}
export function registerInboxNavigation(controller: BufferController, store: InboxStore) {
  const home = () => controller.navigate("/");
  const removers = [
    controller.actions.register({
      name: "home",
      label: "一覧",
      group: "開く・戻る",
      where: "どこでも",
      run: home,
    }),
    ...["home", "ls"].map((name) =>
      controller.commands.register({ name, label: "一覧", run: home }),
    ),
    controller.commands.register({
      name: "project",
      label: "プロジェクトを開く",
      run: async (args) => {
        const prefix = args.join(" ");
        if (!prefix) {
          controller.notify("使い方: :project <名前>", "error");
          return;
        }
        await store.projects.load();
        const state = store.projects.snapshot();
        if (state.error) {
          controller.notify(state.error.message, "error");
          return;
        }
        const matches =
          state.data?.projects.filter((project) => project.name.startsWith(prefix)) ?? [];
        if (matches.length !== 1) {
          controller.notify(matches.length === 0 ? "プロジェクトが見つかりません" : "複数あります");
          return;
        }
        await controller.navigate(`/projects/${encodeURIComponent(matches[0].id)}`);
      },
    }),
  ];
  return () => removers.forEach((remove) => remove());
}
export function registerTreeActions(
  controller: BufferController,
  store: InboxStore,
  rows: RowActions,
  terminals: Pick<TreeTerminalActions, "end">,
  removal?: Pick<ProjectRemoval, "start">,
) {
  const remove = controller.registerActionInterceptor("item.delete", {
    views: ["tree"],
    run(context) {
      const line = controller.windowPosition(context.window)?.id;
      const data = store.projects.snapshot().data;
      const urgent = data?.urgent.find((value) => `urgent:${value.key}` === line);
      const id = urgent?.key ?? line?.replace(/^(project:[^:]+|home):/, "");
      const project = data?.projects.find((value) => `project:${value.id}` === line);
      const conversation = data?.projects
        .flatMap((project) =>
          project.conversations.map((value) => ({ ...value, projectId: project.id })),
        )
        .find((value) => `conversation:${value.id}` === id);
      const terminal = [
        ...(data?.projects.flatMap((project) => project.terminals) ?? []),
        ...(data?.homeTerminals ?? []),
      ].find((value) => `terminal:${value.id}` === id);
      if (project && removal) {
        const opening = controller.screenOpening();
        const interaction = controller.interactionRevision();
        const promptId = controller.snapshot().promptId;
        const rowId = line;
        const isCurrent = () => {
          const state = controller.snapshot();
          return (
            controller.screenOpening() === opening &&
            state.active === context.window &&
            state.mode === "NORMAL" &&
            state.promptId === promptId &&
            !state.prompt &&
            !state.commandFocused &&
            controller.windowPosition("tree")?.id === rowId &&
            store.projects.snapshot().data?.projects.some((value) => value.id === project.id) ===
              true
          );
        };
        const isStillWaiting = () =>
          isCurrent() && controller.interactionRevision() === interaction;
        void removal.start({
          targets: [project.id],
          context,
          isCurrent,
          isStillWaiting,
        });
      } else if (conversation)
        rows.withdrawConversation(
          conversation.id,
          conversation.title || "(題名なし)",
          conversation.projectId,
        );
      else if (terminal) {
        const label = `ターミナル: ${terminal.name}`;
        controller.confirm(
          `${label} を終了しますか? 動いているコマンドも止まります`,
          context,
          async () => {
            await reloadWhenMissing(store, () => terminals.end(terminal.id));
            controller.notify(`${label} を終了しました`);
            await store.reload();
          },
        );
      }
      return true;
    },
  });
  return () => {
    remove();
  };
}
