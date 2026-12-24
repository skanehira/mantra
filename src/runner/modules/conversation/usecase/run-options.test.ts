import { describe, expect, it } from "vite-plus/test";
import type { AppToolRegistry } from "./app-tool-registry";
import type { Conversation, ConversationStore } from "../domain/conversation-store";
import { RunOptions } from "./run-options";

const conversation = {
  id: "c1",
  projectId: "p1",
  kind: "chat",
  agent: "claude",
  apiProvider: "default",
  cwd: "/repo",
} as unknown as Conversation;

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

describe("会話の実行にハーネスを渡す", () => {
  it("ハーネスのディレクトリがあれば OpenParams.harness に入れ、追加の指示にもハーネスを含める", () => {
    const runOptions = options();
    runOptions.registerHarness(() => ({ path: "/repo/harness" }));
    runOptions.registerInstructions((_conversation, harness) =>
      harness ? `plugin ${harness.path}` : "",
    );
    const built = runOptions.build(conversation);
    expect(built.harness).toEqual({ path: "/repo/harness" });
    expect(built.appendSystemPrompt).toBe("plugin /repo/harness");
  });

  it("ハーネスのディレクトリが無いときは harness も追加の指示も渡さない", () => {
    const runOptions = options();
    runOptions.registerHarness(() => null);
    runOptions.registerInstructions((_conversation, harness) =>
      harness ? `plugin ${harness.path}` : "",
    );
    const built = runOptions.build(conversation);
    expect(built.harness).toBeUndefined();
    expect(built.appendSystemPrompt).toBe("");
  });
});
