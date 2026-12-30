import { err, ok } from "neverthrow";
import { describe, expect, it, vi } from "vite-plus/test";
import type { AgentPort, Completion } from "../../../../shared/agent-port";
import {
  recordCompletionUsage,
  recordSessionCompletionUsage,
  recordingAgent,
  type CompletionUsage,
} from "./record-completion-usage";

const usage = {
  inputTokens: 1,
  outputTokens: 2,
  cacheCreationInputTokens: 3,
  cacheReadInputTokens: 4,
};
const completion: Completion = { text: "答え", model: "model-a", usage, finishReason: "stop" };
const retention = 30 * 24 * 60 * 60 * 1000;

function dependencies() {
  let sequence = 0;
  const saved: { row: CompletionUsage; cutoff: number }[] = [];
  const failed = vi.fn();
  return {
    saved,
    failed,
    deps: {
      id: () => `id${++sequence}`,
      now: () => 1000,
      save: (row: CompletionUsage, cutoff: number) => saved.push({ row, cutoff }),
      failed,
    },
  };
}

describe("アプリの AI 呼び出しの利用量の記録", () => {
  it("成功した 1 回きりの呼び出しは、接続先とモデルと利用量を 1 行にし、30 日より古い行を消す締め切りを渡す", async () => {
    const { saved, deps } = dependencies();
    const complete = recordCompletionUsage({ complete: async () => ok(completion) }, deps);
    const result = await complete({
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "large",
      selectedModel: "deepseek-v4.1-flash:1214",
      system: "",
      prompt: "指示",
      title: "題名",
      purpose: "lesson_extract",
      conversationId: "c1",
    });
    await Promise.resolve();
    expect(result._unsafeUnwrap()).toEqual(completion);
    expect(saved).toEqual([
      {
        row: {
          id: "id1",
          agent: "claude",
          apiProvider: "ollama-cloud",
          purpose: "lesson_extract",
          conversationId: "c1",
          model: "model-a",
          ...usage,
          createdAt: 1000,
        },
        cutoff: 1000 - retention,
      },
    ]);
  });

  it("失敗した呼び出しと中断した呼び出しは記録せず、保存の失敗は失敗の通知だけを呼ぶ", async () => {
    const { saved, failed, deps } = dependencies();
    const params = {
      agent: "claude" as const,
      apiProvider: null,
      model: "small" as const,
      selectedModel: null,
      system: "",
      prompt: "指示",
      title: "題名",
      purpose: "title",
    };
    await recordCompletionUsage({ complete: async () => err({ message: "失敗" }) }, deps)(params);
    const aborted = new AbortController();
    aborted.abort();
    await recordCompletionUsage(
      { complete: async () => ok(completion) },
      deps,
    )({ ...params, signal: aborted.signal });
    await recordCompletionUsage(
      { complete: async () => ok(completion) },
      {
        ...deps,
        save: () => {
          throw new Error("保存に失敗");
        },
      },
    )(params);
    await Promise.resolve();
    expect(saved).toEqual([]);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("改善案の AI のセッションの利用量は、purpose を入れ、conversation_id を null にして 1 行にし、保存の失敗は通知だけを呼ぶ", () => {
    const { saved, failed, deps } = dependencies();
    recordSessionCompletionUsage(deps, {
      agent: "claude",
      apiProvider: "fireworks",
      model: "deepseek-v4p1-flash-1214-ultrafast",
      purpose: "improvement_comment_reply",
      usage,
      createdAt: 1000,
    });
    recordSessionCompletionUsage(
      {
        ...deps,
        save: () => {
          throw new Error("保存に失敗");
        },
      },
      {
        agent: "codex",
        apiProvider: null,
        model: null,
        purpose: "improvement_failure_reply",
        usage,
        createdAt: 2000,
      },
    );
    expect(saved).toEqual([
      {
        row: {
          id: "id1",
          agent: "claude",
          apiProvider: "fireworks",
          model: "deepseek-v4p1-flash-1214-ultrafast",
          purpose: "improvement_comment_reply",
          conversationId: null,
          ...usage,
          createdAt: 1000,
        },
        cutoff: 1000 - retention,
      },
    ]);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("記録の部品で包んだエージェントは 1 回きりの呼び出しの利用量を記録する", async () => {
    const { saved, deps } = dependencies();
    const port: AgentPort = {
      open: () => {
        throw new Error("使わない");
      },
      fork: async () => ok({ sessionId: "fork" }),
      complete: async () => ok(completion),
      commands: async () => ok([]),
      models: async () => ok({ models: [], apiProviders: [] }),
    };
    const agent = recordingAgent(port, deps);
    await agent.complete({
      agent: "claude",
      apiProvider: null,
      model: "small",
      selectedModel: null,
      system: "",
      prompt: "指示",
      title: "題名",
      purpose: "title",
    });
    await Promise.resolve();
    expect(saved).toHaveLength(1);
  });
});
