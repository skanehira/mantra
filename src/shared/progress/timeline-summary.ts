import type { Timeline, TimelineEntry } from "./schema";
import { replayTimeline } from "./timeline-replay";

export type TimelineSummary = { completed: number; task: string | null; startedAt: number | null };

export function timelineSummary(journal: readonly TimelineEntry[]): TimelineSummary | null {
  const timeline = replayTimeline({ journal });
  const tree = timeline.trees.find((t) => t.id === timeline.defaultTreeId);
  if (tree === undefined) return null;
  return {
    completed: tree.completed,
    task: activeLeafTask(timeline.tasks, tree.id),
    startedAt: tree.startedAt,
  };
}

function activeLeafTask(tasks: Timeline["tasks"], treeId: string): string | null {
  const inTree = new Set([treeId]);
  const parents = new Set(tasks.flatMap((task) => (task.parent === null ? [] : [task.parent])));
  for (const task of tasks) {
    if (task.parent === null || !inTree.has(task.parent)) continue;
    inTree.add(task.id);
  }
  return (
    tasks.find(
      (task) => inTree.has(task.id) && !parents.has(task.id) && task.status === "in_progress",
    )?.title ?? null
  );
}
