import { parseCronExpression, type CronSpec } from "./cron";
import { daysInMonth, parseOnceAt, type StoredTiming, type Timing } from "./timing-schema";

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

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}
