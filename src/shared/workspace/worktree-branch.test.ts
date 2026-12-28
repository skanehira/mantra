import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { err } from "neverthrow";
import { FakeGit } from "../../test/fake-git";
import { removeWorktreeBranch } from "./worktree-branch";

let root: string;
let fake: FakeGit;
let project: { path: string; defaultBranch: string };
let worktree: { path: string; branch: string; branchCreated: boolean };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "mantra-worktree-branch-")));
  fake = new FakeGit();
  project = { path: join(root, "repo"), defaultBranch: "main" };
  fake.init(project.path);
  worktree = {
    path: join(project.path, ".claude/worktrees/chat-1"),
    branch: "chat-1",
    branchCreated: true,
  };
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function createWorktree() {
  fake.addWorktree(project.path, worktree.path, { branch: "chat-1", start: "refs/heads/main" });
}

function removeWorktree() {
  fake.removeWorktree(worktree.path);
}

function pushBranch() {
  fake.pushCommit(project.path, "chat-1", fake.branchHead(project.path, "chat-1")!);
}

it("origin が無いときは、ローカルのブランチだけを消す", async () => {
  createWorktree();
  removeWorktree();

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree);

  expect({ outcome, branches: fake.branches(project.path) }).toEqual({
    outcome: { removed: true, kept: null },
    branches: ["main"],
  });
});

it("origin のブランチが手元と同じ先端のときは、リモートのブランチと手元の追跡ブランチも消す", async () => {
  fake.addRemote(project.path);
  createWorktree();
  pushBranch();
  removeWorktree();

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree);
  const port = fake.worktreePort();

  expect({
    outcome,
    branches: fake.branches(project.path),
    remote: fake.remoteBranches(project.path),
    tracking: (await port.remoteBranchExists(project.path, "chat-1"))._unsafeUnwrap(),
  }).toEqual({
    outcome: { removed: true, kept: null },
    branches: ["main"],
    remote: ["main"],
    tracking: false,
  });
});

it("origin のブランチの先端が手元と違うときは、ローカルにもリモートにも残す", async () => {
  fake.addRemote(project.path);
  createWorktree();
  pushBranch();
  fake.commitOnRemote(project.path, "chat-1", "リモートの変更");
  removeWorktree();

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree);

  expect({
    outcome,
    branches: fake.branches(project.path),
    remote: fake.remoteBranches(project.path),
  }).toEqual({
    outcome: {
      removed: false,
      kept: {
        name: "chat-1",
        message: "リモートのブランチが手元のブランチと違うため残しました",
      },
    },
    branches: ["chat-1", "main"],
    remote: ["chat-1", "main"],
  });
});

it("ブランチに既定ブランチに入っていないコミットがあるときは残す", async () => {
  createWorktree();
  fake.commit(worktree.path, "未マージの作業", { "work.ts": "work\n" });
  removeWorktree();

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree);

  expect({
    outcome,
    branches: fake.branches(project.path),
  }).toEqual({
    outcome: {
      removed: false,
      kept: { name: "chat-1", message: "マージされていない変更があるため残しました" },
    },
    branches: ["chat-1", "main"],
  });
});

it("既定ブランチに入っていないコミットでも、マージ済みの PR の先頭に含まれれば消す", async () => {
  createWorktree();
  const head = fake.commit(worktree.path, "マージ済みの作業", { "work.ts": "work\n" });
  removeWorktree();

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree, {
    mergedPrHeads: [head],
  });

  expect({ outcome, branches: fake.branches(project.path) }).toEqual({
    outcome: { removed: true, kept: null },
    branches: ["main"],
  });
});

it.each([
  {
    label: "既定ブランチに入っていないコミットを数えられない",
    fail: () => fake.failNext("unmergedAt", "fatal: 数えられない"),
  },
  { label: "worktree の一覧を読めない", fail: () => fake.failNext("list", "fatal: 数えられない") },
])("$label ときは、ブランチを消さずに git の 1 行を添えて残す", async ({ fail }) => {
  createWorktree();
  removeWorktree();
  fail();

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree);

  expect({ outcome, branches: fake.branches(project.path) }).toEqual({
    outcome: {
      removed: false,
      kept: { name: "chat-1", message: "ブランチを消せませんでした: fatal: 数えられない" },
    },
    branches: ["chat-1", "main"],
  });
});

it("最初に読んだ先端からブランチが変わったときは、消さずに残す", async () => {
  createWorktree();
  removeWorktree();
  let advanced = "";
  fake.after("hasOrigin", () => {
    advanced = fake.commitObject(fake.branchHead(project.path, "chat-1")!, "進んだ", {
      "a.txt": "a\n",
    });
    fake.branch(project.path, "chat-1", advanced);
  });

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree);

  expect({ outcome, head: fake.branchHead(project.path, "chat-1") }).toEqual({
    outcome: {
      removed: false,
      kept: { name: "chat-1", message: "確かめているあいだにブランチが変わったため残しました" },
    },
    head: advanced,
  });
});

