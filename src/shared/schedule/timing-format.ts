import { localParts } from "./occurrence";
import type { Timing } from "./timing-schema";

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
    Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) -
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
