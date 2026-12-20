import { expect, it } from "vite-plus/test";
import type { RunState } from "../../shared/events";
import type { Thread } from "../../shared/stock";
import { threadBand } from "./thread-band";

const thread = (id: string, changes: Partial<Thread> = {}): Thread => ({
  id,
  title: id,
  stockId: `stock-${id}`,
  quote: { kind: "terminal", mode: "line", text: "引用" },
  runState: "idle",
  closedAt: null,
  lastActivityAt: null,
  latestAnswer: null,
  unread: false,
  ...changes,
});

it("スレッドの帯は、新しい回答だけのとき件数と札を決める", () => {
  expect(
    threadBand({
      threads: [thread("t1", { unread: true })],
      loaded: true,
      hidden: false,
    }),
  ).toEqual({
    kind: "shown",
    total: 1,
    waiting: 0,
    unread: 1,
    label: "スレッド 1 件、新しい回答 1 件。スレッドの一覧を開く",
  });
});

it.each([
  ["working", 0],
  ["stopped", 0],
  ["failed", 1],
  ["usage_limited", 1],
] as const satisfies readonly (readonly [RunState, number])[])(
  "未終了スレッドの状態が %s のとき、判断待ちの札には %i 件と数える",
  (runState, waiting) => {
    const view = threadBand({
      threads: [thread("t1", { runState })],
      loaded: true,
      hidden: false,
    });

    expect(view).toEqual({
      kind: "shown",
      total: 1,
      waiting,
      unread: 0,
      label:
        waiting > 0
          ? `スレッド 1 件、判断待ち ${waiting} 件。スレッドの一覧を開く`
          : "スレッド 1 件。スレッドの一覧を開く",
    });
  },
);

it("帯は隠す指示があれば、スレッドを一度も読めていないときでも出さない", () => {
  expect(threadBand({ threads: [], loaded: false, hidden: true })).toEqual({ kind: "hidden" });
});
