import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { lessonStatus, isImprovementTarget, type LessonProposal } from "./status";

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

it.each(["open", "adopted", "applying"])("改善案が %s なら却下後も提案中にする", (state) => {
  expect(lessonStatus({ ...lesson, dismissedAt: 1 }, [first], [proposal(state)])).toBe("proposed");
});

function proposal(state: string): LessonProposal {
  return { state };
}

it("改善案を作る AI が重複として根拠を移した教訓は、根拠がそろっていても merged にする", () => {
  expect(lessonStatus({ ...lesson, mergedInto: "M" }, [first, second], [])).toBe("merged");
});

it.each([
  ["ready", "harness", false, true],
  ["recurred", "project", false, true],
  ["recurred", "project", true, false],
  ["ready", "none", false, false],
  ["applied", "personal", false, false],
  ["merged", "harness", false, false],
] as const)("%s の %s の解除が %s のとき改善対象は %s", (status, target, removed, expected) => {
  expect(isImprovementTarget({ status, target, removed })).toBe(expected);
});
