export type WorktreeConflict = {
  code: "conflict";
  message: string;
  details: {
    reason: "main" | "running" | "locked" | "uncommitted" | "unpushed";
    count: number;
    sample: string[];
  };
};
export type WorktreeSafetyInput = {
  main: boolean;
  conversations: { title: string | null; runState: string }[];
  locked: string | null;
  uncommittedCount: number;
  uncommittedSample: string[];
  unpushedCount: number;
};

export function worktreeSafety(input: WorktreeSafetyInput): {
  allowed: boolean;
  conflict: WorktreeConflict | null;
} {
  const reject = (
    reason: WorktreeConflict["details"]["reason"],
    message: string,
    count = 0,
    sample: string[] = [],
  ) => ({
    allowed: false,
    conflict: { code: "conflict" as const, message, details: { reason, count, sample } },
  });
  if (input.main) return reject("main", "プロジェクトのディレクトリは消せません");
  const running = input.conversations.find((conversation) =>
    ["working", "waiting_answer", "waiting_permission"].includes(conversation.runState),
  );
  if (running)
    return reject(
      "running",
      `会話: ${running.title ?? "無題"} の AI が動いています。止めてから消してください`,
    );
  if (input.locked !== null)
    return reject("locked", `この worktree はロックされています: ${input.locked}`);
  if (input.uncommittedCount > 0) {
    const rest = input.uncommittedCount > 1 ? ` ほか ${input.uncommittedCount - 1} 件` : "";
    return reject(
      "uncommitted",
      `未コミットの変更があるため消していません (${input.uncommittedSample[0]}${rest})`,
      input.uncommittedCount,
      input.uncommittedSample,
    );
  }
  if (input.unpushedCount > 0)
    return reject("unpushed", "未 push のコミットがあるため消していません", input.unpushedCount);
  return { allowed: true, conflict: null };
}

export type BranchRemovalInput = {
  branchCreated: boolean;
  tip: string | null;
  openedElsewhere: boolean;
  unpushedCount: number;
};
export type BranchRemovalDecision =
  | { action: "none" }
  | { action: "keep"; message: string }
  | { action: "delete"; tip: string };

export const BRANCH_CHANGED_MESSAGE = "確かめているあいだにブランチが変わったため残しました";
export const branchDeleteFailedMessage = (line: string) => `ブランチを消せませんでした: ${line}`;

export function branchRemoval(input: BranchRemovalInput): BranchRemovalDecision {
  if (!input.branchCreated || input.tip === null) return { action: "none" };
  if (input.openedElsewhere)
    return { action: "keep", message: "ほかの worktree で開いているため残しました" };
  if (input.unpushedCount > 0)
    return { action: "keep", message: "未 push のコミットがあるため残しました" };
  return { action: "delete", tip: input.tip };
}
