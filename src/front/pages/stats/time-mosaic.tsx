import type { StatsRow } from "../../../shared/api/stats";
import { pendingCategory } from "../../../shared/stats/categories";
import { formatDuration } from "./stats-format";

export const statsParts = [
  { key: "think", name: "AI の考え中", color: "var(--color-accent)" },
  { key: "tool", name: "ツール", color: "var(--color-done)" },
  { key: "agent", name: "サブエージェント", color: "#8b5cf6" },
  { key: "developer", name: "開発者待ち", color: "var(--color-wait)" },
  { key: "background", name: "バックグラウンドタスク待ち", color: "#0e7490" },
  { key: "stopped", name: "止まっていた", color: "#9aa1ad" },
] as const;
export type StatsPart = (typeof statsParts)[number];

export const shownParts = (row: StatsRow): StatsPart[] =>
  statsParts.filter((part) => row.parts[part.key] !== undefined);

const labelShare = 0.07;

export function TimeMosaic({
  rows,
  selected,
  label,
  onSelect,
}: {
  rows: readonly StatsRow[];
  selected: number;
  label: string;
  onSelect: (index: number) => void;
}) {
  const total = rows.reduce((sum, row) => sum + row.durationMs, 0);
  const parts = rows[0] ? shownParts(rows[0]) : [];
  return (
    <>
      <div className="mt-4 flex items-end gap-[3px]" style={{ height: 172 }} aria-label={label}>
        {rows.map((row, index) => {
          const share = total ? row.durationMs / total : 0;
          return (
            <div
              key={row.key}
              data-stats-column={row.key}
              className="flex h-full min-w-0 cursor-pointer flex-col"
              style={{ flex: `${Math.max(share, 0.0001)} 1 0` }}
              onClick={() => onSelect(index)}
            >
              <div className="flex h-11 flex-col justify-end overflow-hidden pb-1 leading-4">
                {share >= labelShare ? (
                  <>
                    <b className="truncate text-[12px]">{row.name}</b>
                    <span className="truncate text-[11px] text-muted tabular-nums">
                      {formatDuration(row.durationMs)}
                    </span>
                  </>
                ) : null}
              </div>
              <div
                className={`flex flex-1 flex-col overflow-hidden rounded-[3px] ${index === selected ? "outline-2 outline-offset-2 outline-ink" : ""}`}
              >
                {parts.map((part) => {
                  const value = row.parts[part.key] ?? 0;
                  return value ? (
                    <span
                      key={part.key}
                      style={{
                        flex: `${value} 1 0`,
                        background: part.color,
                        opacity: row.key === pendingCategory ? 0.45 : 1,
                      }}
                    />
                  ) : null;
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-muted">
        <span>幅が時間、色が内訳</span>
        {parts.map((part) => (
          <span key={part.key} className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 flex-none rounded-[2px]"
              style={{ background: part.color }}
            />
            {part.name}
          </span>
        ))}
      </div>
    </>
  );
}
