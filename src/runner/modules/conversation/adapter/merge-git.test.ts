import { describe, expect, it } from "vite-plus/test";
import { ScriptedGit } from "../../../../test/scripted-git";
import { createMergeGit } from "./merge-git";

describe("マージのコミットのメッセージ", () => {
  it("取り込むコミットのうち merge のコミットのメッセージは含めない", async () => {
    const git = new ScriptedGit([
      { match: /^log --reverse --no-merges --format=%B /, stdout: "最初の変更\n" },
    ]);
    const result = await createMergeGit(git).commitMessage("/repo", "a", "b");
    expect(result._unsafeUnwrap()).toBe("最初の変更");
    expect(git.calls[0]!.args).toEqual(["log", "--reverse", "--no-merges", "--format=%B", "a..b"]);
  });
});

describe("既定ブランチの一時的な worktree", () => {
  it("既定ブランチの名前で作った一時的な worktree が別のブランチを checkout していたら、片付けて失敗を返す", async () => {
    const git = new ScriptedGit([
      { match: /^worktree add /, stdout: "" },
      { match: /^symbolic-ref --quiet HEAD$/, stdout: "refs/heads/feature\n" },
      { match: /^worktree remove --force /, stdout: "" },
    ]);
    const result = await createMergeGit(git).createTemporaryWorktree("/repo", "main");
    expect(result._unsafeUnwrapErr()).toBe(
      "一時的な worktree が既定ブランチ main を checkout していません。",
    );
    expect(git.calls.map(({ args }) => [args[0], args[1]])).toEqual([
      ["worktree", "add"],
      ["symbolic-ref", "--quiet"],
      ["worktree", "remove"],
    ]);
    expect(git.calls[0]!.args.slice(2)).toEqual([expect.any(String), "main"]);
    expect(git.calls[2]!.args.slice(2)).toEqual(["--force", git.calls[0]!.args[2]]);
  });
});
