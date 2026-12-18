import { describe, expect, it } from "vitest";
import { parseTimelineOps } from "../../../../shared/progress/timeline-replay";
import { batches, classificationTargets, type CategoryTarget } from "./classify-task-categories";
import { readCategoryPairs } from "../domain/task-category-prompt";

const plan = {
  id: "c1",
  kind: "chat" as const,
  agent: "claude" as const,
  apiProvider: "default" as const,
  selectedModel: null,
  journal: [
    {
      at: 1,
      toolUseId: "plan",
      ops: parseTimelineOps([
        { op: "add", id: "p", title: "親" },
        { op: "add", id: "a", parent: "p", title: "調べる", status: "completed" },
        { op: "add", id: "b", parent: "p", title: "試す", status: "completed" },
        { op: "add", id: "c", parent: "p", title: "書く", status: "completed" },
        { op: "add", id: "d", parent: "p", title: "直す", status: "completed" },
        { op: "add", id: "e", parent: "p", title: "付けた", status: "completed", category: "read" },
      ]),
    },
  ],
};

describe("振り分けの対象", () => {
  it("題名が同じで失敗の回数が 3 以上のタスクは振り分けず、題名を変えたタスクは失敗の回数を 0 に戻して振り分ける", () => {
    const saved = new Map([
      [
        "c1",
        new Map([
          ["a", { title: "調べる", category: null, failures: 3 }],
          ["b", { title: "試す", category: null, failures: 2 }],
          ["c", { title: "前の題", category: null, failures: 3 }],
          ["d", { title: "直す", category: "implement" as const, failures: 0 }],
        ]),
      ],
    ]);
    expect(
      classificationTargets([plan], saved).map(({ taskId, failures, parentTitle }) => ({
        taskId,
        failures,
        parentTitle,
      })),
    ).toEqual([
      { taskId: "b", failures: 2, parentTitle: "親" },
      { taskId: "c", failures: 0, parentTitle: "親" },
    ]);
  });
});

describe("振り分けの応答の読み取り", () => {
  it("渡した番号で分類のキーとして正しい組だけを読み、組の並びとして読めなければ null を返す", () => {
    expect({
      pairs: [
        ...(readCategoryPairs(
          '結果:\n[{"id":1,"category":"read"},{"id":2,"category":"deploy"},{"id":9,"category":"test"},{"id":3,"category":"excluded"}]',
          [1, 2, 3],
        ) ?? []),
      ],
      unreadable: readCategoryPairs("分類できませんでした", [1]),
    }).toEqual({
      pairs: [
        [1, "read"],
        [3, "excluded"],
      ],
      unreadable: null,
    });
  });
});

describe("振り分けの呼び出しの分け方", () => {
  const targets = (
    agent: "claude" | "codex",
    count: number,
    apiProvider: "default" | "ollama-cloud" | null = agent === "claude" ? "default" : null,
    selectedModel: string | null = null,
  ): CategoryTarget[] =>
    Array.from({ length: count }, (_, index) => ({
      conversationId: agent,
      taskId: String(index),
      title: "題",
      parentTitle: null,
      kind: "chat",
      agent,
      apiProvider,
      selectedModel,
      failures: 0,
    }));
  it.each([
    {
      name: "会話のエージェントごとに 100 件ずつに分ける",
      input: [...targets("claude", 150), ...targets("codex", 30)],
      expected: [
        ["claude", 100],
        ["claude", 50],
        ["codex", 30],
      ],
    },
    {
      name: "1 回の処理で呼ぶのは 10 回 (1,000 件) までにする",
      input: targets("claude", 1001),
      expected: Array.from({ length: 10 }, () => ["claude", 100]),
    },
  ])("$name", ({ input, expected }) => {
    expect(batches(input).map((batch) => [batch[0]!.agent, batch.length])).toEqual(expected);
  });
});

it("同じエージェントでも API プロバイダーや Ollama Cloud のモデルが違えば別の組に分ける", () => {
  const defaultTargets = Array.from({ length: 2 }, (_, index) => ({
    conversationId: `d${index}`,
    taskId: String(index),
    title: "題",
    parentTitle: null,
    kind: "chat" as const,
    agent: "claude" as const,
    apiProvider: "default" as const,
    selectedModel: null,
    failures: 0,
  }));
  const cloudA = Array.from({ length: 2 }, (_, index) => ({
    conversationId: `a${index}`,
    taskId: String(index),
    title: "題",
    parentTitle: null,
    kind: "chat" as const,
    agent: "claude" as const,
    apiProvider: "ollama-cloud" as const,
    selectedModel: "deepseek-v4.1-flash:1214",
    failures: 0,
  }));
  const cloudB = Array.from({ length: 1 }, (_, index) => ({
    conversationId: `b${index}`,
    taskId: String(index),
    title: "題",
    parentTitle: null,
    kind: "chat" as const,
    agent: "claude" as const,
    apiProvider: "ollama-cloud" as const,
    selectedModel: "qwen3:cloud",
    failures: 0,
  }));
  expect(
    batches([...defaultTargets, ...cloudA, ...cloudB]).map((batch) => [
      batch[0]!.apiProvider,
      batch[0]!.selectedModel,
      batch.length,
    ]),
  ).toEqual([
    ["default", null, 2],
    ["ollama-cloud", "deepseek-v4.1-flash:1214", 2],
    ["ollama-cloud", "qwen3:cloud", 1],
  ]);
});
