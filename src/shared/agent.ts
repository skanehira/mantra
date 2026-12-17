import { z } from "zod";

export const fixedAgentSchema = z.enum(["claude", "codex"]);
export const agentSchema = z.enum([...fixedAgentSchema.options, "dsh"]);
export const apiProviderSchema = z.enum(["spark", "ollama-cloud", "deepseek-cloud"]);
export type ApiProvider = z.infer<typeof apiProviderSchema>;
export const apiProviderNames: Record<ApiProvider, string> = {
  spark: "DGX Spark",
  "ollama-cloud": "Ollama Cloud",
  "deepseek-cloud": "DeepSeek Cloud",
};
export function providerName(agent: Agent, provider: ApiProvider | null) {
  if (agent === "claude") return "Anthropic";
  if (agent === "codex") return "OpenAI";
  return provider ? apiProviderNames[provider] : "未設定";
}
export const dshNoRetract = "DeepSeek Harness の会話では発言を取り消せません。";
export const dshUnavailable =
  "DeepSeek Harness を使うには、設定の「全体」タブで置き場所を書き、ビルドしてください。";
export const providerUnavailable = (id: ApiProvider) =>
  `DeepSeek Harness で ${apiProviderNames[id]} を使えません。キーが未設定か、DeepSeek Harness の設定にありません。`;
export const invalidProvider = "エージェントと API プロバイダーの組み合わせを確認してください。";

export const agentRevisionSchema = z.number().int().nonnegative();
export type FixedAgent = z.infer<typeof fixedAgentSchema>;
export type Agent = z.infer<typeof agentSchema>;

export const agentNames: Record<Agent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  dsh: "DeepSeek Harness",
};
export function destinationName(agent: Agent, provider: ApiProvider | null | undefined) {
  return agent === "dsh" && provider
    ? `${agentNames[agent]} (${apiProviderNames[provider]})`
    : agentNames[agent];
}
export const claudeModels = ["opus", "sonnet", "haiku"] as const;

export const claudeModelList = claudeModels.map((id) => ({
  id,
  displayName: id,
  isDefault: false,
  apiProvider: null,
}));

export const modelInfoSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  isDefault: z.boolean(),
  apiProvider: apiProviderSchema.nullable().default(null),
});
export type ModelInfo = z.infer<typeof modelInfoSchema>;
export const agentModelsSchema = z.object({
  models: z.array(modelInfoSchema),
  apiProviders: z.array(z.object({ id: apiProviderSchema, available: z.boolean() })),
});
export type AgentModels = z.infer<typeof agentModelsSchema>;
export function providerAvailability(models: readonly ModelInfo[]) {
  return apiProviderSchema.options.map((id) => ({
    id,
    available: models.some((model) => model.apiProvider === id),
  }));
}
export function providerOptions(providers: AgentModels["apiProviders"] | undefined) {
  return apiProviderSchema.options.map((value) => {
    const disabled = providers?.find((p) => p.id === value)?.available === false;
    return { value, label: apiProviderNames[value] + (disabled ? " (使えません)" : ""), disabled };
  });
}
export function defaultProvider(providers: AgentModels["apiProviders"] | undefined): ApiProvider {
  return providers?.find((p) => p.available)?.id ?? "spark";
}

export type ProjectAgentValues = {
  agent: Agent | null;
  apiProvider: ApiProvider | null;
  model: string | null;
};

export type DefaultAgentValues = {
  agent: Agent | null;
  apiProvider: ApiProvider | null;
  model: string | null;
};

export type ResolvedAgent = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  model: string | null;
};

export function resolveProjectAgent(
  project: ProjectAgentValues,
  settings: DefaultAgentValues,
): ResolvedAgent {
  const agent = project.agent ?? settings.agent ?? "claude";
  const apiProvider =
    project.apiProvider ?? (agent === "dsh" ? (settings.apiProvider ?? "spark") : null);
  return { agent, apiProvider, model: project.model ?? settings.model };
}

export function resolveDefaultAgent(settings: DefaultAgentValues): ResolvedAgent {
  const agent = settings.agent ?? "claude";
  return {
    agent,
    apiProvider: agent === "dsh" ? (settings.apiProvider ?? "spark") : null,
    model: settings.model,
  };
}

export function defaultAgentFromProjects(agents: readonly (Agent | null)[]): Agent {
  const counts = new Map<Agent, number>();
  for (const agent of agents) {
    if (agent !== null) counts.set(agent, (counts.get(agent) ?? 0) + 1);
  }
  let best: Agent = "claude";
  let bestCount = 0;
  for (const agent of agentSchema.options) {
    const count = counts.get(agent) ?? 0;
    if (count > bestCount) {
      best = agent;
      bestCount = count;
    }
  }
  return best;
}
