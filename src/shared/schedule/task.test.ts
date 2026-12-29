import { describe, expect, it } from "vite-plus/test";
import {
  agentGroupMessages,
  checkTaskAgentGroup,
  deliveryAgentProvider,
  newConversationAgentGroup,
} from "./task";

describe("タスクのエージェント・API プロバイダー・モデルの組", () => {
  it.each([
    ["省略する", {}, { ok: true, group: { agent: null, apiProvider: null, model: null } }],
    [
      "3 つとも null",
      { agent: null, apiProvider: null, model: null },
      { ok: true, group: { agent: null, apiProvider: null, model: null } },
    ],
    [
      "Claude Code とデフォルト",
      { agent: "claude", apiProvider: "default", model: null },
      { ok: true, group: { agent: "claude", apiProvider: "default", model: null } },
    ],
    [
      "Claude Code と Ollama Cloud",
      { agent: "claude", apiProvider: "ollama-cloud", model: null },
      { ok: true, group: { agent: "claude", apiProvider: "ollama-cloud", model: null } },
    ],
    [
      "Claude Code と Fireworks",
      { agent: "claude", apiProvider: "fireworks", model: null },
      { ok: true, group: { agent: "claude", apiProvider: "fireworks", model: null } },
    ],
    [
      "Claude Code とデフォルトで opus",
      { agent: "claude", apiProvider: "default", model: "opus" },
      { ok: true, group: { agent: "claude", apiProvider: "default", model: "opus" } },
    ],
    [
      "Claude Code とデフォルトで候補に無いモデル",
      { agent: "claude", apiProvider: "default", model: "gpt-5" },
      { ok: false, message: agentGroupMessages.claudeDefaultModel },
    ],
    [
      "Claude Code と Ollama Cloud で候補のモデル",
      { agent: "claude", apiProvider: "ollama-cloud", model: "qwen3:235b" },
      { ok: true, group: { agent: "claude", apiProvider: "ollama-cloud", model: "qwen3:235b" } },
    ],
    [
      "Claude Code と Ollama Cloud で使えない文字のモデル",
      { agent: "claude", apiProvider: "ollama-cloud", model: "bad model" },
      { ok: false, message: agentGroupMessages.invalidModel },
    ],
    [
      "Claude Code と Fireworks で固定のモデル",
      { agent: "claude", apiProvider: "fireworks", model: "deepseek-v4p1-flash-1214-ultrafast" },
      {
        ok: true,
        group: {
          agent: "claude",
          apiProvider: "fireworks",
          model: "deepseek-v4p1-flash-1214-ultrafast",
        },
      },
    ],
    [
      "Claude Code と Fireworks でほかのモデル",
      { agent: "claude", apiProvider: "fireworks", model: "other-model" },
      { ok: false, message: agentGroupMessages.fireworksModel },
    ],
    [
      "Codex と指定なし",
      { agent: "codex", apiProvider: null, model: null },
      { ok: true, group: { agent: "codex", apiProvider: null, model: null } },
    ],
    [
      "Codex と候補のモデル",
      { agent: "codex", apiProvider: null, model: "gpt-5-codex" },
      { ok: true, group: { agent: "codex", apiProvider: null, model: "gpt-5-codex" } },
    ],
    [
      "Codex で使えない文字のモデル",
      { agent: "codex", apiProvider: null, model: "bad model" },
      { ok: false, message: agentGroupMessages.invalidModel },
    ],
    [
      "Codex で接続先を指定する",
      { agent: "codex", apiProvider: "default", model: null },
      { ok: false, message: agentGroupMessages.codexWithProvider },
    ],
    [
      "プロジェクトの設定に従うのに接続先を指定する",
      { agent: null, apiProvider: "default", model: null },
      { ok: false, message: agentGroupMessages.followWithProvider },
    ],
    [
      "プロジェクトの設定に従うのにモデルを指定する",
      { agent: null, apiProvider: null, model: "opus" },
      { ok: false, message: agentGroupMessages.followWithProvider },
    ],
    [
      "Claude Code で接続先を指定しない",
      { agent: "claude", apiProvider: null, model: null },
      { ok: false, message: agentGroupMessages.claudeWithoutProvider },
    ],
    [
      "エージェントだけを指定する",
      { agent: "claude" },
      { ok: false, message: agentGroupMessages.incomplete },
    ],
  ])("%s", (_, input, expected) => {
    expect(checkTaskAgentGroup(input as never)).toEqual(expected);
  });
});

describe("新しい会話で使う組の決定", () => {
  const project = {
    agent: "claude" as const,
    apiProvider: "ollama-cloud" as const,
    model: "qwen3:235b",
  };

  it("タスクで組を選んでいるときはその組とモデルを写す", () => {
    expect(
      newConversationAgentGroup(
        { agent: "claude", apiProvider: "fireworks", model: "deepseek-v4p1-flash-1214-ultrafast" },
        project,
      ),
    ).toEqual({
      agent: "claude",
      apiProvider: "fireworks",
      modelOverride: "deepseek-v4p1-flash-1214-ultrafast",
    });
  });

  it("タスクでモデルを選んでいなければ個別指定を空にする", () => {
    expect(
      newConversationAgentGroup({ agent: "claude", apiProvider: "default", model: null }, project),
    ).toEqual({ agent: "claude", apiProvider: "default", modelOverride: null });
  });

  it("タスクで組を選んでいないときは配達時点のプロジェクトの実効値と個別指定なしを使う", () => {
    expect(
      newConversationAgentGroup({ agent: null, apiProvider: null, model: null }, project),
    ).toEqual({ agent: "claude", apiProvider: "ollama-cloud", modelOverride: null });
  });

  it("Codex のタスクは接続先を空にする", () => {
    expect(
      newConversationAgentGroup({ agent: "codex", apiProvider: null, model: "gpt-5" }, project),
    ).toEqual({ agent: "codex", apiProvider: null, modelOverride: "gpt-5" });
  });

  it("プロジェクトが Codex のときは接続先を空にする", () => {
    expect(
      newConversationAgentGroup(
        { agent: null, apiProvider: null, model: null },
        { agent: "codex", apiProvider: null, model: null },
      ),
    ).toEqual({ agent: "codex", apiProvider: null, modelOverride: null });
  });

  it("配達の前に確かめる組はタスクの組かプロジェクトの実効値を使う", () => {
    expect(deliveryAgentProvider({ agent: "claude", apiProvider: "fireworks" }, project)).toEqual({
      agent: "claude",
      apiProvider: "fireworks",
    });
    expect(deliveryAgentProvider({ agent: null, apiProvider: null }, project)).toEqual({
      agent: "claude",
      apiProvider: "ollama-cloud",
    });
    expect(
      deliveryAgentProvider(
        { agent: null, apiProvider: null },
        { agent: "codex", apiProvider: null, model: null },
      ),
    ).toEqual({ agent: "codex", apiProvider: null });
  });
});
