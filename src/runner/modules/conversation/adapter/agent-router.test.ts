import { expect, it } from "vite-plus/test";
import { AgentRouter } from "./agent-router";
import { ScriptedAgent } from "./scripted-agent";
import type { OpenParams } from "../domain/agent-port";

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
  context: { conversationId: "chat", projectId: "project", issueId: null },
  onQuestion: async () => ({}),
  onPermission: async () => ({ behavior: "allow" }),
};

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
  codex.models = (agent) => {
    calls++;
    return read(agent);
  };
  let time = 200;
  const router = new AgentRouter(claude, codex, { now: () => time, setTimeout: () => () => {} });

  expect((await router.models("codex"))._unsafeUnwrap()).toEqual(models);
  time += 599_999;
  expect((await router.models("codex"))._unsafeUnwrap()).toEqual(models);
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

it("DeepSeek Harness の候補は 1 分経つか置き場所が変わると取り直す", async () => {
  const other = new ScriptedAgent({ rules: [] });
  const dsh = new ScriptedAgent({
    rules: [],
    models: [{ id: "v4", displayName: "V4", isDefault: true, apiProvider: "spark" }],
  });
  let path = "/one";
  let now = 0;
  let calls = 0;
  const models = dsh.models.bind(dsh);
  dsh.models = (agent) => {
    calls++;
    return models(agent);
  };
  const router = new AgentRouter(
    other,
    other,
    { now: () => now, setTimeout: () => () => {} },
    dsh,
    () => path,
  );
  expect((await router.models("dsh"))._unsafeUnwrap()).toEqual([
    { id: "v4", displayName: "V4", isDefault: true, apiProvider: "spark" },
  ]);
  now = 59999;
  await router.models("dsh");
  expect(calls).toBe(1);
  now++;
  await router.models("dsh");
  expect(calls).toBe(2);
  path = "/two";
  await router.models("dsh");
  expect(calls).toBe(3);
});
