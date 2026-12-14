import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { applyEdits, compareMetrics, improvementKind } from "./improvements";

const segment = fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/);
const roots = fc.uniqueArray(segment, { minLength: 1, maxLength: 3 });

test.prop([
  roots.chain((names) =>
    fc.tuple(
      fc.constant(names),
      fc.uniqueArray(
        fc.tuple(fc.constantFrom(...names), fc.array(segment, { minLength: 1, maxLength: 3 })),
        { minLength: 1, maxLength: 5, selector: ([root, rest]) => [root, ...rest].join("/") },
      ),
    ),
  ),
])("対象のパスの中だけを変える差分は、検査を通る", ([names, targets]) => {
  const edits = targets.map(([root, rest]) => ({
    path: [root, ...rest, "x.md"].join("/"),
    op: "create" as const,
    content: "中身\n",
  }));
  expect(applyEdits(edits, () => null, names).isOk()).toBe(true);
});

test.prop([roots, segment.filter((name) => name.length > 0)])(
  "対象のパスの外のファイルを変える差分は、検査を通らない",
  (names, outside) => {
    fc.pre(!names.includes(outside));
    const edits = [{ path: `${outside}/x.md`, op: "create" as const, content: "a" }];
    expect(applyEdits(edits, () => null, names).isErr()).toBe(true);
  },
);

const ratioNames = ["merged", "rejection", "revision", "parked", "nudged"] as const;
const averageNames = ["rounds", "high"] as const;
const metric = fc.record({
  denominator: fc.integer({ min: 0, max: 40 }),
  share: fc.integer({ min: 0, max: 100 }),
});
const period = fc.record({
  merged: metric,
  rework: metric,
  rejection: metric,
  revision: metric,
  parked: metric,
  nudged: metric,
  rounds: fc.record({
    count: fc.integer({ min: 0, max: 40 }),
    mean: fc.integer({ min: 0, max: 40 }),
  }),
  high: fc.record({
    count: fc.integer({ min: 0, max: 40 }),
    mean: fc.integer({ min: 0, max: 40 }),
  }),
});
type Period = typeof period extends fc.Arbitrary<infer T> ? T : never;
const ratioOf = ({ denominator, share }: { denominator: number; share: number }) => ({
  numerator: Math.round((denominator * share) / 100),
  denominator,
  value: null,
});
const averageOf = ({ count, mean }: { count: number; mean: number }) => ({
  total: (count * mean) / 4,
  count,
  value: null,
});
const toRow = (p: Period) => ({
  pairs: {
    autonomy: { mergedWithoutIntervention: ratioOf(p.merged), rework: ratioOf(p.rework) },
    designQuality: { rejection: ratioOf(p.rejection), mergeConfirmRevision: ratioOf(p.revision) },
    stopping: { parked: ratioOf(p.parked), nudged: ratioOf(p.nudged) },
    review: { rounds: averageOf(p.rounds), firstRoundHigh: averageOf(p.high) },
  },
});

function expectedWorse(before: Period, after: Period) {
  const ratioWorse = ratioNames.some((name) => {
    const [b, a] = [ratioOf(before[name]), ratioOf(after[name])];
    if (b.denominator < 10 || a.denominator < 10) return false;
    const delta = a.numerator / a.denominator - b.numerator / b.denominator;
    return (name === "merged" ? -delta : delta) >= 0.1 - 1e-9;
  });
  const averageWorse = averageNames.some((name) => {
    const [b, a] = [averageOf(before[name]), averageOf(after[name])];
    if (b.count < 10 || a.count < 10) return false;
    const [bv, av] = [b.total / b.count, a.total / a.count];
    return bv === 0 ? av >= 0.5 : av >= bv * 1.3 - 1e-9;
  });
  return ratioWorse || averageWorse;
}

test.prop([period, period])(
  "反映の前後 7 日の分母か件数がどちらも 10 以上で、手戻りの割合を除くどれかの割合が 0.10 以上か、どれかの平均が 30% 以上悪くなったときに限り、戻す案を作る",
  (before, after) => {
    expect(compareMetrics([toRow(before)], [toRow(after)]).worsened.length > 0).toBe(
      expectedWorse(before, after),
    );
  },
);

test.prop([period, metric, metric])(
  "手戻りの割合だけが悪くなっても、戻す案を作らない",
  (base, reworkBefore, reworkAfter) => {
    const before = { ...base, rework: reworkBefore };
    const after = { ...base, rework: reworkAfter };
    expect(compareMetrics([toRow(before)], [toRow(after)]).worsened).toEqual([]);
  },
);

test.prop([
  fc.constantFrom("ready", "recurred", "collecting", "applied", "dismissed", "proposed"),
  fc.constantFrom("scope", "praised", "excess"),
  fc.constantFrom("absent", "not_followed", "wrong", "none"),
])("改善案を作るのは、対象の状態 (ready と recurred) の教訓だけ", (status, kind, ruleStatus) => {
  expect(improvementKind({ status, kind, ruleStatus }) !== null).toBe(
    status === "ready" || status === "recurred",
  );
});
