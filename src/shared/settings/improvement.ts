import { z } from "zod";
import { type Agent } from "../agent";
import { readHarnessRepository } from "./harness";

export const improvementSettingsSchema = z.object({
  improvement_enabled: z.boolean().default(true),
  personal_repository: z.string().default(""),
  personal_paths: z.string().default(""),
  sukuna_project: z.string().nullable().default(null),
});

export const improvementStateSchema = z.object({
  lastStartedAt: z.number().nullable(),
  lastFinishedAt: z.number().nullable(),
  lastKind: z.enum(["daily", "urgent", "manual"]).nullable(),
  lastFullStartedAt: z.number().nullable(),
  running: z.boolean(),
  lastError: z.string().nullable(),
  progress: z
    .object({
      step: z.enum(["pick", "summarize", "propose", "criteria", "watch"]),
      done: z.number().int(),
      total: z.number().int(),
    })
    .nullable()
    .default(null),
});
export type ImprovementState = z.infer<typeof improvementStateSchema>;
export type RoundKind = NonNullable<ImprovementState["lastKind"]>;
export type RoundStep = NonNullable<ImprovementState["progress"]>["step"];
export const initialImprovementState: ImprovementState = {
  lastStartedAt: null,
  lastFinishedAt: null,
  lastKind: null,
  lastFullStartedAt: null,
  running: false,
  lastError: null,
  progress: null,
};

export function improvementAgent(agent: Agent): Exclude<Agent, "dsh"> {
  return agent === "dsh" ? "claude" : agent;
}

const validPaths = (value: string) =>
  value
    .split(",")
    .map((path) => path.trim())
    .filter(Boolean)
    .every((path) => !path.startsWith("/") && !path.split("/").includes(".."));

export const improvementInputSchema = z.strictObject({
  enabled: z.boolean(),
  personalRepository: z.string().refine((value) => readHarnessRepository(value).ok),
  personalPaths: z.string().refine(validPaths),
  sukunaProject: z.string().min(1).nullable(),
});
export type ImprovementInput = z.infer<typeof improvementInputSchema>;

export const improvementViewSchema = z.object({
  enabled: z.boolean(),
  personalRepository: z.string(),
  personalPaths: z.string(),
  sukunaProject: z.string().nullable(),
  state: improvementStateSchema,
});
export type ImprovementView = z.infer<typeof improvementViewSchema>;

export function improvementView(values: Map<string, unknown>): ImprovementView {
  const keys = improvementSettingsSchema.shape;
  const read = <T>(schema: z.ZodType<T>, key: string, fallback: T) =>
    schema.safeParse(values.get(key)).data ?? fallback;
  return {
    enabled: read(keys.improvement_enabled, "improvement_enabled", true),
    personalRepository: read(keys.personal_repository, "personal_repository", ""),
    personalPaths: read(keys.personal_paths, "personal_paths", ""),
    sukunaProject: read(keys.sukuna_project, "sukuna_project", null),
    state: read(improvementStateSchema, "improvement_state", initialImprovementState),
  };
}
