import type { Percentiles, StatsRow } from "../../../shared/api/stats";
import { formatDuration } from "./stats-format";

export type PercentileDiff = { text: string; tone: "done" | "wait" };

const enoughForMedian = 3;
const enoughForTail = 10;

function diff(now: number, before: number): PercentileDiff | null {
  const change = now - before;
  if (change === 0) return null;
  return change < 0
    ? { text: `↓${formatDuration(-change)}`, tone: "done" }
    : { text: `↑${formatDuration(change)}`, tone: "wait" };
}

export function percentileDiffs(row: StatsRow): {
  p50: PercentileDiff | null;
  p90: PercentileDiff | null;
  previousBar: boolean;
} {
  const before = row.previous;
  const median = before !== null && before.count >= enoughForMedian ? before.percentiles : null;
  const tail =
    median !== null && before!.count >= enoughForTail && row.count >= enoughForTail ? median : null;
  return {
    p50: median ? diff(row.percentiles.p50, median.p50) : null,
    p90: tail ? diff(row.percentiles.p90, tail.p90) : null,
    previousBar: median !== null,
  };
}

export function PercentileValue({
  value,
  change,
}: {
  value: number;
  change: PercentileDiff | null;
}) {
  return (
    <span className="text-right tabular-nums">
      <span className="whitespace-nowrap">{formatDuration(value)}</span>
      {change ? (
        <>
          {" "}
          <span
            className={`whitespace-nowrap text-[12px] ${change.tone === "done" ? "text-done" : "text-wait"}`}
          >
            {change.text}
          </span>
        </>
      ) : null}
    </span>
  );
}

function Bar({ values, scale, light }: { values: Percentiles; scale: number; light: boolean }) {
  const x = (value: number) => `${scale ? (value / scale) * 100 : 0}%`;
  const ink = light ? "var(--color-muted)" : "var(--color-ink)";
  return (
    <span className="relative block" style={{ height: light ? 5 : 8 }}>
      <span className="absolute top-1/2 h-px bg-line" style={{ left: 0, width: x(values.p90) }} />
      <span
        className="absolute inset-y-0 rounded-[2px]"
        style={{
          left: x(values.p25),
          width: `calc(${x(values.p75)} - ${x(values.p25)})`,
          background: light
            ? "color-mix(in srgb, var(--color-muted) 35%, transparent)"
            : "var(--color-accent)",
        }}
      />
      <span
        className="absolute -inset-y-[2px] w-[2px]"
        style={{ left: x(values.p50), background: ink }}
      />
      <span
        className="absolute -inset-y-[2px] w-px"
        style={{ left: x(values.p90), background: ink }}
      />
    </span>
  );
}

export function DistributionBar({ row }: { row: StatsRow }) {
  const { previousBar } = percentileDiffs(row);
  const previous = previousBar ? row.previous!.percentiles! : null;
  const scale = Math.max(row.percentiles.p90, previous?.p90 ?? 0) / 0.9;
  return (
    <span className="flex w-full flex-col gap-[3px]" aria-hidden="true">
      <Bar values={row.percentiles} scale={scale} light={false} />
      {previous ? <Bar values={previous} scale={scale} light /> : <span style={{ height: 5 }} />}
    </span>
  );
}
