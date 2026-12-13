import { z } from "zod";
import { providerSchema, type Provider } from "../provider";

export const improvementSettingsSchema = z.object({
  improvement_enabled: z.boolean().default(true),
  improvement_provider: providerSchema.nullable().default(null),
  personal_repository: z.string().default(""),
  personal_paths: z.string().default(""),
});

export const improvementStateSchema = z.object({
  lastStartedAt: z.number().nullable(),
  lastFinishedAt: z.number().nullable(),
  lastKind: z.enum(["daily", "urgent", "manual"]).nullable(),
  lastFullStartedAt: z.number().nullable(),
  running: z.boolean(),
  lastError: z.string().nullable(),
});
export type ImprovementState = z.infer<typeof improvementStateSchema>;
export type RoundKind = NonNullable<ImprovementState["lastKind"]>;
export const initialImprovementState: ImprovementState = {
  lastStartedAt: null,
  lastFinishedAt: null,
  lastKind: null,
  lastFullStartedAt: null,
  running: false,
  lastError: null,
};

export function improvementProvider(saved: Provider | null, active: readonly Provider[]): Provider {
  return (
    saved ?? (active.filter((p) => p === "codex").length > active.length / 2 ? "codex" : "claude")
  );
}
