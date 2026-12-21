import { z } from "zod";

export const agentSchema = z.enum(["claude", "codex"]);
export const fixedAgentSchema = agentSchema;
export const legacyAgentSchema = z.enum(["claude", "codex", "dsh"]);
export const apiProviderSchema = z.enum(["default", "ollama-cloud", "fireworks"]);
export const legacyApiProviderSchema = z.enum([
  "default",
  "ollama-cloud",
  "fireworks",
  "spark",
  "deepseek-cloud",
]);

export type Agent = z.infer<typeof agentSchema>;
export type FixedAgent = Agent;
export type LegacyAgent = z.infer<typeof legacyAgentSchema>;
export type ApiProvider = z.infer<typeof apiProviderSchema>;
export type LegacyApiProvider = z.infer<typeof legacyApiProviderSchema>;
export type CloudApiProvider = Exclude<ApiProvider, "default">;

export const agentNames: Record<Agent, string> = {
  claude: "Claude Code",
  codex: "Codex",
};
export const legacyAgentNames: Record<LegacyAgent, string> = {
  ...agentNames,
  dsh: "DeepSeek Harness",
};
export const apiProviderNames: Record<ApiProvider, string> = {
  default: "デフォルト",
  "ollama-cloud": "Ollama Cloud",
  fireworks: "Fireworks",
};

export const ollamaDefaultModel = "deepseek-v4.1-flash:1214";
export const ollamaDefaultModelLabel = `${ollamaDefaultModel} (既定)`;
export const fireworksDefaultModel = "deepseek-v4p1-flash-1214-ultrafast";
export const fireworksDefaultModelLabel = `${fireworksDefaultModel} (既定)`;
export const cloudDefaultModels: Record<CloudApiProvider, string> = {
  "ollama-cloud": ollamaDefaultModel,
  fireworks: fireworksDefaultModel,
};
const cloudDefaultModelLabels: Record<CloudApiProvider, string> = {
  "ollama-cloud": ollamaDefaultModelLabel,
  fireworks: fireworksDefaultModelLabel,
};
export const apiProviderKeyMissingMessage: Record<CloudApiProvider, string> = {
  "ollama-cloud":
    "Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY を設定して再起動してください。",
  fireworks: "Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。",
};

export function isCloudApiProvider(
  apiProvider: ApiProvider | null | undefined,
): apiProvider is CloudApiProvider {
  return apiProvider === "ollama-cloud" || apiProvider === "fireworks";
}
export const modelIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);
export const claudeDefaultModelLabel = "Claude Code の既定";
export const codexDefaultModelLabel = "Codex の既定";

export function effectiveApiProvider(
  agent: Agent,
  apiProvider: ApiProvider | null | undefined,
): ApiProvider | null {
  if (agent === "codex") return null;
  return apiProvider ?? "default";
}

export function providerName(agent: Agent, apiProvider: ApiProvider | null | undefined): string {
  if (agent === "codex") return "OpenAI";
  return apiProviderNames[apiProvider ?? "default"];
}

export function defaultModelFor(
  agent: Agent,
  apiProvider: ApiProvider | null | undefined,
): string | null {
  const provider = effectiveApiProvider(agent, apiProvider);
  return isCloudApiProvider(provider) ? cloudDefaultModels[provider] : null;
}

export function defaultModelLabel(agent: Agent, apiProvider: ApiProvider | null | undefined) {
  if (agent === "codex") return codexDefaultModelLabel;
  return isCloudApiProvider(apiProvider)
    ? cloudDefaultModelLabels[apiProvider]
    : claudeDefaultModelLabel;
}

export const agentRevisionSchema = z.number().int().nonnegative();

const legacyProviderLabels: Record<LegacyApiProvider, string> = {
  default: "デフォルト",
  "ollama-cloud": "Ollama Cloud",
  fireworks: "Fireworks",
  spark: "DGX Spark",
  "deepseek-cloud": "DeepSeek Cloud",
};

