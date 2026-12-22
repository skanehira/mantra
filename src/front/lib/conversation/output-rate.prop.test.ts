import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { outputRate } from "./output-rate";

test.prop([
  fc.integer({ min: 1, max: 1_000_000 }),
  fc.integer({ min: 1, max: 600_000 }),
  fc.integer({ min: 0, max: 1_000_000 }),
  fc.integer({ min: 0, max: 1_000_000 }),
])(
  "確定した材料の速さは、トークン数 × 1000 ÷ デコードの経過ミリ秒を切り捨てた値になる",
  (tokens, ms, receivedAt, now) => {
    expect(outputRate({ tokens, ms, streaming: false }, receivedAt, now)).toBe(
      Math.floor((tokens * 1000) / ms),
    );
  },
);

test.prop([
  fc.integer({ min: 1, max: 1_000_000 }),
  fc.integer({ min: 0, max: 600_000 }),
  fc.integer({ min: 0, max: 1_000_000 }),
  fc.integer({ min: 0, max: 600_000 }),
])(
  "生成中の材料の速さは、受けた時刻から今までの経過を足した時間で割った値になる",
  (tokens, ms, receivedAt, elapsed) => {
    const total = ms + elapsed;
    expect(outputRate({ tokens, ms, streaming: true }, receivedAt, receivedAt + elapsed)).toBe(
      total < 1000 ? null : Math.floor((tokens * 1000) / total),
    );
  },
);
