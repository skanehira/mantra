import { objectOf } from "../activity/stage";
import { taskWorkTime } from "../activity/work-time";
import type { BreakdownRecord } from "../stats/time-breakdown";
import {
  taskOpSchema,
  timelineEntrySchema,
  type TaskStatus,
  type Timeline,
  type TimelineEntry,
} from "./schema";
import { TaskTree, type Task } from "./timeline-tree";
import type { TaskCategory } from "../stats/categories";

export const timelineWriteTool = "mcp__mantra__timeline_tasks";
const legacyNames = new Set(["mcp__timeline__timeline_tasks", "timeline_tasks"]);

export function isTimelineWrite(name: unknown): boolean {
  return name === timelineWriteTool || (typeof name === "string" && legacyNames.has(name));
}

export type TimelineEvent = { seq: number; type: string; payload: unknown; createdAt: number };

export function parseTimelineOps(ops: unknown) {
  return Array.isArray(ops)
    ? ops.flatMap((input) => {
        const op = taskOpSchema.safeParse(input);
        return op.success ? [op.data] : [];
      })
    : [];
}

function parseJournal(raw: unknown): TimelineEntry[] {
  return Array.isArray(raw)
    ? raw.flatMap((value) => {
        const entry = timelineEntrySchema.safeParse(value);
        if (!entry.success) return [];
        const ops = parseTimelineOps(entry.data.ops);
        return ops.length ? [{ ...entry.data, ops }] : [];
      })
    : [];
}

export function timelineJournal(
  events: readonly TimelineEvent[],
  imported?: unknown,
  seed?: unknown,
): TimelineEntry[] {
  const imports = parseJournal(imported).toSorted((a, b) => a.at - b.at);
  const inherited = parseJournal(seed);
  const calls = new Map<string, TimelineEvent>();
  const results = new Map<string, number>();
  const agents = new Map<string, Set<string>>();
  for (const event of events) {
    const payload = objectOf(event.payload);
    const id = payload.tool_use_id;
    if (event.type === "subagent_started" && typeof payload.task_id === "string") {
      for (const key of [payload.agent_tool_use_id, id]) {
        if (typeof key !== "string") continue;
        const matches = agents.get(key) ?? new Set<string>();
        matches.add(payload.task_id);
        agents.set(key, matches);
      }
    } else if (typeof id === "string") {
      if (event.type === "tool_use" && isTimelineWrite(payload.name) && !calls.has(id))
        calls.set(id, event);
      if (event.type === "tool_result" && payload.is_error === false && !results.has(id))
        results.set(id, event.seq);
    }
  }

  const legacy: { seq: number; entry: TimelineEntry }[] = [];
  const current: typeof legacy = [];
  for (const [toolUseId, call] of calls) {
    const resultSeq = results.get(toolUseId);
    if (resultSeq === undefined) continue;
    const payload = objectOf(call.payload);
    const ops = parseTimelineOps(objectOf(payload.input).ops);
    if (!ops.length) continue;
    const parent = payload.parent_tool_use_id;
    const matches = typeof parent === "string" ? agents.get(parent) : undefined;
    const agentId = matches?.size === 1 ? [...matches][0] : undefined;
    const entry = { at: call.createdAt, toolUseId, ops, ...(agentId !== undefined && { agentId }) };
    if (payload.name === timelineWriteTool) current.push({ seq: resultSeq, entry });
    else legacy.push({ seq: call.seq, entry });
  }
  const ordered = (records: typeof current) =>
    records.toSorted((a, b) => a.seq - b.seq).map(({ entry }) => entry);
  return [...inherited, ...(imports.length ? imports : ordered(legacy)), ...ordered(current)];
}

export type PlanCall = { at: number; toolUseId: string; phase?: number; seq?: number };
export type TaskSpan = {
  id: string;
  title: string;
  parentTitle: string | null;
  leaf: boolean;
  status: TaskStatus;
  category: TaskCategory | null;
  started: PlanCall | null;
  completed: PlanCall | null;
  startedOrder: number | null;
};

const planCall = ({ at, toolUseId, phase, seq }: TimelineEntry): PlanCall => ({
  at,
  toolUseId,
  ...(phase === undefined ? {} : { phase }),
  ...(seq === undefined ? {} : { seq }),
});

