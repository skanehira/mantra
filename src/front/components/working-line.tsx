import { useCallback, useState, useSyncExternalStore } from "react";
import { formatTokenCount, formatTurnElapsed } from "../../shared/activity/stage";
import { formatWorkTime, type WorkTime } from "../../shared/activity/work-time";
import { outputRate } from "../lib/conversation/output-rate";
import type { OutputDecode } from "../../shared/ws";

export type WorkingStatus = {
  action: "考え中" | "ツールを実行中";
  turnStartedAt: number | null;
  outputTokens: number | null;
  decode: OutputDecode | null;
  decodeReceivedAt: number | null;
  heldRate: number | null;
  online: boolean;
  runnerConnected: boolean;
  stage: { label: string; workTime: WorkTime | null } | null;
};
export type MotionPreference = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => boolean;
};
export type Schedule = (fn: () => void, ms: number) => () => void;

const marks = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
const stillMark = "✻";

export const fullMotion: MotionPreference = { subscribe: () => () => {}, snapshot: () => false };

export function reducedMotionPreference(media: Pick<Window, "matchMedia">): MotionPreference {
  const query = media.matchMedia("(prefers-reduced-motion: reduce)");
  return {
    subscribe: (listener) => {
      query.addEventListener("change", listener);
      return () => query.removeEventListener("change", listener);
    },
    snapshot: () => query.matches,
  };
}

class Ticks {
  count = 0;
  snapshot = () => this.count;
}

export function useTicks(schedule: Schedule, ms: number, running: boolean): number {
  const [ticks] = useState(() => new Ticks());
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!running) return () => {};
      let cancel = schedule(function tick() {
        ticks.count++;
        listener();
        cancel = schedule(tick, ms);
      }, ms);
      return () => cancel();
    },
    [schedule, ms, running, ticks],
  );
  return useSyncExternalStore(subscribe, ticks.snapshot);
}

function rateText(status: WorkingStatus, now: number): string | null {
  if (!status.outputTokens || !status.online) return null;
  const measured =
    status.action === "考え中" && status.decodeReceivedAt !== null
      ? outputRate(status.decode, status.decodeReceivedAt, now)
      : null;
  const rate = measured ?? status.heldRate;
  return rate === null ? null : `${rate} tok/s`;
}

function workingText(status: WorkingStatus, now: () => number): string {
  const current = now();
  const details = [
    status.turnStartedAt === null
      ? null
      : formatTurnElapsed(status.turnStartedAt, { now: () => current }),
    status.outputTokens ? `↓ ${formatTokenCount(status.outputTokens)} トークン` : null,
    rateText(status, current),
  ].filter((detail) => detail !== null);
  const stage = status.stage
    ? ` / ${status.stage.label}${
        status.stage.workTime === null
          ? ""
          : ` ${formatWorkTime(status.stage.workTime, current, status.runnerConnected)}`
      }`
    : "";
  return `${status.action}…${details.length ? ` (${details.join(" · ")})` : ""}${stage}`;
}

export function WorkingLine({
  status,
  still,
  now,
  schedule,
}: {
  status: WorkingStatus;
  still: boolean;
  now: () => number;
  schedule: Schedule;
}) {
  useTicks(schedule, 1000, true);
  return (
    <>
      <span aria-hidden="true" className="inline-block w-[1em] text-center">
        <WorkingMark still={still} schedule={schedule} />
      </span>{" "}
      {workingText(status, now)}
    </>
  );
}

export function WorkingMark({ still, schedule }: { still: boolean; schedule: Schedule }) {
  const frame = useTicks(schedule, 120, !still);
  return still ? stillMark : marks[frame % marks.length];
}

export function WorkProgressBar({ percent, className }: { percent: number; className: string }) {
  return (
    <span
      role="progressbar"
      aria-label="進捗"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className={`block h-[3px] overflow-hidden rounded-sm bg-[color-mix(in_srgb,currentColor_18%,white)] ${className}`}
    >
      <span className="block h-full bg-doing" style={{ width: `${percent}%` }} />
    </span>
  );
}
