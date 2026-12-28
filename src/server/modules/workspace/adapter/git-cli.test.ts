import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClosingGitCli } from "../../conversation/adapter/closing-git-cli";
import {
  createGitCli as serverGit,
  createProjectGit,
  createWorktreeGit,
} from "../../../../shared/workspace/git-cli";
describe("画面のサーバーの git のアダプタ (本物の git)", () => {
  let root: string;
  const run = (cwd: string, args: string[], date?: string) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        ...(date
          ? { env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }
          : {}),
      },
    ).trim();
  const tryRun = (cwd: string, args: string[]) => {
    try {
      return run(cwd, args);
    } catch {
      return null;
    }
  };
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "mantra-server-git-")));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("ブランチの有無は、手元のブランチと origin のブランチを、コミットを指す参照として確かめる", async () => {
    const remote = join(root, "remote.git");
    const project = join(root, "project");
    const publisher = join(root, "publisher");
    run(root, ["init", "-q", "--bare", "-b", "main", remote]);
    run(root, ["clone", "-q", remote, publisher]);
    run(publisher, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(publisher, ["push", "-q", "origin", "main", "main:refs/heads/remote-only"]);
    run(root, ["clone", "-q", remote, project]);
    const projectGit = createProjectGit(serverGit());

    const found = {
      local: await projectGit.hasBranch(project, "main"),
      remote: await projectGit.hasBranch(project, "remote-only"),
      missing: await projectGit.hasBranch(project, "missing"),
    };

    expect(found).toEqual({ local: true, remote: true, missing: false });
  });

  it("fetch は origin の既定ブランチを取り込み、リモートの追跡ブランチを進める", async () => {
    const remote = join(root, "remote.git");
    const project = join(root, "project");
    const publisher = join(root, "publisher");
    run(root, ["init", "-q", "--bare", "-b", "main", remote]);
    run(root, ["clone", "-q", remote, project]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["push", "-q", "origin", "main"]);
    run(root, ["clone", "-q", remote, publisher]);
    run(publisher, ["commit", "-q", "--allow-empty", "-m", "remote only"]);
    run(publisher, ["push", "-q", "origin", "main"]);

    const fetched = await createWorktreeGit(serverGit()).fetch(project, "main");

    expect({
      fetched: fetched.isOk(),
      tracking: run(project, ["rev-parse", "refs/remotes/origin/main"]),
    }).toEqual({ fetched: true, tracking: run(publisher, ["rev-parse", "HEAD"]) });
  });

  it("打ち切りの指定がすでに打ち切られていれば、fetch は取り込まずに失敗を返す", async () => {
    const remote = join(root, "remote.git");
    const project = join(root, "project");
    const publisher = join(root, "publisher");
    run(root, ["init", "-q", "--bare", "-b", "main", remote]);
    run(root, ["clone", "-q", remote, project]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["push", "-q", "origin", "main"]);
    run(root, ["clone", "-q", remote, publisher]);
    run(publisher, ["commit", "-q", "--allow-empty", "-m", "remote only"]);
    run(publisher, ["push", "-q", "origin", "main"]);
    const before = run(project, ["rev-parse", "refs/remotes/origin/main"]);

    const fetched = await createWorktreeGit(serverGit()).fetch(
      project,
      "main",
      AbortSignal.abort(),
    );

    expect({
      failed: fetched.isErr(),
      tracking: run(project, ["rev-parse", "refs/remotes/origin/main"]),
    }).toEqual({ failed: true, tracking: before });
  });

  it("ブランチの先端の未 push は、プロジェクトの HEAD ではなく渡した先端から数える", async () => {
    const project = join(root, "project");
    run(root, ["init", "-q", "-b", "main", project]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["switch", "-qc", "work"]);
    writeFileSync(join(project, "work.txt"), "作業\n");
    run(project, ["add", "work.txt"]);
    run(project, ["commit", "-q", "-m", "work"]);
    const tip = run(project, ["rev-parse", "HEAD"]);
    run(project, ["switch", "-q", "main"]);

    const counted = await createWorktreeGit(serverGit()).unpushedAt(
      { id: "p", path: project, defaultBranch: "main" },
      tip,
    );

    expect(counted._unsafeUnwrap()).toBe(1);
  });

  it("merge 済み PR の head_commit とその祖先は未 push に数えない", async () => {
    const project = join(root, "project");
    const tree = join(root, "tree");
    run(root, ["init", "-q", "-b", "main", project]);
    writeFileSync(join(project, "a.txt"), "base\n");
    run(project, ["add", "a.txt"]);
    run(project, ["commit", "-q", "-m", "base"]);
    run(project, ["worktree", "add", "-q", "-b", "work", tree]);
    writeFileSync(join(tree, "a.txt"), "base\nwork-1\n");
    run(tree, ["add", "a.txt"]);
    run(tree, ["commit", "-q", "-m", "work-1"]);
    const mergedHead = run(tree, ["rev-parse", "HEAD"]);
    writeFileSync(join(tree, "a.txt"), "base\nwork-1\nwork-2\n");
    run(tree, ["add", "a.txt"]);
    run(tree, ["commit", "-q", "-m", "work-2"]);
    const tip = run(tree, ["rev-parse", "HEAD"]);
    const git = createWorktreeGit(serverGit());

    const withoutMerged = await git.unpushedAt(
      { id: "p", path: project, defaultBranch: "main" },
      tip,
    );
    const withMerged = await git.unpushedAt(
      { id: "p", path: project, defaultBranch: "main" },
      tip,
      [mergedHead],
    );
    const status = await git.status(
      { id: "p", path: project, defaultBranch: "main" },
      { path: tree, head: tip, branch: "work", locked: null },
      [mergedHead],
    );

    expect({
      withoutMerged: withoutMerged._unsafeUnwrap(),
      withMerged: withMerged._unsafeUnwrap(),
      status: status._unsafeUnwrap().unpushedCount,
    }).toEqual({ withoutMerged: 2, withMerged: 1, status: 1 });
  });

  it("ブランチは読んだ先端を条件に消し、ブランチの設定も消す。先端が変わっていれば消さずに変わったと返す", async () => {
    const project = join(root, "project");
    run(root, ["init", "-q", "-b", "main", project]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    const base = run(project, ["rev-parse", "HEAD"]);
    run(project, ["branch", "done"]);
    run(project, ["config", "branch.done.remote", "origin"]);
    run(project, ["branch", "moved"]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "next"]);
    run(project, ["update-ref", "refs/heads/moved", "HEAD"]);
    const git = createWorktreeGit(serverGit());

    const results = {
      tip: (await git.branchTip(project, "done"))._unsafeUnwrap(),
      deleted: (await git.deleteBranch(project, "done", base)).isOk(),
      afterDelete: (await git.branchTip(project, "done"))._unsafeUnwrap(),
      config: run(project, ["config", "--local", "--list"])
        .split("\n")
        .filter((line) => line.startsWith("branch.")),
      moved: (await git.deleteBranch(project, "moved", base))._unsafeUnwrapErr().changed,
      movedTip: (await git.branchTip(project, "moved"))._unsafeUnwrap(),
    };

    expect(results).toEqual({
      tip: base,
      deleted: true,
      afterDelete: null,
      config: [],
      moved: true,
      movedTip: run(project, ["rev-parse", "HEAD"]),
    });
  });

  it("リモートのブランチの有無は、どのリモートの追跡ブランチでも名前が一致するものを探す", async () => {
    const remote = join(root, "remote.git");
    const project = join(root, "project");
    run(root, ["init", "-q", "--bare", "-b", "main", remote]);
    run(root, ["clone", "-q", remote, project]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["push", "-q", "origin", "main", "main:refs/heads/chat-1"]);
    run(project, ["fetch", "-q", "origin"]);
    run(project, ["branch", "local-only"]);
    const git = createWorktreeGit(serverGit());

    const found = {
      remote: (await git.remoteBranchExists(project, "chat-1"))._unsafeUnwrap(),
      localOnly: (await git.remoteBranchExists(project, "local-only"))._unsafeUnwrap(),
    };

    expect(found).toEqual({ remote: true, localOnly: false });
  });

  describe("未 push の数は、変更が既定ブランチに入ったコミットを数えない", () => {
    const edit = (cwd: string, from: string, to: string, message: string) => {
      const path = join(cwd, "a.txt");
      writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
      run(cwd, ["commit", "-q", "-am", message]);
      return run(cwd, ["rev-parse", "HEAD"]);
    };
    const advance = (project: string) => {
      writeFileSync(join(project, "other.txt"), "other\n");
      run(project, ["add", "other.txt"]);
      run(project, ["commit", "-q", "-m", "advance"]);
    };
    const squash = (project: string) => {
      run(project, ["merge", "-q", "--squash", "work"]);
      run(project, ["commit", "-q", "-m", "squash"]);
    };
    const cases: {
      label: string;
      arrange: (project: string, tree: string) => void;
      expected: number;
    }[] = [
      {
        label: "rebase して GitHub の既定ブランチにだけ入れた後に既定ブランチが同じ行を変えた",
        arrange: (project, tree) => {
          const change = edit(tree, "two", "TWO", "change two");
          run(project, ["switch", "-q", "--detach", "main"]);
          advance(project);
          run(project, ["cherry-pick", change]);
          edit(project, "TWO", "2", "change the same line");
          run(project, ["push", "-q", "origin", "HEAD:main"]);
          run(project, ["switch", "-q", "main"]);
        },
        expected: 0,
      },
      {
        label: "2 つのコミットを squash して origin の既定ブランチにだけ入れた",
        arrange: (project, tree) => {
          edit(tree, "two", "TWO", "change two");
          edit(tree, "four", "FOUR", "change four");
          run(project, ["switch", "-q", "--detach", "main"]);
          squash(project);
          run(project, ["push", "-q", "origin", "HEAD:main"]);
          run(project, ["switch", "-q", "main"]);
        },
        expected: 0,
      },
      {
        label: "2 つのコミットを squash して入れた",
        arrange: (project, tree) => {
          edit(tree, "two", "TWO", "change two");
          edit(tree, "four", "FOUR", "change four");
          squash(project);
        },
        expected: 0,
      },
      {
        label:
          "squash した後に既定ブランチが同じ行を変え、既定ブランチの側を残す merge driver を設定している",
        arrange: (project, tree) => {
          edit(tree, "two", "TWO", "change two");
          edit(tree, "four", "FOUR", "change four");
          squash(project);
          edit(project, "TWO", "2", "change the same line");
          run(project, ["config", "merge.keep-default.driver", "true"]);
          writeFileSync(join(project, ".git", "info", "attributes"), "* merge=keep-default\n");
        },
        expected: 2,
      },
      {
        label: "origin の既定ブランチを取得しておらず、入れていない",
        arrange: (project, tree) => {
          edit(tree, "two", "TWO", "change two");
          run(project, ["update-ref", "-d", "refs/remotes/origin/main"]);
        },
        expected: 1,
      },
      {
        label: "2 つのコミットのうち 1 つだけを入れた",
        arrange: (project, tree) => {
          const change = edit(tree, "two", "TWO", "change two");
          edit(tree, "four", "FOUR", "change four");
          advance(project);
          run(project, ["cherry-pick", change]);
        },
        expected: 1,
      },
    ];

    it.for(cases.map((item) => [`${item.label}場合は ${item.expected} 件`, item] as const))(
      "%s",
      async ([, { arrange, expected }]) => {
        const remote = join(root, "remote.git");
        const project = join(root, "project");
        const tree = join(root, "tree");
        run(root, ["init", "-q", "--bare", "-b", "main", remote]);
        run(root, ["init", "-q", "-b", "main", project]);
        writeFileSync(join(project, "a.txt"), "one\ntwo\nthree\nfour\n");
        run(project, ["add", "a.txt"]);
        run(project, ["commit", "-q", "-m", "base"]);
        run(project, ["remote", "add", "origin", remote]);
        run(project, ["push", "-q", "origin", "main"]);
        run(project, ["worktree", "add", "-q", "-b", "work", tree]);
        arrange(project, tree);

        const status = await createWorktreeGit(serverGit()).status(
          { id: "p", path: project, defaultBranch: "main" },
          { path: tree, head: "", branch: "work", locked: null },
          [],
        );

        expect(status._unsafeUnwrap().unpushedCount).toBe(expected);
      },
    );
  });

  it("worktree prune はフォルダの無い worktree の登録を消す", async () => {
    const project = join(root, "project");
    const tree = join(root, "tree");
    run(root, ["init", "-q", "-b", "main", project]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["worktree", "add", "-q", "-b", "tree", tree]);
    rmSync(tree, { recursive: true, force: true });
    const port = createWorktreeGit(serverGit());

    const pruned = await port.prune(project);

    expect({
      pruned: pruned.isOk(),
      listed: (await port.list(project))._unsafeUnwrap().map(({ path }) => path),
    }).toEqual({ pruned: true, listed: [project] });
  });

  it("origin があるかとリモートのブランチの先端を読み、origin が無いときは無いと返す", async () => {
    const remote = join(root, "remote.git");
    const project = join(root, "project");
    const noRemote = join(root, "no-remote");
    run(root, ["init", "-q", "--bare", "-b", "main", remote]);
    run(root, ["init", "-q", "-b", "main", project]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["remote", "add", "origin", remote]);
    run(project, ["push", "-q", "origin", "main"]);
    const tip = run(project, ["rev-parse", "HEAD"]);
    run(project, ["push", "-q", "origin", "main:refs/heads/chat-1"]);
    run(root, ["init", "-q", "-b", "main", noRemote]);
    const git = createWorktreeGit(serverGit());

    const results = {
      withOrigin: (await git.hasOrigin(project))._unsafeUnwrap(),
      withoutOrigin: (await git.hasOrigin(noRemote))._unsafeUnwrap(),
      tip: (await git.remoteBranchTip(project, "chat-1"))._unsafeUnwrap(),
      missing: (await git.remoteBranchTip(project, "missing"))._unsafeUnwrap(),
    };

    expect(results).toEqual({ withOrigin: true, withoutOrigin: false, tip, missing: null });
  });

  it("先端を条件にリモートのブランチを消し、手元の追跡ブランチも消す。先端が違えば消さずに changed を返す", async () => {
    const remote = join(root, "remote.git");
    const project = join(root, "project");
    const other = join(root, "other");
    run(root, ["init", "-q", "--bare", "-b", "main", remote]);
    run(root, ["init", "-q", "-b", "main", project]);
    writeFileSync(join(project, "a.txt"), "base\n");
    run(project, ["add", "a.txt"]);
    run(project, ["commit", "-q", "-m", "base"]);
    run(project, ["remote", "add", "origin", remote]);
    run(project, ["push", "-q", "origin", "main"]);
    run(project, ["push", "-q", "origin", "main:refs/heads/chat-1", "main:refs/heads/chat-2"]);
    run(project, ["fetch", "-q", "origin"]);
    const base = run(project, ["rev-parse", "HEAD"]);
    run(root, ["clone", "-q", remote, other]);
    run(other, ["switch", "-q", "chat-2"]);
    writeFileSync(join(other, "b.txt"), "remote\n");
    run(other, ["add", "b.txt"]);
    run(other, ["commit", "-q", "-m", "remote advance"]);
    run(other, ["push", "-q", "origin", "chat-2"]);
    const advanced = run(other, ["rev-parse", "HEAD"]);
    const git = createWorktreeGit(serverGit());

    const deleted = await git.deleteRemoteBranch(project, "chat-1", base);
    const stale = await git.deleteRemoteBranch(project, "chat-2", base);

    expect({
      deleted: deleted.isOk(),
      chat1: tryRun(remote, ["rev-parse", "--verify", "--quiet", "refs/heads/chat-1"]),
      tracking1: tryRun(project, [
        "rev-parse",
        "--verify",
        "--quiet",
        "refs/remotes/origin/chat-1",
      ]),
      staleChanged: stale._unsafeUnwrapErr().changed,
      chat2: run(remote, ["rev-parse", "refs/heads/chat-2"]),
    }).toEqual({
      deleted: true,
      chat1: null,
      tracking1: null,
      staleChanged: true,
      chat2: advanced,
    });
  });

  it("origin に届かないときは、リモートのブランチの先端を読めない", async () => {
    const project = join(root, "project");
    run(root, ["init", "-q", "-b", "main", project]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["remote", "add", "origin", join(root, "missing.git")]);

    const result = await createWorktreeGit(serverGit()).remoteBranchTip(project, "chat-1");

    expect(result.isErr()).toBe(true);
  });

  it("既定ブランチに入っていないコミットを数え、origin の既定ブランチとマージ済みの PR の先頭に含まれるコミットは数えない", async () => {
    const remote = join(root, "remote.git");
    const project = join(root, "project");
    const tree = join(root, "tree");
    run(root, ["init", "-q", "--bare", "-b", "main", remote]);
    run(root, ["init", "-q", "-b", "main", project]);
    writeFileSync(join(project, "a.txt"), "one\ntwo\n");
    run(project, ["add", "a.txt"]);
    run(project, ["commit", "-q", "-m", "base"]);
    run(project, ["remote", "add", "origin", remote]);
    run(project, ["push", "-q", "origin", "main"]);
    run(project, ["worktree", "add", "-q", "-b", "work", tree]);
    writeFileSync(join(tree, "a.txt"), "one\nTWO\n");
    run(tree, ["commit", "-q", "-am", "work-1"]);
    const first = run(tree, ["rev-parse", "HEAD"]);
    const git = createWorktreeGit(serverGit());
    const projectInfo = { id: "p", path: project, defaultBranch: "main" };
    const before = await git.unmergedAt(projectInfo, first);
    run(project, ["push", "-q", "origin", "work:main"]);
    run(project, ["fetch", "-q", "origin", "main"]);
    const inOriginMain = await git.unmergedAt(projectInfo, first);
    writeFileSync(join(tree, "a.txt"), "one\nTWO\nthree\n");
    run(tree, ["commit", "-q", "-am", "work-2"]);
    const second = run(tree, ["rev-parse", "HEAD"]);
    run(project, ["push", "-q", "origin", "work:other"]);
    run(project, ["fetch", "-q", "origin", "other"]);
    const onlyOtherRemote = await git.unmergedAt(projectInfo, second);
    const mergedHead = await git.unmergedAt(projectInfo, second, [second]);

    expect({
      before: before._unsafeUnwrap(),
      inOriginMain: inOriginMain._unsafeUnwrap(),
      onlyOtherRemote: onlyOtherRemote._unsafeUnwrap(),
      mergedHead: mergedHead._unsafeUnwrap(),
    }).toEqual({ before: 1, inOriginMain: 0, onlyOtherRemote: 1, mergedHead: 0 });
  });

  it("会話を閉じる前の確認は、上流があれば上流にないコミットを数える", async () => {
    const project = join(root, "project");
    run(root, ["init", "-q", "-b", "topic", project]);
    run(project, ["remote", "add", "origin", join(root, "origin.git")]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["branch", "upstream"]);
    run(project, ["branch", "--set-upstream-to=upstream"]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "変更1"]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "変更2"]);

    const summary = await createClosingGitCli(serverGit())(project);

    expect(summary.remaining.unpushed).toEqual({ ok: true, count: 2, upstream: true });
  });

  it("会話を閉じる前の確認は、リモートがあって上流が無ければ、どのリモートにも無いコミットを数える", async () => {
    const remote = join(root, "origin.git");
    const project = join(root, "project");
    run(root, ["init", "-q", "--bare", "-b", "topic", remote]);
    run(root, ["init", "-q", "-b", "topic", project]);
    run(project, ["remote", "add", "origin", remote]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "base"]);
    run(project, ["push", "-q", "origin", "topic"]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "変更1"]);
    run(project, ["commit", "-q", "--allow-empty", "-m", "変更2"]);

    const summary = await createClosingGitCli(serverGit())(project);

    expect(summary.remaining.unpushed).toEqual({ ok: true, count: 2, upstream: false });
  });
});
