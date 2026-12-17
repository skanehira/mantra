import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  allowedSkips,
  applyEdits,
  applyGroups,
  checkSkip,
  compareMetrics,
  criteriaStages,
  failedOnApply,
  improvementKind,
  skipEffect,
  stageOfSkip,
  type ApplyFailure,
  type CriteriaRow,
} from "./improvements";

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

const skipKinds = ["duplicate", "project_specific", "rule_exists", "sukuna_cause"] as const;
const ids = fc.uniqueArray(fc.stringMatching(/^[A-Z0-9]{1,6}$/), { maxLength: 5 });

test.prop([ids, fc.stringMatching(/^[A-Z0-9]{1,6}$/)])(
  "`duplicateOf` が渡した重複の相手の一覧に無い除外は、検査を通らず、一覧にあれば通る",
  (duplicates, other) => {
    const skip = { skip: "duplicate", duplicateOf: other, path: null, reason: "同じ" } as const;
    const context = { allowed: ["duplicate" as const], duplicates, readPaths: new Set<string>() };
    expect(checkSkip(skip, context).isOk()).toBe(duplicates.includes(other));
  },
);

test.prop([
  fc.constantFrom(...skipKinds),
  fc.constantFrom("harness", "personal", "project"),
  fc.boolean(),
])(
  "記録を頼んだ根拠を持つ教訓は、`duplicate` と `sukuna_cause` のほかの理由で除外されない",
  (skip, target, sukuna) => {
    const lesson = { target, evidence: [{ flagged: true }] } as const;
    const allowed = allowedSkips("diff", lesson as never, sukuna);
    const result = checkSkip(
      { skip, duplicateOf: "D", path: "a.md", reason: "理由" },
      { allowed, duplicates: ["D"], readPaths: new Set(["a.md"]) },
    );
    expect(result.isOk()).toBe(skip === "duplicate" || (skip === "sukuna_cause" && sukuna));
  },
);

const judgment = fc.record({
  kind: fc.constantFrom("add", "enforce", "revert", "criteria"),
  state: fc.constantFrom("open", "rejected", "superseded", "applied"),
  rejectedBy: fc.constantFrom("developer", "ai", null),
  rejectCategory: fc.constantFrom(...skipKinds, null),
  checked: fc.boolean(),
  criteriaId: fc.constantFrom(null, "used"),
  createdAt: fc.integer({ min: 0, max: 100 }),
});
const criteriaRow = (row: Partial<CriteriaRow>, i: number): CriteriaRow => ({
  id: String(i),
  kind: "add",
  state: "rejected",
  rejectedBy: "developer",
  rejectCategory: null,
  checked: true,
  stage: null,
  createdAt: 10,
  updatedAt: i,
  criteriaId: null,
  issue: null,
  ...row,
});
const counted = (row: CriteriaRow, stage: string) =>
  row.kind !== "revert" &&
  row.kind !== "criteria" &&
  row.checked &&
  row.criteriaId === null &&
  (row.state === "superseded"
    ? "propose"
    : row.state !== "rejected"
      ? null
      : row.rejectedBy === "developer"
        ? "propose"
        : row.rejectedBy === "ai" && row.rejectCategory
          ? stageOfSkip[row.rejectCategory]
          : null) === stage;

test.prop([fc.array(judgment, { maxLength: 30 })])(
  "数える判断の記録が 5 件未満の段には案を作らず、5 件以上の段には 1 件作る",
  (records) => {
    const rows = records.map(criteriaRow);
    const made = criteriaStages(rows, true).map((item) => item.stage);
    expect(made).toEqual(
      (["extract", "consolidate", "propose"] as const).filter(
        (stage) => rows.filter((row) => counted(row, stage)).length >= 5,
      ),
    );
  },
);

test.prop([
  fc.constantFrom("open", "applying", "failed", "applied"),
  fc.constantFrom("triage", "design", "impl", "done", "withdrawn"),
  fc.constantFrom("extract", "consolidate", "propose"),
])(
  "同じ段の案がレビュー待ちか、作った issue が完了にも取り下げにもなっていないときは、案を作らない",
  (state, issueState, stage) => {
    const records = Array.from({ length: 5 }, (_, i) =>
      criteriaRow({ rejectedBy: "ai", rejectCategory: "sukuna_cause", state: "rejected" }, i),
    ).map((row) =>
      stage === "propose"
        ? { ...row, rejectedBy: "developer" as const }
        : stage === "consolidate"
          ? { ...row, rejectCategory: "duplicate" as const }
          : row,
    );
    const previous = criteriaRow(
      {
        kind: "criteria",
        stage,
        state,
        createdAt: 0,
        issue: state === "applied" ? { state: issueState, closedAt: 1 } : null,
      },
      99,
    );
    const blocked = state !== "applied" || (issueState !== "done" && issueState !== "withdrawn");
    expect(criteriaStages([...records, previous], true).map((item) => item.stage)).toEqual(
      blocked ? [] : [stage],
    );
  },
);