export function destinationName(
  agent: LegacyAgent,
  apiProvider?: LegacyApiProvider | null,
): string {
  if (agent === "dsh")
    return `${legacyAgentNames.dsh}${apiProvider ? ` (${legacyProviderLabels[apiProvider]})` : ""}`;
  if (agent === "codex") return agentNames.codex;
  return `${agentNames.claude} (${apiProvider ? legacyProviderLabels[apiProvider] : "デフォルト"})`;
}

export function legacyProviderName(provider: LegacyApiProvider | null | undefined): string {
  return provider ? legacyProviderLabels[provider] : "不明";
}

export const claudeModels = ["opus", "sonnet", "haiku"] as const;

export const claudeModelList = claudeModels.map((id) => ({
  id,
  displayName: id,
  isDefault: false,
  apiProvider: "default" as const,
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

export type ProjectAgentValues = {
  agent: Agent | null;
  apiProvider: ApiProvider | null;
  model: string | null;
  modelApiProvider?: ApiProvider | null;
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

export function resolveDefaultAgent(settings: DefaultAgentValues): ResolvedAgent {
  const agent = settings.agent ?? "claude";
  if (agent === "codex") return { agent, apiProvider: null, model: settings.model ?? null };
  const apiProvider = settings.apiProvider ?? "default";
  return {
    agent,
    apiProvider,
    model: settings.model ?? defaultModelFor(agent, apiProvider),
  };
}

export function resolveProjectAgent(
  project: ProjectAgentValues,
  settings: DefaultAgentValues,
): ResolvedAgent {
  const defaults = resolveDefaultAgent(settings);
  const agent = project.agent ?? defaults.agent;
  if (agent === "codex") {
    const sameGroup = defaults.agent === "codex";
    const individual = project.model !== null && (project.modelApiProvider ?? null) === null;
    return {
      agent,
      apiProvider: null,
      model: individual ? project.model : sameGroup ? (defaults.model ?? null) : null,
    };
  }
  const apiProvider =
    project.apiProvider ??
    (defaults.agent === "claude" ? (defaults.apiProvider ?? "default") : "default");
  const sameGroup = defaults.agent === "claude" && defaults.apiProvider === apiProvider;
  const individual =
    project.model !== null && (project.modelApiProvider ?? "default") === apiProvider;
  return {
    agent,
    apiProvider,
    model: individual
      ? project.model
      : sameGroup
        ? (defaults.model ?? defaultModelFor(agent, apiProvider))
        : defaultModelFor(agent, apiProvider),
  };
}

export function conversationModelFor(
  conversation: {
    agent: Agent;
    apiProvider: ApiProvider | null;
    modelOverride?: string | null;
  },
  project: { agent: Agent; apiProvider: ApiProvider | null; model: string | null },
): string | null {
  if (conversation.modelOverride != null) return conversation.modelOverride;
  const apiProvider = effectiveApiProvider(conversation.agent, conversation.apiProvider);
  const sameGroup = project.agent === conversation.agent && project.apiProvider === apiProvider;
  return sameGroup ? project.model : defaultModelFor(conversation.agent, apiProvider);
}

export function selectedModelFor(
  agent: Agent,
  apiProvider: ApiProvider | null,
  model: string | null,
): string | null {
  return agent === "claude" && isCloudApiProvider(apiProvider) ? model : null;
}

export function defaultAgentFromProjects(agents: readonly (LegacyAgent | null)[]): Agent {
  const counts = new Map<LegacyAgent, number>();
  for (const agent of agents) {
    if (agent !== null) counts.set(agent, (counts.get(agent) ?? 0) + 1);
  }
  let best: LegacyAgent = "claude";
  let bestCount = 0;
  for (const agent of legacyAgentSchema.options) {
    const count = counts.get(agent) ?? 0;
    if (count > bestCount) {
      best = agent;
      bestCount = count;
    }
  }
  return best === "dsh" ? "claude" : best;
}
