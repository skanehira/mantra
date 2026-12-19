import { waitingLineText, type WaitTaskView } from "../../shared/activity/background-wait";
import { useTicks, type Schedule } from "./working-line";

export function WaitingLine({
  tasks,
  now,
  schedule,
  commandKey,
}: {
  tasks: readonly WaitTaskView[];
  now: () => number;
  schedule: Schedule;
  commandKey?: string | null;
}) {
  useTicks(schedule, 30_000, true);
  const showHint = commandKey && tasks.some((task) => task.kind === "command");
  return (
    <span className="flex items-center justify-between gap-4">
      <span>{waitingLineText(tasks, now)}</span>
      {showHint ? (
        <span className="shrink-0 text-[12px]">
          <span className="font-mono text-ink">{commandKey}</span>
          <span className="ml-1">で一覧</span>
        </span>
      ) : null}
    </span>
  );
}
