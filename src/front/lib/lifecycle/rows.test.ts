import { expect, it } from "vite-plus/test";
import { conversationStatus } from "./rows";

it.each([
  { kind: "chat", expected: "指示待ち" },
  { kind: "thread", expected: "返事待ち" },
] as const)(
  "検索の結果と :resume の候補で、AI が答え終えた $kind の行の状況は「$expected」にする",
  ({ kind, expected }) => {
    expect(conversationStatus({ closedAt: null, runState: "idle" }, kind)).toBe(expected);
  },
);
