import { describe, expect, it } from "vite-plus/test";
import { ScriptedGit } from "../../../../test/scripted-git";
import { createImplementationGit } from "./implementation-git";

const rev = "a".repeat(40);
const sha = "b".repeat(40);

describe("実装の起点とファイルを読む Git のアダプタ", () => {
  it.each([
    { label: "通常ファイル", mode: "100644", type: "blob", expected: true },
    { label: "実行できる通常ファイル", mode: "100755", type: "blob", expected: true },
    { label: "ディレクトリ", mode: "040000", type: "tree", expected: false },
    { label: "シンボリックリンク", mode: "120000", type: "blob", expected: false },
  ])(
    "ls-tree が $label を返すとき、通常ファイルかの判定は $expected になる",
    async ({ mode, type, expected }) => {
      const git = new ScriptedGit([
        {
          match: /^ls-tree -z /,
          stdout: `${mode} ${type} ${sha}\tdocs/design/booking.md\0`,
        },
      ]);
      const result = await createImplementationGit(git).regularFileAt(
        "/repo",
        rev,
        "docs/design/booking.md",
      );
      expect(result._unsafeUnwrap()).toBe(expected);
      expect(git.calls).toEqual([
        {
          args: ["ls-tree", "-z", rev, "--", "docs/design/booking.md"],
          cwd: "/repo",
        },
      ]);
    },
  );

  it.each([
    ["複数", `100644 blob ${sha}\tone.md\0${sha}\ttwo.md\0`],
    ["0 件", ""],
  ] as const)("ls-tree が %s を返すとき、通常ファイルとみなさない", async (_name, stdout) => {
    const git = new ScriptedGit([{ match: /^ls-tree -z /, stdout }]);
    const result = await createImplementationGit(git).regularFileAt(
      "/repo",
      rev,
      "docs/design/booking.md",
    );
    expect(result._unsafeUnwrap()).toBe(false);
  });

  it("ls-tree が失敗したら、stderr の fatal の行を理由にして失敗を返す", async () => {
    const git = new ScriptedGit([
      {
        match: /^ls-tree -z /,
        stderr: `fatal: bad revision '${rev}'\n続き\n`,
        exitCode: 128,
      },
    ]);
    const result = await createImplementationGit(git).regularFileAt(
      "/repo",
      rev,
      "docs/design/booking.md",
    );
    expect(result._unsafeUnwrapErr()).toEqual({ message: `fatal: bad revision '${rev}'` });
  });

  it("cat-file -p で指定の版のファイルの内容を読む", async () => {
    const git = new ScriptedGit([
      {
        match: /^ls-tree -z /,
        stdout: `100644 blob ${sha}\tdocs/design/booking.md\0`,
      },
      { match: /^cat-file -p /, stdout: "# 予約\n" },
    ]);
    const result = await createImplementationGit(git).readFileAt(
      "/repo",
      rev,
      "docs/design/booking.md",
    );
    expect(result._unsafeUnwrap()).toBe("# 予約\n");
    expect(git.calls.map(({ args }) => args)).toEqual([
      ["ls-tree", "-z", rev, "--", "docs/design/booking.md"],
      ["cat-file", "-p", `${rev}:docs/design/booking.md`],
    ]);
  });

  it("通常ファイルでなければ cat-file を呼ばず null を返す", async () => {
    const git = new ScriptedGit([
      { match: /^ls-tree -z /, stdout: `120000 blob ${sha}\tdocs/design/link.md\0` },
    ]);
    const result = await createImplementationGit(git).readFileAt(
      "/repo",
      rev,
      "docs/design/link.md",
    );
    expect(result._unsafeUnwrap()).toBeNull();
    expect(git.calls).toHaveLength(1);
  });

  it("cat-file が失敗したら、stderr の fatal の行を理由にして失敗を返す", async () => {
    const git = new ScriptedGit([
      {
        match: /^ls-tree -z /,
        stdout: `100644 blob ${sha}\tdocs/design/booking.md\0`,
      },
      {
        match: /^cat-file -p /,
        stderr: "fatal: not a valid object name\n",
        exitCode: 128,
      },
    ]);
    const result = await createImplementationGit(git).readFileAt(
      "/repo",
      rev,
      "docs/design/booking.md",
    );
    expect(result._unsafeUnwrapErr()).toEqual({ message: "fatal: not a valid object name" });
  });

  it("rev-parse --verify --quiet がコミットを見つけたら、前後の空白を除いた ID を返す", async () => {
    const git = new ScriptedGit([{ match: /^rev-parse --verify --quiet /, stdout: ` ${sha} \n` }]);
    const result = await createImplementationGit(git).resolveCommit("/repo", rev);
    expect(result._unsafeUnwrap()).toBe(sha);
    expect(git.calls.map(({ args }) => args)).toEqual([
      ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`],
    ]);
  });

  it("rev-parse --verify --quiet が終了コード 1 なら null を返す", async () => {
    const git = new ScriptedGit([{ match: /^rev-parse --verify --quiet /, exitCode: 1 }]);
    const result = await createImplementationGit(git).resolveCommit("/repo", rev);
    expect(result._unsafeUnwrap()).toBeNull();
  });

  it("rev-parse --verify --quiet がその他の終了コードなら、stderr の 1 行目を理由にして失敗を返す", async () => {
    const git = new ScriptedGit([
      {
        match: /^rev-parse --verify --quiet /,
        stderr: "fatal: bad object\n続き\n",
        exitCode: 128,
      },
    ]);
    const result = await createImplementationGit(git).resolveCommit("/repo", rev);
    expect(result._unsafeUnwrapErr()).toEqual({ message: "fatal: bad object" });
  });

  it("merge-base --is-ancestor が終了コード 0 なら true を返す", async () => {
    const git = new ScriptedGit([{ match: /^merge-base --is-ancestor /, exitCode: 0 }]);
    const result = await createImplementationGit(git).isAncestor("/repo", rev, sha);
    expect(result._unsafeUnwrap()).toBe(true);
    expect(git.calls.map(({ args }) => args)).toEqual([["merge-base", "--is-ancestor", rev, sha]]);
  });

  it("merge-base --is-ancestor が終了コード 1 なら false を返す", async () => {
    const git = new ScriptedGit([{ match: /^merge-base --is-ancestor /, exitCode: 1 }]);
    const result = await createImplementationGit(git).isAncestor("/repo", rev, sha);
    expect(result._unsafeUnwrap()).toBe(false);
  });

  it("merge-base --is-ancestor がその他の終了コードなら、stderr の 1 行目を理由にして失敗を返す", async () => {
    const git = new ScriptedGit([
      {
        match: /^merge-base --is-ancestor /,
        stderr: "fatal: Not a valid commit name\n",
        exitCode: 128,
      },
    ]);
    const result = await createImplementationGit(git).isAncestor("/repo", rev, sha);
    expect(result._unsafeUnwrapErr()).toEqual({ message: "fatal: Not a valid commit name" });
  });

  it("status は --no-optional-locks と --untracked-files=all で未コミットの変更をファイル単位に数える", async () => {
    const git = new ScriptedGit([
      {
        match: /^--no-optional-locks status --porcelain=v1 -z --untracked-files=all$/,
        stdout: "?? newdir/a.txt\0?? newdir/b.txt\0",
      },
    ]);
    const result = await createImplementationGit(git).status(
      { id: "p", path: "/repo", defaultBranch: "main" },
      { path: "/repo/wt", branch: "feature", head: sha, locked: null },
    );
    expect({ result: result._unsafeUnwrap(), cwd: git.calls[0]?.cwd }).toEqual({
      result: { uncommittedCount: 2 },
      cwd: "/repo/wt",
    });
    expect(git.calls.map(({ args }) => args)).toEqual([
      ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"],
    ]);
  });
});
