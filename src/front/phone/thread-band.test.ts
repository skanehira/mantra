import { expect, it } from "vite-plus/test";
import type { Thread } from "../../shared/stock";
import { stockBand, threadBand } from "./thread-band";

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

it("スレッドの帯は、閉じていないスレッドがあれば進行中と終了を合わせた件数と行き先を読み上げる", () => {
  expect(
    threadBand({
      threads: [
        thread("t1", { runState: "waiting_answer", unread: true }),
        thread("t2", { closedAt: 10 }),
      ],
      loaded: true,
      hidden: false,
    }),
  ).toEqual({
    kind: "shown",
    total: 2,
    label: "スレッド 2 件。スレッドの一覧を開く",
  });
});

it("帯は隠す指示があれば、スレッドを一度も読めていないときでも出さない", () => {
  expect(threadBand({ threads: [], loaded: false, hidden: true })).toEqual({ kind: "hidden" });
});

it("閉じていないスレッドが 0 件なら、終了したスレッドだけのときは帯を出さない", () => {
  expect(
    threadBand({
      threads: [thread("t1", { closedAt: 10 }), thread("t2", { closedAt: 20 })],
      loaded: true,
      hidden: false,
    }),
  ).toEqual({ kind: "hidden" });
});

it("ストックの帯は、送っていないストックが 1 件以上あれば件数と行き先を読み上げる", () => {
  expect(stockBand({ count: 2, loaded: true, hidden: false })).toEqual({
    kind: "shown",
    total: 2,
    label: "ストック 2 件。ストックの一覧を開く",
  });
});

it.each([
  { name: "一覧を一度も読めていない", count: 2, loaded: false, hidden: false },
  { name: "読めたうえで送っていないストックが 0 件", count: 0, loaded: true, hidden: false },
  { name: "隠す指示がある", count: 2, loaded: true, hidden: true },
])("ストックの帯は、$name のときは出さない", ({ count, loaded, hidden }) => {
  expect(stockBand({ count, loaded, hidden })).toEqual({ kind: "hidden" });
});
