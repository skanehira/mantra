import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { applyProjectOrder, applyProjectRowOrder } from "./project-order";

const ids = fc.uniqueArray(fc.stringMatching(/^[a-z]{1,6}$/), { minLength: 1, maxLength: 8 });

test.prop([ids, fc.nat()])(
  "登録中のすべてのプロジェクトを渡すと、要求の順に全体を並べ直す",
  (current, seed) => {
    const requested = [...current].sort();
    const shift = seed % current.length;
    const rotated = [...requested.slice(shift), ...requested.slice(0, shift)];
    expect(applyProjectOrder(current, rotated)._unsafeUnwrap()).toEqual(rotated);
  },
);

test.prop([ids, fc.array(fc.nat(), { maxLength: 8 })])(
  "一部のプロジェクトを渡すと、現在の並びで占める位置に要求の順で入れ、ほかは元の位置のままにする",
  (current, picks) => {
    const picked = current.filter((_, index) => picks.includes(index % current.length));
    if (picked.length === 0) return;
    const requested = [...picked].reverse();
    const result = applyProjectOrder(current, requested)._unsafeUnwrap();
    const positions = current.flatMap((id, index) => (requested.includes(id) ? [index] : []));
    expect(result).toEqual(
      current.map((id, index) => {
        const at = positions.indexOf(index);
        return at === -1 ? id : requested[at]!;
      }),
    );
    expect([...result].sort()).toEqual([...current].sort());
  },
);

test.prop([ids, fc.array(fc.nat(), { maxLength: 8 })])(
  "並び替えたあとに同じ要求を当てても並びは変わらない",
  (current, picks) => {
    const picked = current.filter((_, index) => picks.includes(index % current.length));
    if (picked.length === 0) return;
    const requested = [...picked].reverse();
    const once = applyProjectOrder(current, requested)._unsafeUnwrap();
    expect(applyProjectOrder(once, requested)._unsafeUnwrap()).toEqual(once);
  },
);

test.prop([ids])("空の配列を渡すと、何もせず現在の並びを返す", (current) => {
  expect(applyProjectOrder(current, [])._unsafeUnwrap()).toEqual(current);
});

test.prop([ids])("未知の ID を含む要求は invalid_input として断る", (current) => {
  const unknown = "unknown-id";
  expect(applyProjectOrder(current, [unknown]).isErr()).toBe(true);
  expect(applyProjectOrder(current, [unknown])._unsafeUnwrapErr()).toBe("invalid_input");
});

test.prop([ids, fc.nat()])(
  "同じ ID が 2 回以上ある要求は invalid_input として断る",
  (current, seed) => {
    const id = current[seed % current.length]!;
    expect(applyProjectOrder(current, [id, id]).isErr()).toBe(true);
    expect(applyProjectOrder(current, [id, id])._unsafeUnwrapErr()).toBe("invalid_input");
  },
);

test.prop([ids, fc.array(fc.boolean(), { maxLength: 8 })])(
  "解除済みの行は現在の並びの位置に残し、登録中の行だけを新しい順に並べる",
  (current, flags) => {
    const rows = current.map((id, index) => ({
      id,
      removed: flags[index % flags.length] ?? false,
    }));
    const registered = rows.filter((row) => !row.removed).map((row) => row.id);
    if (registered.length === 0) return;
    const order = [...registered].reverse();
    const result = applyProjectRowOrder(rows, order);
    expect(result.map((row) => row.removed)).toEqual(rows.map((row) => row.removed));
    expect(result.filter((row) => !row.removed).map((row) => row.id)).toEqual(order);
    expect(result.filter((row) => row.removed).map((row) => row.id)).toEqual(
      rows.filter((row) => row.removed).map((row) => row.id),
    );
  },
);
