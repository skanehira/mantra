import { expect, it } from "vite-plus/test";
import { improvementView } from "./improvement";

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
    criteriaCheckedAt: null,
  });
});
