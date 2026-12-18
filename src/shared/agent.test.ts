import { expect, it } from "vite-plus/test";
import {
  defaultAgentFromProjects,
  resolveDefaultAgent,
  resolveProjectAgent,
  type Agent,
  type DefaultAgentValues,
  type ProjectAgentValues,
  type ResolvedAgent,
} from "./agent";

const cases: {
  name: string;
  project: ProjectAgentValues;
  settings: DefaultAgentValues;
  expected: ResolvedAgent;
}[] = [
  {
    name: "項目がどれも「全体の設定と同じ」なら全体の値をそのまま使う",
    project: { agent: null, apiProvider: null, model: null, modelApiProvider: null },
    settings: { agent: "claude", apiProvider: "ollama-cloud", model: "deepseek-v4.1-flash:1214" },
    expected: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    },
  },
  {
    name: "全体がデフォルトなら、継承したプロジェクトの接続先はデフォルトになる",
    project: { agent: null, apiProvider: null, model: null, modelApiProvider: null },
    settings: { agent: "claude", apiProvider: "default", model: null },
    expected: { agent: "claude", apiProvider: "default", model: null },
  },
  {
    name: "個別に選んだ接続先とモデルは全体の値より優先する",
    project: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
      modelApiProvider: "ollama-cloud",
    },
    settings: { agent: "claude", apiProvider: "default", model: "opus" },
    expected: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    },
  },
  {
    name: "個別のモデルは、選んだときの接続先と今の接続先が違えば使わない",
    project: {
      agent: null,
      apiProvider: "ollama-cloud",
      model: "sonnet",
      modelApiProvider: "default",
    },
    settings: { agent: "claude", apiProvider: "default", model: "opus" },
    expected: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    },
  },
  {
    name: "個別のエージェントが Codex なら、継承元の Claude 用の接続先とモデルは使わない",
    project: { agent: "codex", apiProvider: null, model: null, modelApiProvider: null },
    settings: { agent: "claude", apiProvider: "ollama-cloud", model: "deepseek-v4.1-flash:1214" },
    expected: { agent: "codex", apiProvider: null, model: null },
  },
  {
    name: "全体と同じ組なら、個別にモデルを選んでいないとき全体のモデルを使う",
    project: { agent: "codex", apiProvider: null, model: null, modelApiProvider: null },
    settings: { agent: "codex", apiProvider: null, model: "gpt" },
    expected: { agent: "codex", apiProvider: null, model: "gpt" },
  },
  {
    name: "全体と違う組なら、その接続先の既定のモデルを使う",
    project: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: null,
      modelApiProvider: null,
    },
    settings: { agent: "claude", apiProvider: "default", model: "opus" },
    expected: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    },
  },
  {
    name: "Codex の個別モデルは個別の値を使う",
    project: { agent: "codex", apiProvider: null, model: "gpt-x", modelApiProvider: null },
    settings: { agent: "claude", apiProvider: "default", model: null },
    expected: { agent: "codex", apiProvider: null, model: "gpt-x" },
  },
];
it.each(cases)("$name", ({ project, settings, expected }) => {
  expect(resolveProjectAgent(project, settings)).toEqual(expected);
});

it.each<{ stored: DefaultAgentValues; expected: ResolvedAgent }>([
  {
    stored: { agent: null, apiProvider: null, model: null },
    expected: { agent: "claude", apiProvider: "default", model: null },
  },
  {
    stored: { agent: "claude", apiProvider: "ollama-cloud", model: null },
    expected: {
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    },
  },
  {
    stored: { agent: "claude", apiProvider: "default", model: "opus" },
    expected: { agent: "claude", apiProvider: "default", model: "opus" },
  },
  {
    stored: { agent: "codex", apiProvider: "ollama-cloud", model: "gpt" },
    expected: { agent: "codex", apiProvider: null, model: "gpt" },
  },
])("保存した全体の値 $stored は $expected として読む", ({ stored, expected }) => {
  expect(resolveDefaultAgent(stored)).toEqual(expected);
});

it.each<{ name: string; agents: (Agent | null)[]; expected: Agent }>([
  { name: "プロジェクトが 0 件なら claude", agents: [], expected: "claude" },
  { name: "いちばん多い値を選ぶ", agents: ["codex", "codex", "claude"], expected: "codex" },
  { name: "同数なら claude", agents: ["claude", "codex"], expected: "claude" },
  { name: "null は数えない", agents: [null, null, "codex"], expected: "codex" },
  { name: "すべて null なら claude", agents: [null, null], expected: "claude" },
])("$name", ({ agents, expected }) => {
  expect(defaultAgentFromProjects(agents)).toBe(expected);
});
