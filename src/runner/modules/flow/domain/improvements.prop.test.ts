import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  allowedSkips,
  applyEdits,
  applyGroups,
  checkSkip,
  failedOnApply,
  improvementKind,
  skipEffect,
  type ApplyFailure,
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

test.prop([
  fc.constantFrom("ready", "recurred", "collecting", "applied", "dismissed", "proposed"),
  fc.constantFrom("scope", "praised", "excess"),
  fc.constantFrom("absent", "not_followed", "wrong", "none"),
])("改善案を作るのは、対象の状態 (ready と recurred) の教訓だけ", (status, kind, ruleStatus) => {
  expect(improvementKind({ status, kind, ruleStatus }) !== null).toBe(
    status === "ready" || status === "recurred",
  );
});

const skipKinds = ["duplicate", "project_specific", "rule_exists"] as const;
const ids = fc.uniqueArray(fc.stringMatching(/^[A-Z0-9]{1,6}$/), { maxLength: 5 });

test.prop([ids, fc.stringMatching(/^[A-Z0-9]{1,6}$/)])(
  "`duplicateOf` が渡した重複の相手の一覧に無い除外は、検査を通らず、一覧にあれば通る",
  (duplicates, other) => {
    const skip = { skip: "duplicate", duplicateOf: other, path: null, reason: "同じ" } as const;
    const context = { allowed: ["duplicate" as const], duplicates, readPaths: new Set<string>() };
    expect(checkSkip(skip, context).isOk()).toBe(duplicates.includes(other));
  },
);

test.prop([fc.constantFrom(...skipKinds), fc.constantFrom("harness", "personal", "project")])(
  "記録を頼んだ根拠を持つ教訓から返せる除外の理由は、重複だけである",
  (skip, target) => {
    const lesson = { target, evidence: [{ flagged: true }] } as const;
    const allowed = allowedSkips(lesson as never);
    const result = checkSkip(
      { skip, duplicateOf: "D", path: "a.md", reason: "理由" },
      { allowed, duplicates: ["D"], readPaths: new Set(["a.md"]) },
    );
    expect(result.isOk()).toBe(skip === "duplicate");
  },
);

test.prop([fc.constantFrom("harness", "personal", "project")])(
  "記録を頼んだ根拠の無い差分の改善案で返せる除外の理由は、直す先で決まる",
  (target) => {
    const lesson = { target, evidence: [{ flagged: false }] } as const;
    expect(allowedSkips(lesson as never)).toEqual(
      skipKinds.filter((skip) => skip !== "project_specific" || target !== "project"),
    );
  },
);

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
