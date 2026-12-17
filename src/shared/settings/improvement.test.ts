import { expect, it } from "vite-plus/test";
import { improvementAgent, improvementView } from "./improvement";

it("進み具合を足す前に保存した回の状態は、進み具合を null として読み、ほかの項目を保つ", () => {
  const saved = {
    lastStartedAt: 10,
    lastFinishedAt: 20,
    lastKind: "daily",
    lastFullStartedAt: 10,
    running: false,
    lastError: "失敗",
  };
  expect(improvementView(new Map([["improvement_state", saved]])).state).toEqual({
    ...saved,
    progress: null,
  });
});

it("改善の AI のエージェントは、全体の値が DeepSeek Harness なら Claude Code にして、ほかは全体の値のままにする", () => {
  expect([improvementAgent("dsh"), improvementAgent("codex"), improvementAgent("claude")]).toEqual([
    "claude",
    "codex",
    "claude",
  ]);
});
