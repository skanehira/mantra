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

type CronSpec = {
  minutes: number[];
  hours: number[];
  days: Set<number>;
  months: Set<number>;
  weekdays: Set<number>;
  dayRestricted: boolean;
  weekdayRestricted: boolean;
};

function parseCronField(
  raw: string,
  min: number,
  max: number,
  options: { sundayAsSeven?: boolean } = {},
): Set<number> | null {
  const values = new Set<number>();
  for (const part of raw.split(",")) {
    if (part === "") return null;
    const slash = part.split("/");
    if (slash.length > 2) return null;
    const base = slash[0]!;
    let step = 1;
    if (slash.length === 2) {
      if (!/^\d+$/.test(slash[1]!)) return null;
      step = Number(slash[1]);
      if (!Number.isSafeInteger(step) || step < 1) return null;
    }
    let start: number;
    let end: number;
    if (base === "*") {
      start = min;
      end = max;
    } else if (/^\d+$/.test(base)) {
      if (slash.length === 2) return null;
      start = Number(base);
      end = start;
    } else if (/^\d+-\d+$/.test(base)) {
      const [left, right] = base.split("-").map(Number) as [number, number];
      if (left > right) return null;
      start = left;
      end = right;
    } else return null;
    if (start < min || end > max) return null;
    for (let value = start; value <= end; value += step) {
      const normalized = options.sundayAsSeven && value === 7 ? 0 : value;
      values.add(normalized);
    }
  }
  return values;
}

export function parseCronExpression(
  expression: string,
): { ok: true; spec: CronSpec } | { ok: false; message: string } {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5)
    return { ok: false, message: "cron の式は「分 時 日 月 曜日」の 5 項目で指定してください。" };
  const [minuteRaw, hourRaw, dayRaw, monthRaw, weekdayRaw] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const minutes = parseCronField(minuteRaw, 0, 59);
  if (!minutes)
    return { ok: false, message: "cron の分の欄は 0〜59 の値、範囲、間隔で指定してください。" };
  const hours = parseCronField(hourRaw, 0, 23);
  if (!hours)
    return { ok: false, message: "cron の時の欄は 0〜23 の値、範囲、間隔で指定してください。" };
  const days = parseCronField(dayRaw, 1, 31);
  if (!days)
    return { ok: false, message: "cron の日の欄は 1〜31 の値、範囲、間隔で指定してください。" };
  const months = parseCronField(monthRaw, 1, 12);
  if (!months)
    return { ok: false, message: "cron の月の欄は 1〜12 の値、範囲、間隔で指定してください。" };
  const weekdays = parseCronField(weekdayRaw, 0, 7, { sundayAsSeven: true });
  if (!weekdays)
    return { ok: false, message: "cron の曜日の欄は 0〜7 の値、範囲、間隔で指定してください。" };
  return {
    ok: true,
    spec: {
      minutes: [...minutes].sort((a, b) => a - b),
      hours: [...hours].sort((a, b) => a - b),
      days,
      months,
      weekdays,
      dayRestricted: !dayRaw.startsWith("*"),
      weekdayRestricted: !weekdayRaw.startsWith("*"),
    },
  };
}

export function normalizeCronExpression(expression: string): string {
  return expression.trim().replace(/\s+/g, " ");
}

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

type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

const weekdayNumbers: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export function localParts(epoch: number, timeZone: string): LocalParts {
  const parts = formatterFor(timeZone).formatToParts(new Date(epoch));
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const hour = Number(pick("hour")) % 24;
  return {
    year: Number(pick("year")),
    month: Number(pick("month")),
    day: Number(pick("day")),
    hour,
    minute: Number(pick("minute")),
    weekday: weekdayNumbers[pick("weekday")] ?? 1,
  };
}

function localUtc(year: number, month: number, day: number, hour: number, minute: number): number {
  return Date.UTC(year, month - 1, day, hour, minute, 0, 0);
}

function offsetAt(epoch: number, timeZone: string): number {
  const parts = localParts(epoch, timeZone);
  return localUtc(parts.year, parts.month, parts.day, parts.hour, parts.minute) - epoch;
}

export function localToEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZoneName: string,
): number | null {
  if (day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59) return null;
  const wall = localUtc(year, month, day, hour, minute);
  const candidates = new Set<number>();
  for (const probe of [wall - 86_400_000, wall, wall + 86_400_000]) {
    const offset = offsetAt(probe, timeZoneName);
    const candidate = wall - offset;
    const parts = localParts(candidate, timeZoneName);
    if (
      parts.year === year &&
      parts.month === month &&
      parts.day === day &&
      parts.hour === hour &&
      parts.minute === minute
    )
      candidates.add(candidate);
  }
  if (candidates.size === 0) return null;
  return Math.min(...candidates);
}