it("基準を直す issue が完了した後は、完了より前に作った改善案への判断を数えない", () => {
  const rows = Array.from({ length: 5 }, (_, i) => criteriaRow({ createdAt: 10 + i }, i));
  const fixed = criteriaRow(
    {
      kind: "criteria",
      stage: "propose",
      state: "applied",
      issue: { state: "done", closedAt: 11 },
    },
    9,
  );
  const later = criteriaRow({ createdAt: 20 }, 5);
  expect(criteriaStages([...rows, fixed], true)).toEqual([]);
  expect(criteriaStages([...rows, fixed, later], true)).toEqual([
    { stage: "propose", records: [later, rows[4], rows[3], rows[2], rows[1]] },
  ]);
});

it("sukuna のプロジェクトを選んでいなければ、基準を直す案を作らない", () => {
  const rows = Array.from({ length: 5 }, (_, i) => criteriaRow({}, i));
  expect(criteriaStages(rows, false)).toEqual([]);
});

test.prop([fc.constantFrom("harness", "personal", "project"), fc.boolean()])(
  "記録を頼んだ根拠の無い差分の改善案で返せる除外の理由は、直す先と sukuna のプロジェクトの組で決まる",
  (target, sukuna) => {
    const lesson = { target, evidence: [{ flagged: false }] } as const;
    expect(allowedSkips("diff", lesson as never, sukuna)).toEqual(
      skipKinds.filter(
        (skip) =>
          (skip !== "project_specific" || target !== "project") &&
          (skip !== "sukuna_cause" || sukuna),
      ),
    );
  },
);

it("issue の下書きの改善案で返せる除外の理由は、重複だけである", () => {
  expect(allowedSkips("issue", { target: "sukuna", evidence: [] } as never, true)).toEqual([
    "duplicate",
  ]);
});

it.each([[["p", "q"], { kind: "dismiss" }]] as const)(
  "特定のプロジェクトだけの話で除外した教訓は、根拠のプロジェクトが %j なら %j",
  (projects, effect) => {
    const skip = {
      skip: "project_specific",
      duplicateOf: null,
      path: null,
      reason: "理由",
    } as const;
    expect(skipEffect(skip, projects)).toEqual(effect);
  },
);

const applyRow = fc.record({
  repositoryPath: fc.constantFrom("/repo/a", "/repo/b", "/repo/c"),
  defaultBranch: fc.constantFrom("main", "trunk"),
  createdAt: fc.integer({ min: 0, max: 20 }),
});
const applyRows = fc
  .array(applyRow, { maxLength: 12 })
  .map((rows) => rows.map((row, index) => ({ ...row, id: `i${index}` })));

test.prop([applyRows])(
  "まとめた反映では、どの改善案もちょうど 1 つの組に入り、組は手元の clone と既定ブランチが同じ改善案だけを持ち、組の中では作った時刻の古い順に並ぶ",
  (rows) => {
    const groups = applyGroups(rows);
    expect(
      groups
        .flat()
        .map((row) => row.id)
        .sort(),
    ).toEqual(rows.map((row) => row.id).sort());
    for (const group of groups) {
      expect(new Set(group.map((row) => `${row.repositoryPath}\0${row.defaultBranch}`)).size).toBe(
        1,
      );
      const times = group.map((row) => row.createdAt);
      expect(times).toEqual([...times].sort((a, b) => a - b));
    }
    const keys = groups.map((group) => `${group[0]!.repositoryPath}\0${group[0]!.defaultBranch}`);
    expect(new Set(keys).size).toBe(groups.length);
    const oldest = groups.map((group) => group[0]!.createdAt);
    expect(oldest).toEqual([...oldest].sort((a, b) => a - b));
  },
);

const applyIds = fc.uniqueArray(fc.stringMatching(/^[a-z]{1,4}$/), {
  minLength: 1,
  maxLength: 8,
});
test.prop([
  applyIds.chain((group) =>
    fc.tuple(
      fc.constant(group),
      fc.constantFrom(...group),
      fc.subarray(group),
      fc.constantFrom<ApplyFailure>("conflict", "merge", "inspection"),
    ),
  ),
])(
  "衝突か検査の失敗で失敗になる改善案は、その 1 件だけである",
  ([group, item, stacked, failure]) => {
    expect(failedOnApply(failure, { item, group, stacked })).toEqual([item]);
  },
);
