import { timelineActions } from "../lib/work-actions";
import { LifecycleBuffer } from "./lifecycle/LifecycleBuffer";
import { Frame } from "../buffer/Frame";
import { columnWidth, type ColumnDef, type LineInfo } from "../buffer/line";
import { formatStageElapsed } from "../../shared/activity/stage";
import type { Timeline } from "../../shared/progress/schema";
import {
  percent,
  recapEmpty,
  reportTime,
  taskRows,
  taskElapsed,
  taskStates,
  textLines,
  timelineFailure,
  timelineHeading,
  timelineNote,
} from "../lib/timeline-lines";

const fieldWidths = [5, 0];
export const timelineColumns: ColumnDef[] = [
  {
    name: "timeline-task",
    widths: [8.4, 3.3, 3, 4.1],
    align: ["left", "left", "right", "right"],
  },
  { name: "timeline-field", widths: fieldWidths },
  { name: "timeline-recap", widths: [5, 15], wrap: [false, true] },
];
const statusOrder = ["completed", "in_progress", "blocked", "pending"] as const;

export function selectedTree(data: Timeline | null, selected: string | null) {
  if (!data) return null;
  return (
    data.trees.find((tree) => tree.id === selected) ??
    data.trees.find((tree) => tree.id === data.defaultTreeId) ??
    data.trees.at(-1) ??
    null
  );
}

export function nextTree(
  data: Timeline,
  selected: string | null,
  direction: -1 | 1,
): string | null {
  const tree = selectedTree(data, selected);
  if (!tree) return null;
  const position = data.trees.indexOf(tree);
  return data.trees[position + direction]?.id ?? tree.id;
}

export function timelineField(label: string, value: string, colDef = "timeline-field"): LineInfo[] {
  const [first, ...rest] = textLines(value);
  const cols = [label, first.text];
  return [{ kind: "pair", text: cols.join("  "), cols, colDef }, ...rest];
}

function taskNameLines(number: string, title: string): LineInfo[] {
  const label = "タスク名";
  const [first, ...rest] = textLines(title);
  const text = [label, number, first.text].join("  ");
  return [
    {
      kind: "pair",
      text,
      node: (mark) => (
        <span className="flex whitespace-pre">
          <span className="shrink-0">
            <span
              className="inline-block text-muted"
              style={{ width: columnWidth(fieldWidths, 0) ?? undefined }}
            >
              {mark(label, 0)}
            </span>
            {mark("  ", label.length)}
            <span className="inline-block">{mark(number, label.length + 2)}</span>
            {mark("  ", label.length + 2 + number.length)}
          </span>
          <span className="min-w-0 overflow-hidden text-ellipsis">
            {mark(first.text, text.length - first.text.length)}
          </span>
        </span>
      ),
    },
    ...rest,
  ];
}

function recapLines(recap: Timeline["recap"], now: Date, working: boolean): LineInfo[] {
  if (!recap) return [timelineHeading("概要"), timelineNote(recapEmpty)];
  const field = (label: string, value: string) => timelineField(label, value, "timeline-recap");
  const list = (label: string, items: string[]) =>
    items.length
      ? items.flatMap((item, index) => field(index ? "" : label, `- ${item}`))
      : field(label, "ありません");
  return [
    timelineHeading(`概要  (${reportTime(recap.at, now)} にまとめた)`),
    ...field("目的", recap.purpose),
    ...field("現状", `${working ? "(作業中) " : ""}${recap.status}`),
    ...list("決定事項", recap.decisions),
    ...list("確認待ち", recap.pending),
    ...list("次の作業", recap.next),
  ];
}

export function timelineLines(
  data: Timeline | null,
  selected: string | null,
  readError: boolean,
  now: Date,
  working: boolean,
  runnerConnected = true,
): LineInfo[] {
  const rows: LineInfo[] = readError ? [timelineNote(timelineFailure(data !== null))] : [];
  if (!data && readError) return rows;
  rows.push(...recapLines(data?.recap ?? null, now, working), timelineHeading("計画"));
  const tree = selectedTree(data, selected);
  if (data && tree) {
    const position = data.trees.indexOf(tree) + 1;
    rows.push(
      ...taskNameLines(`${position} / ${data.trees.length}`, tree.title),
      ...timelineField("状態", taskStates[tree.status].label),
      ...timelineField(
        "進み",
        `${percent(tree.completed)}  (末端のタスク ${tree.leaves.completed} / ${tree.leaves.total})`,
      ),
      ...timelineField(
        "内訳",
        statusOrder
          .filter((status) => tree.leaves[status] > 0)
          .map((status) => `${taskStates[status].label} ${tree.leaves[status]}`)
          .join(" · "),
      ),
      ...timelineField(
        "経過",
        tree.startedAt === null
          ? "—"
          : formatStageElapsed(tree.startedAt, { now: () => now.getTime() }),
      ),
      { kind: "separator", text: "", progress: statusOrder.map((status) => tree.parts[status]) },
      timelineHeading("タスク"),
      {
        kind: "colhead",
        text: "タスク  状態  進み  時間",
        cols: ["タスク", "状態", "進み", "時間"],
        colDef: "timeline-task",
      },
    );
    for (const { task, depth } of taskRows(data, tree.id)) {
      const state = taskStates[task.status];
      const [first, ...rest] = textLines(task.title);
      const cols = [
        `${"    ".repeat(depth)}${state.mark} ${first.text}`,
        state.label,
        percent(task.completed),
        taskElapsed(task, now.getTime(), runnerConnected),
      ];
      rows.push(
        {
          kind: "row",
          text: cols.join("  "),
          cols,
          colDef: "timeline-task",
          id: task.id,
          action: "timeline.task",
          tone: state.tone,
        },
        ...rest,
      );
    }
  } else {
    rows.push(timelineNote("タスクの木はまだありません。AI が計画を立てると、ここに出ます。"));
  }
  rows.push(timelineHeading("報告 (3 分ごと)"));
  if (!data?.reports.length) rows.push(timelineNote("報告はまだありません"));
  else {
    const counts = new Map<string, number>();
    const ids = data.reports
      .slice()
      .reverse()
      .map(({ at, text }) => {
        if (!/<details/i.test(text)) return undefined;
        const key = JSON.stringify([at, text]);
        const index = counts.get(key) ?? 0;
        counts.set(key, index + 1);
        return `report:${index}:${key}`;
      })
      .reverse();
    for (const [index, report] of data.reports.entries())
      rows.push(
        timelineNote(reportTime(report.at, now)),
        ...textLines(report.text).map((line): LineInfo => ({
          ...line,
          markdown: true,
          ...(ids[index] ? { foldScope: ids[index] } : {}),
        })),
      );
  }
  if (tree) {
    const { name, label } = timelineActions.continue;
    rows.push(timelineHeading("操作"), {
      kind: "menu",
      text: label,
      action: name,
      menuTarget: name,
    });
  }
  return rows;
}

export function TimelinePane({ posKey, lines }: { posKey: string; lines: LineInfo[] | null }) {
  return (
    <Frame title="タイムライン" side="right">
      {lines ? (
        <LifecycleBuffer
          key={posKey}
          side="right"
          viewName="timeline"
          posKey={posKey}
          columns={timelineColumns}
          lines={lines}
        />
      ) : (
        <p className="px-4 py-2 text-[13px] text-muted" role="status">
          読み込み中
        </p>
      )}
    </Frame>
  );
}
