export type EndWorktreeTarget =
  | { kind: "complete"; conversationId: string; background: boolean }
  | { kind: "withdraw"; conversationId: string; background: boolean }
  | {
      kind: "delete";
      conversationId: string;
      worktreeId: string | null;
      background: boolean;
    };
