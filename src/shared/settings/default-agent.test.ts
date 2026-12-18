import { expect, it } from "vite-plus/test";
import { defaultAgentRead } from "./default-agent";

it("default_agent のキーが無いときは、解除していないプロジェクトの保存したエージェントのうち、いちばん多い値にする", () => {
  expect(defaultAgentRead(new Map(), ["codex", "codex", null]).agent).toBe("codex");
});

it("default_agent のキーが無く、保存したエージェントが同数か 0 件か、すべて null なら claude にする", () => {
  expect([
    defaultAgentRead(new Map(), ["codex", "claude"]).agent,
    defaultAgentRead(new Map(), []).agent,
    defaultAgentRead(new Map(), [null, null]).agent,
  ]).toEqual(["claude", "claude", "claude"]);
});

it("default_agent のキーがあれば、プロジェクトの保存した値より優先する", () => {
  expect(defaultAgentRead(new Map([["default_agent", "codex"]]), ["claude", "claude"]).agent).toBe(
    "codex",
  );
});

it("全体の接続先とモデルが無ければ、Claude Code のデフォルトになる", () => {
  expect(defaultAgentRead(new Map())).toEqual({
    agent: "claude",
    apiProvider: "default",
    model: null,
  });
});

it("保存した API プロバイダーが Ollama Cloud なら、その接続先と保存したモデルを読む", () => {
  expect(
    defaultAgentRead(
      new Map([
        ["default_agent", "claude"],
        ["default_api_provider", "ollama-cloud"],
        ["default_model", "deepseek-v4.1-flash:1214"],
      ]),
    ),
  ).toEqual({
    agent: "claude",
    apiProvider: "ollama-cloud",
    model: "deepseek-v4.1-flash:1214",
  });
});

it("Codex の全体の接続先は null にする", () => {
  expect(
    defaultAgentRead(
      new Map([
        ["default_agent", "codex"],
        ["default_api_provider", "ollama-cloud"],
      ]),
    ),
  ).toEqual({ agent: "codex", apiProvider: null, model: null });
});
