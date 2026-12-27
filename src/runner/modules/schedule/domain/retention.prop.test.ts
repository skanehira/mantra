import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { deliveriesToPrune, type DeliveryStamp } from "./retention";

const now = Date.parse("2026-12-27T09:00:00+09:00");
const limits = fc.record({
  maxDeliveries: fc.integer({ min: 1, max: 10 }),
  retentionMs: fc.integer({ min: 1, max: 30 * 86_400_000 }),
});
const rowsWithinRetention = (retentionMs: number) =>
  fc.uniqueArray(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 20 }).chain((seqs) =>
    fc
      .array(fc.integer({ min: 0, max: retentionMs - 1 }), {
        minLength: seqs.length,
        maxLength: seqs.length,
      })
      .map((ages) => seqs.map((seq, index) => ({ seq, deliveredAt: now - ages[index]! }))),
  );

test("保持の上限を超えたときは、新しい順に上限の件数だけを残す", () => {
  fc.assert(
    fc.property(
      limits.chain((limit) =>
        rowsWithinRetention(limit.retentionMs).map((rows) => ({ limit, rows })),
      ),
      ({ limit, rows }) => {
        const sorted = [...rows].sort((a, b) => b.seq - a.seq);
        const expectedKept = sorted.slice(0, limit.maxDeliveries).map((row) => row.seq);
        const pruned = deliveriesToPrune(rows, now, limit);
        const kept = rows.map((row) => row.seq).filter((seq) => !pruned.includes(seq));
        expect(new Set(kept)).toEqual(new Set(expectedKept));
        expect(pruned).toHaveLength(Math.max(0, rows.length - limit.maxDeliveries));
      },
    ),
  );
});

test("保持の日数を過ぎた配達は、最新の 1 件でなければ消す", () => {
  const old: DeliveryStamp = { seq: 1, deliveredAt: now - 31 * 86_400_000 };
  const newer = fc
    .uniqueArray(fc.integer({ min: 2, max: 50 }), { minLength: 1, maxLength: 10 })
    .map((seqs) => seqs.map((seq) => ({ seq, deliveredAt: now - 1000 })));
  fc.assert(
    fc.property(newer, limits, (rest, limit) => {
      const rows = [old, ...rest];
      const latest = Math.max(...rows.map((row) => row.seq));
      const pruned = deliveriesToPrune(rows, now, limit);
      expect(pruned).toContain(old.seq);
      expect(pruned).not.toContain(latest);
    }),
  );
});
