import { describe, expect, it } from "vite-plus/test";
import type { RoundProgressStep } from "../../shared/api/improvements";
import type { ImprovementState } from "../../shared/settings/improvement";
import { improvementWork, roundWorkFromSteps } from "./improvement-work";

const idle: ImprovementState = {
  lastStartedAt: 1,
  lastFinishedAt: 2,
  lastKind: "daily",
  lastFullStartedAt: 1,
  running: false,
  lastError: null,
  progress: null,
  criteriaCheckedAt: null,
  retry: null,
};
const running = (progress: ImprovementState["progress"]): ImprovementState => ({
  ...idle,
  running: true,
  progress,
});
const item = (state: string, replying = false) => ({ state, replying });
const improvement = (state: string, items: ReturnType<typeof item>[]) => ({ state, items });

describe("左のツリーの「改善案」の作業中の表示", () => {
  it.each([
    {
      when: "回が最初の手順を始める前",
      state: running(null),
      improvements: [improvement("applying", [item("applying")])],
      work: { text: "まとめています", count: null, percent: null },
    },
    {
      when: "回がまとめる手順",
      state: running({ step: "summarize", done: 1, total: 3 }),
      improvements: [],
      work: { text: "教訓をまとめています", count: "1 / 3 件 · 33.33%", percent: 33.33 },
    },
    {
      when: "回の手順の全件数が 0 件",
      state: running({ step: "propose", done: 0, total: 0 }),
      improvements: [],
      work: { text: "改善案を作っています", count: null, percent: null },
    },
  ])("$when は、その作業の文と件数を出す", ({ state, improvements, work }) => {
    expect(improvementWork(state, improvements)).toEqual(work);
  });

  it("回が動いていなければ、反映中・返信中の順に作業の文を出す", () => {
    expect(
      improvementWork(idle, [
        improvement("open", [item("open", true)]),
        improvement("applying", [item("applying")]),
      ]),
    ).toEqual({ text: "反映しています", count: null, percent: null });
    expect(improvementWork(idle, [improvement("open", [item("open", true)])])).toEqual({
      text: "コメントに返信しています",
      count: null,
      percent: null,
    });
    expect(improvementWork(idle, [improvement("open", [item("open")])], true)).toEqual({
      text: "コメントに返信しています",
      count: null,
      percent: null,
    });
  });

  it("回も反映も返信も動いていなければ、作業中として出さない", () => {
    expect(improvementWork(idle, [improvement("open", [item("open")])])).toBeNull();
  });
});

describe("回の手順から求める作業中の表示", () => {
  const step = (
    name: RoundProgressStep["step"],
    state: RoundProgressStep["state"],
    done = 0,
    total = 0,
  ): RoundProgressStep => ({ step: name, state, done, total });

  it.each([
    {
      when: "進行中の手順があれば、その手順の文と件数と割合を出す",
      steps: [
        step("pick", "done", 12, 12),
        step("summarize", "done", 2, 2),
        step("propose", "doing", 3, 8),
      ],
      work: { text: "改善案を作っています", count: "3 / 8 件 · 37.50%", percent: 37.5 },
    },
    {
      when: "進行中の手順の全件数が 0 件なら、件数と割合を出さない",
      steps: [step("pick", "doing", 0, 0)],
      work: { text: "会話から教訓を拾っています", count: null, percent: null },
    },
    {
      when: "進行中の手順が無ければ、まとめていますと出す",
      steps: [step("pick", "pending"), step("summarize", "pending"), step("propose", "pending")],
      work: { text: "まとめています", count: null, percent: null },
    },
    {
      when: "終えた件数が全件数を超えたら、全件数に合わせる",
      steps: [step("summarize", "doing", 10, 8)],
      work: { text: "教訓をまとめています", count: "8 / 8 件 · 100.00%", percent: 100 },
    },
    {
      when: "割合は小数 2 桁に切り捨てる",
      steps: [step("propose", "doing", 19999, 20000)],
      work: { text: "改善案を作っています", count: "19999 / 20000 件 · 99.99%", percent: 99.99 },
    },
  ])("$when", ({ steps, work }) => {
    expect(roundWorkFromSteps(steps)).toEqual(work);
  });
});
