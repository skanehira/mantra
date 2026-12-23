import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { compareClosedCards, compareInboxRows, compareUrgentCards } from "./order";

test.prop([fc.ulid(), fc.ulid()])("開いたカードは識別子の大きい順に並べる", (a, b) => {
  const first = { id: a };
  const second = { id: b };
  expect([second, first].sort(compareInboxRows)).toEqual(
    a > b ? [first, second] : a < b ? [second, first] : [first, second],
  );
});
const urgent = fc.record({
  id: fc.ulid(),
  lastActivityAt: fc.integer({ min: 0, max: 999999 }),
});
test.prop([urgent, urgent, fc.integer({ min: 1, max: 10000 })])(
  "要対応のカードは最後の更新が新しい順に並べる",
  (a, b, delta) => {
    const older = { ...b, lastActivityAt: a.lastActivityAt };
    const newer = { ...a, lastActivityAt: a.lastActivityAt + delta };
    expect([older, newer].sort(compareUrgentCards)).toEqual([newer, older]);
  },
);
test.prop([urgent, fc.uniqueArray(fc.ulid(), { minLength: 2, maxLength: 30 })])(
  "要対応の最後の更新が同じカードは識別子の大きい順になる",
  (c, ids) => {
    expect(ids.map((id) => ({ ...c, id })).sort(compareUrgentCards)).toEqual(
      [...ids]
        .sort()
        .reverse()
        .map((id) => ({ ...c, id })),
    );
  },
);
const closed = fc.record({ id: fc.ulid(), closedAt: fc.integer({ min: 0, max: 999999 }) });
test.prop([closed, closed, fc.integer({ min: 1, max: 10000 })])(
  "完了のカードは閉じた時刻の新しい順に並べる",
  (a, b, delta) => {
    const older = { ...b, closedAt: a.closedAt };
    const newer = { ...a, closedAt: a.closedAt + delta };
    expect([older, newer].sort(compareClosedCards)).toEqual([newer, older]);
  },
);
test.prop([closed, fc.uniqueArray(fc.ulid(), { minLength: 2, maxLength: 30 })])(
  "閉じた時刻が同じ完了のカードは識別子の大きい順になる",
  (c, ids) => {
    expect(ids.map((id) => ({ ...c, id })).sort(compareClosedCards)).toEqual(
      [...ids]
        .sort()
        .reverse()
        .map((id) => ({ ...c, id })),
    );
  },
);
const completed = fc.record({
  id: fc.ulid(),
  closedAt: fc.constant(null),
  designCompletedAt: fc.constant(null),
  doneAt: fc.integer({ min: 0, max: 999999 }),
});
test.prop([completed, completed, fc.integer({ min: 1, max: 10000 })])(
  "完了を知らせた閉じていないカードは完了の時刻の新しい順に並べる",
  (a, b, delta) => {
    const older = { ...b, doneAt: a.doneAt };
    const newer = { ...a, doneAt: a.doneAt + delta };
    expect([older, newer].sort(compareClosedCards)).toEqual([newer, older]);
  },
);
