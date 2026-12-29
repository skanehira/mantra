import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import {
  WORKTREE_CHANGED,
  WORKTREE_CONFLICT,
  type GitWorktree,
  type WorktreeError,
  type WorktreeGitPort,
} from "../server/modules/workspace/domain/worktree-ports";
import type { ImprovementGit } from "../runner/modules/flow/domain/improvement-git-port";
import type { DiffFile } from "../shared/api/improvements";
import type { RunnerGitPorts } from "../runner/git-ports";
import type { ProjectGit } from "../server/modules/workspace/domain/project-settings";
import type { LifecycleDependencies } from "../server/modules/conversation/domain/lifecycle";
import { limitRemainingItems } from "../server/modules/conversation/domain/remaining-summary";
import { acquireRecordedGitLock, type LockObserver } from "../shared/workspace/recorded-lock";
import { physicalDirectory } from "../shared/workspace/git-registration";
import { diffLines, mergeLines } from "./line-merge";

const GITLINK = "\0gitlink ";

export type FakeCommit = {
  sha: string;
  parents: string[];
  message: string;
  time: number;
  files: Record<string, string>;
};
type Repository = {
  path: string;
  defaultBranch: string;
  branches: Map<string, string>;
  tags: Map<string, string>;
  remote: { url: string; branches: Map<string, string> } | null;
  remoteRefs: Map<string, string>;
  remoteHead: string | null;
  refs: Map<string, string>;
};
type Tree = {
  path: string;
  repository: Repository;
  name: string | null;
  branch: string | null;
  detachedHead: string | null;
  locked: string | null;
  uncommitted: string[];
  mergeHead: string | null;
  sparse: string[] | null;
};
export type FakeGitCall = { method: string; args: unknown[] };
type Hook = (...args: never[]) => void | Promise<void>;
type Failure = {
  method: string;
  error: { message: string; code?: WorktreeError["code"] };
  persistent?: boolean;
};

function failed(message: string, code: WorktreeError["code"] = "worktree_failed"): WorktreeError {
  return { code, message };
}

function matchesSparse(path: string, patterns: readonly string[]) {
  return patterns.some((pattern) => {
    if (pattern.endsWith("/")) {
      const directory = pattern.slice(1, -1);
      return path === directory || path.startsWith(`${directory}/`);
    }
    return path === pattern.slice(1);
  });
}

function filterSparse(files: Record<string, string>, patterns: readonly string[]) {
  return Object.fromEntries(
    Object.entries(files).filter(([path]) => matchesSparse(path, patterns)),
  );
}

export class FakeGit {
  readonly calls: FakeGitCall[] = [];
  readonly commits = new Map<string, FakeCommit>();
  private snapshots = new Map<string, Record<string, string>>();
  private repositories = new Map<string, Repository>();
  private trees = new Map<string, Tree>();
  private admins = new Map<string, Tree>();
  private befores = new Map<string, Hook[]>();
  private afters = new Map<string, Hook[]>();
  private failures: Failure[] = [];
  private anyBefore: ((method: string, args: unknown[]) => void | Promise<void>) | undefined;
  private anyAfter: ((method: string, args: unknown[]) => void | Promise<void>) | undefined;
  private ignored = new Map<string, string[]>();
  private heldRefs = new Set<string>();
  private sequence = 0;
  private clock = 1_700_000_000;

  init(
    path: string,
    options: {
      defaultBranch?: string;
      files?: Record<string, string>;
      message?: string;
      time?: number;
    } = {},
  ): string {
    const defaultBranch = options.defaultBranch ?? "main";
    mkdirSync(join(path, ".git", "info"), { recursive: true });
    const repository: Repository = {
      path,
      defaultBranch,
      branches: new Map(),
      tags: new Map(),
      remote: null,
      remoteRefs: new Map(),
      remoteHead: null,
      refs: new Map(),
    };
    const sha = this.createCommit(
      [],
      options.message ?? "initial",
      options.files ?? {},
      options.time,
    );
    repository.branches.set(defaultBranch, sha);
    this.repositories.set(path, repository);
    this.trees.set(path, {
      path,
      repository,
      name: null,
      branch: defaultBranch,
      detachedHead: null,
      locked: null,
      uncommitted: [],
      mergeHead: null,
      sparse: null,
    });
    this.writeFiles(path, this.commits.get(sha)!.files);
    return sha;
  }

  hasRepository(repositoryPath: string): boolean {
    return this.repositories.has(repositoryPath);
  }

  addRemote(repositoryPath: string, url = `${repositoryPath}.remote.git`): void {
    const repository = this.repository(repositoryPath);
    repository.remote = { url, branches: new Map() };
    this.push(repositoryPath, repository.defaultBranch);
  }

  setOrigin(repositoryPath: string, url: string): void {
    this.repository(repositoryPath).remote = { url, branches: new Map() };
  }

  removeOrigin(repositoryPath: string): void {
    this.repository(repositoryPath).remote = null;
  }

  setRemoteRef(repositoryPath: string, branch: string, sha: string | null): void {
    const refs = this.repository(repositoryPath).remoteRefs;
    if (sha === null) refs.delete(branch);
    else refs.set(branch, sha);
  }

  setRemoteHead(repositoryPath: string, branch: string): void {
    this.repository(repositoryPath).remoteHead = branch;
  }

  push(repositoryPath: string, branch: string): void {
    const repository = this.repository(repositoryPath);
    const head = repository.branches.get(branch);
    if (!repository.remote || !head) throw new Error(`push できません: ${branch}`);
    repository.remote.branches.set(branch, head);
    repository.remoteRefs.set(branch, head);
  }

  pushCommit(repositoryPath: string, branch: string, sha: string | null): void {
    const repository = this.repository(repositoryPath);
    if (!repository.remote) throw new Error(`push できません: ${branch}`);
    if (sha === null) {
      repository.remote.branches.delete(branch);
      repository.remoteRefs.delete(branch);
    } else {
      repository.remote.branches.set(branch, sha);
      repository.remoteRefs.set(branch, sha);
    }
  }

  remoteBranches(repositoryPath: string): string[] {
    return [...(this.repository(repositoryPath).remote?.branches.keys() ?? [])].sort();
  }

  remoteHeadOf(repositoryPath: string, branch: string): string | null {
    return this.repository(repositoryPath).remote?.branches.get(branch) ?? null;
  }

  commitOnRemote(
    repositoryPath: string,
    branch: string,
    message: string,
    files: Record<string, string | null> = {},
  ): string {
    const repository = this.repository(repositoryPath);
    const parent = repository.remote?.branches.get(branch);
    if (!parent) throw new Error(`リモートに ${branch} がありません`);
    const sha = this.createCommit([parent], message, this.apply(parent, files));
    repository.remote!.branches.set(branch, sha);
    return sha;
  }

