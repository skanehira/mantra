import { deliveryRetentionMs, maxDeliveries } from "../../../../shared/schedule/task";

export type DeliveryStamp = { seq: number; deliveredAt: number };

export type RetentionLimits = {
  maxDeliveries: number;
  retentionMs: number;
};

export const defaultRetentionLimits: RetentionLimits = {
  maxDeliveries,
  retentionMs: deliveryRetentionMs,
};

export function deliveriesToPrune(
  rows: readonly DeliveryStamp[],
  now: number,
  limits: RetentionLimits = defaultRetentionLimits,
): number[] {
  if (rows.length === 0) return [];
  const sorted = [...rows].sort((a, b) => b.seq - a.seq);
  const latest = sorted[0]!;
  const keepFrom = sorted[limits.maxDeliveries - 1];
  const minSeq = keepFrom?.seq ?? -1;
  const cutoff = now - limits.retentionMs;
  return sorted
    .filter((row) => row.seq !== latest.seq && (row.seq < minSeq || row.deliveredAt < cutoff))
    .map((row) => row.seq);
}
