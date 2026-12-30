import { z } from "zod";

export const workspaceIdSchema = z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
export const allWorkspacesId = "all";
export const allWorkspacesName = "すべてのワークスペース";
export const workspaceNameSchema = z
  .string()
  .refine((name) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name))
  .transform((name) => name.trim())
  .refine((name) => name.length > 0 && Array.from(name).length <= 40);
export const createWorkspaceSchema = z.strictObject({ name: workspaceNameSchema });
export const workspaceSchema = z.object({
  id: workspaceIdSchema,
  name: z.string(),
  projectIds: z.array(z.string()),
});
export const workspacesSchema = z.object({ workspaces: z.array(workspaceSchema) });
export const workspaceProjectsSchema = z.object({
  projects: z.array(z.object({ id: z.string(), name: z.string(), colorIndex: z.number() })),
});
export type WorkspaceProject = z.infer<typeof workspaceProjectsSchema>["projects"][number];
export const containsSchema = z.object({ included: z.boolean() });
export const workspaceTargetSchema = z.object({
  kind: z.enum(["conversation", "terminal"]),
  target: workspaceIdSchema,
});
export const moveProjectSchema = z.strictObject({
  workspaceId: workspaceIdSchema,
  expectedWorkspaceId: workspaceIdSchema,
});
export type ProjectWorkspaceMove = z.infer<typeof moveProjectSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export function workspaceInUseMessage({ name, projectIds }: Workspace): string {
  return `「${name}」には登録中のプロジェクトが ${projectIds.length} 件あります。ほかのワークスペースへ移すか、登録を解除してから削除してください。`;
}
export type WorkspaceTarget = z.infer<typeof workspaceTargetSchema>;

export const workspaceNotFound = {
  code: "not_found" as const,
  message: "ワークスペースが見つかりません。選び直してください。",
};