it("origin に届かないときは、ローカルにもリモートにも残して git の 1 行を添える", async () => {
  fake.addRemote(project.path);
  createWorktree();
  pushBranch();
  removeWorktree();
  fake.failNext("remoteBranchTip", "fatal: could not read from remote");

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree);

  expect({
    outcome,
    branches: fake.branches(project.path),
    remote: fake.remoteBranches(project.path),
  }).toEqual({
    outcome: {
      removed: false,
      kept: {
        name: "chat-1",
        message: "ブランチを消せませんでした: fatal: could not read from remote",
      },
    },
    branches: ["chat-1", "main"],
    remote: ["chat-1", "main"],
  });
});

it("origin の応答が 5 秒の上限を過ぎたときは、応答が無かったと残す", async () => {
  fake.addRemote(project.path);
  createWorktree();
  pushBranch();
  removeWorktree();
  const git = {
    ...fake.worktreePort(),
    remoteBranchTip: async () => err({ message: "aborted", timedOut: true }),
  };

  const outcome = await removeWorktreeBranch(git, project, worktree);

  expect(outcome).toEqual({
    removed: false,
    kept: {
      name: "chat-1",
      message: "ブランチを消せませんでした: リモートの応答がありませんでした",
    },
  });
});

it("リモートのブランチの削除が 5 秒の上限を過ぎたときは、応答が無かったと残す", async () => {
  fake.addRemote(project.path);
  createWorktree();
  pushBranch();
  removeWorktree();
  const git = {
    ...fake.worktreePort(),
    deleteRemoteBranch: async () => err({ changed: false, message: "aborted", timedOut: true }),
  };

  const outcome = await removeWorktreeBranch(git, project, worktree);

  expect({
    outcome,
    branches: fake.branches(project.path),
    remote: fake.remoteBranches(project.path),
  }).toEqual({
    outcome: {
      removed: false,
      kept: {
        name: "chat-1",
        message: "ブランチを消せませんでした: リモートの応答がありませんでした",
      },
    },
    branches: ["chat-1", "main"],
    remote: ["chat-1", "main"],
  });
});

it("リモートのブランチを消せないときは、ローカルのブランチも残す", async () => {
  fake.addRemote(project.path);
  createWorktree();
  pushBranch();
  removeWorktree();
  fake.failNext("deleteRemoteBranch", "fatal: permission denied");

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree);

  expect({
    outcome,
    branches: fake.branches(project.path),
    remote: fake.remoteBranches(project.path),
  }).toEqual({
    outcome: {
      removed: false,
      kept: {
        name: "chat-1",
        message: "リモートのブランチを消せませんでした: fatal: permission denied",
      },
    },
    branches: ["chat-1", "main"],
    remote: ["chat-1", "main"],
  });
});

it("リモートのブランチの先端が変わって断られたときは、先端が変わったと残す", async () => {
  fake.addRemote(project.path);
  createWorktree();
  pushBranch();
  removeWorktree();
  const git = {
    ...fake.worktreePort(),
    deleteRemoteBranch: async () =>
      err({ changed: true, message: "! [rejected]        (delete) -> chat-1 (stale info)" }),
  };

  const outcome = await removeWorktreeBranch(git, project, worktree);

  expect({
    outcome,
    branches: fake.branches(project.path),
    remote: fake.remoteBranches(project.path),
  }).toEqual({
    outcome: {
      removed: false,
      kept: { name: "chat-1", message: "確かめているあいだにブランチが変わったため残しました" },
    },
    branches: ["chat-1", "main"],
    remote: ["chat-1", "main"],
  });
});

it("リモートのブランチを消したあとでローカルのブランチを消せなかったときは、理由を添えて残し、ローカルに残ったことをログに残す", async () => {
  fake.addRemote(project.path);
  createWorktree();
  pushBranch();
  removeWorktree();
  fake.failNext("deleteBranch", "fatal: cannot lock ref");
  const logged: string[] = [];

  const outcome = await removeWorktreeBranch(fake.worktreePort(), project, worktree, {
    log: (message) => logged.push(message),
  });

  expect({
    outcome,
    branches: fake.branches(project.path),
    remote: fake.remoteBranches(project.path),
    logged,
  }).toEqual({
    outcome: {
      removed: false,
      kept: { name: "chat-1", message: "ブランチを消せませんでした: fatal: cannot lock ref" },
    },
    branches: ["chat-1", "main"],
    remote: ["main"],
    logged: ["ローカルのブランチ chat-1 を消せずに残しました: fatal: cannot lock ref"],
  });
});
