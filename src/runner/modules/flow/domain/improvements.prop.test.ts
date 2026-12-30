import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  applyEdits,
  commitMessage,
  hasFlaggedEvidence,
  isCommitRuleMessage,
  validateGrouping,
  type GroupingLesson,
} from "./improvements";
import { diffHashFromItems } from "../../../../shared/improvements/item-diff";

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

const lesson = (index: number): GroupingLesson => ({
  id: `l${index}`,
  statement: `教訓 ${index}`,
  appliesWhen: "場面",
  kind: "scope",
  ruleStatus: "absent",
  direction: "short",
  firstFailedStage: "design",
  strength: "none",
  target: "harness",
  projectId: null,
  flagged: false,
  evidence: [],
});

test.prop([fc.array(fc.array(fc.boolean(), { maxLength: 4 }), { maxLength: 4 })])(
  "flagged の根拠が 1 つでも真の教訓があるときだけ、flagged の根拠があるとみなす",
  (flags) => {
    const lessons = flags.map((items, index) => ({
      ...lesson(index),
      evidence: items.map((flagged, evidenceIndex) => ({
        note: `根拠 ${evidenceIndex}`,
        flagged,
        project: null,
      })),
    }));
    expect(hasFlaggedEvidence(lessons)).toBe(flags.flat().includes(true));
  },
);

test.prop([
  fc.integer({ min: 1, max: 20 }),
  fc.array(fc.boolean(), { minLength: 20, maxLength: 20 }),
])("組分けの出力が通るとき、対象の教訓はちょうど 1 つの改善案か除外に属する", (count, sides) => {
  const lessons = Array.from({ length: count }, (_, index) => lesson(index));
  const actions = lessons.map((entry, index) =>
    sides[index]
      ? { op: "create" as const, lessons: [entry.id] }
      : {
          op: "skip" as const,
          lesson: entry.id,
          skip: "duplicate" as const,
          duplicateOf: "busy",
          path: null,
          reason: "重複",
        },
  );
  const existing = [
    {
      id: "imp",
      title: "案",
      body: "",
      target: "harness" as const,
      projectId: null,
      lessons: [{ id: "busy", statement: "既存" }],
      files: [],
      attachable: false,
    },
  ];
  const result = validateGrouping(JSON.stringify(actions), lessons, existing)._unsafeUnwrap();
  const counted = new Map<string, number>();
  for (const action of result) {
    if (action.op === "skip") counted.set(action.lesson, (counted.get(action.lesson) ?? 0) + 1);
    else for (const id of action.lessons) counted.set(id, (counted.get(id) ?? 0) + 1);
  }
  expect([...counted.values()]).toEqual(Array(count).fill(1));
});

test.prop([
  segment,
  fc.uniqueArray(segment, { minLength: 1, maxLength: 3 }),
  fc.uniqueArray(segment, { minLength: 1, maxLength: 3 }),
])(
  "同じファイルを変える 2 つの改善案は、変える内容が違えば別の diffHash を持ち、同じ未反映の一覧に並んで残る",
  (file, left, right) => {
    fc.pre([...left].sort().join(",") !== [...right].sort().join(","));
    const before = "元\n";
    const make = (added: string[]) => [
      {
        path: `${file}.md`,
        before,
        after: `${before}${added.map((line) => `${line}\n`).join("")}`,
      },
    ];
    const first = make(left);
    const second = make(right);
    expect(diffHashFromItems(first)).not.toBe(diffHashFromItems(second));
    const pending = [...first, ...second];
    expect(pending.map((item) => item.path)).toEqual([`${file}.md`, `${file}.md`]);
  },
);

const commitTypes = ["feat", "fix", "docs", "style", "refactor", "test", "chore", "perf"] as const;
const changeTypes = ["behavioral", "structural"] as const;

test.prop([
  fc.constantFrom(...commitTypes),
  fc.constantFrom(...changeTypes),
  fc.string({ minLength: 1, maxLength: 30 }),
  fc.string({ maxLength: 50 }),
  fc.option(fc.string({ minLength: 1, maxLength: 30 }), { nil: null }),
  fc.array(fc.string({ minLength: 1, maxLength: 20 }), { maxLength: 4 }),
])(
  "作ったコミットのメッセージは新しい形の判定を通り、本文と背景と直した理由を含む",
  (commitType, changeType, title, body, background, reasons) => {
    const message = commitMessage({
      title,
      body,
      commitType,
      changeType,
      background,
      reasons,
    });
    expect(isCommitRuleMessage(message)).toBe(true);
    expect(message).toContain(
      `[${changeType === "behavioral" ? "BEHAVIORAL" : "STRUCTURAL"}] ${title}`,
    );
    expect(message).toContain(body);
    if (background !== null) expect(message).toContain(`背景:\n${background}`);
    if (reasons.length > 0) expect(message).toContain(`直した理由: ${reasons.join("\n")}`);
  },
);
