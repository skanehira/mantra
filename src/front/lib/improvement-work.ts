import type { ImprovementItem } from "../../shared/api/improvements";
import type { ImprovementState, RoundStep } from "../../shared/settings/improvement";

export type ImprovementWork = { text: string; count: string | null; percent: number | null };

const stepTexts: Record<RoundStep, string> = {
  pick: "会話から教訓を拾っています",
  summarize: "教訓をまとめています",
  propose: "改善案を作っています",
  criteria: "基準を見直しています",
  watch: "反映した改善を見張っています",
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
  items: readonly Pick<ImprovementItem, "state" | "regenerating">[],
): ImprovementWork | null {
  if (state?.running) return roundWork(state.progress);
  if (items.some((item) => item.state === "applying"))
    return { text: "反映しています", count: null, percent: null };
  if (items.some((item) => item.regenerating))
    return { text: "作り直しています", count: null, percent: null };
  return null;
}
