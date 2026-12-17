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
