import { describe, expect, test } from "vite-plus/test";
import { createFakeClock } from "./fake-clock";

describe("テスト用の時計", () => {
  test("実物の時計に追従し、advance で進めた分だけ先にずれる", async () => {
    let real = 1_000;
    const clock = createFakeClock(() => real);
    expect(clock.now()).toBe(1_000);
    real = 4_000;
    expect(clock.now()).toBe(4_000);
    await clock.advance(2_000);
    expect(clock.now()).toBe(6_000);
    real = 5_000;
    expect(clock.now()).toBe(7_000);
  });

  test("advance で到達した時刻までのタイマーが予定の時刻の順に動き、取り消したタイマーは動かない", async () => {
    let real = 1_000;
    const clock = createFakeClock(() => real);
    const fired: { label: string; at: number }[] = [];
    clock.setTimeout(() => {
      fired.push({ label: "遅い", at: clock.now() });
    }, 300);
    const cancel = clock.setTimeout(() => {
      fired.push({ label: "取り消し", at: clock.now() });
    }, 200);
    clock.setTimeout(() => {
      fired.push({ label: "早い", at: clock.now() });
    }, 100);
    cancel();
    await clock.advance(500);
    expect(fired).toEqual([
      { label: "早い", at: 1_100 },
      { label: "遅い", at: 1_300 },
    ]);
    expect(clock.now()).toBe(1_500);
  });
});
