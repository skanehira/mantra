import { useRef, useState, useSyncExternalStore } from "react";
import type { ScheduleTaskView } from "../../../shared/schedule/api";
import { parseOnceAt } from "../../../shared/schedule/timing-schema";
import {
  formatLocalDateTime,
  formatLocalShort,
  formatRelativeUntil,
  frequencyLabel,
} from "../../../shared/schedule/timing-format";
import type { BufferController } from "../../buffer/controller";
import { usePageKeys } from "../../buffer/page-keys";
import { useTicks, type Schedule } from "../../components/working-line";
import type { ScheduleApi } from "../../lib/schedule/api";
import type { ScheduleStore } from "../../lib/schedule/store";
import { Skeleton } from "../../shell/loading";

type Filter = "all" | "active" | "paused" | "ended";

const statusLabels: Record<ScheduleTaskView["status"], string> = {
  active: "有効",
  paused: "一時停止",
  ended: "終了",
};

export function scheduleSecondLine(
  task: ScheduleTaskView,
  now: number,
  timeZone: string,
): { text: string; error: string | null } {
  const parts: string[] = [statusLabels[task.status], frequencyLabel(task.timing)];
  if (task.status === "active" && task.nextRunAt !== null) {
    if (task.nextRunAt <= now && task.lastError === null) {
      parts.push("配達待ち");
    } else {
      parts.push(
        `次 ${formatLocalShort(task.nextRunAt, now, timeZone)} (${formatRelativeUntil(task.nextRunAt, now)})`,
      );
    }
  } else if (task.status === "ended" && task.timing.kind === "once") {
    const epoch = parseOnceAt(task.timing.at);
    if (epoch !== null) parts.push(formatLocalDateTime(epoch, timeZone));
  }
  return {
    text: parts.join(" · "),
    error: task.lastError,
  };
}

export function matchesTask(task: ScheduleTaskView, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return task.title.toLowerCase().includes(needle) || task.prompt.toLowerCase().includes(needle);
}

const defaultSchedule: Schedule = (callback, ms) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

export function SchedulePage({
  controller,
  api,
  store,
  schedule = defaultSchedule,
  now: nowOf,
}: {
  controller: BufferController;
  api: ScheduleApi;
  store: ScheduleStore;
  schedule?: Schedule;
  now: () => number;
}) {
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const [filter, setFilter] = useState<Filter>("active");
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const confirmBoxRef = useRef<HTMLDivElement | null>(null);
  useTicks(schedule, 30_000, true);
  const now = nowOf();
  const loading = state.tasks === null && state.loading;
  const allTasks = state.tasks ?? [];
  const hasEnded = allTasks.some((task) => task.status === "ended");
  const tasks = allTasks.filter(
    (task) => (filter === "all" || task.status === filter) && matchesTask(task, query),
  );
  const clearEnded = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const result = await api.clearEnded();
      setConfirming(false);
      controller.notify(`終了したタスクを ${result.deleted} 件消しました`);
      await store.load();
    } catch (error) {
      setConfirming(false);
      controller.notify(
        error instanceof Error ? error.message : "終了したタスクを消せませんでした。",
        "error",
      );
    } finally {
      setClearing(false);
    }
  };
  const emptyMessage =
    allTasks.length === 0 || (filter === "all" && !query.trim())
      ? "定期タスクはありません"
      : "条件に合う定期タスクはありません";
  const page = usePageKeys({
    controller,
    view: "schedule",
    title: "定期タスク",
    url: "/schedule",
    confirmation: {
      active: confirming,
      container: () => confirmBoxRef.current,
      answer: (key) => {
        if (key === "y") void clearEnded();
        else setConfirming(false);
      },
    },
  });
  return (
    <div
      {...(loading ? {} : page.rootProps)}
      className="min-h-0 flex-1 overflow-auto bg-ground p-5 text-[13px] leading-6"
      data-schedule-page=""
    >
      <div className="mx-auto max-w-[52rem] rounded-xl border border-line bg-surface p-5">
        <div className="flex items-center gap-3">
          <h1 className="flex-1 text-[18px] font-bold">定期タスク</h1>
          <button
            type="button"
            className="h-9 w-[11rem] rounded-md bg-accent px-4 text-[13px] font-bold text-surface"
            onClick={() => controller.navigate("/schedule/new")}
          >
            新しい定期タスク
          </button>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2">
            <span className="text-[12px] text-muted">状態</span>
            <span className="relative block w-[9rem]">
              <select
                aria-label="状態"
                value={filter}
                onChange={(event) => setFilter(event.target.value as Filter)}
                className="h-9 w-full appearance-none rounded-md border border-line bg-surface pr-8 pl-3 text-[13px] text-ink"
              >
                <option value="all">すべて</option>
                <option value="active">有効</option>
                <option value="paused">一時停止</option>
                <option value="ended">終了</option>
              </select>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] leading-none text-muted"
              >
                ▾
              </span>
            </span>
          </label>
          <input
            aria-label="定期タスクを検索"
            data-1p-ignore=""
            value={query}
            placeholder="題名と指示で検索"
            className="h-9 max-w-[16rem] w-full rounded-md border border-line bg-surface px-3 text-[13px] text-ink"
            onChange={(event) => setQuery(event.target.value)}
          />
          {hasEnded ? (
            <button
              type="button"
              className="ml-auto h-9 w-[11rem] rounded-md border border-line bg-surface px-4 text-[13px] font-medium"
              onClick={() => setConfirming(true)}
            >
              終了したタスクを消す
            </button>
          ) : null}
        </div>
        {confirming ? (
          <div ref={confirmBoxRef} className="mt-3 rounded-md border border-line bg-raised p-3">
            <p className="text-[13px]">終了した定期タスクと配達の記録をすべて削除しますか?</p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                autoFocus
                className="h-9 rounded-md border border-line bg-surface px-4 text-[13px]"
                onClick={() => setConfirming(false)}
              >
                いいえ (n)
              </button>
              <button
                type="button"
                className="h-9 rounded-md bg-wait px-4 text-[13px] font-bold text-surface"
                onClick={() => void clearEnded()}
              >
                はい (y)
              </button>
            </div>
          </div>
        ) : null}
        <div className="mt-4 border-t border-line">
          {loading ? (
            <div className="py-6" aria-label="定期タスクを読み込み中">
              <Skeleton side="main" />
            </div>
          ) : state.tasks === null && state.error ? (
            <div className="py-8 text-center text-[13px]">
              <p className="text-wait">定期タスクを読み込めませんでした。</p>
              <button
                type="button"
                className="mt-2 h-9 rounded-md border border-line bg-surface px-4"
                onClick={() => void store.load()}
              >
                再読み込み
              </button>
            </div>
          ) : tasks.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-muted">{emptyMessage}</p>
          ) : (
            tasks.map((task) => {
              const second = scheduleSecondLine(task, now, state.timeZone);
              return (
                <button
                  key={task.id}
                  type="button"
                  data-schedule-row=""
                  className="block w-full border-b border-line px-1 py-3 text-left hover:bg-raised"
                  onClick={() => controller.navigate(`/schedule/${encodeURIComponent(task.id)}`)}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">
                      {task.title}
                    </span>
                    {task.target.projectName ? (
                      <span className="max-w-[40%] shrink-0 truncate text-[12px] text-muted">
                        {task.target.projectName}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block truncate text-[12px] text-muted">
                    {second.text}
                    {second.error ? (
                      <span className="text-wait"> · 配達できません: {second.error}</span>
                    ) : null}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
