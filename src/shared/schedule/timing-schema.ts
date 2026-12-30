import { z } from "zod";

export type Timing =
  | { kind: "once"; at: string }
  | { kind: "every"; amount: number; unit: "minutes" | "hours" }
  | { kind: "daily"; time: string }
  | { kind: "weekly"; weekdays: number[]; time: string }
  | { kind: "monthly"; day: number; time: string }
  | { kind: "cron"; expression: string };

export type StoredTiming = Timing & { anchorAt?: number };

export type TimingValidation = { ok: true; timing: StoredTiming } | { ok: false; message: string };

export const clockTimePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const onceAtPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

const timingInputBase = {
  once: z.strictObject({ kind: z.literal("once"), at: z.string() }),
  every: z.strictObject({
    kind: z.literal("every"),
    amount: z.number(),
    unit: z.enum(["minutes", "hours"]),
  }),
  daily: z.strictObject({ kind: z.literal("daily"), time: z.string() }),
  weekly: z.strictObject({
    kind: z.literal("weekly"),
    weekdays: z.array(z.number()),
    time: z.string(),
  }),
  monthly: z.strictObject({ kind: z.literal("monthly"), day: z.number(), time: z.string() }),
  cron: z.strictObject({ kind: z.literal("cron"), expression: z.string() }),
};

export const timingInputSchema = z.discriminatedUnion("kind", [
  timingInputBase.once,
  timingInputBase.every,
  timingInputBase.daily,
  timingInputBase.weekly,
  timingInputBase.monthly,
  timingInputBase.cron,
]);

export const storedTimingSchema = z.union([
  timingInputBase.once,
  timingInputBase.every.extend({ anchorAt: z.number().optional() }),
  timingInputBase.daily,
  timingInputBase.weekly,
  timingInputBase.monthly,
  timingInputBase.cron,
]);

export function publicTiming(timing: StoredTiming): Timing {
  if (timing.kind === "every") return { kind: "every", amount: timing.amount, unit: timing.unit };
  return timing;
}

export function isClockTime(value: string): boolean {
  return clockTimePattern.test(value);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function validDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  return true;
}

export function parseOnceAt(value: string): number | null {
  const match = onceAtPattern.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (!validDate(year, month, day, hour, minute, second)) return null;
  const millis = match[7] ? Number(match[7].padEnd(3, "0")) : 0;
  let offsetMinutes = 0;
  if (match[8] !== "Z") {
    const offset = /^([+-])(\d{2}):(\d{2})$/.exec(match[8]!)!;
    const hours = Number(offset[2]);
    const minutes = Number(offset[3]);
    if (hours > 23 || minutes > 59) return null;
    offsetMinutes = (hours * 60 + minutes) * (offset[1] === "-" ? -1 : 1);
  }
  const epoch =
    Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMinutes * 60_000;
  return Number.isFinite(epoch) ? epoch : null;
}
