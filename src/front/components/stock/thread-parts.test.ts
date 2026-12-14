import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Thread } from "../../../shared/stock";
import {
  observeOverflow,
  openingQuestionBody,
  threadAnswer,
  threadElapsed,
  threadGroups,
  threadStatus,
} from "./thread-parts";

const thread = (id: string, changes: Partial<Thread> = {}): Thread => ({
  id,
  title: id,
  stockId: `q-${id}`,
  quote: { kind: "terminal", mode: "line", text: "引用" },
  runState: "idle",
  closedAt: null,
  lastActivityAt: null,
  latestAnswer: null,
  unread: false,
  ...changes,
});

it.each([
  { runState: "idle", closedAt: null, expected: { word: "返事待ち", tone: "accent" } },
  { runState: "working", closedAt: null, expected: { word: "作業中", tone: "doing" } },
  { runState: "waiting_answer", closedAt: null, expected: { word: "判断待ち", tone: "wait" } },
  { runState: "waiting_permission", closedAt: null, expected: { word: "判断待ち", tone: "wait" } },
  { runState: "stopped", closedAt: null, expected: { word: "止まった", tone: "muted" } },
  { runState: "failed", closedAt: null, expected: { word: "失敗", tone: "wait" } },
  { runState: "usage_limited", closedAt: null, expected: { word: "利用枠切れ", tone: "wait" } },
  { runState: "working", closedAt: 5, expected: { word: "終了", tone: "done" } },
] as const)(
  "スレッドの状況は、$runState で終えた時刻が $closedAt なら「$expected.word」と $expected.tone の色にする",
  ({ runState, closedAt, expected }) => {
    expect(threadStatus({ runState, closedAt })).toEqual(expected);
  },
);

it("スレッドの一覧は進行中と終了に分け、それぞれ作った新しい順に並べる", () => {
  const threads = [
    thread("01A"),
    thread("01B", { closedAt: 1 }),
    thread("01C"),
    thread("01D", { closedAt: 2 }),
  ];
  const { live, done } = threadGroups(threads);
  expect({ live: live.map((t) => t.id), done: done.map((t) => t.id) }).toEqual({
    live: ["01C", "01A"],
    done: ["01D", "01B"],
  });
});

it("終えたスレッドの経過は、最後の動きではなく終えた時刻から数える", () => {
  expect(threadElapsed({ lastActivityAt: 0, closedAt: 60_000 }, 120_000)).toBe("1分前");
});

it.each([
  {
    name: "回答があり読んでいなければ太字の AI の回答",
    changes: { latestAnswer: "回答", unread: true, runState: "failed" },
    expected: { text: "回答", ai: true, strong: true },
  },
  {
    name: "回答があり読んでいれば細字の AI の回答",
    changes: { latestAnswer: "回答", unread: false, runState: "idle" },
    expected: { text: "回答", ai: true, strong: false },
  },
  {
    name: "回答が無く失敗していれば失敗の案内",
    changes: { latestAnswer: null, runState: "failed" },
    expected: { text: "回答の前に失敗しました。開くと理由が出ます", ai: false, strong: false },
  },
] as const)("進行中の 1 件の 4 段目は、$name を出す", ({ changes, expected }) => {
  expect(threadAnswer(thread("t", changes))).toEqual(expected);
});

it.each([
  {
    name: "引用の後の空行の次から取り出す",
    text: "次の箇所について質問です。\n\n> 期限は\n> 30 分\n\n理由は?",
    expected: "理由は?",
  },
  {
    name: "引用の行と同じ形の行を含む質問も切らない",
    text: "次の箇所について質問です。\n\n> 期限は\n\n次の文と比べて\n> 1 時間\nどちらがよい?",
    expected: "次の文と比べて\n> 1 時間\nどちらがよい?",
  },
  {
    name: "引用の無い発言はそのまま",
    text: "期限は?",
    expected: "期限は?",
  },
])("スレッドの最初の発言から、質問の本文を取り出す ($name)", ({ text, expected }) => {
  expect(openingQuestionBody(text)).toBe(expected);
});

afterEach(() => vi.unstubAllGlobals());

it("見出しの質問の段落は、付けた時点と幅が変わるたびに、中身の高さが見える高さを超えるかを知らせる", () => {
  const observed = new Set<Element>();
  let resize = (_target: Element) => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = (target) => {
          if (observed.has(target)) callback();
        };
      }
      observe(element: Element) {
        observed.add(element);
      }
      disconnect() {
        observed.clear();
      }
    },
  );
  const paragraph = document.createElement("p");
  let scrollHeight = 62;
  Object.defineProperty(paragraph, "scrollHeight", { get: () => scrollHeight });
  Object.defineProperty(paragraph, "clientHeight", { get: () => 62 });
  const report = vi.fn<(overflowing: boolean) => void>();

  observeOverflow(paragraph, report);
  scrollHeight = 83;
  resize(paragraph);

  expect(report.mock.calls).toEqual([[false], [true]]);
});