  branch(repositoryPath: string, name: string, start?: string): string {
    const repository = this.repository(repositoryPath);
    if (this.refLockedAt(repository, name))
      throw new Error(`fatal: cannot lock ref 'refs/heads/${name}': File exists.`);
    const sha = start
      ? (this.resolve(repository, start) ?? start)
      : this.headOf(this.tree(repositoryPath));
    repository.branches.set(name, sha);
    return sha;
  }

  deleteBranch(repositoryPath: string, name: string): void {
    this.repository(repositoryPath).branches.delete(name);
  }

  tag(repositoryPath: string, name: string, start?: string): void {
    const repository = this.repository(repositoryPath);
    repository.tags.set(name, start ?? this.headOf(this.tree(repositoryPath)));
  }

  addWorktree(
    repositoryPath: string,
    path: string,
    target: { branch: string; start?: string } | { detach: string },
  ): void {
    const result = this.createTree(
      this.repository(repositoryPath),
      path,
      "detach" in target ? null : target.branch,
      "detach" in target ? target.detach : (target.start ?? null),
      "detach" in target,
    );
    if (result.isErr()) throw new Error(result.error.message);
  }

  commit(
    treePath: string,
    message: string,
    files: Record<string, string | null> = {},
    options: { time?: number; amend?: boolean } = {},
  ): string {
    const tree = this.tree(treePath);
    if (this.refLocked(tree))
      throw new Error(`fatal: cannot lock ref '${tree.branch ?? "HEAD"}': File exists.`);
    const head = this.headOf(tree);
    const parents = options.amend
      ? this.commits.get(head)!.parents
      : tree.mergeHead
        ? [head, tree.mergeHead]
        : [head];
    const next = { ...this.commits.get(head)!.files };
    for (const name of tree.uncommitted) {
      const contents = this.readDisk(tree.path, name);
      if (contents === null) delete next[name];
      else next[name] = contents;
    }
    for (const [name, contents] of Object.entries(files)) {
      if (contents === null) delete next[name];
      else next[name] = contents;
    }
    const sha = this.createCommit(parents, message, next, options.time);
    this.moveHead(tree, sha);
    tree.uncommitted = [];
    tree.mergeHead = null;
    this.writeFiles(tree.path, files);
    return sha;
  }

  commitObject(parent: string, message: string, files: Record<string, string | null> = {}): string {
    return this.createCommit([parent], message, this.apply(parent, files));
  }

  fetch(repositoryPath: string, branch: string): void {
    const repository = this.repository(repositoryPath);
    const head = repository.remote?.branches.get(branch);
    if (!head) throw new Error(`fetch できません: ${branch}`);
    repository.remoteRefs.set(branch, head);
  }

  merge(treePath: string, revision: string): { conflicts: string[]; commit: string | null } {
    const tree = this.tree(treePath);
    if (tree.mergeHead) return { conflicts: [...tree.uncommitted], commit: null };
    const head = this.headOf(tree);
    const theirs = this.resolve(tree.repository, revision);
    if (!theirs) throw new Error(`merge できません: ${revision}`);
    if (this.ancestors(head).has(theirs)) return { conflicts: [], commit: head };
    const base = this.mergeBases(head, theirs)[0] ?? null;
    if (base === head) {
      this.moveHead(tree, theirs);
      this.checkoutFiles(tree, head, theirs);
      return { conflicts: [], commit: theirs };
    }
    const merged = this.mergeFiles(
      base ? this.commits.get(base)!.files : {},
      this.commits.get(head)!.files,
      this.commits.get(theirs)!.files,
      { ours: "HEAD", theirs: revision },
    );
    if (merged.conflicts.length === 0) {
      const sha = this.createCommit([head, theirs], `Merge ${revision}`, merged.files);
      this.moveHead(tree, sha);
      this.checkoutFiles(tree, head, sha);
      return { conflicts: [], commit: sha };
    }
    tree.mergeHead = theirs;
    const current = this.commits.get(head)!.files;
    for (const [name, contents] of Object.entries(merged.files))
      if (current[name] !== contents) {
        this.writeFiles(tree.path, { [name]: contents });
        if (!tree.uncommitted.includes(name)) tree.uncommitted.push(name);
      }
    return { conflicts: merged.conflicts, commit: null };
  }

  rebase(treePath: string, onto: string): string {
    const tree = this.tree(treePath);
    const head = this.headOf(tree);
    const target = this.resolve(tree.repository, onto);
    if (!target) throw new Error(`rebase できません: ${onto}`);
    const base = this.mergeBases(head, target)[0]!;
    const replay: string[] = [];
    for (let at = head; at !== base; at = this.commits.get(at)!.parents[0]!) replay.unshift(at);
    let current = target;
    for (const sha of replay) {
      const commit = this.commits.get(sha)!;
      const merged = this.mergeFiles(
        this.commits.get(commit.parents[0]!)!.files,
        this.commits.get(current)!.files,
        commit.files,
        { ours: "ours", theirs: "theirs" },
      );
      if (merged.conflicts.length)
        throw new Error(`rebase が衝突しました: ${merged.conflicts.join(", ")}`);
      current = this.createCommit([current], commit.message, merged.files);
    }
    this.moveHead(tree, current);
    this.checkoutFiles(tree, head, current);
    return current;
  }

  reset(treePath: string, revision: string): void {
    const tree = this.tree(treePath);
    const head = this.headOf(tree);
    const target = this.resolve(tree.repository, revision);
    if (!target) throw new Error(`reset できません: ${revision}`);
    this.moveHead(tree, target);
    this.checkoutFiles(tree, head, target);
    tree.uncommitted = [];
    tree.mergeHead = null;
  }

  forgetCommit(sha: string): void {
    this.commits.delete(sha);
  }

  holdRef(repositoryPath: string, branch: string): void {
    this.heldRefs.add(this.refKey(this.repository(repositoryPath), branch));
  }

  edit(treePath: string, name: string, contents = "changed\n"): void {
    const tree = this.tree(treePath);
    mkdirSync(dirname(join(tree.path, name)), { recursive: true });
    writeFileSync(join(tree.path, name), contents);
    if (!tree.uncommitted.includes(name)) tree.uncommitted.push(name);
  }

  restore(treePath: string, name: string): void {
    const tree = this.tree(treePath);
    this.writeFiles(tree.path, {
      [name]: this.commits.get(this.headOf(tree))!.files[name] ?? null,
    });
    tree.uncommitted = tree.uncommitted.filter((entry) => entry !== name);
  }

