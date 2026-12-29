import type { EndedWorktree } from "../../../shared/lifecycle";
import type { EndOperation } from "./end-flow";

export function endingMessage(
  operation: EndOperation,
  title: string,
  worktree: EndedWorktree | null,
): string {
  const reopen = "一覧の完了のカラムから開けます";
  const done =
    operation === "complete" ? `${title} を完了にしました。` : `${title} を取り下げました。`;
  switch (worktree?.result) {
    case "removed": {
      const kept = worktree.keptBranch
        ? `ブランチ ${worktree.keptBranch.name} は残しました: ${worktree.keptBranch.message}。`
        : "";
      const ended = operation === "complete" ? `${title} を完了にし` : `${title} を取り下げ`;
      return `${ended}、worktree ${worktree.name} を消しました。${kept}${reopen}`;
    }
    case "blocked":
      return `${done}worktree ${worktree.name} は残しました: ${worktree.message}`;
    case "unknown":
      return `${done}worktree ${worktree.name} を消せるか確かめられなかったので残しました`;
    default:
      return `${done}${reopen}`;
  }
}
