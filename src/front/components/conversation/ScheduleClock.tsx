import { useRef, useState, useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: ポップオーバーの外を押したことと Esc を画面全体で受ける
import { useEffect } from "react";
import type { ScheduleTaskSummary } from "../../../shared/schedule/task";
import { systemTimeZone } from "../../../shared/schedule/occurrence";
import { formatLocalShort } from "../../../shared/schedule/timing-format";
import { NfIcon } from "../NfIcon";

export function sortScheduleTasks(tasks: readonly ScheduleTaskSummary[]): ScheduleTaskSummary[] {
  return [...tasks].sort(
    (a, b) =>
      (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER) ||
      a.id.localeCompare(b.id),
  );
}

export function scheduleTaskLine(
  task: Pick<ScheduleTaskSummary, "frequency" | "nextRunAt">,
  now: number,
  timeZone: string,
): string {
  return task.nextRunAt === null
    ? task.frequency
    : `${task.frequency} · 次 ${formatLocalShort(task.nextRunAt, now, timeZone)}`;
}

export function ScheduleClock({
  tasks,
  timeZone = systemTimeZone(),
  now,
  openUrl,
}: {
  tasks: readonly ScheduleTaskSummary[];
  timeZone?: string;
  now: () => number;
  openUrl: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current?.contains(event.target as Node)) return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);
  if (tasks.length === 0) return null;
  const sorted = sortScheduleTasks(tasks);
  const label = `定期タスク ${sorted.length} 件`;
  const buttonClass =
    "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-raised";
  if (sorted.length === 1) {
    return (
      <button
        type="button"
        aria-label={label}
        className={buttonClass}
        onClick={() => openUrl(`/schedule/${encodeURIComponent(sorted[0]!.id)}`)}
      >
        <NfIcon name="clock" size={15} />
      </button>
    );
  }
  return (
    <span ref={containerRef} className="relative flex shrink-0 items-center">
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={buttonClass}
        onClick={() => setOpen((value) => !value)}
      >
        <NfIcon name="clock" size={15} />
      </button>
      {open ? (
        <span
          role="menu"
          aria-label="定期タスク"
          className="absolute top-8 right-0 z-30 block w-[18rem] rounded-md border border-line bg-surface py-1 text-[13px] font-normal shadow-lg"
        >
          {sorted.map((task) => (
            <button
              key={task.id}
              type="button"
              role="menuitem"
              className="block w-full px-3 py-2 text-left hover:bg-raised"
              onClick={() => {
                setOpen(false);
                openUrl(`/schedule/${encodeURIComponent(task.id)}`);
              }}
            >
              <span className="block text-ink">{task.title}</span>
              <span className="block text-[12px] text-muted">
                {scheduleTaskLine(task, now(), timeZone)}
              </span>
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

export function ConversationScheduleClock({
  session,
  timeZone,
  now,
  openUrl,
}: {
  session: {
    subscribe: (listener: () => void) => () => void;
    snapshot: () => { data: { scheduleTasks?: ScheduleTaskSummary[] } | null };
  };
  timeZone?: () => string;
  now: () => number;
  openUrl: (url: string) => void;
}) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const tasks = state.data?.scheduleTasks ?? [];
  return (
    <ScheduleClock
      tasks={tasks}
      timeZone={timeZone?.() ?? systemTimeZone()}
      now={now}
      openUrl={openUrl}
    />
  );
}
