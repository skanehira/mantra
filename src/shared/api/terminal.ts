import { z } from "zod";

const size = {
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(1).max(200),
};

const entityId = z.string().min(1);
export const openTerminalSchema = z
  .object({
    projectId: entityId.nullable(),
    worktreeId: entityId.nullable(),
    conversationId: entityId.nullable(),
    ...size,
  })
  .refine(
    ({ projectId, worktreeId, conversationId }) =>
      projectId !== null || (worktreeId === null && conversationId === null),
    { message: "プロジェクトを渡さないときは、worktree と会話も渡せません" },
  );
export type OpenTerminalInput = z.infer<typeof openTerminalSchema>;

export const terminalOpenedSchema = z.object({
  id: entityId,
  cwd: z.string(),
  label: z.string(),
  conversationId: entityId.nullable(),
  reused: z.boolean(),
});
export type TerminalOpened = z.infer<typeof terminalOpenedSchema>;

export const terminalInputFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input"), data: z.string() }),
  z.object({ type: z.literal("resize"), ...size }),
]);

export const promptShellInputSchema = z.discriminatedUnion("type", [
  terminalInputFrameSchema.options[0].strict(),
  terminalInputFrameSchema.options[1].strict(),
]);

const outputFrames = [
  z.object({ type: z.literal("output"), data: z.string() }),
  z.object({
    type: z.literal("exit"),
    code: z.number().int(),
    signal: z.number().int().nullable(),
  }),
] as const;
export const terminalOutputFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), data: z.string(), ...size }),
  ...outputFrames,
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type TerminalOutputFrame = z.infer<typeof terminalOutputFrameSchema>;

export const TERMINAL_INPUT_BYTES = 64 * 1024;

export type PromptShellTarget = Pick<
  OpenTerminalInput,
  "projectId" | "conversationId" | "worktreeId"
>;
export const promptShellOpenSchema = openTerminalSchema
  .safeExtend({ type: z.literal("open") })
  .strict()
  .refine(({ conversationId, worktreeId }) => conversationId === null || worktreeId === null);
export const promptShellOutputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("opened"), cwd: z.string(), shell: z.string() }),
  ...outputFrames,
  z.object({
    type: z.literal("error"),
    code: z.enum(["invalid_input", "not_found", "conflict", "internal"]),
    message: z.string(),
  }),
]);
export type PromptShellOutput = z.infer<typeof promptShellOutputSchema>;