  parent(sha: string): string | null {
    return this.commits.get(sha)?.parents[0] ?? null;
  }

  markUncommitted(treePath: string, names: string[]): void {
    this.tree(treePath).uncommitted = [...names];
  }

  checkout(treePath: string, target: { branch: string } | { detach: string }): void {
    const tree = this.tree(treePath);
    const before = this.headOf(tree);
    if ("branch" in target) {
      if (!tree.repository.branches.has(target.branch))
        tree.repository.branches.set(target.branch, before);
      tree.branch = target.branch;
      tree.detachedHead = null;
    } else {
      tree.branch = null;
      tree.detachedHead = this.resolve(tree.repository, target.detach) ?? target.detach;
    }
    this.checkoutFiles(tree, before, this.headOf(tree));
  }

  renameBranch(repositoryPath: string, from: string, to: string): void {
    const repository = this.repository(repositoryPath);
    const sha = repository.branches.get(from);
    if (!sha) throw new Error(`ブランチ ${from} がありません`);
    repository.branches.delete(from);
    repository.branches.set(to, sha);
    for (const tree of this.trees.values())
      if (tree.repository === repository && tree.branch === from) tree.branch = to;
  }

  lock(treePath: string, reason: string): void {
    this.tree(treePath).locked = reason;
  }

  removeWorktree(treePath: string): void {
    const tree = this.tree(treePath);
    this.trees.delete(tree.path);
    rmSync(tree.path, { recursive: true, force: true });
    if (tree.name)
      rmSync(this.registration(tree.repository, tree.name), { recursive: true, force: true });
  }

  moveWorktree(from: string, to: string): void {
    const tree = this.tree(from);
    renameSync(from, to);
    this.relocate(tree, to);
  }

  head(treePath: string): string {
    return this.headOf(this.tree(treePath));
  }

  uncommitted(treePath: string): string[] {
    return [...this.tree(treePath).uncommitted];
  }

  currentBranch(treePath: string): string | null {
    return this.tree(treePath).branch;
  }

  branchHead(repositoryPath: string, branch: string): string | null {
    return this.repository(repositoryPath).branches.get(branch) ?? null;
  }

  ref(repositoryPath: string, name: string): string | null {
    return this.repository(repositoryPath).refs.get(name) ?? null;
  }

  branches(repositoryPath: string): string[] {
    return [...this.repository(repositoryPath).branches.keys()].sort();
  }

  worktreePaths(repositoryPath: string): string[] {
    const repository = this.repository(repositoryPath);
    return this.liveTrees()
      .filter((t) => t.repository === repository)
      .map((t) => t.path);
  }

  fileAt(repositoryPath: string, revision: string, path: string): string | null {
    return this.filesAt(this.repository(repositoryPath), revision)?.[path] ?? null;
  }

  scriptIgnored(repositoryPath: string, paths: string[]): void {
    this.ignored.set(repositoryPath, paths);
  }

  failNext(method: string, message: string, code?: WorktreeError["code"]): void {
    this.failures.push({ method, error: { message, ...(code ? { code } : {}) } });
  }

  failUntilCleared(method: string, message: string): void {
    this.failures.push({ method, error: { message }, persistent: true });
  }

  clearFailures(): void {
    this.failures.length = 0;
  }

  before(method: string, hook: Hook): void {
    this.befores.set(method, [...(this.befores.get(method) ?? []), hook]);
  }

  after(method: string, hook: Hook): void {
    this.afters.set(method, [...(this.afters.get(method) ?? []), hook]);
  }

  beforeAny(hook: ((method: string, args: unknown[]) => void | Promise<void>) | undefined): void {
    this.anyBefore = hook;
  }

  afterAny(hook: ((method: string, args: unknown[]) => void | Promise<void>) | undefined): void {
    this.anyAfter = hook;
  }

  methods(): string[] {
    return this.calls.map((call) => call.method);
  }

