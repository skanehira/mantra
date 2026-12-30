import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  daysInMonth,
  parseOnceAt,
  type StoredTiming,
} from "../../../../shared/schedule/timing-schema";
import { parseCronExpression } from "../../../../shared/schedule/cron";
import {
  latestDueOccurrence,
  localParts,
  nextOccurrence,
} from "../../../../shared/schedule/occurrence";
import { frequencyLabel } from "../../../../shared/schedule/timing-format";

const timeZone = "Asia/Tokyo";
const base = Date.parse("2026-01-01T00:00:00+09:00");
const after = fc.integer({ min: base, max: base + 365 * 86_400_000 });
const clockTime = fc
  .tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
  .map(([hour, minute]) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);

const recurring: fc.Arbitrary<StoredTiming> = fc.oneof(
  fc.record({
    kind: fc.constant("once" as const),
    at: fc
      .integer({ min: base, max: base + 365 * 86_400_000 })
      .map((epoch) => new Date(epoch).toISOString()),
  }),
  fc.record({
    kind: fc.constant("every" as const),
    amount: fc.integer({ min: 1, max: 10080 }),
    unit: fc.constant("minutes" as const),
    anchorAt: fc.integer({ min: base, max: base + 365 * 86_400_000 }),
  }),
  fc.record({
    kind: fc.constant("every" as const),
    amount: fc.integer({ min: 1, max: 8760 }),
    unit: fc.constant("hours" as const),
    anchorAt: fc.integer({ min: base, max: base + 365 * 86_400_000 }),
  }),
  fc.record({ kind: fc.constant("daily" as const), time: clockTime }),
  fc.record({
    kind: fc.constant("weekly" as const),
    weekdays: fc.uniqueArray(fc.integer({ min: 1, max: 7 }), { minLength: 1, maxLength: 7 }),
    time: clockTime,
  }),
  fc.record({
    kind: fc.constant("monthly" as const),
    day: fc.integer({ min: 1, max: 31 }),
    time: clockTime,
  }),
  fc.record({
    kind: fc.constant("cron" as const),
    expression: fc.constantFrom(
      "0 9 * * 1-5",
      "*/15 * * * *",
      "30 6 1 * *",
      "0 0 * * 0",
      "0 12 10-20 * *",
      "0 8 * * 1,3,5",
    ),
  }),
);

function everyInterval(timing: Extract<StoredTiming, { kind: "every" }>): number {
  return timing.amount * (timing.unit === "minutes" ? 60_000 : 3_600_000);
}

function matches(timing: StoredTiming, epoch: number): boolean {
  const parts = localParts(epoch, timeZone);
  const time = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  switch (timing.kind) {
    case "once":
      return parseOnceAt(timing.at) === epoch;
    case "every": {
      const interval = everyInterval(timing);
      return (epoch - timing.anchorAt!) % interval === 0 && epoch > timing.anchorAt!;
    }
    case "daily":
      return time === timing.time;
    case "weekly":
      return timing.weekdays.includes(parts.weekday) && time === timing.time;
    case "monthly":
      return (
        parts.day === Math.min(timing.day, daysInMonth(parts.year, parts.month)) &&
        time === timing.time
      );
    case "cron": {
      const parsed = parseCronExpression(timing.expression);
      if (!parsed.ok) return false;
      const spec = parsed.spec;
      if (!spec.minutes.includes(parts.minute) || !spec.hours.includes(parts.hour)) return false;
      if (!spec.months.has(parts.month)) return false;
      const weekday = parts.weekday === 7 ? 0 : parts.weekday;
      const dom = spec.days.has(parts.day);
      const dow = spec.weekdays.has(weekday);
      if (spec.dayRestricted && spec.weekdayRestricted) return dom || dow;
      return dom && dow;
    }
    default:
      return false;
  }
}

test.prop([recurring, after])("求めた次の回は渡した時刻より後で、規則に合う", (timing, now) => {
  const next = nextOccurrence(timing, now, timeZone);
  if (timing.kind === "once") {
    const at = parseOnceAt(timing.at);
    expect(next).toBe(at !== null && at > now ? at : null);
    return;
  }
  expect(next).not.toBeNull();
  expect(next!).toBeGreaterThan(now);
  expect(matches(timing, next!)).toBe(true);
});

test.prop([recurring, after])(
  "求めた今以前の最新の回は今以下で規則に合い、それより後に今以前の回は無い",
  (timing, now) => {
    const latest = latestDueOccurrence(timing, now, timeZone);
    if (timing.kind === "once") {
      const at = parseOnceAt(timing.at);
      expect(latest).toBe(at !== null && at <= now ? at : null);
      return;
    }
    if (latest === null) {
      expect(timing.kind).toBe("every");
      const every = timing as Extract<StoredTiming, { kind: "every" }>;
      expect(now).toBeLessThan(every.anchorAt! + everyInterval(every));
      return;
    }
    expect(latest).toBeLessThanOrEqual(now);
    expect(matches(timing, latest)).toBe(true);
    const next = nextOccurrence(timing, latest, timeZone);
    expect(next === null || next > now).toBe(true);
  },
);

test.prop([recurring, after])("同じ入力からは同じ結果を返す", (timing, now) => {
  expect(nextOccurrence(timing, now, timeZone)).toBe(nextOccurrence(timing, now, timeZone));
});

test.prop([recurring])("頻度の文は規則の種類を表す", (timing) => {
  const label = frequencyLabel(timing);
  expect(label.length).toBeGreaterThan(0);
  expect(label).not.toContain("undefined");
});
