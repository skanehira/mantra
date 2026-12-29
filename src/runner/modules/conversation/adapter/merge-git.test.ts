import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { ScriptedGit } from "../../../../test/scripted-git";
import { createMergeGit, outputSummary, withoutAppBin } from "./merge-git";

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

describe("依存の定義と依存の導入", () => {
  it("依存の定義の差分は、依存の定義のファイルだけを対象にした git diff で確かめる", async () => {
    const git = new ScriptedGit([
      {
        match:
          /^diff --name-only a b -- package\.json pnpm-lock\.yaml pnpm-workspace\.yaml patches$/,
        stdout: "package.json\n",
      },
    ]);
    const result = await createMergeGit(git).dependencyDefinitionsChanged("/repo", "a", "b");
    expect(result._unsafeUnwrap()).toBe(true);
    expect(git.calls[0]!.args).toEqual([
      "diff",
      "--name-only",
      "a",
      "b",
      "--",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "patches",
    ]);
  });

  it("依存の定義の差分の出力が空なら、変わっていないと返す", async () => {
    const git = new ScriptedGit([{ match: /^diff --name-only /, stdout: "\n" }]);
    expect(
      (await createMergeGit(git).dependencyDefinitionsChanged("/repo", "a", "b"))._unsafeUnwrap(),
    ).toBe(false);
  });

  it("依存の定義の差分の確認が失敗したら、その理由を返す", async () => {
    const git = new ScriptedGit([
      { match: /^diff --name-only /, stderr: "fatal: bad revision\n", exitCode: 128 },
    ]);
    expect(
      (
        await createMergeGit(git).dependencyDefinitionsChanged("/repo", "a", "b")
      )._unsafeUnwrapErr(),
    ).toBe("fatal: bad revision");
  });

  it("package.json と node_modules の有無を確かめる", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mantra-merge-deps-"));
    try {
      const port = createMergeGit(new ScriptedGit([]));
      expect(await port.hasPackageJson(dir)).toBe(false);
      expect(await port.hasNodeModules(dir)).toBe(false);
      await writeFile(join(dir, "package.json"), "{}\n");
      await mkdir(join(dir, "node_modules"));
      expect(await port.hasPackageJson(dir)).toBe(true);
      expect(await port.hasNodeModules(dir)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("vp install --frozen-lockfile を作業場所で実行し、失敗したら出力の要点を返す", async () => {
    const calls: { command: string; args: string[]; cwd: string }[] = [];
    const port = createMergeGit(new ScriptedGit([]), {
      run: async (command, args, options) => {
        calls.push({ command, args, cwd: options.cwd });
        return { stdout: "", stderr: "ERR_PNPM_OUTDATED_LOCKFILE\n", exitCode: 1 };
      },
    });
    const result = await port.installDependencies("/repo");
    expect(result._unsafeUnwrapErr()).toBe("ERR_PNPM_OUTDATED_LOCKFILE");
    expect(calls).toEqual([
      { command: "vp", args: ["install", "--frozen-lockfile"], cwd: "/repo" },
    ]);
  });

  it("vp install の出力が空なら、終了コードを返す", async () => {
    const port = createMergeGit(new ScriptedGit([]), {
      run: async () => ({ stdout: "", stderr: "", exitCode: 2 }),
    });
    expect((await port.installDependencies("/repo"))._unsafeUnwrapErr()).toBe(
      "vp install が終了コード 2 で終わりました。",
    );
  });
});

describe("push の失敗の文", () => {
  it("push を作業場所で実行し、フックの出力を返して git の error 行は除く", async () => {
    const git = new ScriptedGit([
      {
        match: /^push origin abc:refs\/heads\/main$/,
        stderr: "TS2307: Cannot find module 'diff'\nerror: failed to push some refs to 'origin'\n",
        exitCode: 1,
      },
    ]);
    const result = await createMergeGit(git).pushDefaultBranch("/worktree", "main", "abc");
    expect(result._unsafeUnwrapErr()).toBe("TS2307: Cannot find module 'diff'");
    expect(git.calls[0]!.cwd).toBe("/worktree");
  });

  it("出力の要点は末尾 20 行に切り、切ったときは先頭に … を付ける", async () => {
    const lines = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`);
    const git = new ScriptedGit([
      {
        match: /^push origin /,
        stderr: `${lines.join("\n")}\nerror: failed to push some refs to 'origin'\n`,
        exitCode: 1,
      },
    ]);
    const result = await createMergeGit(git).pushDefaultBranch("/worktree", "main", "abc");
    expect(result._unsafeUnwrapErr()).toBe(`…${lines.slice(5).join(" / ")}`);
  });

  it("標準エラーが空白だけなら標準出力の要点を使う", () => {
    expect(outputSummary({ stderr: "\n \n", stdout: "out line\n" })).toBe("out line");
  });

  it("出力の要点は末尾 2,000 文字に切る", () => {
    const text = `${"a".repeat(100)}${"b".repeat(2100)}`;
    const summary = outputSummary({ stderr: text, stdout: "" });
    expect(summary.startsWith("…")).toBe(true);
    expect(Array.from(summary.slice(1)).length).toBe(2000);
    expect(summary.endsWith("b".repeat(2100).slice(-2000))).toBe(true);
  });

  it("push の出力が空なら、空の文を返す", async () => {
    const git = new ScriptedGit([
      {
        match: /^push origin /,
        stderr: "error: failed to push some refs to 'origin'\n",
        exitCode: 1,
      },
    ]);
    expect(
      (await createMergeGit(git).pushDefaultBranch("/worktree", "main", "abc"))._unsafeUnwrapErr(),
    ).toBe("");
  });
});

describe("vp を動かすときの PATH", () => {
  it("PATH からアプリの node_modules/.bin だけを外し、ほかの入口の順を保つ", () => {
    const path = ["/usr/bin", "/app/node_modules/.bin", "/bin"].join(delimiter);
    expect(withoutAppBin(path, "/app/node_modules/.bin")).toBe(
      ["/usr/bin", "/bin"].join(delimiter),
    );
  });

  it("PATH にアプリの node_modules/.bin が無いときは、そのまま返す", () => {
    const path = ["/usr/bin", "/bin"].join(delimiter);
    expect(withoutAppBin(path, "/app/node_modules/.bin")).toBe(path);
  });

  it("アプリの node_modules/.bin が無いときは、PATH をそのまま返す", () => {
    const path = ["/usr/bin", "/bin"].join(delimiter);
    expect(withoutAppBin(path, undefined)).toBe(path);
  });

  it("PATH が無いときは undefined を返す", () => {
    expect(withoutAppBin(undefined, "/app/node_modules/.bin")).toBeUndefined();
  });
});
