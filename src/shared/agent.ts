import { z } from "zod";

export const agentSchema = z.enum(["claude", "codex"]);
export const agentRevisionSchema = z.number().int().nonnegative();
export type Agent = z.infer<typeof agentSchema>;

export const agentNames: Record<Agent, string> = { claude: "Claude Code", codex: "Codex" };
export const claudeModels = ["opus", "sonnet", "haiku"] as const;

export const claudeModelList = claudeModels.map((id) => ({
  id,
  displayName: id,
  isDefault: false,
}));

export const modelInfoSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  isDefault: z.boolean(),
});
export type ModelInfo = z.infer<typeof modelInfoSchema>;
export const agentModelsSchema = z.object({ models: z.array(modelInfoSchema) });
