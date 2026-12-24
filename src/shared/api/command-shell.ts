import { z } from "zod";

export const maxShellCommandBytes = 64 * 1024;
export const maxShellCompletionBytes = 64 * 1024;
export const maxCommandShellOutput = 100_000;
export const emptyShellCommandMessage = "実行するコマンドを入れてください";
export const longShellCommandMessage = "コマンドが長すぎます。64 KiB までです";
export const lineShellCommandMessage = "コマンドに改行と NUL は書けません。";
export const emptyShellCompletionMessage = "補完する文を入れてください";
export const longShellCompletionMessage = "補完する文が長すぎます。64 KiB までです";
export const lineShellCompletionMessage = "補完する文に改行と NUL は書けません。";
export const commandShellOutputTooLong = "出力が多すぎます。出力を絞って実行してください";
export const commandShellUnreadable = "テキストで出力するコマンドを使ってください";

export type CommandShellTarget = {
  projectId: string | null;
  conversationId: string | null;
  worktreeId: string | null;
};

const size = {
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(1).max(200),
};
const entityId = z.string().min(1);
const targetShape = {
  projectId: entityId.nullable(),
  conversationId: entityId.nullable(),
  worktreeId: entityId.nullable(),
};

export const commandShellRunSchema = z
  .object({
    type: z.literal("run"),
    ...targetShape,
    command: z.string(),
    ...size,
  })
  .strict()
  .refine(
    ({ projectId, conversationId, worktreeId }) =>
      projectId !== null || (conversationId === null && worktreeId === null),
    { message: "プロジェクトを渡さないときは、worktree と会話も渡せません" },
  );
export type CommandShellRun = z.infer<typeof commandShellRunSchema>;

export const commandShellInputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("resize"), ...size }).strict(),
  z.object({ type: z.literal("interrupt") }).strict(),
]);
export type CommandShellInput = z.infer<typeof commandShellInputSchema>;

export const commandShellOutputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("started"), shell: z.string(), cwd: z.string() }),
  z.object({ type: z.literal("output"), data: z.string() }),
  z.object({
    type: z.literal("exit"),
    code: z.number().int(),
    signal: z.number().int().nullable(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.enum(["invalid_input", "not_found", "conflict", "internal"]),
    message: z.string(),
  }),
]);
export type CommandShellOutput = z.infer<typeof commandShellOutputSchema>;

const optionalTargetId = entityId
  .nullable()
  .optional()
  .transform((value) => value ?? null);
export const shellCompleteRequestSchema = z
  .object({
    projectId: optionalTargetId,
    conversationId: optionalTargetId,
    worktreeId: optionalTargetId,
    text: z.string(),
  })
  .strict()
  .refine(
    ({ projectId, conversationId, worktreeId }) =>
      projectId !== null || (conversationId === null && worktreeId === null),
    { message: "プロジェクトを渡さないときは、worktree と会話も渡せません" },
  );
export type ShellCompleteRequest = z.infer<typeof shellCompleteRequestSchema>;

export const shellCompletionCandidateSchema = z.object({
  text: z.string(),
  directory: z.boolean(),
});
export type ShellCompletionCandidate = z.infer<typeof shellCompletionCandidateSchema>;

export const shellCompleteSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("listed"),
    candidates: z.array(shellCompletionCandidateSchema),
    truncated: z.boolean(),
  }),
  z.object({
    status: z.literal("unavailable"),
    reason: z.enum(["not_zsh", "timeout", "exited", "startup_failed"]),
  }),
]);
export type ShellComplete = z.infer<typeof shellCompleteSchema>;

export const shellCommandsSchema = z.object({
  names: z.array(z.string()),
  truncated: z.boolean(),
});
export type ShellCommands = z.infer<typeof shellCommandsSchema>;

export const shellDirectoryEntrySchema = z.object({
  name: z.string(),
  directory: z.boolean(),
});
export const shellDirectorySchema = z.object({
  entries: z.array(shellDirectoryEntrySchema),
  truncated: z.boolean(),
  status: z.enum(["listed", "missing", "unreadable"]),
});
export type ShellDirectory = z.infer<typeof shellDirectorySchema>;
export type ShellDirectoryEntry = z.infer<typeof shellDirectoryEntrySchema>;

const signalNames: Record<number, string> = {
  1: "SIGHUP",
  2: "SIGINT",
  3: "SIGQUIT",
  4: "SIGILL",
  5: "SIGTRAP",
  6: "SIGABRT",
  8: "SIGFPE",
  9: "SIGKILL",
  11: "SIGSEGV",
  13: "SIGPIPE",
  14: "SIGALRM",
  15: "SIGTERM",
};

export function signalName(signal: number): string {
  return signalNames[signal] ?? `SIG${signal}`;
}
