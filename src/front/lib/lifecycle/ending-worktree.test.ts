import { describe, expect, it } from "vite-plus/test";
import type { EndedWorktree } from "../../../shared/lifecycle";
import { endingMessage } from "./ending-worktree";

const title = "在庫の設計";
const worktree = (
  result: EndedWorktree["result"],
  values: Partial<EndedWorktree> = {},
): EndedWorktree => ({
  name: "chat-20261206-2229",
  result,
  message: null,
  keptBranch: null,
  ...values,
});

describe("終了したあとのメッセージ", () => {
  it.each([
    {
      operation: "complete" as const,
      worktree: worktree("removed"),
      expected:
        "在庫の設計 を完了にし、worktree chat-20261206-2229 を消しました。一覧の完了のカラムから開けます",
    },
    {
      operation: "withdraw" as const,
      worktree: worktree("removed"),
      expected:
        "在庫の設計 を取り下げ、worktree chat-20261206-2229 を消しました。一覧の完了のカラムから開けます",
    },
    {
      operation: "complete" as const,
      worktree: worktree("removed", {
        keptBranch: {
          name: "chat-20261206-2229",
          message: "マージされていない変更があるため残しました",
        },
      }),
      expected:
        "在庫の設計 を完了にし、worktree chat-20261206-2229 を消しました。ブランチ chat-20261206-2229 は残しました: マージされていない変更があるため残しました。一覧の完了のカラムから開けます",
    },
    {
      operation: "withdraw" as const,
      worktree: worktree("removed", {
        keptBranch: {
          name: "chat-20261206-2229",
          message: "取り下げではブランチを残します",
        },
      }),
      expected:
        "在庫の設計 を取り下げ、worktree chat-20261206-2229 を消しました。ブランチ chat-20261206-2229 は残しました: 取り下げではブランチを残します。一覧の完了のカラムから開けます",
    },
    {
      operation: "complete" as const,
      worktree: worktree("blocked", {
        message: "未コミットの変更があるため消していません (src/a.ts)",
      }),
      expected:
        "在庫の設計 を完了にしました。worktree chat-20261206-2229 は残しました: 未コミットの変更があるため消していません (src/a.ts)",
    },
    {
      operation: "withdraw" as const,
      worktree: worktree("blocked", {
        message: "未 push のコミットがあるため消していません",
      }),
      expected:
        "在庫の設計 を取り下げました。worktree chat-20261206-2229 は残しました: 未 push のコミットがあるため消していません",
    },
    {
      operation: "complete" as const,
      worktree: worktree("unknown"),
      expected:
        "在庫の設計 を完了にしました。worktree chat-20261206-2229 を消せるか確かめられなかったので残しました",
    },
    {
      operation: "withdraw" as const,
      worktree: worktree("unknown"),
      expected:
        "在庫の設計 を取り下げました。worktree chat-20261206-2229 を消せるか確かめられなかったので残しました",
    },
    {
      operation: "complete" as const,
      worktree: worktree("shared"),
      expected: "在庫の設計 を完了にしました。一覧の完了のカラムから開けます",
    },
    {
      operation: "withdraw" as const,
      worktree: worktree("shared"),
      expected: "在庫の設計 を取り下げました。一覧の完了のカラムから開けます",
    },
    {
      operation: "complete" as const,
      worktree: null,
      expected: "在庫の設計 を完了にしました。一覧の完了のカラムから開けます",
    },
    {
      operation: "withdraw" as const,
      worktree: null,
      expected: "在庫の設計 を取り下げました。一覧の完了のカラムから開けます",
    },
  ])("$operation で $worktree.result のときの文を返す", ({ operation, worktree, expected }) => {
    expect(endingMessage(operation, title, worktree)).toBe(expected);
  });
});
