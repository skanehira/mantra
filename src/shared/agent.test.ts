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

it.each<{
  name: string;
  project: ProjectAgentValues;
  settings: DefaultAgentValues;
  expected: ResolvedAgent;
}>([
  {
    name: "項目がどれも「全体の設定と同じ」なら全体の値をそのまま使う",
    project: { agent: null, apiProvider: null, model: null },
    settings: { agent: "dsh", apiProvider: "ollama-cloud", model: "v4" },
    expected: { agent: "dsh", apiProvider: "ollama-cloud", model: "v4" },
  },
  {
    name: "個別に選んだエージェントが dsh でなければ、全体の API プロバイダーは使わない",
    project: { agent: "claude", apiProvider: null, model: null },
    settings: { agent: "dsh", apiProvider: "ollama-cloud", model: "v4" },
    expected: { agent: "claude", apiProvider: null, model: "v4" },
  },
  {
    name: "個別に選んだエージェントが dsh なら、API プロバイダーが「全体の設定と同じ」のあいだ全体の値を使う",
    project: { agent: "dsh", apiProvider: null, model: null },
    settings: { agent: "dsh", apiProvider: "ollama-cloud", model: null },
    expected: { agent: "dsh", apiProvider: "ollama-cloud", model: null },
  },
  {
    name: "求めたエージェントが dsh で、どちらの API プロバイダーも未設定なら spark を使う",
    project: { agent: null, apiProvider: null, model: null },
    settings: { agent: "dsh", apiProvider: null, model: null },
    expected: { agent: "dsh", apiProvider: "spark", model: null },
  },
  {
    name: "個別に選んだ API プロバイダーとモデルは全体の値より優先する",
    project: { agent: "dsh", apiProvider: "spark", model: "s1" },
    settings: { agent: "dsh", apiProvider: "ollama-cloud", model: "v4" },
    expected: { agent: "dsh", apiProvider: "spark", model: "s1" },
  },
  {
    name: "全体のエージェントが dsh でなければ、全体の API プロバイダーの値は使わない",
    project: { agent: null, apiProvider: null, model: null },
    settings: { agent: "codex", apiProvider: "spark", model: "gpt" },
    expected: { agent: "codex", apiProvider: null, model: "gpt" },
  },
])("$name", ({ project, settings, expected }) => {
  expect(resolveProjectAgent(project, settings)).toEqual(expected);
});

it.each<{ stored: DefaultAgentValues; expected: ResolvedAgent }>([
  {
    stored: { agent: null, apiProvider: null, model: null },
    expected: { agent: "claude", apiProvider: null, model: null },
  },
  {
    stored: { agent: "dsh", apiProvider: "ollama-cloud", model: "v4" },
    expected: { agent: "dsh", apiProvider: "ollama-cloud", model: "v4" },
  },
  {
    stored: { agent: "dsh", apiProvider: null, model: null },
    expected: { agent: "dsh", apiProvider: "spark", model: null },
  },
  {
    stored: { agent: "codex", apiProvider: "spark", model: "gpt" },
    expected: { agent: "codex", apiProvider: null, model: "gpt" },
  },
])("保存した全体の値 $stored は $expected として読む", ({ stored, expected }) => {
  expect(resolveDefaultAgent(stored)).toEqual(expected);
});

it.each<{ name: string; agents: (Agent | null)[]; expected: Agent }>([
  { name: "プロジェクトが 0 件なら claude", agents: [], expected: "claude" },
  { name: "いちばん多い値を選ぶ", agents: ["codex", "codex", "claude"], expected: "codex" },
  { name: "同数なら claude", agents: ["claude", "codex"], expected: "claude" },
  { name: "dsh がいちばん多ければ dsh", agents: ["dsh", "dsh", "codex"], expected: "dsh" },
  { name: "null は数えない", agents: [null, null, "codex"], expected: "codex" },
  { name: "すべて null なら claude", agents: [null, null], expected: "claude" },
])("$name", ({ agents, expected }) => {
  expect(defaultAgentFromProjects(agents)).toBe(expected);
});
