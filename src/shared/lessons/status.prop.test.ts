import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { lessonStatus, lessonTimes, isImprovementTarget, type LessonProposal } from "./status";

const lesson = { kind: "scope", appliedAt: null, dismissedAt: null, mergedInto: null } as const;
const first = { conversationId: "A", flagged: false, occurredAt: 20, conversationStartedAt: 10 };
const second = { ...first, conversationId: "B", occurredAt: 40, conversationStartedAt: 30 };

test.prop([fc.array(fc.string(), { minLength: 1 })])(
  "同じ会話の根拠が何件あっても別々の会話が 2 件そろうまでは集める",
  (ids) => {
    const evidence = ids.map((conversationId) => ({ ...first, conversationId }));
    expect(lessonStatus(lesson, evidence, [])).toBe(
      new Set(ids).size >= 2 ? "ready" : "collecting",
    );
  },
);

it.each([
  [lesson, [{ ...first, flagged: true }], "ready"],
  [{ ...lesson, appliedAt: 10 }, [first], "applied"],
  [{ ...lesson, appliedAt: 29 }, [second], "recurred"],
  [{ ...lesson, kind: "praised", appliedAt: 29 }, [second], "applied"],
  [{ ...lesson, dismissedAt: 20 }, [first, { ...second, flagged: true }], "dismissed"],
  [{ ...lesson, dismissedAt: 19 }, [first, second], "ready"],
  [{ ...lesson, appliedAt: 5, dismissedAt: 19 }, [first, second], "recurred"],
  [
    { ...lesson, appliedAt: 5, dismissedAt: 19 },
    [first, { ...second, conversationStartedAt: 19 }],
    "applied",
  ],
  [{ ...lesson, appliedAt: 5, dismissedAt: 19 }, [second, second], "dismissed"],
  [{ ...lesson, appliedAt: 31, dismissedAt: 29 }, [second], "applied"],
] as const)(
  "反映と却下の前後で発生時刻と会話開始時刻から状態を %s %s → %s とする",
  (l, evidence, status) => {
    expect(lessonStatus(l, evidence, [])).toBe(status);
  },
);

it.each(["open", "applying", "failed"])("改善案が %s なら却下後も提案中にする", (state) => {
  expect(lessonStatus({ ...lesson, dismissedAt: 1 }, [first], [proposal(state)])).toBe("proposed");
});

function proposal(state: string, issue: LessonProposal["issue"] = null): LessonProposal {
  return { state, appliedAt: state === "applied" ? 25 : null, issue };
}
const issue = (state: "triage" | "done" | "withdrawn", closedAt: number | null, removed = false) =>
  proposal("applied", { state, closedAt, removed });

it("（US-089）作った sukuna の issue が完了するまで、その教訓は改善案の対象にならず、完了の後に始まった会話の根拠で再発になる", () => {
  const evidence = [first, second];
  expect(lessonStatus(lesson, evidence, [issue("triage", null)])).toBe("proposed");
  expect(lessonStatus(lesson, evidence, [issue("done", 29)])).toBe("recurred");
  expect(lessonStatus(lesson, evidence, [issue("done", 31)])).toBe("applied");
});

it.each([
  ["取り下げた", null, [issue("withdrawn", 29)], "dismissed", null, 29],
  ["プロジェクトの登録を解除した", null, [issue("triage", null, true)], "dismissed", null, 25],
  ["完了した後にプロジェクトの登録を解除した", null, [issue("done", 29, true)], "applied", 29, 25],
  ["教訓の行の反映より前に完了した", 30, [issue("done", 3)], "applied", 30, null],
  ["教訓の行の反映より後に完了した", 10, [issue("done", 29)], "applied", 29, null],
] as const)(
  "issue の下書きの改善案で作った issue を%sら、状態と反映・却下の時刻をその issue から求める",
  (_case, rowAppliedAt, proposals, status, appliedAt, dismissedAt) => {
    const row = { ...lesson, appliedAt: rowAppliedAt };
    expect([lessonStatus(row, [first], proposals), lessonTimes(row, proposals)]).toEqual([
      status,
      { appliedAt, dismissedAt },
    ]);
  },
);

it("改善案を作る AI が重複として根拠を移した教訓は、根拠がそろっていても merged にする", () => {
  expect(lessonStatus({ ...lesson, mergedInto: "M" }, [first, second], [])).toBe("merged");
});

it.each([
  ["ready", "harness", false, true],
  ["recurred", "project", false, true],
  ["recurred", "project", true, false],
  ["ready", "sukuna", false, true],
  ["ready", "sukuna", true, false],
  ["ready", "none", false, false],
  ["applied", "personal", false, false],
  ["merged", "harness", false, false],
] as const)("%s の %s の解除が %s のとき改善対象は %s", (status, target, removed, expected) => {
  expect(isImprovementTarget({ status, target, removed })).toBe(expected);
});