function play(journal: readonly TimelineEntry[]) {
  const tree = new TaskTree();
  const history: Timeline["history"] = [];
  const started = new Map<string, number>();
  const firstInProgress = new Map<string, TimelineEntry>();
  const startedOrder = new Map<string, number>();
  const lastCompleted = new Map<string, TimelineEntry>();
  let order = 0;
  for (const entry of journal) {
    const statuses = new Map<
      string,
      { from: TaskStatus | null; to: TaskStatus; order: number | null }
    >();
    for (const op of entry.ops) {
      for (const { task, before: old, was, now } of tree.apply(op)) {
        if (old === undefined) {
          started.set(task.id, entry.at);
          firstInProgress.delete(task.id);
          startedOrder.delete(task.id);
          statuses.delete(task.id);
        }
        const tracked = statuses.get(task.id);
        const from = tracked ? tracked.from : (old?.status ?? null);
        const previous = tracked ? tracked.to : from;
        const entryOrder =
          previous !== "in_progress" && now.status === "in_progress"
            ? order++
            : (tracked?.order ?? null);
        statuses.set(task.id, { from, to: now.status, order: entryOrder });
        history.push({
          at: entry.at,
          taskId: task.id,
          title: task.title,
          from: old?.status ?? null,
          to: now.status,
          weight: task.weight,
          completedBefore: was?.parts.completed ?? 0,
          completedAfter: now.parts.completed,
          description: task.id === op.id ? (op.description ?? null) : null,
          note: task.id === op.id ? (op.note ?? null) : null,
          agentId: entry.agentId ?? null,
        });
      }
    }
    for (const [id, { from, to, order: entryOrder }] of statuses) {
      if (to === "in_progress" && !firstInProgress.has(id)) {
        firstInProgress.set(id, entry);
        startedOrder.set(id, entryOrder ?? order++);
      }
      if (from !== "completed" && to === "completed") lastCompleted.set(id, entry);
    }
  }
  return { tree, history, started, firstInProgress, startedOrder, lastCompleted };
}

export function replayTaskSpans(journal: readonly TimelineEntry[]): TaskSpan[] {
  const { tree, firstInProgress, startedOrder, lastCompleted } = play(journal);
  const tasks = tree.tasks();
  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  const parents = new Set(tasks.flatMap((task) => (task.parent === null ? [] : [task.parent])));
  return tasks.map((task) => {
    const start = firstInProgress.get(task.id);
    const end = task.status === "completed" ? lastCompleted.get(task.id) : undefined;
    return {
      id: task.id,
      title: task.title,
      parentTitle: task.parent === null ? null : (titles.get(task.parent) ?? null),
      leaf: !parents.has(task.id),
      status: task.status,
      category: task.category ?? null,
      started: start ? planCall(start) : null,
      completed: end ? planCall(end) : null,
      startedOrder: start ? (startedOrder.get(task.id) ?? null) : null,
    };
  });
}

export function sumLeafTaskDurations(
  spans: readonly TaskSpan[],
  completedAt: number,
  records: readonly BreakdownRecord[],
): number | null {
  let total = 0;
  let known = false;
  for (const span of spans) {
    if (!span.leaf || span.started === null || span.status === "pending") continue;
    let end: number;
    if (span.status === "completed") {
      if (span.completed === null) continue;
      end = Math.min(span.completed.at, completedAt);
    } else {
      end = completedAt;
    }
    known = true;
    total += taskWorkTime(records, span.started.at, end).workTimeMs;
  }
  return known ? total : null;
}

export function replayTimeline(data: {
  journal: readonly TimelineEntry[];
  reports?: Timeline["reports"];
  comments?: Timeline["comments"];
  recap?: Timeline["recap"];
}): Timeline {
  const { tree, history, started, firstInProgress, lastCompleted } = play(data.journal);
  const tasks = tree.tasks();
  const ordered: Task[] = [];
  const children = new Map<string | null, Task[]>();
  for (const task of tasks) {
    const siblings = children.get(task.parent) ?? [];
    siblings.push(task);
    children.set(task.parent, siblings);
  }
  const pending = (children.get(null) ?? []).toReversed();
  while (pending.length) {
    const task = pending.pop()!;
    ordered.push(task);
    pending.push(...(children.get(task.id) ?? []).toReversed());
  }
  const trees = tasks
    .filter((task) => task.parent === null)
    .map((task) => {
      const measure = tree.measure(task.id);
      return {
        id: task.id,
        title: task.title,
        ...measure,
        completed: measure.parts.completed,
        startedAt: started.get(task.id) || null,
      };
    });
  return {
    defaultTreeId:
      trees.find((tree) => tree.status === "in_progress")?.id ?? trees.at(-1)?.id ?? null,
    trees,
    tasks: ordered.map((task) => {
      const measure = tree.measure(task.id);
      const group = children.has(task.id);
      const units = group
        ? [measure.leaves.completed, measure.leaves.total]
        : (task.done ?? [task.status === "completed" ? 1 : 0, 1]);
      const { category: _category, ...shown } = task;
      return {
        ...shown,
        completed: measure.parts.completed,
        units: `${units[0]} / ${units[1]}`,
        firstInProgressAt: firstInProgress.get(task.id)?.at || null,
        lastCompletedAt:
          task.status === "completed" ? lastCompleted.get(task.id)?.at || null : null,
        workTimeMs: null,
        growingSince: null,
      };
    }),
    history: history.reverse(),
    recap: data.recap ?? null,
    reports: (data.reports ?? []).toSorted((a, b) => b.at - a.at),
    comments: (data.comments ?? []).toSorted((a, b) => a.at - b.at),
    unresolvedComments: [],
  };
}