  worktreePort(): WorktreeGitPort {
    const port: WorktreeGitPort = {
      list: async (cwd) => {
        const repository = this.repositoryAt(cwd);
        if (!repository) return err(failed("fatal: not a git repository"));
        return ok(this.listTrees(repository));
      },
      status: async (project, worktree, mergedPrHeads) => {
        const tree = this.liveTree(worktree.path);
        const present = existsSync(worktree.path);
        const head = present && tree ? this.headOf(tree) : worktree.head;
        const repository = this.repositoryAt(project.path);
        if (!repository) return err(failed("fatal: not a git repository"));
        return ok({
          uncommittedCount: present && tree ? tree.uncommitted.length : 0,
          uncommittedSample: present && tree ? tree.uncommitted.slice(0, 5) : [],
          unpushedCount: this.unpushed(repository, project.defaultBranch, head, mergedPrHeads),
          missing: !present,
          head,
          branch: present && tree ? tree.branch : worktree.branch,
        });
      },
      exists: async (path) => ok(this.onDisk(path)),
      branchExists: async (cwd, branch) => {
        const repository = this.repositoryAt(cwd);
        if (!repository) return err(failed("fatal: not a git repository"));
        return ok(repository.branches.has(branch));
      },
      exclude: async () => ok(undefined),
      fetch: async (cwd, branch, signal) => {
        if (signal?.aborted) return err(failed("fatal: operation aborted"));
        const repository = this.repositoryAt(cwd);
        const remote = repository?.remote?.branches.get(branch);
        if (!repository || !remote)
          return err(failed("fatal: 'origin' does not appear to be a git repository"));
        repository.remoteRefs.set(branch, remote);
        return ok(undefined);
      },
      remoteBranchExists: async (cwd, branch) => {
        const repository = this.repositoryAt(cwd);
        if (!repository) return err(failed("fatal: not a git repository"));
        return ok(repository.remoteRefs.has(branch));
      },
      add: async (cwd, path, branch, start, _lockReason, signal) => {
        if (signal?.aborted) return err(failed("fatal: operation aborted"));
        const repository = this.repositoryAt(cwd);
        if (!repository) return err(failed("fatal: not a git repository"));
        return this.createTree(repository, path, branch, start, false);
      },
      remove: async (_cwd, path) => {
        const tree = this.liveTree(path);
        if (!tree) return err(failed(`fatal: '${path}' is not a working tree`));
        const reason = this.lockReason(tree);
        if (reason !== null)
          return err(failed("fatal: cannot remove a locked working tree, lock reason: " + reason));
        if (tree.uncommitted.length)
          return err(
            failed(
              `fatal: '${path}' contains modified or untracked files, use --force to delete it`,
            ),
          );
        this.removeWorktree(path);
        return ok(undefined);
      },
      removeForce: async (_cwd, path, signal) => {
        if (signal?.aborted) return err(failed("fatal: operation aborted"));
        const tree = this.liveTree(path);
        if (!tree) {
          if (!this.onDisk(path)) return ok(undefined);
          return err(failed(`fatal: '${path}' is not a working tree`));
        }
        this.removeWorktree(path);
        return ok(undefined);
      },
      resolveStart: async (cwd, ref) => {
        const repository = this.repositoryAt(cwd);
        if (!repository) return err(failed("fatal: not a git repository"));
        const sha = this.resolve(repository, ref);
        return sha ? ok(sha) : err(failed(`fatal: Needed a single revision: ${ref}`));
      },
      branchTip: async (cwd, branch) => {
        const repository = this.repositoryAt(cwd);
        if (!repository) return err(failed("fatal: not a git repository"));
        return ok(repository.branches.get(branch) ?? null);
      },
      unpushedAt: async (project, tip, mergedPrHeads = []) => {
        const repository = this.repositoryAt(project.path);
        if (!repository) return err(failed("fatal: not a git repository"));
        return ok(this.unpushed(repository, project.defaultBranch, tip, mergedPrHeads));
      },
      unmergedAt: async (project, tip, mergedPrHeads = []) => {
        const repository = this.repositoryAt(project.path);
        if (!repository) return err(failed("fatal: not a git repository"));
        return ok(this.unmerged(repository, project.defaultBranch, tip, mergedPrHeads));
      },
      hasOrigin: async (cwd) => {
        const repository = this.repositoryAt(cwd);
        if (!repository) return err(failed("fatal: not a git repository"));
        return ok(repository.remote !== null);
      },
      remoteBranchTip: async (cwd, branch, signal) => {
        if (signal?.aborted) return err({ message: "fatal: operation aborted", timedOut: true });
        const repository = this.repositoryAt(cwd);
        if (!repository) return err({ message: "fatal: not a git repository" });
        if (!repository.remote)
          return err({ message: "fatal: 'origin' does not appear to be a git repository" });
        return ok(repository.remote.branches.get(branch) ?? null);
      },
      deleteRemoteBranch: async (cwd, branch, tip, signal) => {
        if (signal?.aborted)
          return err({ changed: false, message: "fatal: operation aborted", timedOut: true });
        const repository = this.repositoryAt(cwd);
        if (!repository) return err({ changed: false, message: "fatal: not a git repository" });
        if (!repository.remote)
          return err({
            changed: false,
            message: "fatal: 'origin' does not appear to be a git repository",
          });
        const current = repository.remote.branches.get(branch);
        if (current !== tip)
          return err({
            changed: current !== undefined,
            message: `! [rejected]        (delete) -> ${branch} (stale info)`,
          });
        repository.remote.branches.delete(branch);
        repository.remoteRefs.delete(branch);
        return ok(undefined);
      },
      deleteBranch: async (cwd, branch, tip) => {
        const repository = this.repositoryAt(cwd);
        if (!repository) return err({ changed: false, message: "fatal: not a git repository" });
        if (this.refLockedAt(repository, branch))
          return err({
            changed: false,
            message: `error: cannot lock ref 'refs/heads/${branch}': File exists.`,
          });
        const current = repository.branches.get(branch);
        if (current !== tip)
          return err({
            changed: current !== undefined,
            message: `error: cannot lock ref 'refs/heads/${branch}': is at ${current} but expected ${tip}`,
          });
        repository.branches.delete(branch);
        return ok(undefined);
      },
      prune: async (cwd) => {
        const repository = this.repositoryAt(cwd);
        if (!repository) return err(failed("fatal: not a git repository"));
        for (const tree of this.liveTrees())
          if (tree.repository === repository && tree.name && !this.onDisk(tree.path)) {
            this.trees.delete(tree.path);
            rmSync(this.registration(repository, tree.name), { recursive: true, force: true });
          }
        return ok(undefined);
      },
      protect: async (project, current, observer) => {
        const repository = this.repositoryAt(project.path);
        if (!repository) return err(failed("fatal: not a git repository"));
        const locks: string[] = [];
        if (current) {
          const tree = this.liveTree(current.path);
          if (!tree || this.headOf(tree) !== current.head || tree.branch !== current.branch)
            return err(WORKTREE_CHANGED);
          if (
            this.heldRefs.has(`${tree.path}:HEAD`) ||
            (current.branch && this.heldRefs.has(this.refKey(repository, current.branch)))
          )
            return err(WORKTREE_CHANGED);
          locks.push(join(this.gitDir(tree), "HEAD.lock"));
          if (current.branch) locks.push(this.branchLock(repository, current.branch));
        }
        const held = this.holdLocks(locks, observer);
        if (!held) return err(WORKTREE_CHANGED);
        return ok({ release: async () => held.release(), files: held.files });
      },
      commonDir: async (cwd) => {
        const repository = this.repositoryAt(cwd);
        return repository
          ? ok(join(repository.path, ".git"))
          : err(failed("fatal: not a git repository"));
      },
    };
    return this.instrument(port);
  }

  projectPort(): ProjectGit {
    return this.instrument<ProjectGit>({
      locate: async (cwd) => {
        let real: string;
        try {
          real = realpathSync(cwd);
        } catch {
          real = cwd;
        }
        const tree = this.liveTrees()
          .filter((t) => real === t.path || real.startsWith(`${t.path}/`))
          .sort((a, b) => b.path.length - a.path.length)[0];
        if (!tree) return ok({ git: false });
        return ok({ git: true, path: tree.path, repositoryPath: tree.repository.path });
      },
      defaultBranch: async (cwd) => {
        const repository = this.repository(cwd);
        if (repository.remoteHead && repository.remoteRefs.has(repository.remoteHead))
          return ok(repository.remoteHead);
        const branch = this.trees.get(repository.path)?.branch;
        return branch
          ? ok(branch)
          : err({
              code: "invalid_input",
              message: "既定ブランチが見つかりません。リポジトリ本体でブランチを開いてください。",
            });
      },
      hasBranch: async (cwd, branch) => {
        const repository = this.repository(cwd);
        return (
          branch !== "HEAD" &&
          (repository.branches.has(branch) || repository.remoteRefs.has(branch))
        );
      },
    });
  }

  closingPort(): LifecycleDependencies["git"] {
    return async (cwd) => {
      this.calls.push({ method: "closing", args: [cwd] });
      const tree = this.liveTrees()
        .filter((t) => cwd === t.path || cwd.startsWith(`${t.path}/`))
        .sort((a, b) => b.path.length - a.path.length)[0];
      if (!tree) return { git: false, remaining: {} };
      const head = this.headOf(tree);
      const known = new Set(
        [...tree.repository.remoteRefs.values()].flatMap((sha) => [...this.ancestors(sha)]),
      );
      return {
        git: true,
        remaining: {
          uncommitted: { ok: true, ...limitRemainingItems(tree.uncommitted, 20) },
          ...(tree.repository.remote && {
            unpushed: {
              ok: true,
              count: [...this.ancestors(head)].filter((sha) => !known.has(sha)).length,
              upstream: false,
            },
          }),
        },
      };
    };
  }

