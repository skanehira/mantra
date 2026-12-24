import {
  useCallback,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import type { StatsCall, StatsItem, StatsResponse, StatsRow } from "../../../shared/api/stats";
import { formatTokenCount } from "../../../shared/activity/stage";
import { pendingCategory } from "../../../shared/stats/categories";
import {
  SplitWindowContext,
  type BufferController,
  type ItemKeyTarget,
} from "../../buffer/controller";
import { eventKey } from "../../buffer/keymap/notation";
import { statsQuery } from "../../lib/routes";
import type { StatsWorkspace } from "../../lib/stats-api";
import { DistributionBar, PercentileValue, percentileDiffs } from "./percentile-bar";
import { formatDuration, formatLastAggregated } from "./stats-format";
import {
  initialStatsKeys,
  statsKey,
  toggleWorkspace,
  visibleRow,
  type StatsArea,
  type StatsField,
  type StatsKeyEffect,
  type StatsKeyState,
} from "./stats-keys";
import type { StatsConditions, StatsEvent, StatsState } from "./stats-state";
import { shownParts, statsParts, TimeMosaic } from "./time-mosaic";

export const statsTitle = "作業の統計";
export type StatsPlace = { rowKey: string | null; area: StatsArea; side: number };
export type StatsStore = {
  left: () => boolean;
  subscribe: (listener: () => void) => () => void;
  snapshot: () => StatsState;
  dispatch: (event: StatsEvent) => void;
};

const loadingText = "読み込んでいます…";
const aggregatingText = "集計しています…";
const unlistedProject = "登録の見つからないプロジェクト";
const pad = (value: number) => String(value).padStart(2, "0");
const date = (at: number) => {
  const day = new Date(at);
  return `${pad(day.getMonth() + 1)}/${pad(day.getDate())}`;
};
const num = "text-right tabular-nums";
const tableColumns = {
  gridTemplateColumns:
    "minmax(5rem,1fr) repeat(3,max-content) repeat(2,minmax(min-content,max-content)) minmax(5rem,8rem)",
};

type Option = { value: string; label: string };
type FieldSpec = { name: string; options: Option[]; current: number; picked?: readonly string[] };

function fieldSpecs(
  conditions: StatsConditions,
  workspaces: readonly StatsWorkspace[],
): FieldSpec[] {
  const chosen = conditions.workspaces
    ? workspaces.filter((workspace) => conditions.workspaces!.includes(workspace.id))
    : workspaces;
  const projects = [
    ...new Map(chosen.flatMap((workspace) => workspace.projects).map((p) => [p.id, p])).values(),
  ];
  const unlisted =
    conditions.project !== null && !projects.some(({ id }) => id === conditions.project)
      ? [{ value: conditions.project, label: unlistedProject }]
      : [];
  const single = (name: string, options: Option[], value: string): FieldSpec => ({
    name,
    options,
    current: Math.max(
      0,
      options.findIndex((option) => option.value === value),
    ),
  });
  return [
    single(
      "まとめる単位",
      [
        { value: "category", label: "タスクの分類" },
        { value: "agent", label: "サブエージェントの種類" },
      ],
      conditions.group,
    ),
    single(
      "期間",
      [1, 7, 30, 90].map((days) => ({ value: String(days), label: `直近 ${days} 日` })),
      String(conditions.days),
    ),
    {
      name: "ワークスペース",
      options: workspaces.map(({ id, name }) => ({ value: id, label: name })),
      current: 0,
      picked: conditions.workspaces ?? workspaces.map(({ id }) => id),
    },
    single(
      "プロジェクト",
      [
        { value: "", label: "すべて" },
        ...projects.map(({ id, name }) => ({ value: id, label: name })),
        ...unlisted,
      ],
      conditions.project ?? "",
    ),
  ];
}

function fieldValue(field: FieldSpec, conditions: StatsConditions): string {
  if (!field.picked) return field.options[field.current]?.label ?? "";
  if (conditions.workspaces === null) return "すべて";
  return field.options
    .filter((option) => field.picked!.includes(option.value))
    .map((option) => option.label)
    .join("、");
}

const itemKeyTarget: ItemKeyTarget = {
  visual: () => false,
  exitVisual() {},
  escape() {},
  builtin: () => false,
  openField: () => false,
  editField: () => false,
  stepField: () => false,
  search: () => false,
  endSearch() {},
};

const currentRow = '[data-stats-row][aria-current="true"]';
function focusSelector(state: StatsKeyState, tableRow: string): string {
  if (state.menu) return `[data-stats-option="${state.menu.cursor}"]`;
  if (state.area === "conditions") return `[data-stats-field="${state.field}"]`;
  return state.area === "table" ? tableRow : `[data-stats-side="${state.side}"]`;
}

function summaryLines(data: StatsResponse, period: string): string[] {
  const { total } = data;
  const first =
    data.group === "category"
      ? `${total.count} 件のタスクに ${formatDuration(total.durationMs)}かかりました`
      : `サブエージェントの ${total.count} 回に ${formatDuration(total.durationMs)}かかりました`;
  const change =
    total.previousDurationMs === null ? null : total.durationMs - total.previousDurationMs;
  const compared =
    change === null
      ? ""
      : change === 0
        ? `前の ${period}と同じ。`
        : `前の ${period}より ${formatDuration(Math.abs(change))}${change < 0 ? "短い" : "長い"}。`;
  const skipped =
    data.group === "category"
      ? data.unknownCount
        ? `時間が分からない ${data.unknownCount} 件は数えていません。`
        : ""
      : data.noRecordCount
        ? `中の記録が無いサブエージェント ${data.noRecordCount} 回は数えていません。`
        : "";
  const second = compared + skipped;
  return second ? [first, second] : [first];
}

function emptyText(data: StatsResponse, period: string): string {
  if (data.group === "agent")
    return `直近 ${period}に動いたサブエージェントはありません。${
      data.noRecordCount
        ? `中の記録が無いサブエージェント ${data.noRecordCount} 回は数えていません。`
        : ""
    }`;
  return data.unknownCount
    ? `直近 ${period}に時間を数えられるタスクはありません。時間が分からない ${data.unknownCount} 件は数えていません。`
    : `直近 ${period}に完了したタスクはありません。期間を広げると、前のタスクも数えます。`;
}

function Swatch({ color }: { color: string }) {
  return (
    <span
      className="inline-block h-2.5 w-2.5 flex-none rounded-[2px]"
      style={{ background: color }}
    />
  );
}

function sideRowClass(active: boolean) {
  return `grid w-full items-center gap-x-3 px-5 py-1 text-left focus:outline-none ${active ? "bg-sel shadow-[inset_3px_0_0_var(--color-accent)]" : ""}`;
}

function CallRow({
  call,
  index,
  active,
  onOpen,
}: {
  call: StatsCall;
  index: number;
  active: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-stats-side={index}
      className={sideRowClass(active)}
      style={{ gridTemplateColumns: "minmax(0,1fr) 5rem" }}
      onClick={onOpen}
    >
      <span className="min-w-0">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="flex-none rounded bg-raised px-1.5 text-[11px] text-muted">
            {call.tool}
          </span>
          <code className="truncate font-mono text-[12px]">{call.text}</code>
        </span>
        <span className="block truncate text-[12px] text-muted">
          {call.conversationTitle}
          {call.count > 1 ? (
            <span className="ml-2 text-doing">まとめて呼んだ {call.count} 件</span>
          ) : null}
        </span>
      </span>
      <span className={num}>{formatDuration(call.durationMs)}</span>
    </button>
  );
}

function ItemRow({
  item,
  index,
  active,
  onOpen,
}: {
  item: StatsItem;
  index: number;
  active: boolean;
  onOpen: () => void;
}) {
  const parts = statsParts.filter((part) => item.parts[part.key] !== undefined);
  const main = parts.reduce((best, part) =>
    (item.parts[part.key] ?? 0) > (item.parts[best.key] ?? 0) ? part : best,
  );
  const share = item.durationMs
    ? Math.round(((item.parts[main.key] ?? 0) / item.durationMs) * 100)
    : 0;
  return (
    <button
      type="button"
      data-stats-side={index}
      className={sideRowClass(active)}
      style={{ gridTemplateColumns: "minmax(0,1fr) 6.5rem 4.5rem 3.5rem" }}
      onClick={onOpen}
    >
      <span className="min-w-0">
        <span className="block truncate">{item.title}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted">
          <span className="truncate">{item.conversationTitle}</span>
          <Swatch color={main.color} />
          <span className="whitespace-nowrap">
            {main.name} {share}%
          </span>
        </span>
      </span>
      <span className={num}>{formatDuration(item.durationMs)}</span>
      <span className={num}>{formatTokenCount(item.tokens)}</span>
      <span className={`${num} text-[12px] text-muted`}>{date(item.endedAt)}</span>
    </button>
  );
}

function SidePane({
  row,
  agent,
  side,
  focused,
  onOpen,
}: {
  row: StatsRow;
  agent: boolean;
  side: number;
  focused: boolean;
  onOpen: (index: number) => void;
}) {
  const parts = shownParts(row);
  const total = parts.reduce((sum, part) => sum + (row.parts[part.key] ?? 0), 0);
  const unit = agent ? "回" : "件";
  return (
    <div className="py-4">
      <h2 className="px-5 pb-2 text-[14px] font-bold">
        <span>{agent ? `「${row.name}」の中` : `「${row.name}」の内訳`}</span>
        <span className="ml-2 text-[12px] font-normal text-muted">
          {row.count} {unit}、合計 {formatDuration(row.durationMs)}、最長{" "}
          {formatDuration(row.maxMs)}、トークン {formatTokenCount(row.tokens)}
        </span>
      </h2>
      <div className="px-5">
        <span className="flex h-3 w-full overflow-hidden rounded-[3px]">
          {parts.map((part) =>
            row.parts[part.key] ? (
              <span
                key={part.key}
                style={{
                  width: `${((row.parts[part.key] ?? 0) / total) * 100}%`,
                  background: part.color,
                }}
              />
            ) : null,
          )}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-x-5 gap-y-0.5 px-5 pt-2 text-[12px]">
        {parts.map((part) => {
          const value = row.parts[part.key] ?? 0;
          return (
            <span
              key={part.key}
              className={`inline-flex items-center gap-1.5 ${value ? "" : "text-muted"}`}
            >
              <Swatch color={part.color} />
              <span className="whitespace-nowrap">{part.name}</span>
              <b className="ml-auto font-normal whitespace-nowrap tabular-nums">
                {formatDuration(value)}
                <span className="inline-block w-10 text-right text-muted">
                  {total ? Math.round((value / total) * 100) : 0}%
                </span>
              </b>
            </span>
          );
        })}
      </div>
      <h3 className="px-5 pt-4 pb-1 font-bold">{agent ? "時間の長い回" : "時間の長いタスク"}</h3>
      {row.items.map((item, index) => (
        <ItemRow
          key={`${item.conversationId}:${index}`}
          item={item}
          index={index}
          active={focused && side === index}
          onOpen={() => onOpen(index)}
        />
      ))}
      <h3 className="px-5 pt-4 pb-1 font-bold">時間の長い呼び出し</h3>
      {row.calls.map((call, offset) => {
        const index = row.items.length + offset;
        return (
          <CallRow
            key={`${call.conversationId}:${call.seq}`}
            call={call}
            index={index}
            active={focused && side === index}
            onOpen={() => onOpen(index)}
          />
        );
      })}
      <p className="px-5 pt-2 text-[12px] text-muted">
        {agent
          ? "Enter で、その呼び出しか、そのサブエージェントの作業を開く。h で左へ"
          : "Enter で、その呼び出しかタスクの箇所から会話を開く。h で左へ"}
      </p>
    </div>
  );
}

function ConditionField({
  field,
  index,
  value,
  focused,
  menu,
  onOpen,
  onPick,
}: {
  field: FieldSpec;
  index: number;
  value: string;
  focused: boolean;
  menu: StatsKeyState["menu"];
  onOpen: () => void;
  onPick: (option: number) => void;
}) {
  const open = menu?.field === index ? menu : null;
  return (
    <span className="relative inline-flex items-center gap-2">
      <span className="text-muted">{field.name}</span>
      <button
        type="button"
        data-stats-field={index}
        aria-haspopup="menu"
        aria-expanded={open !== null}
        className={`inline-block rounded-md border border-line bg-surface px-2 focus:outline-none ${focused ? "outline-2 outline-accent" : ""}`}
        onClick={onOpen}
      >
        {value} ▾
      </button>
      {open ? (
        <span
          role="menu"
          aria-label={field.name}
          className="absolute top-[30px] left-0 z-10 w-[240px] rounded-md border border-line bg-surface py-1 text-[13px] shadow-lg"
        >
          {field.options.map((option, optionIndex) => {
            const checked = open.picked
              ? open.picked.includes(option.value)
              : optionIndex === field.current;
            return (
              <span
                key={option.value}
                role={open.picked ? "menuitemcheckbox" : "menuitemradio"}
                aria-checked={checked}
                tabIndex={-1}
                data-stats-option={optionIndex}
                onClick={() => onPick(optionIndex)}
                className={`flex items-center gap-2 px-3 py-1 focus:outline-none ${optionIndex === open.cursor ? "bg-sel" : ""}`}
              >
                <span className="w-4 text-right text-[11px] text-muted">{optionIndex + 1}</span>
                {open.picked ? (
                  <span
                    aria-hidden="true"
                    className={`inline-flex h-4 w-4 items-center justify-center rounded border ${checked ? "border-accent bg-accent text-surface" : "border-line"}`}
                  >
                    {checked ? (
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 10 10"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <path d="M1.5 5.5 4 8l4.5-6" />
                      </svg>
                    ) : null}
                  </span>
                ) : null}
                {option.label}
              </span>
            );
          })}
          {open.picked ? (
            <span className="mt-1 block border-t border-line px-3 pt-1 text-[11px] text-muted">
              Space で選ぶ・外す。Enter で閉じて求め直す。Esc で取り消す
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

export function StatsPage({
  controller,
  store,
  workspaces,
  place,
}: {
  controller: BufferController;
  store: StatsStore;
  workspaces: readonly StatsWorkspace[];
  place: { remembered: () => StatsPlace | null; remember: (place: StatsPlace) => void };
}) {
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const host = useRef<HTMLDivElement | null>(null);
  const [remembered] = useState(() =>
    controller.options.restoringPosition === true ? place.remembered() : null,
  );
  const [keys, setKeys] = useState<StatsKeyState>(() => ({
    ...initialStatsKeys,
    area: remembered?.area ?? "table",
    side: remembered?.side ?? 0,
  }));
  const latest = useRef(keys);
  const [rowKey, setRowKey] = useState<string | null>(remembered?.rowKey ?? null);
  const data = state.data;
  const rows = data?.rows ?? [];
  const row = Math.max(
    0,
    rows.findIndex((value) => value.key === rowKey),
  );
  const selected = rows[row];
  const agent = data?.group === "agent";
  const period = `${state.conditions.days} 日`;
  const fields = fieldSpecs(state.conditions, workspaces);
  const sides = selected ? selected.calls.length + selected.items.length : 0;

  const focusOn = (next: StatsKeyState, reveal: boolean) => {
    const selector = focusSelector(next, `[data-stats-row-index="${next.row}"]`);
    const target = host.current?.querySelector<HTMLElement>(selector);
    target?.focus({ preventScroll: !reveal });
    if (reveal) target?.scrollIntoView?.({ block: "nearest" });
  };
  const change = (conditions: StatsConditions) =>
    store.dispatch({ type: "send", reason: "change", conditions });
  const discardWaitingKeys = () => {
    const live = controller.snapshot();
    if (live.prefix || live.number || live.prefixChoices.length)
      controller.update({ prefix: "", number: "", prefixChoices: [] });
  };
  const openSide = (index: number) => {
    discardWaitingKeys();
    if (!selected) return;
    const item = selected.items[index];
    const call = selected.calls[index - selected.items.length];
    const target = item ?? call;
    if (!target) return;
    place.remember({ rowKey: selected.key, area: "side", side: index });
    controller.pushScreenJump("main");
    const id = encodeURIComponent(target.conversationId);
    void controller.navigate(
      target.seq === null
        ? `/conversations/${id}?tail=1`
        : `/conversations/${id}?seq=${target.seq}`,
    );
  };
  const scrollHalf = (direction: 1 | -1) => {
    const pane = host.current;
    if (!pane) return;
    pane.scrollBy?.({ top: ((pane.clientHeight || 0) / 2) * direction });
    const current = latest.current;
    if (current.menu || current.area === "conditions") return;
    const box = (element: Element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return { top, bottom };
    };
    const table = current.area === "table";
    const boxes = [
      ...pane.querySelectorAll(table ? "[data-stats-row-index]" : "[data-stats-side]"),
    ].map(box);
    const cursor = table ? current.row : current.side;
    const index = visibleRow(cursor, boxes, box(pane));
    if (index !== cursor) apply(table ? { ...current, row: index } : { ...current, side: index });
  };
  const run = (effects: StatsKeyEffect[]) => {
    for (const effect of effects) {
      if (effect.type === "reload") store.dispatch({ type: "send", reason: "reload" });
      else if (effect.type === "aggregate") store.dispatch({ type: "send", reason: "aggregate" });
      else if (effect.type === "open") openSide(effect.index);
      else if (effect.type === "scroll") scrollHalf(effect.direction);
      else if (effect.type === "workspaces") {
        const all = effect.ids.length === workspaces.length;
        const projects = new Set(
          workspaces
            .filter((workspace) => effect.ids.includes(workspace.id))
            .flatMap((workspace) => workspace.projects.map(({ id }) => id)),
        );
        const project = state.conditions.project;
        change({
          ...state.conditions,
          workspaces: all ? null : effect.ids,
          project: project !== null && projects.has(project) ? project : null,
        });
      } else {
        const value = effect.value;
        const conditions = state.conditions;
        change(
          effect.field === 0
            ? { ...conditions, group: value as StatsConditions["group"] }
            : effect.field === 1
              ? { ...conditions, days: Number(value) as StatsConditions["days"] }
              : effect.field === 3
                ? { ...conditions, project: value || null }
                : conditions,
        );
      }
    }
  };
  const apply = (next: StatsKeyState, effects: StatsKeyEffect[] = []) => {
    const nextKey = rows[next.row]?.key ?? rowKey;
    latest.current = next;
    place.remember({
      rowKey: nextKey,
      area: next.area === "conditions" ? "table" : next.area,
      side: next.side,
    });
    flushSync(() => {
      setKeys(next);
      setRowKey(nextKey);
    });
    focusOn(
      next,
      effects.every((effect) => effect.type !== "scroll"),
    );
    run(effects);
  };

  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      host.current = element;
      place.remember(remembered ?? { rowKey: null, area: "table", side: 0 });
      if (store.left()) store.dispatch({ type: "back", conditions: store.snapshot().conditions });
      const document = element.ownerDocument;
      const focusPage = () => {
        const target = element.querySelector<HTMLElement>(
          focusSelector(latest.current, currentRow),
        );
        if (!target && latest.current.area !== "table" && store.snapshot().kind === "shown") {
          latest.current = { ...latest.current, area: "table", menu: null };
          setKeys(latest.current);
        }
        (
          target ??
          element.querySelector<HTMLElement>(currentRow) ??
          element.querySelector<HTMLElement>("[data-stats-table]") ??
          element
        ).focus();
      };
      const unattended = () =>
        (splitId === undefined || controller.snapshot().splitId === splitId) &&
        controller.snapshot().active === "main" &&
        (document.activeElement === document.body || document.activeElement === element);
      const unregister = controller.registerWindow(
        "main",
        {
          name: statsTitle,
          view: "stats",
          temporary: true,
          posKey: "stats",
          url: controller.splitUrl(splitId) ?? "/stats",
          opening: controller.splitOpening(splitId),
          contains: (target) => target instanceof Node && element.contains(target),
          focus: () => {
            if (!element.contains(document.activeElement)) focusPage();
          },
          lines: () => [],
          position: () => ({ line: 0, column: 0, topLine: 0 }),
          place() {},
          scrollCursor() {},
        },
        undefined,
        splitId,
      );
      if (unattended()) focusPage();
      const stopWatching = store.subscribe(() => {
        if (store.snapshot().kind === "shown" && unattended()) requestAnimationFrame(focusPage);
      });
      return () => {
        stopWatching();
        store.dispatch({ type: "leave" });
        host.current = null;
        unregister();
      };
    },
    [controller, store, place, remembered, splitId],
  );

  const keyContext = () => ({
    rows: rows.length,
    sides,
    fields: fields.map((field): StatsField => ({
      options: field.options.map(({ value }) => value),
      current: field.current,
      ...(field.picked ? { picked: field.picked } : {}),
    })),
  });
  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (controller.snapshot().resize !== null) {
      controller.receiveItemKey(event.nativeEvent, "main", "stats", itemKeyTarget);
      return;
    }
    const key = eventKey(event);
    if (key === null) return;
    if (!keys.menu && controller.snapshot().prefix) {
      controller.receiveItemKey(event.nativeEvent, "main", "stats", itemKeyTarget);
      return;
    }
    const result = statsKey({ ...keys, row }, key, keyContext());
    if (!result.handled) {
      controller.receiveItemKey(event.nativeEvent, "main", "stats", itemKeyTarget);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    apply(result.state, result.effects);
  };
  const choose = (index: number) => {
    discardWaitingKeys();
    apply({ ...keys, area: "table", row: index, menu: null });
  };
  const closeMenu = () => {
    const menu = keys.menu && { ...keys.menu, digits: "" };
    const result = statsKey({ ...keys, row, menu }, "<CR>", keyContext());
    apply(result.state, result.effects);
  };
  const pick = (field: number, option: number) => {
    discardWaitingKeys();
    const menu = keys.menu;
    const value = fields[field]!.options[option]!.value;
    if (menu?.picked)
      apply({
        ...keys,
        row,
        menu: { ...menu, cursor: option, picked: toggleWorkspace(menu.picked, value) },
      });
    else
      apply(
        { ...keys, row, area: "conditions", field, menu: null },
        option === fields[field]!.current ? [] : [{ type: "condition", field, value }],
      );
  };

  const boxText =
    state.kind === "aggregating"
      ? aggregatingText
      : state.kind === "loading" || state.kind === "reloading"
        ? loadingText
        : null;
  return (
    <section aria-label={statsTitle} className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={attach}
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto bg-ground p-5 text-[13px] leading-6 focus:outline-none"
        onKeyDown={keydown}
        onFocus={() => {
          const snapshot = controller.snapshot();
          const id = splitId ?? snapshot.splitId;
          if (snapshot.splitId !== id || snapshot.active !== "main")
            controller.focusWindow(id, "main");
        }}
      >
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 pb-4">
          <h1 className="mr-2 text-[18px] font-bold">{statsTitle}</h1>
          {fields.map((field, index) => (
            <ConditionField
              key={field.name}
              field={field}
              index={index}
              value={fieldValue(field, state.conditions)}
              focused={keys.area === "conditions" && keys.field === index}
              menu={keys.menu}
              onPick={(option) => pick(index, option)}
              onOpen={() => {
                discardWaitingKeys();
                if (keys.menu?.field === index) closeMenu();
                else
                  apply({
                    ...keys,
                    row,
                    area: "conditions",
                    field: index,
                    menu: {
                      field: index,
                      cursor: field.picked ? 0 : field.current,
                      digits: "",
                      picked: field.picked ?? null,
                    },
                  });
              }}
            />
          ))}
          <span className="ml-auto flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12px]">
            <span className="text-muted tabular-nums">{formatLastAggregated(data)}</span>
            <button
              type="button"
              aria-label="今すぐ集計"
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2 focus:outline-none"
              onClick={() => {
                discardWaitingKeys();
                store.dispatch({ type: "send", reason: "aggregate" });
              }}
            >
              今すぐ集計
              <span className="rounded bg-raised px-1 text-[11px] text-muted">R</span>
            </button>
            <span className="text-muted">K 条件を変える</span>
          </span>
        </div>
        {!data && boxText ? (
          <div className="rounded-lg border border-line bg-surface p-6 text-muted">{boxText}</div>
        ) : state.kind === "failed" ? (
          <div role="alert" className="rounded-lg border border-line bg-surface p-6">
            <b className="text-wait">統計を読み込めませんでした。</b>
            <span className="text-muted">r で読み直します。</span>
          </div>
        ) : state.kind === "empty" && data ? (
          <div role="status" className="rounded-lg border border-line bg-surface p-6 text-muted">
            {emptyText(data, period)}
          </div>
        ) : data && selected ? (
          <>
            <section
              data-stats-summary
              className="mb-4 rounded-lg border border-line bg-surface px-5 pt-4 pb-5"
            >
              {summaryLines(data, period).map((line, index) =>
                index === 0 ? (
                  <div key={line} className="flex flex-wrap items-baseline gap-x-3">
                    <p className="text-[22px] leading-9 font-bold tracking-tight">{line}</p>
                    <span className="text-[13px] font-normal text-muted tabular-nums">
                      トークン {formatTokenCount(data.total.tokens)}
                    </span>
                    {state.kind === "reloading" || state.kind === "aggregating" ? (
                      <span className="text-[12px] text-doing">
                        {state.kind === "aggregating" ? aggregatingText : loadingText}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <p key={line} className="text-muted">
                    {line}
                  </p>
                ),
              )}
              <TimeMosaic
                rows={rows}
                selected={row}
                label={
                  agent
                    ? "種類ごとの時間と内訳。幅が時間、色が内訳"
                    : "分類ごとの時間と内訳。幅が時間、色が内訳"
                }
                onSelect={choose}
              />
            </section>
            <section className="grid rounded-lg border border-line bg-surface @min-[68.75rem]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
              <div
                data-stats-table
                tabIndex={-1}
                className="border-line py-4 focus:outline-none @min-[68.75rem]:border-r"
              >
                <h2 className="px-5 pb-2 text-[14px] font-bold">
                  {agent ? "サブエージェントの種類ごと" : "分類ごと"}
                  <span className="ml-2 text-[12px] font-normal text-muted">
                    合計の長い順。j / k で選ぶ、l で右へ
                  </span>
                </h2>
                <div className="grid gap-x-3" style={tableColumns}>
                  <div className="col-span-full grid min-h-[26px] grid-cols-subgrid items-center gap-x-3 border-b border-line px-5 text-[12px] text-muted">
                    <span>{agent ? "種類" : "分類"}</span>
                    <span className={num}>{agent ? "回数" : "件数"}</span>
                    <span className={num}>合計</span>
                    <span className={num}>トークン</span>
                    <span className={num}>p50</span>
                    <span className={num}>p90</span>
                    <span>分布</span>
                  </div>
                  {rows.map((value, index) => {
                    const diffs = percentileDiffs(value);
                    const current = index === row;
                    const pending = value.key === pendingCategory;
                    return (
                      <button
                        type="button"
                        key={value.key}
                        data-stats-row={value.key}
                        data-stats-row-index={index}
                        aria-current={current ? "true" : undefined}
                        className={`col-span-full grid min-h-[34px] w-full grid-cols-subgrid items-center gap-x-3 px-5 text-left focus:outline-none ${current ? "bg-sel shadow-[inset_3px_0_0_var(--color-accent)]" : ""} ${pending ? "text-muted" : ""}`}
                        onClick={() => choose(index)}
                      >
                        <span className="min-w-0">
                          <span className="block truncate" title={value.name}>
                            {value.name}
                          </span>
                          {pending ? (
                            <span className="block text-[11px] leading-4">AI が分類しています</span>
                          ) : null}
                        </span>
                        <span className={num}>{value.count}</span>
                        <span className={num}>{formatDuration(value.durationMs)}</span>
                        <span className={num}>{formatTokenCount(value.tokens)}</span>
                        <PercentileValue value={value.percentiles.p50} change={diffs.p50} />
                        <PercentileValue value={value.percentiles.p90} change={diffs.p90} />
                        <DistributionBar row={value} />
                      </button>
                    );
                  })}
                </div>
                <p className="px-5 pt-2 text-[12px] leading-5 text-muted">
                  ↓ ↑ は前の {period}との差。分布は、濃い部分が p25〜p75、縦線が p50、右端の線が
                  p90。下の薄い棒が前の {period}
                </p>
              </div>
              <SidePane
                row={selected}
                agent={agent}
                side={keys.side}
                focused={keys.area === "side"}
                onOpen={openSide}
              />
            </section>
          </>
        ) : null}
      </div>
    </section>
  );
}

export function statsUrl(conditions: StatsConditions): string {
  return `/stats?${statsQuery(conditions)}`;
}
