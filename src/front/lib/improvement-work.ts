import type { ImprovementState, RoundStep } from "../../shared/settings/improvement";

export type ImprovementWork = { text: string; count: string | null; percent: number | null };

const stepTexts: Record<RoundStep, string> = {
  pick: "会話から教訓を拾っています",
  summarize: "教訓をまとめています",
  propose: "改善案を作っています",
};

function roundWork(progress: ImprovementState["progress"]): ImprovementWork {
  if (!progress) return { text: "まとめています", count: null, percent: null };
  const text = stepTexts[progress.step];
  if (progress.total < 1) return { text, count: null, percent: null };
  const done = Math.min(progress.done, progress.total);
  const hundredths = Math.floor((done * 10000) / progress.total);
  const percent = hundredths / 100;
  return { text, count: `${done} / ${progress.total} 件 · ${percent.toFixed(2)}%`, percent };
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
