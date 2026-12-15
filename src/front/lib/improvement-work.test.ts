import { describe, expect, it } from "vite-plus/test";
import type { ImprovementState } from "../../shared/settings/improvement";
import { improvementWork } from "./improvement-work";

const idle: ImprovementState = {
  lastStartedAt: 1,
  lastFinishedAt: 2,
  lastKind: "daily",
  lastFullStartedAt: 1,
  running: false,
  lastError: null,
  progress: null,
};
const running = (progress: ImprovementState["progress"]): ImprovementState => ({
  ...idle,
  running: true,
  progress,
});
const applying = { state: "applying", regenerating: false } as const;
const regenerating = { state: "open", regenerating: true } as const;
const open = { state: "open", regenerating: false } as const;

describe("左のツリーの「改善案」の作業中の表示", () => {
  it.each([
    {
      when: "回が最初の手順を始める前",
      state: running(null),
      items: [applying, regenerating],
      work: { text: "まとめています", count: null, percent: null },
    },
    {
      when: "回がまとめる手順",
      state: running({ step: "summarize", done: 1, total: 3 }),
      items: [],
      work: { text: "教訓をまとめています", count: "1 / 3 件 · 33.33%", percent: 33.33 },
    },
    {
      when: "回が基準を見直す手順",
      state: running({ step: "criteria", done: 0, total: 1 }),
      items: [],
      work: { text: "基準を見直しています", count: "0 / 1 件 · 0.00%", percent: 0 },
    },
    {
      when: "回が見張る手順",
      state: running({ step: "watch", done: 0, total: 2 }),
      items: [],
      work: { text: "反映した改善を見張っています", count: "0 / 2 件 · 0.00%", percent: 0 },
    },
    {
      when: "回の手順の全件数が 0 件",
      state: running({ step: "propose", done: 0, total: 0 }),
      items: [],
      work: { text: "改善案を作っています", count: null, percent: null },
    },
  ])("$when は、その作業の文と件数を出す", ({ state, items, work }) => {
    expect(improvementWork(state, items)).toEqual(work);
  });

  it("回も反映も作り直しも動いていなければ、作業中として出さない", () => {
    expect(improvementWork(idle, [open, { state: "failed", regenerating: false }])).toBeNull();
  });
});