  runnerPorts(): RunnerGitPorts {
    return {
      workspace: this.worktreePort(),
      improvement: this.improvementPort(),
      diff: async (cwd, base, head) => this.diffFiles(cwd, base, head) as DiffFile[] | null,
    };
  }

  diffFiles(cwd: string, base: string, head: string) {
    const repository = this.repositoryAt(cwd);
    const before = repository && this.filesAt(repository, base);
    const after = repository && this.filesAt(repository, head);
    return before && after ? this.designFiles(before, after) : null;
  }

  improvementPort(): ImprovementGit {
    const tip = (repository: Repository, branch: string) =>
      repository.remote ? repository.remote.branches.get(branch) : repository.branches.get(branch);
    const filesOf = (workspace: string) => {
      const tree = this.liveTree(workspace);
      if (!tree) return null;
      const files = { ...this.commits.get(this.headOf(tree))!.files };
      for (const name of tree.uncommitted) {
        const contents = this.readDisk(tree.path, name);
        if (contents === null) delete files[name];
        else files[name] = contents;
      }
      return tree.sparse === null ? files : filterSparse(files, tree.sparse);
    };
    return this.instrument<ImprovementGit>(
      {
        clone: async ({ repository }) =>
          this.repositories.has(repository)
            ? ok(repository)
            : err({ message: `fatal: repository '${repository}' does not exist` }),
        defaultBranch: async (path) => {
          const repository = this.repository(path);
          return ok(repository.remoteHead ?? repository.defaultBranch);
        },
        addWorkspace: async ({ repositoryPath, path, commit }) => {
          const repository = this.repositoryAt(repositoryPath);
          if (!repository)
            return err({ message: `fatal: not a git repository: ${repositoryPath}` });
          const created = this.createTree(repository, path, null, commit, true);
          return created.isErr() ? err({ message: created.error.message }) : ok(undefined);
        },
        updateBranch: async (repositoryPath, branch, commit) => {
          const repository = this.repository(repositoryPath);
          repository.branches.set(branch, commit);
          return ok(undefined);
        },
        sparseCheckout: async (workspace, paths) => {
          const tree = this.liveTree(workspace);
          if (!tree) return err({ message: `fatal: not a git repository: ${workspace}` });
          const patterns = paths.map((path) => {
            try {
              return statSync(join(workspace, path)).isFile() ? `/${path}` : `/${path}/`;
            } catch {
              return `/${path}/`;
            }
          });
          tree.sparse = patterns;
          const files = this.commits.get(this.headOf(tree))!.files;
          for (const path of Object.keys(files)) {
            if (!matchesSparse(path, patterns)) rmSync(join(workspace, path), { force: true });
          }
          return ok(undefined);
        },
        readFile: async (workspace, path) => filesOf(workspace)?.[path] ?? null,
        readFileAt: async (workspace, commit, path) => {
          const tree = this.liveTree(workspace);
          if (!tree) return null;
          const sha = this.resolve(tree.repository, commit);
          return sha ? (this.commits.get(sha)?.files[path] ?? null) : null;
        },
        commitMessage: async (workspace, commit) => {
          const repository = this.repositoryAt(workspace);
          if (!repository) return null;
          const sha = this.resolve(repository, commit);
          return sha ? (this.commits.get(sha)?.message ?? null) : null;
        },
        commit: async (workspace, changes, message) =>
          ok(this.commit(workspace, message, Object.fromEntries(changes))),
        amend: async (workspace) => {
          const tree = this.liveTree(workspace);
          if (!tree) return err({ message: `fatal: not a git repository: ${workspace}` });
          const head = this.headOf(tree);
          if (tree.uncommitted.length === 0) return ok({ commit: head, changed: false });
          const message = this.commits.get(head)!.message;
          const commit = this.commit(workspace, message, {}, { amend: true });
          return ok({ commit, changed: true });
        },
        rebase: async ({ workspace, baseCommit, headCommit, message }) => {
          const tree = this.liveTree(workspace);
          if (!tree) return err({ message: `fatal: not a git repository: ${workspace}` });
          const head = this.headOf(tree);
          const base = this.resolve(tree.repository, baseCommit);
          const target = this.resolve(tree.repository, headCommit);
          if (!base || !target) return err({ message: "fatal: invalid reference" });
          const merged = this.mergeFiles(
            this.commits.get(base)!.files,
            this.commits.get(head)!.files,
            this.commits.get(target)!.files,
            { ours: "ours", theirs: "theirs" },
          );
          if (merged.conflicts.length === 0) {
            const changed = this.changedFiles(this.commits.get(head)!.files, merged.files);
            if (changed.length === 0) return ok({ commit: head, conflicts: [] });
            const sha = this.createCommit([head], message, merged.files);
            this.moveHead(tree, sha);
            this.checkoutFiles(tree, head, sha);
            return ok({ commit: sha, conflicts: [] });
          }
          const current = this.commits.get(head)!.files;
          const names = new Set([...Object.keys(current), ...Object.keys(merged.files)]);
          for (const name of names) {
            const contents = merged.files[name];
            if (current[name] === contents) continue;
            this.writeFiles(tree.path, { [name]: contents ?? null });
            if (!tree.uncommitted.includes(name)) tree.uncommitted.push(name);
          }
          return ok({
            commit: null,
            conflicts: merged.conflicts.map((path) => ({
              path,
              content: merged.files[path] ?? "",
            })),
          });
        },
        removeWorkspace: async (_repositoryPath, path) => {
          if (this.liveTree(path)) this.removeWorktree(path);
        },
        removeBranch: async (repositoryPath, branch) => {
          const repository = this.repository(repositoryPath);
          if (this.liveTrees().some((t) => t.repository === repository && t.branch === branch))
            return;
          repository.branches.delete(branch);
        },
        fetchTip: async (repositoryPath, defaultBranch) => {
          const repository = this.repository(repositoryPath);
          const head = tip(repository, defaultBranch);
          if (!head)
            return err({
              message: `fatal: couldn't find remote ref ${defaultBranch}`,
              fetch: true,
            });
          if (repository.remote) repository.remoteRefs.set(defaultBranch, head);
          return ok({ tip: head, origin: repository.remote !== null });
        },
        diff: async (_repositoryPath, from, to, path) => {
          const before = this.commits.get(from)!.files;
          const after = this.commits.get(to)!.files;
          const files = this.designFiles(before, after).filter(
            (file) => !path || file.path === path,
          );
          const renamedFrom = new Map<string, string>();
          const renamedTo = new Set<string>();
          if (!path) {
            const deleted = files.filter((file) => file.status === "deleted");
            const added = files.filter((file) => file.status === "added");
            for (const oldFile of deleted) {
              const match = added.find(
                (newFile) =>
                  !renamedTo.has(newFile.path) && before[oldFile.path] === after[newFile.path],
              );
              if (!match) continue;
              renamedFrom.set(oldFile.path, match.path);
              renamedTo.add(match.path);
            }
          }
          return ok(
            files
              .map((file) => {
                if (renamedTo.has(file.path)) return "";
                const renamed = renamedFrom.get(file.path);
                if (renamed)
                  return (
                    `diff --git a/${file.path} b/${renamed}\n` +
                    `similarity index 100%\n` +
                    `rename from ${file.path}\n` +
                    `rename to ${renamed}\n`
                  );
                const oldHeader = file.status === "added" ? "--- /dev/null" : `--- a/${file.path}`;
                const newHeader =
                  file.status === "deleted" ? "+++ /dev/null" : `+++ b/${file.path}`;
                if (file.binary)
                  return (
                    `diff --git a/${file.path} b/${file.path}\n` +
                    `${oldHeader}\n${newHeader}\n` +
                    `Binary files a/${file.path} and b/${file.path} differ\n`
                  );
                const hunks = file.hunks
                  .map(
                    (hunk) =>
                      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n` +
                      hunk.lines
                        .map(
                          (line) =>
                            ({ add: "+", del: "-", ctx: " " })[line.kind] + line.text + "\n",
                        )
                        .join(""),
                  )
                  .join("");
                return (
                  `diff --git a/${file.path} b/${file.path}\n` +
                  `${oldHeader}\n${newHeader}\n${hunks}`
                );
              })
              .join(""),
          );
        },
        changedPaths: async (repositoryPath, from, to) => {
          const repository = this.repository(repositoryPath);
          const resolvedFrom = this.resolve(repository, from);
          const resolvedTo = this.resolve(repository, to);
          if (!resolvedFrom || !resolvedTo) return err({ message: "fatal: bad revision" });
          return ok(this.changed(resolvedFrom, resolvedTo));
        },
        push: async (repositoryPath, commit, defaultBranch) => {
          const repository = this.repository(repositoryPath);
          if (!repository.remote)
            return err({ message: "fatal: 'origin' does not appear to be a git repository" });
          const current = repository.remote.branches.get(defaultBranch);
          if (current && !this.ancestors(commit).has(current))
            return err({
              message: `! [rejected]        ${commit.slice(0, 7)} -> ${defaultBranch} (non-fast-forward)`,
            });
          repository.remote.branches.set(defaultBranch, commit);
          repository.remoteRefs.set(defaultBranch, commit);
          return ok(undefined);
        },
        hasOrigin: async (repositoryPath) => this.repository(repositoryPath).remote !== null,
        pushBranch: async (repositoryPath, branch, commit, forceWithLease) => {
          const repository = this.repository(repositoryPath);
          if (!repository.remote)
            return err({ message: "fatal: 'origin' does not appear to be a git repository" });
          const current = repository.remote.branches.get(branch);
          if (current && !forceWithLease && !this.ancestors(commit).has(current))
            return err({
              message: `! [rejected]        ${commit.slice(0, 7)} -> ${branch} (non-fast-forward)`,
            });
          repository.remote.branches.set(branch, commit);
          repository.remoteRefs.set(branch, commit);
          return ok(undefined);
        },
        deleteRemoteBranch: async (repositoryPath, branch) => {
          const repository = this.repository(repositoryPath);
          repository.remote?.branches.delete(branch);
          repository.remoteRefs.delete(branch);
        },
        hasRemoteBranch: async (repositoryPath, branch) =>
          this.repository(repositoryPath).remote?.branches.has(branch) ?? false,
        advance: async (repositoryPath, { defaultBranch, from, to }) => {
          const repository = this.repository(repositoryPath);
          const current = repository.branches.get(defaultBranch);
          if (current === undefined)
            return err({ message: "fatal: Needed a single revision", kind: "failed" as const });
          if (current !== from) return err({ message: "moved", kind: "moved" as const });
          const tree = this.liveTrees().find(
            (t) => t.repository === repository && t.branch === defaultBranch,
          );
          if (tree && tree.uncommitted.length)
            return err({ message: "dirty", kind: "dirty" as const });
          repository.branches.set(defaultBranch, to);
          if (tree) this.checkoutFiles(tree, from, to);
          return ok(undefined);
        },
        fastForward: async (repositoryPath, defaultBranch) => {
          const tree = this.liveTree(repositoryPath);
          const repository = this.repository(repositoryPath);
          const remote = repository.remote?.branches.get(defaultBranch);
          if (!tree || tree.branch !== defaultBranch || tree.uncommitted.length || !remote)
            return false;
          const head = this.headOf(tree);
          if (!this.ancestors(remote).has(head)) return false;
          repository.remoteRefs.set(defaultBranch, remote);
          repository.branches.set(defaultBranch, remote);
          this.checkoutFiles(tree, head, remote);
          return true;
        },
        isAncestor: async (_repositoryPath, commit, head) => {
          if (!this.commits.has(head) || !this.commits.has(commit))
            return err({ message: "fatal: Not a valid object name" });
          return ok(this.ancestors(head).has(commit));
        },
      },
      "improvement.",
    );
  }

  private instrument<T extends object>(port: T, prefix = ""): T {
    const wrapped = {} as Record<string, unknown>;
    for (const [name, implementation] of Object.entries(port)) {
      const method = `${prefix}${name}`;
      wrapped[name] = async (...args: unknown[]) => {
        this.calls.push({ method, args });
        await this.anyBefore?.(method, args);
        for (const hook of this.befores.get(method) ?? [])
          await (hook as Hook)(...(args as never[]));
        const failure = this.failures.findIndex((f) => f.method === method);
        if (failure >= 0) {
          const { error, persistent } = this.failures[failure]!;
          if (!persistent) this.failures.splice(failure, 1);
          return err({ code: error.code ?? "worktree_failed", message: error.message });
        }
        const result = await (implementation as (...a: unknown[]) => Promise<unknown>)(...args);
        for (const hook of this.afters.get(method) ?? [])
          await (hook as Hook)(...(args as never[]));
        await this.anyAfter?.(method, args);
        return result;
      };
    }
    return wrapped as T;
  }

  private createTree(
    repository: Repository,
    path: string,
    branch: string | null,
    start: string | null,
    detach: boolean,
  ): Result<void, WorktreeError> {
    if (
      this.liveTree(path) ||
      (this.onDisk(path) && (!lstatSync(path).isDirectory() || readdirSync(path).length > 0))
    )
      return err(WORKTREE_CONFLICT);
    let head: string;
    if (detach) {
      const resolved = start === null ? null : this.resolve(repository, start);
      if (!resolved) return err(failed(`fatal: invalid reference: ${start}`));
      head = resolved;
    } else if (start === null) {
      const existing = repository.branches.get(branch!);
      if (!existing) return err(failed(`fatal: invalid reference: ${branch}`));
      if (this.liveTrees().some((t) => t.repository === repository && t.branch === branch))
        return err(WORKTREE_CONFLICT);
      head = existing;
    } else {
      if (repository.branches.has(branch!)) return err(WORKTREE_CONFLICT);
      const resolved = this.resolve(repository, start);
      if (!resolved) return err(failed(`fatal: invalid reference: ${start}`));
      head = resolved;
      repository.branches.set(branch!, head);
    }
    const name = this.registrationName(repository, basename(path));
    const registration = this.registration(repository, name);
    mkdirSync(registration, { recursive: true });
    writeFileSync(join(registration, "gitdir"), `${join(path, ".git")}\n`);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, ".git"), `gitdir: ${registration}\n`);
    const tree: Tree = {
      path,
      repository,
      name,
      branch: detach ? null : branch,
      detachedHead: detach ? head : null,
      locked: null,
      uncommitted: [],
      mergeHead: null,
      sparse: null,
    };
    this.trees.set(path, tree);
    this.admins.set(physicalDirectory(registration)!, tree);
    this.writeFiles(path, this.commits.get(head)!.files);
    return ok(undefined);
  }

  private relocate(tree: Tree, to: string): void {
    this.trees.delete(tree.path);
    tree.path = to;
    this.trees.set(to, tree);
    if (tree.name)
      writeFileSync(
        join(this.registration(tree.repository, tree.name), "gitdir"),
        `${join(to, ".git")}\n`,
      );
  }

  private liveTrees(): Tree[] {
    for (const tree of this.trees.values())
      if (tree.name && !existsSync(this.registration(tree.repository, tree.name)))
        this.trees.delete(tree.path);
    return [...this.trees.values()];
  }

  private liveTree(path: string): Tree | undefined {
    const tree = this.trees.get(path);
    if (tree?.name && !existsSync(this.registration(tree.repository, tree.name))) {
      this.trees.delete(path);
      return undefined;
    }
    return tree;
  }

  private listTrees(repository: Repository): GitWorktree[] {
    const trees = this.liveTrees().filter((t) => t.repository === repository);
    const main = trees.filter((t) => t.name === null);
    const linked = trees
      .filter((t) => t.name !== null)
      .sort((a, b) => (a.name! < b.name! ? -1 : a.name! > b.name! ? 1 : 0));
    return [...main, ...linked].map((tree) => ({
      path: tree.path,
      branch: tree.branch,
      head: this.headOf(tree),
      locked: this.lockReason(tree),
    }));
  }

  private lockReason(tree: Tree): string | null {
    if (tree.locked !== null) return tree.locked;
    if (!tree.name) return null;
    try {
      return readFileSync(join(this.registration(tree.repository, tree.name), "locked"), "utf8");
    } catch {
      return null;
    }
  }

  private unpushed(
    repository: Repository,
    defaultBranch: string,
    head: string,
    mergedPrHeads: readonly string[] = [],
  ): number {
    const known = new Set<string>();
    const bases = [
      ...repository.remoteRefs.values(),
      repository.branches.get(defaultBranch),
      ...mergedPrHeads.filter((sha) => this.commits.has(sha)),
    ].filter((sha): sha is string => !!sha);
    for (const base of bases) for (const sha of this.ancestors(base)) known.add(sha);
    return [...this.ancestors(head)].filter((sha) => !known.has(sha)).length;
  }

  private unmerged(
    repository: Repository,
    defaultBranch: string,
    head: string,
    mergedPrHeads: readonly string[] = [],
  ): number {
    const known = new Set<string>();
    const bases = [
      repository.branches.get(defaultBranch),
      repository.remoteRefs.get(defaultBranch),
      ...mergedPrHeads.filter((sha) => this.commits.has(sha)),
    ].filter((sha): sha is string => !!sha);
    for (const base of bases) for (const sha of this.ancestors(base)) known.add(sha);
    return [...this.ancestors(head)].filter((sha) => !known.has(sha)).length;
  }

  ancestors(sha: string): Set<string> {
    const seen = new Set<string>();
    const stack = [sha];
    while (stack.length) {
      const next = stack.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...(this.commits.get(next)?.parents ?? []));
    }
    return seen;
  }

  mergeBases(a: string, b: string): string[] {
    const left = this.ancestors(a);
    const common = [...this.ancestors(b)].filter((sha) => left.has(sha) && this.commits.has(sha));
    return common.filter(
      (sha) => !common.some((other) => other !== sha && this.ancestors(other).has(sha)),
    );
  }

  private mergeFiles(
    base: Record<string, string>,
    ours: Record<string, string>,
    theirs: Record<string, string>,
    labels: { ours: string; theirs: string },
  ) {
    const files: Record<string, string> = {};
    const conflicts: string[] = [];
    const textConflicts: string[] = [];
    const names = [
      ...new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]),
    ];
    for (const name of names.sort()) {
      const [b, o, t] = [base[name], ours[name], theirs[name]];
      if (o === t || t === b) {
        if (o !== undefined) files[name] = o;
      } else if (o === b) {
        if (t !== undefined) files[name] = t;
      } else if (
        o !== undefined &&
        t !== undefined &&
        !o.startsWith(GITLINK) &&
        !t.startsWith(GITLINK)
      ) {
        const merged = mergeLines(b ?? "", o, t, labels);
        files[name] = merged.text;
        if (merged.conflicted) {
          conflicts.push(name);
          if (b !== undefined) textConflicts.push(name);
        }
      } else {
        if (o !== undefined) files[name] = o;
        conflicts.push(name);
      }
    }
    return { files, conflicts, textConflicts };
  }

  private changedFiles(before: Record<string, string>, after: Record<string, string>): string[] {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((name) => before[name] !== after[name])
      .sort();
  }

  private changed(from: string, to: string): string[] {
    return this.changedFiles(this.commits.get(from)!.files, this.commits.get(to)!.files);
  }

  private designFiles(before: Record<string, string>, after: Record<string, string>) {
    return this.changedFiles(before, after).map((path) => {
      const [old, next] = [before[path], after[path]];
      const status = old === undefined ? "added" : next === undefined ? "deleted" : "modified";
      const binary = (old ?? "").includes("\0") || (next ?? "").includes("\0");
      if (binary) return { path, status, binary, hunks: [] };
      const lines = diffLines(old ?? "", next ?? "");
      const oldLines = lines.filter((line) => line.kind !== "add").length;
      const newLines = lines.filter((line) => line.kind !== "del").length;
      return {
        path,
        status,
        binary,
        hunks: [
          { oldStart: oldLines ? 1 : 0, oldLines, newStart: newLines ? 1 : 0, newLines, lines },
        ],
      };
    });
  }

  private filesAt(repository: Repository, revision: string): Record<string, string> | null {
    const snapshot = this.snapshots.get(revision);
    if (snapshot) return snapshot;
    const sha = this.resolve(repository, revision.replace(/\^\{(commit|tree)\}$/, ""));
    return sha ? (this.commits.get(sha)?.files ?? null) : null;
  }

  private resolve(repository: Repository, ref: string): string | null {
    if (ref.endsWith("^")) {
      const child = this.resolve(repository, ref.slice(0, -1));
      return (child && this.commits.get(child)?.parents[0]) ?? null;
    }
    if (ref.startsWith("refs/heads/")) return repository.branches.get(ref.slice(11)) ?? null;
    if (ref.startsWith("refs/remotes/origin/"))
      return repository.remoteRefs.get(ref.slice(20)) ?? null;
    if (ref.startsWith("refs/tags/")) return repository.tags.get(ref.slice(10)) ?? null;
    return (
      repository.tags.get(ref) ??
      repository.branches.get(ref) ??
      (ref.startsWith("origin/") ? repository.remoteRefs.get(ref.slice(7)) : undefined) ??
      (this.commits.has(ref) ? ref : null)
    );
  }

  private moveHead(tree: Tree, sha: string): void {
    if (tree.branch) tree.repository.branches.set(tree.branch, sha);
    else tree.detachedHead = sha;
  }

  private headOf(tree: Tree): string {
    const sha = tree.branch ? tree.repository.branches.get(tree.branch) : tree.detachedHead;
    if (!sha) throw new Error(`HEAD がありません: ${tree.path}`);
    return sha;
  }

  private gitDir(tree: Tree): string {
    return tree.name
      ? this.registration(tree.repository, tree.name)
      : join(tree.repository.path, ".git");
  }

  private branchLock(repository: Repository, branch: string): string {
    return join(repository.path, ".git", "refs", "heads", `${branch}.lock`);
  }

  private refLockedAt(repository: Repository, branch: string): boolean {
    return (
      this.heldRefs.has(this.refKey(repository, branch)) ||
      existsSync(this.branchLock(repository, branch))
    );
  }

  private refLocked(tree: Tree): boolean {
    return (
      (tree.branch !== null && this.refLockedAt(tree.repository, tree.branch)) ||
      this.heldRefs.has(`${tree.path}:HEAD`) ||
      existsSync(join(this.gitDir(tree), "HEAD.lock"))
    );
  }

  private holdLocks(
    paths: string[],
    observer?: LockObserver,
  ): { release(): void; files: { path: string; key: string }[] } | null {
    const held: { path: string; key: string; release(): void }[] = [];
    const release = () => {
      for (const lock of held.reverse()) lock.release();
      held.length = 0;
    };
    for (const path of new Set(paths)) {
      try {
        if (observer) {
          const lock = acquireRecordedGitLock(path, observer);
          held.push({ path, key: lock.file.key, release: lock.release });
        } else {
          mkdirSync(dirname(path), { recursive: true });
          closeSync(openSync(path, "wx"));
          held.push({ path, key: path, release: () => rmSync(path, { force: true }) });
        }
      } catch {
        release();
        return null;
      }
    }
    return { release, files: held.map(({ path, key }) => ({ path, key })) };
  }

  private createCommit(
    parents: string[],
    message: string,
    files: Record<string, string>,
    time?: number,
  ): string {
    const sha = createHash("sha1")
      .update(`${++this.sequence}\0${message}`)
      .digest("hex");
    this.commits.set(sha, { sha, parents, message, time: time ?? ++this.clock, files });
    return sha;
  }

  private apply(parent: string, files: Record<string, string | null>): Record<string, string> {
    const next = { ...this.commits.get(parent)!.files };
    for (const [name, contents] of Object.entries(files)) {
      if (contents === null) delete next[name];
      else next[name] = contents;
    }
    return next;
  }

  private checkoutFiles(tree: Tree, from: string, to: string): void {
    const before = this.commits.get(from)!.files;
    const after = this.commits.get(to)!.files;
    this.writeFiles(
      tree.path,
      Object.fromEntries(
        this.changedFiles(before, after).map((name) => [name, after[name] ?? null]),
      ),
    );
  }

  private writeFiles(path: string, files: Record<string, string | null>): void {
    for (const [name, contents] of Object.entries(files)) {
      const file = join(path, name);
      if (contents === null) rmSync(file, { force: true, recursive: true });
      else if (contents.startsWith(GITLINK)) mkdirSync(file, { recursive: true });
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, contents);
      }
    }
  }

  private readDisk(path: string, name: string): string | null {
    try {
      return readFileSync(join(path, name), "utf8");
    } catch {
      return null;
    }
  }

  private onDisk(path: string): boolean {
    try {
      lstatSync(path);
      return true;
    } catch {
      return false;
    }
  }

  private registrationName(repository: Repository, base: string): string {
    let name = base;
    for (let n = 1; existsSync(this.registration(repository, name)); n++) name = `${base}${n}`;
    return name;
  }

  private registration(repository: Repository, name: string): string {
    return join(repository.path, ".git", "worktrees", name);
  }

  private refKey(repository: Repository, branch: string): string {
    return `${repository.path}:refs/heads/${branch}`;
  }

  private repository(path: string): Repository {
    const repository = this.repositoryAt(path);
    if (!repository) throw new Error(`偽物の git にリポジトリがありません: ${path}`);
    return repository;
  }

  private repositoryAt(path: string): Repository | null {
    const direct = this.liveTree(path)?.repository ?? this.repositories.get(path);
    if (direct) return direct;
    const containing = this.liveTrees()
      .filter((t) => path.startsWith(`${t.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return containing?.repository ?? null;
  }

  private tree(path: string): Tree {
    const tree = this.liveTree(path);
    if (!tree) throw new Error(`偽物の git に worktree がありません: ${path}`);
    return tree;
  }
}
