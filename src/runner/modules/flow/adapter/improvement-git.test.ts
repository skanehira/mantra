import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import {
  diffHashFromDiffFiles,
  diffHashFromDiffText,
} from "../../../../shared/improvements/diff-hash";
import { createDiffGit, createGitCli } from "../../../../shared/workspace/git-cli";
import { createImprovementGit } from "./improvement-git";

let root: string;
const identity = {
  GIT_AUTHOR_NAME: "Mantra test",
  GIT_AUTHOR_EMAIL: "improvement@example.test",
  GIT_COMMITTER_NAME: "Mantra test",
  GIT_COMMITTER_EMAIL: "improvement@example.test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "mantra-improvement-")));
  for (const [key, value] of Object.entries(identity)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function commitFile(cwd: string, name: string, content: string) {
  writeFileSync(join(cwd, name), content);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", name + " " + content.trim());
  return git(cwd, "rev-parse", "HEAD");
}
function repository(name = "repo") {
  const path = join(root, name);
  execFileSync("git", ["init", "-q", "-b", "main", path]);
  commitFile(path, "a.md", "一\n二\n三\n");
  return path;
}
const improvementGit = () => createImprovementGit({ state: join(root, "state"), home: root });

it("任意のコミットで作業場所を作り、コミットしたらブランチを付け替え、作業場所を消す", async () => {
  const repo = repository();
  const base = git(repo, "rev-parse", "HEAD");
  const later = commitFile(repo, "b.md", "四つ目\n");
  git(repo, "reset", "-q", "--hard", base);
  const port = improvementGit();
  const workspace = join(root, "ws");
  (
    await port.addWorkspace({
      repositoryPath: repo,
      path: workspace,
      commit: later,
    })
  )._unsafeUnwrap();
  expect(git(workspace, "rev-parse", "HEAD")).toBe(later);
  const head = (
    await port.commit(workspace, new Map([["a.md", "一\n二\n"]]), "改善\n")
  )._unsafeUnwrap();
  expect(git(repo, "rev-parse", "HEAD")).toBe(base);
  (await port.updateBranch(repo, "mantra/improve-r", head))._unsafeUnwrap();
  await port.removeWorkspace(repo, workspace);
  expect([
    git(repo, "rev-parse", "mantra/improve-r"),
    git(repo, "show", `${head}:a.md`),
    git(repo, "worktree", "list", "--porcelain").includes(workspace),
  ]).toEqual([head, "一\n二", false]);
  await port.removeBranch(repo, "mantra/improve-r");
  expect(() => git(repo, "rev-parse", "mantra/improve-r")).toThrow();
});

it("アプリのブランチを push し、force-with-lease のときだけ拒まれた push を上書きする", async () => {
  const repo = repository();
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  const base = git(repo, "rev-parse", "HEAD");
  const first = commitFile(repo, "a.md", "一\n二\n");
  git(repo, "reset", "-q", "--hard", base);
  const second = commitFile(repo, "b.md", "別\n");
  const port = improvementGit();
  expect(await port.hasOrigin(repo)).toBe(true);
  (await port.pushBranch(repo, "mantra/improve-x", first, false))._unsafeUnwrap();
  expect((await port.pushBranch(repo, "mantra/improve-x", second, false)).isErr()).toBe(true);
  (await port.pushBranch(repo, "mantra/improve-x", second, true))._unsafeUnwrap();
  expect(git(repo, "ls-remote", "--heads", "origin", "mantra/improve-x").split("\t")[0]).toBe(
    second,
  );
  await port.deleteRemoteBranch(repo, "mantra/improve-x");
  expect(git(repo, "ls-remote", "--heads", "origin", "mantra/improve-x")).toBe("");
});

it("origin の無い clone では、既定ブランチを開く作業ツリーに未コミットの変更があれば進めず、無ければ作業ツリーごと進める", async () => {
  const repo = repository();
  const from = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-qb", "proposal");
  const to = commitFile(repo, "a.md", "一\n二\n三\n四\n");
  git(repo, "checkout", "-q", "main");
  const port = improvementGit();
  writeFileSync(join(repo, "dirty.md"), "書きかけ\n");
  const dirty = await port.advance(repo, { defaultBranch: "main", from, to });
  expect([dirty._unsafeUnwrapErr().kind, git(repo, "rev-parse", "main")]).toEqual(["dirty", from]);
  rmSync(join(repo, "dirty.md"));
  (await port.advance(repo, { defaultBranch: "main", from, to }))._unsafeUnwrap();
  expect([git(repo, "rev-parse", "main"), readFileSync(join(repo, "a.md"), "utf8")]).toEqual([
    to,
    "一\n二\n三\n四\n",
  ]);
});

it("push の後、既定ブランチを開いたきれいな手元の clone だけを fast-forward で進める", async () => {
  const origin = repository("origin");
  const local = join(root, "local");
  execFileSync("git", ["clone", "-q", origin, local]);
  const pushed = commitFile(origin, "a.md", "一\n二\n三\n四\n");
  const port = improvementGit();
  writeFileSync(join(local, "a.md"), "書きかけ\n");
  expect(await port.fastForward(local, "main")).toBe(false);
  git(local, "checkout", "--", "a.md");
  expect(await port.fastForward(local, "main")).toBe(true);
  expect(git(local, "rev-parse", "HEAD")).toBe(pushed);
});

it("取得した既定ブランチの先端に対して、コミットが入っているかを merge-base --is-ancestor で確かめる", async () => {
  const origin = repository("origin");
  const local = join(root, "local");
  execFileSync("git", ["clone", "-q", origin, local]);
  git(local, "checkout", "-qb", "proposal");
  const unpushed = commitFile(local, "c.md", "未反映\n");
  const pushed = commitFile(origin, "a.md", "一\n二\n三\n四\n");
  const port = improvementGit();
  const fetched = await port.fetchTip(local, "main");
  const tip = fetched.isOk() ? fetched.value.tip : "";
  const pushedResult = await port.isAncestor(local, pushed, tip);
  const unpushedResult = await port.isAncestor(local, unpushed, tip);
  expect([
    pushedResult.isOk() ? pushedResult.value : null,
    unpushedResult.isOk() ? unpushedResult.value : null,
  ]).toEqual([true, false]);
  const broken = await port.isAncestor(local, "nonexistent", tip);
  expect(broken.isErr()).toBe(true);
});

it("改善案は、既定ブランチの先端から作った作業場所のファイルを読み、変更・追加・削除を 1 つのコミットにして作業場所を消す", async () => {
  const repo = repository();
  commitFile(repo, "old.md", "消す\n");
  const tip = git(repo, "rev-parse", "HEAD");
  const port = improvementGit();
  const workspace = join(root, "state", "ws");
  const added = await port.addWorkspace({
    repositoryPath: repo,
    path: workspace,
    commit: tip,
  });
  expect(added._unsafeUnwrap()).toBeUndefined();
  expect([
    await port.readFile(workspace, "a.md"),
    await port.readFile(workspace, "old.md"),
    await port.readFile(workspace, "none.md"),
  ]).toEqual(["一\n二\n三\n", "消す\n", null]);
  const changes = new Map([
    ["a.md", "一\n二\n"],
    ["docs/new.md", "新しい\n"],
    ["old.md", null],
  ]);
  const head = (
    await port.commit(workspace, changes, "📝 docs: [BEHAVIORAL] 題\n\n本文\n")
  )._unsafeUnwrap();
  (await port.updateBranch(repo, "mantra/improve-x", head))._unsafeUnwrap();
  await port.removeWorkspace(repo, workspace);
  expect([
    git(repo, "show", "-s", "--format=%B", head),
    git(repo, "ls-tree", "-r", "--name-only", head),
    git(repo, "show", `${head}:a.md`),
    git(repo, "rev-parse", "mantra/improve-x"),
    git(repo, "worktree", "list", "--porcelain").includes(workspace),
  ]).toEqual(["📝 docs: [BEHAVIORAL] 題\n\n本文", "a.md\ndocs/new.md", "一\n二", head, false]);
});

async function workspaceOf(repo: string) {
  const port = improvementGit();
  const workspace = join(root, "state", "ws");
  (
    await port.addWorkspace({
      repositoryPath: repo,
      path: workspace,
      commit: git(repo, "rev-parse", "HEAD"),
    })
  )._unsafeUnwrap();
  return { port, workspace };
}

it("作業場所の外を指すシンボリックリンクは、一覧に出さず、たどって読み書きしない", async () => {
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.md"), "外\n");
  const repo = repository();
  symlinkSync(join(outside, "secret.md"), join(repo, "link.md"));
  symlinkSync(outside, join(repo, "dir"));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "links");
  const { port, workspace } = await workspaceOf(repo);
  const linked = await port.commit(workspace, new Map([["link.md", "書き換え\n"]]), "題\n");
  const throughDirectory = await port.commit(workspace, new Map([["dir/new.md", "新\n"]]), "題\n");
  expect([
    await port.readFile(workspace, "link.md"),
    await port.readFile(workspace, "dir/secret.md"),
    linked.isErr(),
    throughDirectory.isErr(),
    readFileSync(join(outside, "secret.md"), "utf8"),
    readdirSync(outside),
  ]).toEqual([null, null, true, true, "外\n", ["secret.md"]]);
});

it("sparse checkout は対象のパスだけをチェックアウトし、ディレクトリとファイルをそれぞれのパターンで指定する", async () => {
  const repo = repository();
  mkdirSync(join(repo, "agents"));
  writeFileSync(join(repo, "agents", "dev.md"), "開発\n");
  writeFileSync(join(repo, "single.md"), "単一\n");
  writeFileSync(join(repo, "README.md"), "最上位\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "personal");
  const { port, workspace } = await workspaceOf(repo);
  (await port.sparseCheckout(workspace, ["agents", "single.md"]))._unsafeUnwrap();
  expect([
    readFileSync(join(workspace, "agents", "dev.md"), "utf8"),
    readFileSync(join(workspace, "single.md"), "utf8"),
    existsSync(join(workspace, "README.md")),
    existsSync(join(workspace, "a.md")),
  ]).toEqual(["開発\n", "単一\n", false, false]);
  await port.removeWorkspace(repo, workspace);
});

it("../ を含むパスは、作業場所の外を読み書きしない", async () => {
  writeFileSync(join(root, "state-outside.md"), "外\n");
  const repo = repository();
  const { port, workspace } = await workspaceOf(repo);
  const written = await port.commit(
    workspace,
    new Map([["../../state-outside.md", "書き換え\n"]]),
    "題\n",
  );
  expect([
    await port.readFile(workspace, "../../state-outside.md"),
    written.isErr(),
    readFileSync(join(root, "state-outside.md"), "utf8"),
  ]).toEqual([null, true, "外\n"]);
});

it("git の URL の設定は、状態のディレクトリに clone し、設定の値が変わったら新しい取得元から作り直す", async () => {
  const first = repository("first");
  const second = repository("second");
  const secondHead = commitFile(second, "b.md", "二つ目\n");
  const port = improvementGit();
  const cloned = await port.clone({ target: "personal", repository: `file://${first}` });
  const recloned = (
    await port.clone({ target: "personal", repository: `file://${second}` })
  )._unsafeUnwrap();
  expect([cloned._unsafeUnwrap(), recloned, git(recloned, "rev-parse", "HEAD")]).toEqual([
    join(root, "state", "improvements", "repos", "personal"),
    join(root, "state", "improvements", "repos", "personal"),
    secondHead,
  ]);
});

it.each([
  ["/ で始まる絶対パス", (path: string) => path],
  ["~/ で始まるパス", () => "~/repo"],
] as const)(
  "設定が%sなら、clone せずにそのパス (~/ は home の下) のリポジトリを使う",
  async (_name, setting) => {
    const repo = repository();
    const cloned = await improvementGit().clone({ target: "personal", repository: setting(repo) });
    expect(cloned._unsafeUnwrap()).toBe(repo);
  },
);

function cloneOnTrunk() {
  const origin = repository("origin");
  git(origin, "branch", "-m", "trunk");
  const local = join(root, "local");
  execFileSync("git", ["clone", "-q", origin, local]);
  git(local, "checkout", "-qb", "work");
  return local;
}

it.each([
  ["origin/HEAD があれば、origin/HEAD が指すブランチ", () => cloneOnTrunk()],
  [
    "origin/HEAD が無ければ、origin の HEAD が指すブランチ",
    () => {
      const local = cloneOnTrunk();
      git(local, "remote", "set-head", "origin", "-d");
      return local;
    },
  ],
  [
    "origin が無ければ、手元の HEAD のブランチ",
    () => {
      const repo = repository();
      git(repo, "branch", "-m", "trunk");
      return repo;
    },
  ],
] as const)("既定ブランチは、%sの名前にする", async (_name, prepare) => {
  const path = prepare();
  expect((await improvementGit().defaultBranch(path))._unsafeUnwrap()).toBe("trunk");
});

it("リポジトリのフックがあっても、改善案の作業場所・コミット・merge・fetch・ref の操作はフックを実行しない", async () => {
  const repo = repository();
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  const originWork = join(root, "origin-work");
  execFileSync("git", ["clone", "-q", origin, originWork]);
  const local = join(root, "local");
  execFileSync("git", ["clone", "-q", origin, local]);
  const marker = join(root, "hook-ran");
  const installHooks = (gitDir: string, names: readonly string[]) => {
    mkdirSync(join(gitDir, "hooks"), { recursive: true });
    for (const name of names) {
      const hook = join(gitDir, "hooks", name);
      writeFileSync(hook, `#!/bin/sh\necho ${name} >> '${marker}'\nexit 1\n`);
      chmodSync(hook, 0o755);
    }
  };
  installHooks(join(repo, ".git"), [
    "prepare-commit-msg",
    "post-checkout",
    "post-merge",
    "reference-transaction",
  ]);
  installHooks(join(local, ".git"), ["post-merge", "reference-transaction"]);
  const { port, workspace } = await workspaceOf(repo);
  const committed = await port.commit(workspace, new Map([["a.md", "一\n二\n"]]), "題\n");
  writeFileSync(join(workspace, "b.md"), "別\n");
  const amended = await port.amend(workspace);
  const from = git(repo, "rev-parse", "main");
  const to = amended.isOk() ? amended._unsafeUnwrap().commit : "";
  const updated = await port.updateBranch(repo, "mantra/improve-x", to);
  await port.removeBranch(repo, "mantra/improve-x");
  const fetched = await port.fetchTip(repo, "main");
  const advanced = await port.advance(repo, { defaultBranch: "main", from, to });
  commitFile(originWork, "c.md", "三つ目\n");
  git(originWork, "push", "-q", "origin", "main");
  const fastForwarded = await port.fastForward(local, "main");
  const pushed = git(origin, "rev-parse", "main");
  const containedResult = await port.isAncestor(local, pushed, pushed);
  const contained = containedResult.isOk() ? containedResult.value : false;
  expect([
    existsSync(marker),
    committed.isOk(),
    amended.isOk(),
    updated.isOk(),
    git(repo, "branch", "--list", "mantra/improve-x"),
    fetched.isOk(),
    advanced.isOk(),
    fastForwarded,
    contained,
    git(repo, "show", `${to}:a.md`),
    git(repo, "show", `${to}:b.md`),
    git(local, "rev-parse", "main"),
  ]).toEqual([false, true, true, true, "", true, true, true, true, "一\n二", "別", pushed]);
});

it("リポジトリのフックがあっても、改善案の push はフックを実行しない", async () => {
  const repo = repository("push-repo");
  const bare = join(root, "bare.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  git(repo, "remote", "add", "origin", bare);
  const head = git(repo, "rev-parse", "HEAD");
  const marker = join(root, "push-hook-ran");
  mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
  for (const name of ["pre-push", "reference-transaction"]) {
    const hook = join(repo, ".git", "hooks", name);
    writeFileSync(hook, `#!/bin/sh\necho ${name} >> '${marker}'\nexit 1\n`);
    chmodSync(hook, 0o755);
  }
  const port = improvementGit();
  const pushedBranch = await port.pushBranch(repo, "mantra/improve-push", head, false);
  const remoteBranch = git(bare, "rev-parse", "refs/heads/mantra/improve-push");
  await port.deleteRemoteBranch(repo, "mantra/improve-push");
  const pushedMain = await port.push(repo, head, "main");
  expect([
    existsSync(marker),
    pushedBranch.isOk(),
    remoteBranch,
    git(bare, "branch", "--list", "mantra/improve-push"),
    pushedMain.isOk(),
    git(bare, "rev-parse", "main"),
  ]).toEqual([false, true, head, "", true, head]);
});

it("本物の git で、衝突しない rebase は tip を親にしたコミットを返し、衝突する rebase は衝突ファイルとマーカーを返す", async () => {
  const repo = repository("rebase-repo");
  const origin = join(root, "rebase-origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-qb", "proposal");
  const head = commitFile(repo, "a.md", "一\n二\n三\n四\n");
  git(repo, "checkout", "-q", "main");
  const cleanTip = commitFile(repo, "other.md", "別\n");
  const port = improvementGit();
  const cleanWorkspace = join(root, "state", "ws-clean");
  (
    await port.addWorkspace({ repositoryPath: repo, path: cleanWorkspace, commit: cleanTip })
  )._unsafeUnwrap();
  const clean = await port.rebase({
    repositoryPath: repo,
    workspace: cleanWorkspace,
    baseCommit: base,
    headCommit: head,
    message: "改善の題\n\n本文\n",
  });
  const cleanValue = clean._unsafeUnwrap();
  expect(cleanValue.conflicts).toEqual([]);
  expect(cleanValue.commit).not.toBeNull();
  expect(git(repo, "rev-parse", `${cleanValue.commit}^`)).toBe(cleanTip);
  expect(git(repo, "show", `${cleanValue.commit}:a.md`)).toBe("一\n二\n三\n四");
  expect(git(repo, "show", "-s", "--format=%B", cleanValue.commit!)).toBe("改善の題\n\n本文");
  await port.removeWorkspace(repo, cleanWorkspace);

  const conflictTip = commitFile(repo, "a.md", "一\n二\n三\n別\n");
  const conflictWorkspace = join(root, "state", "ws-conflict");
  (
    await port.addWorkspace({ repositoryPath: repo, path: conflictWorkspace, commit: conflictTip })
  )._unsafeUnwrap();
  const conflict = await port.rebase({
    repositoryPath: repo,
    workspace: conflictWorkspace,
    baseCommit: base,
    headCommit: head,
    message: "改善\n",
  });
  const conflictValue = conflict._unsafeUnwrap();
  expect(conflictValue.commit).toBeNull();
  expect(conflictValue.conflicts.map((item) => item.path)).toEqual(["a.md"]);
  expect(conflictValue.conflicts[0]!.content).toMatch(/^<<<<<<< /m);
  expect(conflictValue.conflicts[0]!.content).toMatch(/^=======$/m);
  expect(conflictValue.conflicts[0]!.content).toMatch(/^>>>>>>> /m);
  await port.removeWorkspace(repo, conflictWorkspace);
});

it("本物の git で、hasRemoteBranch は origin のブランチの有無を返す", async () => {
  const repo = repository("remote-branch-repo");
  const origin = join(root, "remote-branch-origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  const head = git(repo, "rev-parse", "HEAD");
  const port = improvementGit();
  expect(await port.hasRemoteBranch(repo, "mantra/improve-x")).toBe(false);
  (await port.pushBranch(repo, "mantra/improve-x", head, false))._unsafeUnwrap();
  expect(await port.hasRemoteBranch(repo, "mantra/improve-x")).toBe(true);
  await port.deleteRemoteBranch(repo, "mantra/improve-x");
  expect(await port.hasRemoteBranch(repo, "mantra/improve-x")).toBe(false);
});

it("本物の git の差分で、内容が ++ / -- で始まる行を含んでも画面の DiffFile と差分テキストの diffHash が一致する", async () => {
  const repo = repository("hash-repo");
  const base = commitFile(repo, "notes.sql", "-- old comment\nkeep\n");
  git(repo, "checkout", "-qb", "proposal");
  const head = commitFile(repo, "notes.sql", "++ new line\nkeep\n--- md line\n");
  git(repo, "checkout", "-q", "main");
  const text = (await improvementGit().diff(repo, base, head))._unsafeUnwrap();
  expect(text).toContain("--- old comment");
  expect(text).toContain("+++ new line");
  const files = await createDiffGit(createGitCli()).diff(repo, base, head);
  expect(files).not.toBeNull();
  expect(diffHashFromDiffText(text)).toBe(diffHashFromDiffFiles(files!));
});

it("本物の git で、commitMessage は指定コミットのメッセージを末尾の改行を除いて返し、無いコミットは null を返す", async () => {
  const repo = repository("message-repo");
  const head = commitFile(repo, "a.md", "一\n二\n三\n四\n");
  const port = improvementGit();
  const workspace = join(root, "state", "ws-message");
  (
    await port.addWorkspace({ repositoryPath: repo, path: workspace, commit: head })
  )._unsafeUnwrap();
  expect(await port.commitMessage(workspace, head)).toBe("a.md 一\n二\n三\n四");
  expect(
    await port.commitMessage(workspace, "0000000000000000000000000000000000000000"),
  ).toBeNull();
  await port.removeWorkspace(repo, workspace);
});

it("本物の git で、readFileAt は指定コミットのファイル内容を返し、パスやコミットが無ければ null を返す", async () => {
  const repo = repository("read-at-repo");
  const first = git(repo, "rev-parse", "HEAD");
  const second = commitFile(repo, "a.md", "一\n二\n三\n四\n");
  const port = improvementGit();
  const workspace = join(root, "state", "ws-read-at");
  (
    await port.addWorkspace({ repositoryPath: repo, path: workspace, commit: second })
  )._unsafeUnwrap();
  expect(await port.readFileAt(workspace, first, "a.md")).toBe("一\n二\n三\n");
  expect(await port.readFileAt(workspace, second, "a.md")).toBe("一\n二\n三\n四\n");
  expect(await port.readFileAt(workspace, second, "none.md")).toBeNull();
  expect(
    await port.readFileAt(workspace, "0000000000000000000000000000000000000000", "a.md"),
  ).toBeNull();
  await port.removeWorkspace(repo, workspace);
});
