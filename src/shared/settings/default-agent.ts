import { z } from "zod";
import {
  agentSchema,
  apiProviderSchema,
  defaultAgentFromProjects,
  type DefaultAgentValues,
  type LegacyAgent,
} from "../agent";

export const defaultAgentKeys = {
  agent: "default_agent",
  apiProvider: "default_api_provider",
  model: "default_model",
} as const;

export const defaultModelSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);

export const defaultAgentSchema = z.object({
  agent: agentSchema,
  apiProvider: apiProviderSchema.nullable(),
  model: z.string().nullable(),
});
export type DefaultAgent = z.infer<typeof defaultAgentSchema>;
export const defaultAgentInputSchema = z.strictObject({
  agent: agentSchema,
  apiProvider: apiProviderSchema.nullable(),
  model: z.string().nullable(),
});
export type DefaultAgentInput = z.infer<typeof defaultAgentInputSchema>;

export function defaultAgentRead(
  values: ReadonlyMap<string, unknown>,
  storedProjectAgents: readonly (LegacyAgent | null)[] = [],
): DefaultAgentValues {
  const agent =
    agentSchema.safeParse(values.get(defaultAgentKeys.agent)).data ??
    defaultAgentFromProjects(storedProjectAgents);
  const parsedProvider = apiProviderSchema.safeParse(values.get(defaultAgentKeys.apiProvider)).data;
  const apiProvider = agent === "codex" ? null : (parsedProvider ?? "default");
  const rawModel = values.get(defaultAgentKeys.model);
  const model = rawModel === "" ? null : (defaultModelSchema.safeParse(rawModel).data ?? null);
  return { agent, apiProvider, model };
}
