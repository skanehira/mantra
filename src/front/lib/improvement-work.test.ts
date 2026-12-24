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
  criteriaCheckedAt: null,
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
