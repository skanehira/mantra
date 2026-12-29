import { expect, it, vi } from "vite-plus/test";
import type { EndedConversation, RemainingSummary } from "../../../shared/lifecycle";
import { BufferController } from "../../buffer/controller";
import { createEndRunner } from "./workspace";

const empty: RemainingSummary = {
  git: false,
  runState: "idle",
  remaining: { stock: { questions: 0, instructions: 0 }, runningThreads: [] },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    reject = fail;
    resolve = done;
  });
  return { resolve, reject, promise };
}

function fixture() {
  const summary = deferred<RemainingSummary>();
  const result = deferred<EndedConversation>();
  const withdraw = vi.fn(() => result.promise);
  const api = {
    remaining: vi.fn(() => summary.promise),
    complete: vi.fn(() => result.promise),
    withdraw,
  };
  const runner = createEndRunner();
  const first = new BufferController();
  const detach = runner.start({ controller: first, api });
  runner.open("c", "予定", "p", "withdraw", false);
  const notify = vi.fn();
  const next = new BufferController({ notify });
  function rebuild(ids: string[]) {
    detach();
    runner.retain(ids, true);
    return runner.start({ controller: next, api });
  }
  return { runner, api, first, summary, close: withdraw, result, notify, rebuild };
}

it("所属の確認中は残りなしでも閉じず、対象の所属が変わらなければ再構築後に一度だけ送る", async () => {
  const f = fixture();
  f.runner.suspend();
  f.summary.resolve(empty);
  await f.summary.promise;
  expect(f.close.mock.calls).toEqual([]);
  const stop = f.rebuild(["p"]);
  expect(f.close.mock.calls).toEqual([["c", false]]);
  f.result.resolve({ stageChangedAt: 1, worktree: null });
  await f.result.promise;
  stop();
});

it("残りありの応答を保留中に Ctrl+[ で取り消したら、再開時に確認を出さない", async () => {
  const f = fixture();
  f.runner.suspend();
  f.summary.resolve({ ...empty, runState: "working" });
  await f.summary.promise;
  expect(f.first.snapshot().modal).toBeNull();
  expect(f.first.holdKey(new KeyboardEvent("keydown", { key: "[", ctrlKey: true }), true)).toBe(
    true,
  );
  f.runner.resume();
  expect([f.first.snapshot().modal, f.first.snapshot().notice, f.close.mock.calls]).toEqual([
    null,
    null,
    [],
  ]);
});

it("対象が所属から外れたら、後で所属に戻っても保留していた残りなしの応答を捨てる", async () => {
  const f = fixture();
  f.runner.suspend();
  f.summary.resolve(empty);
  await f.summary.promise;
  const stop = f.rebuild(["q"]);
  f.runner.retain(["p", "q"], true);
  expect([f.api.remaining.mock.calls, f.close.mock.calls]).toEqual([[["c"]], []]);
  stop();
});

it.each([
  { ids: ["p"], expected: [["予定 を取り下げました。一覧の完了のカラムから開けます", "info"]] },
  { ids: ["q"], expected: [] },
])(
  "送信後に一覧を再構築したら、残った $ids の会話の結果だけを一度知らせる",
  async ({ ids, expected }) => {
    const f = fixture();
    f.summary.resolve(empty);
    await f.summary.promise;
    expect(f.close.mock.calls).toEqual([["c", false]]);
    const stop = f.rebuild(ids);
    f.result.resolve({ stageChangedAt: 1, worktree: null });
    await f.result.promise;
    expect(f.notify.mock.calls).toEqual(expected);
    stop();
  },
);

it("送信中に同じ一覧が再構築され、再び同じ会話で閉じる操作をしても、再送せず最初の失敗を知らせる", async () => {
  const f = fixture();
  f.summary.resolve(empty);
  await f.summary.promise;
  const stop = f.rebuild(["p"]);
  f.runner.open("c", "予定", "p", "withdraw", false);
  await f.summary.promise;
  f.result.reject(new Error("接続できません"));
  await f.result.promise.catch(() => {});
  expect([f.api.remaining.mock.calls, f.close.mock.calls, f.notify.mock.calls]).toEqual([
    [["c"]],
    [["c", false]],
    [
      ["会話を取り下げています", "info"],
      ["接続できません", "error"],
    ],
  ]);
  stop();
});

it("確認モーダルの表示中に再接続できなければ、取り下げの操作を所属確認まで保留する", async () => {
  const f = fixture();
  f.summary.resolve({ ...empty, runState: "working" });
  await f.summary.promise;
  f.runner.suspend();
  f.first.snapshot().modal!.receiveKey(new KeyboardEvent("keydown", { key: "y" }));
  expect(f.close.mock.calls).toEqual([]);
  f.runner.resume();
  expect(f.close.mock.calls).toEqual([["c", true]]);
  f.result.resolve({ stageChangedAt: 1, worktree: null });
  await f.result.promise;
});
