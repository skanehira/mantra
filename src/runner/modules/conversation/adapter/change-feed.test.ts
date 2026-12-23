import { expect, it, vi } from "vite-plus/test";
import { ChangeFeed } from "./change-feed";
import type { RunnerNotice } from "../../../../shared/ipc";
import { emptyDecodeState } from "../domain/output-tokens";

const clock = () => ({
  now: () => Date.now(),
  setTimeout: (fn: () => void | Promise<void>, ms: number) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
});

it("書きかけを100msでまとめ、購読解除後には送らない", () => {
  vi.useFakeTimers();
  try {
    const feed = new ChangeFeed(clock());
    const notices: RunnerNotice[] = [];
    const off = feed.subscribe((n) => notices.push(n));
    feed.delta("a", "one");
    feed.delta("a", "two");
    vi.advanceTimersByTime(99);
    expect(notices).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(notices).toEqual([{ kind: "delta", conversation_id: "a", text: "onetwo" }]);
    off();
    feed.publish({ kind: "project", project_id: "p" });
    expect(notices).toEqual([{ kind: "delta", conversation_id: "a", text: "onetwo" }]);
    feed.close();
  } finally {
    vi.useRealTimers();
  }
});
it("出力トークンの数を会話ごとに500msでまとめ、最後の値だけを送る", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(10_000);
    const feed = new ChangeFeed(clock());
    const notices: RunnerNotice[] = [];
    feed.subscribe((n) => notices.push(n));
    feed.outputTokens("a", 0, emptyDecodeState);
    feed.outputTokens("a", 120, emptyDecodeState);
    feed.outputTokens("b", 7, emptyDecodeState);
    vi.advanceTimersByTime(499);
    expect(notices).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(notices).toEqual([
      { kind: "output_tokens", conversation_id: "a", tokens: 120, decode: null },
      { kind: "output_tokens", conversation_id: "b", tokens: 7, decode: null },
    ]);
    feed.close();
  } finally {
    vi.useRealTimers();
  }
});
it("生成中の材料の経過ミリ秒は、まとめた知らせを出すときの時刻で求め、確定した材料は確定したときの値を保つ", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(10_000);
    const feed = new ChangeFeed(clock());
    const notices: RunnerNotice[] = [];
    feed.subscribe((n) => notices.push(n));
    feed.outputTokens("a", 25, {
      startedAt: 9_200,
      characters: 100,
      confirmed: null,
      endedAt: null,
    });
    vi.advanceTimersByTime(100);
    feed.outputTokens("a", 25, {
      startedAt: 9_200,
      characters: 100,
      confirmed: null,
      endedAt: null,
    });
    vi.advanceTimersByTime(400);
    feed.outputTokens("b", 30, {
      startedAt: 9_000,
      characters: 100,
      confirmed: 30,
      endedAt: 9_500,
    });
    vi.advanceTimersByTime(500);
    expect(notices).toEqual([
      {
        kind: "output_tokens",
        conversation_id: "a",
        tokens: 25,
        decode: { tokens: 25, ms: 1300, streaming: true },
      },
      {
        kind: "output_tokens",
        conversation_id: "b",
        tokens: 30,
        decode: { tokens: 30, ms: 500, streaming: false },
      },
    ]);
    feed.close();
  } finally {
    vi.useRealTimers();
  }
});
