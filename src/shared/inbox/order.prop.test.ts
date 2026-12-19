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
  section: fc.constantFrom<"decision" | "instruction">("decision", "instruction"),
});
test.prop([urgent, urgent])("要対応のカードは判断待ちを指示待ちより先に並べる", (a, b) => {
  const decision = { ...a, section: "decision" as const };
  const instruction = { ...b, section: "instruction" as const };
  expect([instruction, decision].sort(compareUrgentCards)[0]?.section).toBe("decision");
});
test.prop([urgent, urgent])("要対応の同じ記号のカードは識別子の順に並べる", (a, b) => {
  const same = { ...b, section: a.section };
  expect(Math.sign(compareUrgentCards(a, same))).toBe(Math.sign(compareInboxRows(a, same)));
});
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
