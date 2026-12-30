import { describe, expect, it } from "vite-plus/test";
import type { AppToolRegistry } from "../../../../shared/agent-tools";
import type { Conversation, ConversationStore } from "../../../../shared/conversation/store";
import { RunOptions } from "../../../../shared/conversation/run-options";
import { implementationInstructions } from "../domain/implementation-request";
import { stageInstructions } from "../domain/stage-instructions";
import { questionGuidance } from "../../recap/domain/question-guidance";
import { threadGuidance } from "../../stock/domain/thread-guidance";

const conversation = (kind: Conversation["kind"] = "chat") =>
  ({
    id: "c1",
    projectId: "p1",
    kind,
    agent: "claude",
    apiProvider: "default",
    cwd: "/repo",
  }) as unknown as Conversation;

function options() {
  const store = {
    projectOptions: () => ({
      agent: "claude" as const,
      apiProvider: "default" as const,
      model: null,
      permissionMode: "bypassPermissions" as const,
    }),
  } as unknown as ConversationStore;
  const tools = { all: () => [] } as unknown as AppToolRegistry;
  return new RunOptions(store, tools);
}

function instructionOptions() {
  const runOptions = options();
  runOptions.registerInstructions(questionGuidance);
  runOptions.registerInstructions(stageInstructions);
  runOptions.registerInstructions((entry) => implementationInstructions(entry));
  runOptions.registerInstructions(threadGuidance);
  return runOptions;
}

describe("会話の実行にハーネスを渡す", () => {
  it("ハーネスのディレクトリがあれば OpenParams.harness に入れ、追加の指示にもハーネスを含める", () => {
    const runOptions = options();
    runOptions.registerHarness(() => ({ path: "/repo/harness" }));
    runOptions.registerInstructions((_conversation, harness) =>
      harness ? `plugin ${harness.path}` : "",
    );
    const built = runOptions.build(conversation());
    expect(built.harness).toEqual({ path: "/repo/harness" });
    expect(built.appendSystemPrompt).toBe("plugin /repo/harness");
  });

  it("ハーネスのディレクトリが無いときは harness も追加の指示も渡さない", () => {
    const runOptions = options();
    runOptions.registerHarness(() => null);
    runOptions.registerInstructions((_conversation, harness) =>
      harness ? `plugin ${harness.path}` : "",
    );
    const built = runOptions.build(conversation());
    expect(built.harness).toBeUndefined();
    expect(built.appendSystemPrompt).toBe("");
  });
});

it("（US-021）スレッドの実行にはシステムプロンプトを要求ごとに作り直す指定を渡し、会話には渡さない", () => {
  const runOptions = instructionOptions();
  expect(runOptions.build(conversation("thread")).systemPromptSnapshot).toBe(false);
  expect(runOptions.build(conversation("chat")).systemPromptSnapshot).toBeUndefined();
});

it("（US-021）スレッドの追加の指示には判断の求め方とファイルを直さない指示を入れ、会話向けの工程と実装の指示は入れない", () => {
  const thread = instructionOptions().build(conversation("thread")).appendSystemPrompt;
  expect(thread).toContain(questionGuidance({ kind: "thread" }));
  expect(thread).toContain(threadGuidance({ kind: "thread" }));
  expect(thread).not.toContain(stageInstructions({ kind: "chat" }));
  expect(thread).not.toContain(implementationInstructions({ kind: "chat" }));

  const chat = instructionOptions().build(conversation("chat")).appendSystemPrompt;
  expect(chat).toContain(stageInstructions({ kind: "chat" }));
  expect(chat).toContain(implementationInstructions({ kind: "chat" }));
  expect(chat).not.toContain(threadGuidance({ kind: "thread" }));
});

it("（US-103）編集の会話ではシステムプロンプトを要求ごとに作り直し、追加の指示も要求ごとに作り直す", () => {
  const runOptions = options();
  let title = "デプロイの確認";
  runOptions.registerInstructions(() => `定期タスク「${title}」`);
  runOptions.registerSystemPromptRebuild((entry) => entry.id === "c1");
  expect(runOptions.build(conversation("chat")).systemPromptSnapshot).toBe(false);
  expect(runOptions.build(conversation("chat")).appendSystemPrompt).toBe(
    "定期タスク「デプロイの確認」",
  );
  title = "見張り";
  expect(runOptions.build(conversation("chat")).appendSystemPrompt).toBe("定期タスク「見張り」");
  const other = { ...conversation("chat"), id: "c2" } as unknown as Conversation;
  expect(runOptions.build(other).systemPromptSnapshot).toBeUndefined();
});
