import { expect, it } from "vite-plus/test";
import { AgentRouter } from "./agent-router";
import { ScriptedAgent } from "./scripted-agent";
import type { OpenParams } from "../../../../shared/agent-port";

const params: OpenParams = {
  apiProvider: null,
  agent: "codex",
  sessionId: "session",
  resume: false,
  cwd: "/project",
  model: null,
  permissionMode: "default",
  appendSystemPrompt: "",
  appTools: [],
  context: { conversationId: "chat", projectId: "project" },
  onQuestion: async () => ({}),
  onPermission: async () => ({ behavior: "allow" }),
};

it("Claude Code の実行を渡すと、その実行で会話を開く", () => {
  const claude = new ScriptedAgent({ rules: [], fallback: [] });
  const codex = new ScriptedAgent({ rules: [], fallback: [] });
  const router = new AgentRouter(claude, codex);

  router.open({ ...params, agent: "claude", apiProvider: "default" }).close();

  expect(claude.opened).toEqual([{ ...params, agent: "claude", apiProvider: "default" }]);
  expect(codex.opened).toEqual([]);
});

it("Codex の実行を渡すと、その実行で会話を開く", () => {
  const claude = new ScriptedAgent({ rules: [], fallback: [] });
  const codex = new ScriptedAgent({ rules: [], fallback: [] });
  const router = new AgentRouter(claude, codex);

  router.open(params).close();

  expect(codex.opened).toEqual([params]);
  expect(claude.opened).toEqual([]);
});

it("Codex のモデル一覧を返して 10 分間使い回し、期限が来たら取り直す", async () => {
  const models = [{ id: "sol", displayName: "Sol", isDefault: true, apiProvider: null }];
  const claude = new ScriptedAgent({ rules: [], fallback: [] });
  const codex = new ScriptedAgent({ rules: [], fallback: [], models });
  let calls = 0;
  const read = codex.models.bind(codex);
  codex.models = (agent, apiProvider) => {
    calls++;
    return read(agent, apiProvider);
  };
  let time = 200;
  const router = new AgentRouter(claude, codex, { now: () => time, setTimeout: () => () => {} });
  const expected = {
    models: [...models],
    apiProviders: [],
  };

  expect((await router.models("codex"))._unsafeUnwrap()).toEqual(expected);
  time += 599_999;
  expect((await router.models("codex"))._unsafeUnwrap()).toEqual(expected);
  expect(calls).toBe(1);
  time++;
  await router.models("codex");

  expect(calls).toBe(2);
});

it("Codex のモデル一覧が届かなければ 8 秒で失敗する", async () => {
  const claude = new ScriptedAgent({ rules: [], fallback: [] });
  const codex = new ScriptedAgent({ rules: [], fallback: [] });
  codex.models = () => new Promise(() => {});
  let now = 0;
  let deadline: { at: number; reply: () => void } | undefined;
  const router = new AgentRouter(claude, codex, {
    now: () => now,
    setTimeout: (reply, ms) => {
      deadline = { at: now + ms, reply };
      return () => {
        deadline = undefined;
      };
    },
  });
  const advance = async (ms: number) => {
    now += ms;
    if (deadline && deadline.at <= now) deadline.reply();
    await new Promise((resolve) => setImmediate(resolve));
  };
  let outcome: Awaited<ReturnType<typeof router.models>> | undefined;
  void router.models("codex").then((result) => {
    outcome = result;
  });

  await advance(7_999);
  expect(outcome).toBeUndefined();
  await advance(1);

  expect(outcome?._unsafeUnwrapErr()).toEqual({ message: "8 秒たっても届きませんでした" });
});

it("Claude Code の候補は接続先を指定してそのまま選んだ実行へ問い合わせ、ランナー側の控えを使う", async () => {
  const cloud = {
    models: [
      {
        id: "deepseek-v4.1-flash:1214",
        displayName: "deepseek-v4.1-flash:1214 (既定)",
        isDefault: true,
        apiProvider: "ollama-cloud" as const,
      },
    ],
    apiProviders: [
      { id: "default" as const, available: true },
      { id: "ollama-cloud" as const, available: true },
      { id: "fireworks" as const, available: true },
    ],
  };
  const claude = new ScriptedAgent({
    rules: [],
    models: [
      {
        id: "deepseek-v4.1-flash:1214",
        displayName: "deepseek-v4.1-flash:1214 (既定)",
        isDefault: true,
        apiProvider: "ollama-cloud",
      },
    ],
  });
  const calls: [string, string | undefined][] = [];
  const read = claude.models.bind(claude);
  claude.models = (agent, apiProvider) => {
    calls.push([agent, apiProvider]);
    return read(agent, apiProvider);
  };
  const codex = new ScriptedAgent({ rules: [], fallback: [] });
  const router = new AgentRouter(claude, codex, { now: () => 0, setTimeout: () => () => {} });

  expect((await router.models("claude", "ollama-cloud"))._unsafeUnwrap()).toEqual(cloud);
  expect((await router.models("claude", "ollama-cloud"))._unsafeUnwrap()).toEqual(cloud);
  expect(calls).toEqual([
    ["claude", "ollama-cloud"],
    ["claude", "ollama-cloud"],
  ]);
});