function addDays(year: number, month: number, day: number, delta: number) {
  const date = new Date(Date.UTC(year, month - 1, day + delta));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function parseClockTime(time: string): [number, number] {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return [hour, minute];
}

function cronDayMatches(spec: CronSpec, year: number, month: number, day: number): boolean {
  if (!spec.months.has(month)) return false;
  const domMatch = spec.days.has(day);
  const weekday = ((new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7) + 1;
  const dowMatch = spec.weekdays.has(weekday === 7 ? 0 : weekday);
  if (spec.dayRestricted && spec.weekdayRestricted) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

const maxSearchYears = 400;

function nextCronOccurrence(spec: CronSpec, after: number, timeZoneName: string): number | null {
  const start = localParts(after, timeZoneName);
  let { year, month, day } = start;
  const startDay = localUtc(start.year, start.month, start.day, 0, 0);
  const limit = startDay + maxSearchYears * 366 * 86_400_000;
  for (let guard = 0; guard < maxSearchYears * 367; guard++) {
    const dayUtc = localUtc(year, month, day, 0, 0);
    if (dayUtc > limit) return null;
    if (cronDayMatches(spec, year, month, day)) {
      for (const hour of spec.hours) {
        for (const minute of spec.minutes) {
          if (
            year === start.year &&
            month === start.month &&
            day === start.day &&
            (hour < start.hour || (hour === start.hour && minute <= start.minute))
          )
            continue;
          const epoch = localToEpoch(year, month, day, hour, minute, timeZoneName);
          if (epoch !== null && epoch > after) return epoch;
        }
      }
    }
    const next = addDays(year, month, day, 1);
    year = next.year;
    month = next.month;
    day = next.day;
  }
  return null;
}

function previousCronOccurrence(spec: CronSpec, now: number, timeZoneName: string): number | null {
  const start = localParts(now, timeZoneName);
  let { year, month, day } = start;
  for (let guard = 0; guard < maxSearchYears * 367; guard++) {
    if (cronDayMatches(spec, year, month, day)) {
      for (let hourIndex = spec.hours.length - 1; hourIndex >= 0; hourIndex--) {
        const hour = spec.hours[hourIndex]!;
        if (year === start.year && month === start.month && day === start.day && hour > start.hour)
          continue;
        for (let minuteIndex = spec.minutes.length - 1; minuteIndex >= 0; minuteIndex--) {
          const minute = spec.minutes[minuteIndex]!;
          if (
            year === start.year &&
            month === start.month &&
            day === start.day &&
            hour === start.hour &&
            minute > start.minute
          )
            continue;
          const epoch = localToEpoch(year, month, day, hour, minute, timeZoneName);
          if (epoch !== null && epoch <= now) return epoch;
        }
      }
    }
    const previous = addDays(year, month, day, -1);
    year = previous.year;
    month = previous.month;
    day = previous.day;
  }
  return null;
}

export function nextOccurrence(
  timing: StoredTiming,
  after: number,
  timeZoneName: string,
): number | null {
  switch (timing.kind) {
    case "once": {
      const epoch = parseOnceAt(timing.at);
      return epoch !== null && epoch > after ? epoch : null;
    }
    case "every": {
      const unitMs = timing.unit === "minutes" ? 60_000 : 3_600_000;
      const interval = timing.amount * unitMs;
      const anchor = timing.anchorAt ?? after;
      if (after < anchor) return anchor + interval;
      const steps = Math.floor((after - anchor) / interval) + 1;
      return anchor + Math.max(1, steps) * interval;
    }
    case "daily": {
      const [hour, minute] = parseClockTime(timing.time);
      const local = localParts(after, timeZoneName);
      for (let delta = 0; delta < 8; delta++) {
        const date = addDays(local.year, local.month, local.day, delta);
        const epoch = localToEpoch(date.year, date.month, date.day, hour, minute, timeZoneName);
        if (epoch !== null && epoch > after) return epoch;
      }
      return null;
    }
    case "weekly": {
      const [hour, minute] = parseClockTime(timing.time);
      const local = localParts(after, timeZoneName);
      for (let delta = 0; delta < 15; delta++) {
        const date = addDays(local.year, local.month, local.day, delta);
        const weekday =
          ((new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() + 6) % 7) + 1;
        if (!timing.weekdays.includes(weekday)) continue;
        const epoch = localToEpoch(date.year, date.month, date.day, hour, minute, timeZoneName);
        if (epoch !== null && epoch > after) return epoch;
      }
      return null;
    }
    case "monthly": {
      const [hour, minute] = parseClockTime(timing.time);
      const local = localParts(after, timeZoneName);
      for (let delta = 0; delta < 480; delta++) {
        const monthIndex = local.month - 1 + delta;
        const year = local.year + Math.floor(monthIndex / 12);
        const month = (monthIndex % 12) + 1;
        const day = Math.min(timing.day, daysInMonth(year, month));
        const epoch = localToEpoch(year, month, day, hour, minute, timeZoneName);
        if (epoch !== null && epoch > after) return epoch;
      }
      return null;
    }
    case "cron": {
      const parsed = parseCronExpression(timing.expression);
      return parsed.ok ? nextCronOccurrence(parsed.spec, after, timeZoneName) : null;
    }
  }
}

export function latestDueOccurrence(
  timing: StoredTiming,
  now: number,
  timeZoneName: string,
): number | null {
  switch (timingKind(timing)) {
    case "once": {
      const epoch = parseOnceAt((timing as Extract<Timing, { kind: "once" }>).at);
      return epoch !== null && epoch <= now ? epoch : null;
    }
    case "every": {
      const every = timing as Extract<Timing, { kind: "every" }> & { anchorAt?: number };
      const unitMs = every.unit === "minutes" ? 60_000 : 3_600_000;
      const interval = every.amount * unitMs;
      const anchor = every.anchorAt ?? now;
      if (now < anchor + interval) return null;
      const steps = Math.floor((now - anchor) / interval);
      return anchor + Math.max(1, steps) * interval;
    }
    case "daily": {
      const daily = timing as Extract<Timing, { kind: "daily" }>;
      const [hour, minute] = parseClockTime(daily.time);
      const local = localParts(now, timeZoneName);
      for (let delta = 0; delta < 8; delta++) {
        const date = addDays(local.year, local.month, local.day, -delta);
        const epoch = localToEpoch(date.year, date.month, date.day, hour, minute, timeZoneName);
        if (epoch !== null && epoch <= now) return epoch;
      }
      return null;
    }
    case "weekly": {
      const weekly = timing as Extract<Timing, { kind: "weekly" }>;
      const [hour, minute] = parseClockTime(weekly.time);
      const local = localParts(now, timeZoneName);
      for (let delta = 0; delta < 15; delta++) {
        const date = addDays(local.year, local.month, local.day, -delta);
        const weekday =
          ((new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() + 6) % 7) + 1;
        if (!weekly.weekdays.includes(weekday)) continue;
        const epoch = localToEpoch(date.year, date.month, date.day, hour, minute, timeZoneName);
        if (epoch !== null && epoch <= now) return epoch;
      }
      return null;
    }
    case "monthly": {
      const monthly = timing as Extract<Timing, { kind: "monthly" }>;
      const [hour, minute] = parseClockTime(monthly.time);
      const local = localParts(now, timeZoneName);
      for (let delta = 0; delta < 480; delta++) {
        const monthIndex = local.month - 1 - delta;
        const year = local.year + Math.floor(monthIndex / 12);
        const month = (((monthIndex % 12) + 12) % 12) + 1;
        const day = Math.min(monthly.day, daysInMonth(year, month));
        const epoch = localToEpoch(year, month, day, hour, minute, timeZoneName);
        if (epoch !== null && epoch <= now) return epoch;
      }
      return null;
    }
    case "cron": {
      const cron = timing as Extract<Timing, { kind: "cron" }>;
      const parsed = parseCronExpression(cron.expression);
      return parsed.ok ? previousCronOccurrence(parsed.spec, now, timeZoneName) : null;
    }
  }
}

function timingKind(timing: StoredTiming): Timing["kind"] {
  return timing.kind;
}

export function frequencyLabel(timing: Timing): string {
  switch (timing.kind) {
    case "once":
      return "1 回";
    case "every":
      return timing.unit === "minutes" ? `${timing.amount} 分ごと` : `${timing.amount} 時間ごと`;
    case "daily":
      return `毎日 ${timing.time}`;
    case "weekly":
      return `毎週 ${[...timing.weekdays]
        .sort((a, b) => a - b)
        .map((day) => "月火水木金土日"[day - 1])
        .join("・")} ${timing.time}`;
    case "monthly":
      return `毎月 ${timing.day} 日 ${timing.time}`;
    case "cron":
      return `cron ${timing.expression}`;
  }
}

const pad2 = (value: number) => String(value).padStart(2, "0");

export function formatOffsetIso(epoch: number, timeZoneName: string): string {
  const parts = localParts(epoch, timeZoneName);
  const offsetMs =
    localUtc(parts.year, parts.month, parts.day, parts.hour, parts.minute) -
    Math.floor(epoch / 60_000) * 60_000;
  const offsetMinutes = Math.round(offsetMs / 60_000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  const seconds = Math.floor((epoch % 60_000) / 1000);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(seconds)}${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

export function formatLocalDateTime(epoch: number, timeZoneName: string): string {
  const parts = localParts(epoch, timeZoneName);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

export function formatLocalTime(epoch: number, timeZoneName: string): string {
  const parts = localParts(epoch, timeZoneName);
  return `${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

export function formatLocalTimeSeconds(epoch: number, timeZoneName: string): string {
  const parts = localParts(epoch, timeZoneName);
  const seconds = Math.floor((epoch % 60_000) / 1000);
  return `${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(seconds)}`;
}

export function formatLocalShort(epoch: number, now: number, timeZoneName: string): string {
  const parts = localParts(epoch, timeZoneName);
  const today = localParts(now, timeZoneName);
  const date =
    parts.year === today.year
      ? `${parts.month}/${parts.day}`
      : `${parts.year}/${parts.month}/${parts.day}`;
  return `${date} ${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

export function formatRelativeUntil(target: number, now: number): string {
  const diff = Math.max(0, target - now);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `あと ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `あと ${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return minutes % 60 === 0 ? `あと ${hours} 時間` : `あと ${hours} 時間 ${minutes % 60} 分`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `あと ${days} 日` : `あと ${days} 日 ${hours % 24} 時間`;
}

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}
