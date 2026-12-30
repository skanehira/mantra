import { describe, expect, it } from "vite-plus/test";
import {
  latestDueOccurrence,
  localParts,
  nextOccurrence,
} from "../../../../shared/schedule/occurrence";
import { formatLocalShort, frequencyLabel } from "../../../../shared/schedule/timing-format";
import { validateTiming } from "../../../../shared/schedule/timing-validation";

const tz = "Asia/Tokyo";
const at = (iso: string) => Date.parse(iso);
const local = (iso: string, timeZone = tz) => {
  const date = new Date(iso);
  const parts = localParts(date.getTime(), timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")} ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
};

describe("validateTiming", () => {
  const now = at("2026-12-27T00:00:00+09:00");

  it("過去の 1 回の時刻は受け付けない", () => {
    expect(validateTiming({ kind: "once", at: "2026-12-26T09:00:00+09:00" }, now, tz)).toEqual({
      ok: false,
      message: "1 回の時刻は、今より後の時刻を指定してください。",
    });
  });

  it("ずれの無い 1 回の時刻は受け付けない", () => {
    const result = validateTiming({ kind: "once", at: "2026-12-28T09:00:00" }, now, tz);
    expect(result.ok).toBe(false);
  });

  it("分の間隔は 1〜10080 だけを受け付ける", () => {
    expect(validateTiming({ kind: "every", amount: 0, unit: "minutes" }, now, tz).ok).toBe(false);
    expect(validateTiming({ kind: "every", amount: 10081, unit: "minutes" }, now, tz).ok).toBe(
      false,
    );
    expect(validateTiming({ kind: "every", amount: 10080, unit: "minutes" }, now, tz).ok).toBe(
      true,
    );
    expect(validateTiming({ kind: "every", amount: 8761, unit: "hours" }, now, tz).ok).toBe(false);
  });

  it("曜日の重複・範囲外・空は受け付けない", () => {
    expect(validateTiming({ kind: "weekly", weekdays: [1, 1], time: "09:00" }, now, tz).ok).toBe(
      false,
    );
    expect(validateTiming({ kind: "weekly", weekdays: [], time: "09:00" }, now, tz).ok).toBe(false);
    expect(validateTiming({ kind: "weekly", weekdays: [8], time: "09:00" }, now, tz).ok).toBe(
      false,
    );
  });

  it("毎月の日は 1〜31 だけを受け付ける", () => {
    expect(validateTiming({ kind: "monthly", day: 32, time: "09:00" }, now, tz).ok).toBe(false);
    expect(validateTiming({ kind: "monthly", day: 0, time: "09:00" }, now, tz).ok).toBe(false);
  });

  it("受け付けない cron の式は理由を返す", () => {
    for (const expression of [
      "0 9 * *",
      "0 0 9 * * *",
      "0 9 * * MON",
      "0 9 * * 1#2",
      "5/10 9 * * *",
      "0 9 0 * *",
      "0 9 * 13 *",
      "0 9 * * 8",
      "0 9 30 2 *",
    ]) {
      const result = validateTiming({ kind: "cron", expression }, now, tz);
      expect({ expression, ok: result.ok }).toEqual({ expression, ok: false });
    }
  });

  it("cron の式の間の空白を 1 つにまとめる", () => {
    expect(validateTiming({ kind: "cron", expression: "  0   9 * * 1-5 " }, now, tz)).toEqual({
      ok: true,
      timing: { kind: "cron", expression: "0 9 * * 1-5" },
    });
  });
});

describe("nextOccurrence", () => {
  it("毎日は今日の時刻が過ぎていれば明日を返す", () => {
    const timing = { kind: "daily" as const, time: "09:00" };
    expect(nextOccurrence(timing, at("2026-12-27T08:59:59+09:00"), tz)).toBe(
      at("2026-12-27T09:00:00+09:00"),
    );
    expect(nextOccurrence(timing, at("2026-12-27T09:00:00+09:00"), tz)).toBe(
      at("2026-12-28T09:00:00+09:00"),
    );
  });

  it("毎週は曜日のいちばん近い回を返す", () => {
    const timing = { kind: "weekly" as const, weekdays: [1, 3, 5], time: "09:00" };
    expect(nextOccurrence(timing, at("2026-12-28T09:00:00+09:00"), tz)).toBe(
      at("2026-12-30T09:00:00+09:00"),
    );
  });

  it("毎月は月に無い日を月末の日に配達する", () => {
    const timing = { kind: "monthly" as const, day: 31, time: "09:00" };
    expect(nextOccurrence(timing, at("2026-01-31T10:00:00+09:00"), tz)).toBe(
      at("2026-02-28T09:00:00+09:00"),
    );
  });

  it("間隔は作った時刻を起点に次の回を返す", () => {
    const timing = {
      kind: "every" as const,
      amount: 15,
      unit: "minutes" as const,
      anchorAt: at("2026-12-27T10:00:00+09:00"),
    };
    expect(nextOccurrence(timing, at("2026-12-27T10:00:00+09:00"), tz)).toBe(
      at("2026-12-27T10:15:00+09:00"),
    );
    expect(nextOccurrence(timing, at("2026-12-27T10:16:00+09:00"), tz)).toBe(
      at("2026-12-27T10:30:00+09:00"),
    );
    const hours = {
      kind: "every" as const,
      amount: 2,
      unit: "hours" as const,
      anchorAt: at("2026-12-27T10:00:00+09:00"),
    };
    expect(nextOccurrence(hours, at("2026-12-27T10:00:00+09:00"), tz)).toBe(
      at("2026-12-27T12:00:00+09:00"),
    );
    expect(nextOccurrence(hours, at("2026-12-27T11:30:00+09:00"), tz)).toBe(
      at("2026-12-27T12:00:00+09:00"),
    );
  });

  it("cron は曜日の範囲と日のどちらかに合えば配達する", () => {
    const timing = { kind: "cron" as const, expression: "0 9 * * 1-5" };
    expect(nextOccurrence(timing, at("2026-12-25T09:00:00+09:00"), tz)).toBe(
      at("2026-12-28T09:00:00+09:00"),
    );
    const either = { kind: "cron" as const, expression: "0 0 13 * 5" };
    expect(nextOccurrence(either, at("2026-12-01T00:00:00+09:00"), tz)).toBe(
      at("2026-12-04T00:00:00+09:00"),
    );
  });

  it("夏時間で存在しないローカル時刻は飛ばす", () => {
    const timing = { kind: "daily" as const, time: "02:30" };
    const next = nextOccurrence(timing, at("2026-03-07T12:00:00-05:00"), "America/New_York");
    expect(local(new Date(next!).toISOString(), "America/New_York")).toBe("2026-03-09 02:30");
  });

  it("夏時間で重なるローカル時刻は早い方を使う", () => {
    const timing = { kind: "daily" as const, time: "01:30" };
    const next = nextOccurrence(timing, at("2026-10-31T12:00:00-04:00"), "America/New_York");
    expect(next).toBe(at("2026-11-01T01:30:00-04:00"));
  });
});

describe("latestDueOccurrence", () => {
  it("過ぎた回が複数あっても最新の 1 回を返す", () => {
    const timing = { kind: "daily" as const, time: "09:00" };
    expect(latestDueOccurrence(timing, at("2026-12-30T12:00:00+09:00"), tz)).toBe(
      at("2026-12-30T09:00:00+09:00"),
    );
  });

  it("まだ来ていない 1 回は null を返す", () => {
    const timing = { kind: "once" as const, at: "2026-12-28T09:00:00+09:00" };
    expect(latestDueOccurrence(timing, at("2026-12-27T09:00:00+09:00"), tz)).toBeNull();
  });

  it("時間の間隔は起点から数えて今以前の最新の回を返す", () => {
    const timing = {
      kind: "every" as const,
      amount: 2,
      unit: "hours" as const,
      anchorAt: at("2026-12-27T10:00:00+09:00"),
    };
    expect(latestDueOccurrence(timing, at("2026-12-27T13:30:00+09:00"), tz)).toBe(
      at("2026-12-27T12:00:00+09:00"),
    );
  });

  it("毎週は曜日に合う今以前の最新の回を返す", () => {
    const timing = { kind: "weekly" as const, weekdays: [1, 3, 5], time: "09:00" };
    expect(latestDueOccurrence(timing, at("2026-12-30T12:00:00+09:00"), tz)).toBe(
      at("2026-12-30T09:00:00+09:00"),
    );
  });

  it("毎月は月に無い日を月末の日として今以前の最新の回を返す", () => {
    const timing = { kind: "monthly" as const, day: 31, time: "09:00" };
    expect(latestDueOccurrence(timing, at("2026-03-01T10:00:00+09:00"), tz)).toBe(
      at("2026-02-28T09:00:00+09:00"),
    );
  });

  it("cron は今以前で式に合う最新の回を返す", () => {
    const timing = { kind: "cron" as const, expression: "0 9 * * 1-5" };
    expect(latestDueOccurrence(timing, at("2026-12-27T12:00:00+09:00"), tz)).toBe(
      at("2026-12-25T09:00:00+09:00"),
    );
  });
});

describe("frequencyLabel", () => {
  it("6 種の頻度の文を返す", () => {
    expect(frequencyLabel({ kind: "once", at: "2026-12-27T09:00:00+09:00" })).toBe("1 回");
    expect(frequencyLabel({ kind: "every", amount: 15, unit: "minutes" })).toBe("15 分ごと");
    expect(frequencyLabel({ kind: "every", amount: 2, unit: "hours" })).toBe("2 時間ごと");
    expect(frequencyLabel({ kind: "daily", time: "09:00" })).toBe("毎日 09:00");
    expect(frequencyLabel({ kind: "weekly", weekdays: [5, 1, 3], time: "09:00" })).toBe(
      "毎週 月・水・金 09:00",
    );
    expect(frequencyLabel({ kind: "monthly", day: 15, time: "09:00" })).toBe("毎月 15 日 09:00");
    expect(frequencyLabel({ kind: "cron", expression: "0 9 * * 1-5" })).toBe("cron 0 9 * * 1-5");
  });
});

describe("formatLocalShort", () => {
  it("同じ年は M/D で、年をまたぐときは年を付ける", () => {
    const now = at("2026-12-27T17:30:00+09:00");
    expect(formatLocalShort(at("2026-12-28T09:00:00+09:00"), now, tz)).toBe("12/28 09:00");
    expect(formatLocalShort(at("2027-01-02T09:00:00+09:00"), now, tz)).toBe("2027/1/2 09:00");
  });
});
