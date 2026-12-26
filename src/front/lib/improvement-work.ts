import type { RoundProgressStep } from "../../shared/api/improvements";
import type { ImprovementState, RoundStep } from "../../shared/settings/improvement";

export type ImprovementWork = { text: string; count: string | null; percent: number | null };

const stepTexts: Record<RoundStep, string> = {
  pick: "会話から教訓を拾っています",
  summarize: "教訓をまとめています",
  propose: "改善案を作っています",
};

function stepWork(step: RoundStep, done: number, total: number): ImprovementWork {
  const text = stepTexts[step];
  if (total < 1) return { text, count: null, percent: null };
  const clamped = Math.min(done, total);
  const hundredths = Math.floor((clamped * 10000) / total);
  const percent = hundredths / 100;
  return { text, count: `${clamped} / ${total} 件 · ${percent.toFixed(2)}%`, percent };
}

function roundWork(progress: ImprovementState["progress"]): ImprovementWork {
  if (!progress) return { text: "まとめています", count: null, percent: null };
  return stepWork(progress.step, progress.done, progress.total);
}

export function roundWorkFromSteps(steps: readonly RoundProgressStep[]): ImprovementWork {
  const doing = steps.find((step) => step.state === "doing");
  if (!doing) return { text: "まとめています", count: null, percent: null };
  return stepWork(doing.step, doing.done, doing.total);
}

export function improvementWork(
  state: ImprovementState | null,
  improvements: readonly {
    state: string;
    items: readonly { state: string; replying: boolean }[];
  }[],
  lastApplyReplying = false,
): ImprovementWork | null {
  if (state?.running) return roundWork(state.progress);
  if (
    improvements.some(
      (improvement) =>
        improvement.state === "applying" ||
        improvement.items.some((item) => item.state === "applying"),
    )
  )
    return { text: "反映しています", count: null, percent: null };
  if (
    lastApplyReplying ||
    improvements.some((improvement) => improvement.items.some((item) => item.replying))
  )
    return { text: "コメントに返信しています", count: null, percent: null };
  return null;
}
