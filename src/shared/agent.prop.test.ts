import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  conversationModelFor,
  defaultModelFor,
  effectiveApiProvider,
  resolveDefaultAgent,
  resolveProjectAgent,
  selectedModelFor,
  type Agent,
  type ApiProvider,
  type DefaultAgentValues,
  type ProjectAgentValues,
  type ResolvedAgent,
} from "./agent";

const settingsChoices: DefaultAgentValues[] = [
  { agent: null, apiProvider: null, model: null },
  { agent: "claude", apiProvider: null, model: null },
  { agent: "claude", apiProvider: "default", model: null },
  { agent: "claude", apiProvider: "default", model: "d-opus" },
  { agent: "claude", apiProvider: "ollama-cloud", model: null },
  { agent: "claude", apiProvider: "ollama-cloud", model: "o-1214" },
  { agent: "claude", apiProvider: "fireworks", model: null },
  { agent: "claude", apiProvider: "fireworks", model: "f-ultra" },
  { agent: "codex", apiProvider: null, model: null },
  { agent: "codex", apiProvider: null, model: "c-gpt" },
];
const settingsArbitrary = fc.constantFrom(...settingsChoices);
const projectArbitrary = fc.record<ProjectAgentValues>({
  agent: fc.constantFrom<Agent | null>(null, "claude", "codex"),
  apiProvider: fc.constantFrom<ApiProvider | null>(null, "default", "ollama-cloud", "fireworks"),
  model: fc.constantFrom(null, "d-opus", "o-1214", "f-ultra", "c-gpt"),
  modelApiProvider: fc.constantFrom<ApiProvider | null>(
    null,
    "default",
    "ollama-cloud",
    "fireworks",
  ),
});

function reference(project: ProjectAgentValues, settings: DefaultAgentValues): ResolvedAgent {
  const defaults = resolveDefaultAgent(settings);
  const agent = project.agent ?? defaults.agent;
  if (agent === "codex") {
    const individual = project.model !== null && project.modelApiProvider === null;
    return {
      agent,
      apiProvider: null,
      model: individual
        ? project.model
        : defaults.agent === "codex"
          ? (defaults.model ?? null)
          : null,
    };
  }
  const apiProvider =
    project.apiProvider ??
    (defaults.agent === "claude" ? (defaults.apiProvider ?? "default") : "default");
  const individual =
    project.model !== null && (project.modelApiProvider ?? "default") === apiProvider;
  return {
    agent,
    apiProvider,
    model: individual
      ? project.model
      : defaults.agent === "claude" && defaults.apiProvider === apiProvider
        ? (defaults.model ?? defaultModelFor(agent, apiProvider))
        : defaultModelFor(agent, apiProvider),
  };
}

test.prop([projectArbitrary, settingsArbitrary])(
  "全体とプロジェクトから実効値を求めると、表の規則に一致し、使う組と接続先が揃う",
  (project, settings) => {
    const resolved = resolveProjectAgent(project, settings);
    expect(resolved).toEqual(reference(project, settings));
    expect(resolved.apiProvider).toBe(
      resolved.agent === "codex" ? null : (resolved.apiProvider ?? "default"),
    );
    expect(resolved.apiProvider === null || resolved.agent === "claude").toBe(true);
    expect(
      resolved.agent === "codex" || resolved.model === null || resolved.apiProvider !== null,
    ).toBe(true);
    if (project.model !== null) {
      const declared =
        resolved.agent === "codex"
          ? project.modelApiProvider
          : (project.modelApiProvider ?? "default");
      const expectedProvider = resolved.apiProvider;
      if (declared === expectedProvider) {
        expect(resolved.model).toBe(project.model);
      } else if (resolved.model === project.model) {
        const defaults = resolveDefaultAgent(settings);
        expect(
          resolved.model === defaultModelFor(resolved.agent, resolved.apiProvider) ||
            (defaults.agent === resolved.agent &&
              defaults.apiProvider === resolved.apiProvider &&
              defaults.model === resolved.model),
        ).toBe(true);
      }
    }
    expect(effectiveApiProvider(resolved.agent, resolved.apiProvider)).toBe(resolved.apiProvider);
  },
);

test.prop([
  fc.constantFrom<Agent>("claude", "codex"),
  fc.constantFrom<ApiProvider | null>(null, "default", "ollama-cloud", "fireworks"),
  fc.constantFrom(null, "d-opus", "o-1214", "f-ultra", "c-gpt"),
  projectArbitrary,
])(
  "会話のモデルは個別指定を優先し、プロジェクトと組が同じときだけプロジェクトのモデルを使う",
  (agent, rawProvider, modelOverride, projectSettings) => {
    const settings = settingsChoices[2]!;
    const project = resolveProjectAgent(projectSettings, settings);
    const apiProvider = effectiveApiProvider(agent, rawProvider);
    const selected = conversationModelFor({ agent, apiProvider, modelOverride }, project);
    if (modelOverride !== null) {
      expect(selected).toBe(modelOverride);
      return;
    }
    const sameGroup = project.agent === agent && project.apiProvider === apiProvider;
    expect(selected).toBe(sameGroup ? project.model : defaultModelFor(agent, apiProvider));
    expect(selectedModelFor(agent, apiProvider, selected)).toBe(
      agent === "claude" && (apiProvider === "ollama-cloud" || apiProvider === "fireworks")
        ? selected
        : null,
    );
  },
);
