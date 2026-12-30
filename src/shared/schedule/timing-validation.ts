import { normalizeCronExpression, parseCronExpression } from "./cron";
import { nextOccurrence } from "./occurrence";
import {
  isClockTime,
  parseOnceAt,
  timingInputSchema,
  type StoredTiming,
  type Timing,
  type TimingValidation,
} from "./timing-schema";

export function validateTiming(input: unknown, now: number, timeZone: string): TimingValidation {
  const parsed = timingInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "実行時刻の指定を確認してください。" };
  const value = parsed.data;
  switch (value.kind) {
    case "once": {
      const epoch = parseOnceAt(value.at);
      if (epoch === null)
        return {
          ok: false,
          message:
            "1 回の時刻は、ずれ付きの RFC 3339 の時刻 (例: 2026-12-27T09:00:00+09:00) で指定してください。",
        };
      if (epoch <= now)
        return { ok: false, message: "1 回の時刻は、今より後の時刻を指定してください。" };
      return { ok: true, timing: { kind: "once", at: value.at } };
    }
    case "every": {
      if (!Number.isSafeInteger(value.amount))
        return { ok: false, message: "間隔の数は整数で指定してください。" };
      const max = value.unit === "minutes" ? 10080 : 8760;
      if (value.amount < 1 || value.amount > max)
        return {
          ok: false,
          message:
            value.unit === "minutes"
              ? "間隔の分は 1〜10080 の整数で指定してください。"
              : "間隔の時間は 1〜8760 の整数で指定してください。",
        };
      return {
        ok: true,
        timing: { kind: "every", amount: value.amount, unit: value.unit, anchorAt: now },
      };
    }
    case "daily": {
      if (!isClockTime(value.time))
        return { ok: false, message: "毎日の時刻は HH:mm (00:00〜23:59) で指定してください。" };
      return { ok: true, timing: { kind: "daily", time: value.time } };
    }
    case "weekly": {
      if (!isClockTime(value.time))
        return { ok: false, message: "毎週の時刻は HH:mm (00:00〜23:59) で指定してください。" };
      if (value.weekdays.length === 0)
        return { ok: false, message: "毎週の曜日を 1 つ以上選んでください。" };
      if (value.weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7))
        return { ok: false, message: "曜日は月曜 1 〜日曜 7 の番号で指定してください。" };
      const unique = [...new Set(value.weekdays)].sort((a, b) => a - b);
      if (unique.length !== value.weekdays.length)
        return { ok: false, message: "毎週の曜日は重複せずに指定してください。" };
      return { ok: true, timing: { kind: "weekly", weekdays: unique, time: value.time } };
    }
    case "monthly": {
      if (!isClockTime(value.time))
        return { ok: false, message: "毎月の時刻は HH:mm (00:00〜23:59) で指定してください。" };
      if (!Number.isInteger(value.day) || value.day < 1 || value.day > 31)
        return { ok: false, message: "毎月の日は 1〜31 の整数で指定してください。" };
      return { ok: true, timing: { kind: "monthly", day: value.day, time: value.time } };
    }
    case "cron": {
      const expression = normalizeCronExpression(value.expression);
      const parsedCron = parseCronExpression(expression);
      if (!parsedCron.ok) return parsedCron;
      const timing: Timing = { kind: "cron", expression };
      if (nextOccurrence(timing, now, timeZone) === null)
        return {
          ok: false,
          message: "この cron の式は今より後に合う時刻がありません。式を確認してください。",
        };
      return { ok: true, timing };
    }
  }
}

export function timingIntervalChanged(previous: Timing, next: Timing): boolean {
  return (
    next.kind === "every" &&
    (previous.kind !== "every" || previous.amount !== next.amount || previous.unit !== next.unit)
  );
}

export function withAnchor(
  timing: Timing,
  previous: StoredTiming | null,
  now: number,
): StoredTiming {
  if (timing.kind !== "every") return timing;
  if (
    previous &&
    previous.kind === "every" &&
    !timingIntervalChanged(previous, timing) &&
    previous.anchorAt !== undefined
  )
    return { ...timing, anchorAt: previous.anchorAt };
  return { ...timing, anchorAt: now };
}
