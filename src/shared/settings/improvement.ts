import { z } from "zod";

const ownerRepository = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const gitUrl = /^(?:https:\/\/.+|ssh:\/\/.+|git@[^:\s]+:.+)$/;
const absolutePath = /^(?:\/|~\/)/;
const maxLength = 500;

export const improvementGitTimeoutMs = 120_000;

export type ImprovementRepositoryRead = { ok: true; value: string | null } | { ok: false };

export function readImprovementRepository(input: string | null): ImprovementRepositoryRead {
  const value = input?.trim() ?? "";
  if (value === "") return { ok: true, value: null };
  if (Array.from(value).length > maxLength) return { ok: false };
  return ownerRepository.test(value) || gitUrl.test(value) || absolutePath.test(value)
    ? { ok: true, value }
    : { ok: false };
}

export function improvementRepositorySource(repository: string, home: string): string {
  if (ownerRepository.test(repository)) return `https://github.com/${repository}.git`;
  if (repository.startsWith("~/")) return `${home}/${repository.slice(2)}`;
  return repository;
}

export function improvementClonePath(state: string, home: string, repository: string): string {
  if (repository.startsWith("/")) return repository;
  if (repository.startsWith("~/")) return `${home}/${repository.slice(2)}`;
  return `${state}/improvements/repos/personal`;
}

export const improvementSettingsSchema = z.object({
  improvement_enabled: z.boolean().default(true),
  personal_repository: z.string().default(""),
  personal_paths: z.string().default(""),
});

export const improvementStateSchema = z.object({
  lastStartedAt: z.number().nullable(),
  lastFinishedAt: z.number().nullable(),
  lastKind: z.enum(["daily", "urgent", "manual", "retry"]).nullable(),
  lastFullStartedAt: z.number().nullable(),
  running: z.boolean(),
  lastError: z.string().nullable(),
  progress: z
    .object({
      step: z.enum(["pick", "summarize", "propose"]),
      done: z.number().int(),
      total: z.number().int(),
    })
    .nullable()
    .default(null),
  criteriaCheckedAt: z.number().nullable().default(null),
  retry: z
    .object({
      candidates: z.number().int(),
      lessons: z.number().int(),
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
  criteriaCheckedAt: null,
  retry: null,
};

const validPaths = (value: string) =>
  value
    .split(",")
    .map((path) => path.trim())
    .filter(Boolean)
    .every((path) => !path.startsWith("/") && !path.split("/").includes(".."));

export const improvementInputSchema = z.strictObject({
  enabled: z.boolean(),
  personalRepository: z.string().refine((value) => readImprovementRepository(value).ok),
  personalPaths: z.string().refine(validPaths),
});
export type ImprovementInput = z.infer<typeof improvementInputSchema>;

export const improvementViewSchema = z.object({
  enabled: z.boolean(),
  personalRepository: z.string(),
  personalPaths: z.string(),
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
    state: read(improvementStateSchema, "improvement_state", initialImprovementState),
  };
}
