import { expect, it, vi } from "vite-plus/test";
import { startConversationCleanup } from "./cleanup-schedule";

it("次の 03:30 に削除を 1 回行い、終わったら翌日の 03:30 に予定する", async () => {
  let now = new Date(2026, 11, 26, 13).getTime();
  let callback: (() => void | Promise<void>) | undefined;
  let next = 0;
  const clock = {
    now: () => now,
    setTimeout: (task: () => void | Promise<void>, ms: number) => {
      callback = task;
      next = now + ms;
      return () => {};
    },
  };
  const run = vi.fn(() => ({ conversations: 2, images: 1 }));
  const onResult = vi.fn();
  const cleanup = startConversationCleanup(run, clock, { onResult });
  try {
    expect(next).toBe(new Date(2026, 11, 27, 3, 30).getTime());
    now = next;
    await callback?.();
    expect(run).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({ conversations: 2, images: 1 });
    expect(next).toBe(new Date(2026, 11, 28, 3, 30).getTime());
  } finally {
    await cleanup.stop();
  }
});

it("削除が失敗しても次の予定を続ける", async () => {
  let now = new Date(2026, 11, 26, 3, 29).getTime();
  let callback: (() => void | Promise<void>) | undefined;
  let next = 0;
  const clock = {
    now: () => now,
    setTimeout: (task: () => void | Promise<void>, ms: number) => {
      callback = task;
      next = now + ms;
      return () => {};
    },
  };
  const failure = vi.fn();
  const cleanup = startConversationCleanup(
    () => {
      throw new Error("失敗");
    },
    clock,
    { failure },
  );
  try {
    now = next;
    await callback?.();
    expect(failure).toHaveBeenCalledTimes(1);
    expect(next).toBe(new Date(2026, 11, 27, 3, 30).getTime());
  } finally {
    await cleanup.stop();
  }
});
