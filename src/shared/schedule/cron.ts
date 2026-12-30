export type CronSpec = {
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
