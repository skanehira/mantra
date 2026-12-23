import { z } from "zod";
import type { ApiProvider } from "../agent";
import { agentSchema, apiProviderSchema, modelIdSchema } from "../agent";

import { workspaceIdSchema } from "./workspaces";

const model = modelIdSchema.nullable();
const permissionMode = z.enum(["bypassPermissions", "acceptEdits", "default"]);

export const projectRegistrationSchema = z.strictObject({
  path: z.string(),
  workspaceId: workspaceIdSchema,
  name: z.string().optional(),
});

export const projectOrderInputSchema = z.strictObject({ projectIds: z.array(z.string()) });
export const projectOrderResponseSchema = z.object({ projectIds: z.array(z.string()) });
export const projectOrderInvalidMessage =
  "プロジェクトの並び順が正しくありません。読み直してください。";
export const projectOrderSaveFailureMessage =
  "プロジェクトの並び順を保存できませんでした。もう一度お試しください。";
export type ProjectOrderInput = z.infer<typeof projectOrderInputSchema>;

const projectSettingsFields = {
  agent: agentSchema.nullable(),
  apiProvider: apiProviderSchema.nullable(),
  model,
  permissionMode,
};
const projectReadFields = {
  ...projectSettingsFields,
  modelApiProvider: apiProviderSchema.nullable(),
};

const projectIdentity = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  defaultBranch: z.string(),
});
export const projectRegistrationResponseSchema = z.object({
  project: projectIdentity,
  restored: z.boolean(),
  notes: z.array(z.string()),
});
export const projectSettingsRevisionHeader = "x-mantra-project-settings-revision";

export const projectSettingsSchema = projectIdentity.extend({
  ...projectReadFields,
  resolvedAgent: agentSchema,
  resolvedApiProvider: apiProviderSchema.nullable(),
  resolvedModel: model,
  settingsRevision: z.number().int().nonnegative(),
  stopTargetCount: z.number().int().nonnegative(),
});

export const projectPatchSchema = z
  .strictObject({
    ...projectSettingsFields,
    expectedAgent: agentSchema.nullable(),
    expectedApiProvider: apiProviderSchema.nullable(),
    expectedResolvedAgent: agentSchema,
    expectedResolvedApiProvider: apiProviderSchema.nullable(),
    permissionMode: z
      .enum([
        "bypassPermissions",
        "acceptEdits",
        "default",
        "確認しない",
        "編集だけ確認しない",
        "毎回確認する",
      ])
      .transform((value) => {
        switch (value) {
          case "確認しない":
            return "bypassPermissions";
          case "編集だけ確認しない":
            return "acceptEdits";
          case "毎回確認する":
            return "default";
          default:
            return value;
        }
      }),
    name: z.string(),
    defaultBranch: z
      .string()
      .min(1)
      .refine((branch) => !branch.includes("\0")),
  })
  .partial();

export const projectRemovalResponseSchema = z.object({
  stoppedConversationIds: z.array(z.string()),
});
export type ProjectRegistration = z.infer<typeof projectRegistrationSchema>;
export type ProjectRegistered = z.infer<typeof projectRegistrationResponseSchema>;
export type ProjectSettings = z.infer<typeof projectSettingsSchema>;
export type ProjectPatchRequest = z.infer<typeof projectPatchSchema>;
export type ProjectPatch = Omit<
  ProjectPatchRequest,
  "expectedAgent" | "expectedApiProvider" | "expectedResolvedAgent" | "expectedResolvedApiProvider"
> & { modelApiProvider?: ApiProvider | null };

export const pathCandidatesSchema = z.object({
  entries: z.array(z.object({ name: z.string(), repository: z.boolean() })),
  truncated: z.boolean(),
  status: z.enum(["listed", "missing", "unreadable"]),
  repository: z.boolean(),
});
export type PathCandidates = z.infer<typeof pathCandidatesSchema>;
