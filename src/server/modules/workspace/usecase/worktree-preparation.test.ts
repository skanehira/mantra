import { ok, err } from "neverthrow";
import { describe, expect, it, vi } from "vite-plus/test";
import type { WorktreeActivityLease } from "../../../../shared/workspace/worktree-activity";
import {
  worktreeFetchNotice,
  worktreeInterruptedMessage,
  worktreeProjectRemovedMessage,
} from "../../../../shared/workspace/worktree-preparation";
import type { WorktreeRecord } from "../domain/worktree-ports";
import type {
  PreparationConversation,
  PreparationProject,
  PreparationRecord,
  WorktreePreparationRepositoryPort,
} from "../domain/worktree-preparation";
import {
  abortPreparingForProject,
  recoverInterruptedPreparations,
  retryWorktreePreparation,
  runWorktreePreparation,
  type WorktreePreparationDeps,
} from "./worktree-preparation";

const record: WorktreeRecord = {
  id: "w1",
  projectId: "p1",
  path: "/project/.claude/worktrees/draft",
  branch: "draft",
  branchCreated: true,
  origin: "user",
};

const project = { id: "p1", path: "/project", defaultBranch: "main", removedAt: null };

function preparation(values: Partial<PreparationRecord> = {}): PreparationRecord {
  return {
    conversationId: "c1",
    worktreeId: "w1",
    state: "preparing",
    phase: "starting",
    startedAt: 100,
    finishedAt: null,
    error: null,
    notice: null,
    ...values,
  };
}

function lease() {
  const release = vi.fn();
  const value: WorktreeActivityLease = {
    acquire: () => {},
    release,
  };
  return { lease: value, release };
}

function fixture(
  overrides: {
    preparation?: PreparationRecord | null;
    conversation?: PreparationConversation | null;
    project?: PreparationProject | null;
    record?: WorktreeRecord;
    git?: Partial<WorktreePreparationDeps["git"]>;
    acquire?: WorktreePreparationDeps["acquire"];
    queued?: number;
    usedByOther?: boolean;
    fetchTimeoutMs?: number;
  } = {},
) {
  let current = overrides.preparation === undefined ? preparation() : overrides.preparation;
  const conversation =
    overrides.conversation === undefined
      ? {
          id: "c1",
          projectId: "p1",
          kind: "chat",
          stage: null,
          stageChangedAt: null,
          stageManual: false,
          cwd: record.path,
          worktreeId: "w1",
          pullRequests: [],
        }
      : overrides.conversation;
  const proj = overrides.project === undefined ? project : overrides.project;
  const worktreeRecord = overrides.record ?? record;
  const calls: string[] = [];
  const changed: [string, string][] = [];
  const delivered: string[] = [];
  const repository: WorktreePreparationRepositoryPort = {
    find: () => ok(current),
    findByWorktree: () => ok(current),
    conversation: () => ok(conversation),
    project: () => ok(proj),
    updatePhase: (_id, phase) => {
      calls.push(`phase:${phase}`);
      if (!current || current.state !== "preparing") return ok(false);
      current = { ...current, phase };
      return ok(true);
    },
    complete: (_id, notice, finishedAt) => {
      calls.push("complete");
      if (!current || current.state !== "preparing") return ok(false);
      current = { ...current, state: "ready", phase: null, notice, finishedAt, error: null };
      return ok(true);
    },
    fail: (_id, error, finishedAt) => {
      calls.push("fail");
      if (!current || current.state !== "preparing") return ok(false);
      current = { ...current, state: "failed", phase: null, error, finishedAt, notice: null };
      return ok(true);
    },
    startRetry: (_id, startedAt) => {
      calls.push("startRetry");
      if (!current || current.state !== "failed") return ok(false);
      current = {
        ...current,
        state: "preparing",
        phase: "starting",
        startedAt,
        finishedAt: null,
        error: null,
        notice: null,
      };
      return ok(true);
    },
    failRetry: (_id, error, finishedAt) => {
      calls.push("failRetry");
      if (current?.state === "preparing")
        current = { ...current, state: "failed", phase: null, error, finishedAt, notice: null };
      return ok(undefined);
    },
    failPreparing: (reason, finishedAt, projectId) => {
      calls.push(`failPreparing:${reason}:${projectId ?? ""}`);
      if (current?.state === "preparing")
        current = { ...current, state: "failed", phase: null, error: reason, finishedAt };
      return ok(current ? [current.conversationId] : []);
    },
    preparingForProject: () => ok(current?.state === "preparing" ? [current] : []),
    queuedCount: () => ok(overrides.queued ?? 0),
    otherConversationsUsing: () => ok(overrides.usedByOther ?? false),
    blockedWorktreeIds: () => ok([]),
    preparationState: () => ok(current?.state ?? null),
  };
  const git: WorktreePreparationDeps["git"] = {
    list: async () => ok([]),
    exists: async () => ok(false),
    branchTip: async () => ok(null),
    removeForce: async () => ok(undefined),
    deleteBranch: async () => ok(undefined),
    exclude: async () => ok(undefined),
    fetch: async () => ok(undefined),
    add: async () => ok(undefined),
    resolveStart: async () => ok("sha-1"),
    ...overrides.git,
  };
  const deps: WorktreePreparationDeps = {
    repository,
    worktrees: {
      find: () => ok(worktreeRecord),
      abandon: () => ok(undefined),
    },
    git,
    now: () => 200,
    schedule: () => () => {},
    ...(overrides.fetchTimeoutMs === undefined ? {} : { fetchTimeoutMs: overrides.fetchTimeoutMs }),
    changed: (conversationId, projectId) => changed.push([conversationId, projectId]),
    deliver: async (conversationId) => {
      delivered.push(conversationId);
    },
    acquire:
      overrides.acquire ??
      (() =>
        ok<WorktreeActivityLease, never>({
          acquire: () => {},
          release: () => {},
        })),
  };
  return {
    deps,
    calls,
    changed,
    delivered,
    current: () => current,
  };
}

describe("worktree を裏で作るユースケース", () => {
  it("新しいブランチのときは starting・fetching・creating・verifying の順に進め、ready にして預けた指示を届ける", async () => {
    const f = fixture({ queued: 1 });
    const { lease: held, release } = lease();
    const phases: string[] = [];
    const deps = {
      ...f.deps,
      git: {
        ...f.deps.git,
        fetch: async () => {
          phases.push("fetch");
          return ok(undefined);
        },
        add: async () => {
          phases.push("add");
          return ok(undefined);
        },
        resolveStart: async () => {
          phases.push("resolve");
          return ok("sha-1");
        },
        list: async () => {
          phases.push("list");
          return ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]);
        },
      },
    };

    await runWorktreePreparation(
      { conversationId: "c1", worktreeId: "w1", projectId: "p1", lease: held },
      deps,
    );

    expect(f.calls).toEqual(["phase:fetching", "phase:creating", "phase:verifying", "complete"]);
    expect(phases).toEqual(["fetch", "add", "resolve", "list"]);
    expect(f.current()).toMatchObject({
      state: "ready",
      phase: null,
      notice: null,
      finishedAt: 200,
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(f.changed).toEqual([
      ["c1", "p1"],
      ["c1", "p1"],
      ["c1", "p1"],
      ["c1", "p1"],
    ]);
    expect(f.delivered).toEqual(["c1"]);
  });

  it("既存のブランチで作るときは fetching を飛ばし、予約どおりのブランチを起点のコミットで確かめる", async () => {
    const f = fixture({
      record: { ...record, branchCreated: false },
      git: {
        fetch: async () => {
          throw new Error("fetch してはいけません");
        },
        add: async (_cwd, _path, branch, start) => {
          expect({ branch, start }).toEqual({ branch: "draft", start: null });
          return ok(undefined);
        },
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
      },
    });
    const { lease: held } = lease();

    await runWorktreePreparation(
      { conversationId: "c1", worktreeId: "w1", projectId: "p1", lease: held },
      f.deps,
    );

    expect(f.calls).toEqual(["phase:creating", "phase:verifying", "complete"]);
    expect(f.current()).toMatchObject({ state: "ready", notice: null });
  });

  it("取得に失敗すると手元の既定ブランチを起点にして注意の文を残す", async () => {
    const f = fixture({
      git: {
        fetch: async () => err({ code: "worktree_failed", message: "fatal: fetch failed" }),
        add: async (_cwd, _path, _branch, start) => {
          expect(start).toBe("refs/heads/main");
          return ok(undefined);
        },
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
      },
    });
    const { lease: held } = lease();

    await runWorktreePreparation(
      { conversationId: "c1", worktreeId: "w1", projectId: "p1", lease: held },
      f.deps,
    );

    expect(f.current()).toMatchObject({ state: "ready", notice: worktreeFetchNotice });
  });

  it("取得が 5 秒を超えると打ち切り、手元の既定ブランチを起点にして注意の文を残す", async () => {
    const f = fixture({
      fetchTimeoutMs: 5_000,
      git: {
        fetch: async (_cwd, _branch, signal) => {
          expect(signal?.aborted).toBe(true);
          return err({ code: "worktree_failed", message: "fatal: aborted" });
        },
        add: async (_cwd, _path, _branch, start) => {
          expect(start).toBe("refs/heads/main");
          return ok(undefined);
        },
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
      },
    });
    const timers: { callback: () => void; ms: number }[] = [];
    const deps = {
      ...f.deps,
      schedule: (callback: () => void, ms: number) => {
        timers.push({ callback, ms });
        callback();
        return () => {};
      },
    };
    const { lease: held } = lease();
    const controller = new AbortController();

    await runWorktreePreparation(
      {
        conversationId: "c1",
        worktreeId: "w1",
        projectId: "p1",
        lease: held,
        signal: controller.signal,
      },
      deps,
    );

    expect(timers).toEqual([{ callback: expect.any(Function), ms: 5_000 }]);
    expect(f.current()).toMatchObject({ state: "ready", notice: worktreeFetchNotice });
  });

  it("add が失敗すると、作った worktree とブランチを予約と照合して片付け、failed にして預けた指示を届けない", async () => {
    const removed: string[] = [];
    const deleted: [string, string][] = [];
    const f = fixture({
      queued: 1,
      git: {
        add: async () => err({ code: "worktree_failed", message: "fatal: hook failed" }),
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
        exists: async () => ok(true),
        removeForce: async (_cwd, path) => {
          removed.push(path);
          return ok(undefined);
        },
        branchTip: async () => ok("sha-1"),
        deleteBranch: async (_cwd, branch) => {
          deleted.push([_cwd, branch]);
          return ok(undefined);
        },
      },
    });
    const { lease: held, release } = lease();

    await runWorktreePreparation(
      { conversationId: "c1", worktreeId: "w1", projectId: "p1", lease: held },
      f.deps,
    );

    expect(removed).toEqual([record.path]);
    expect(deleted).toEqual([["/project", "draft"]]);
    expect(f.current()).toMatchObject({
      state: "failed",
      phase: null,
      error: "fatal: hook failed",
      finishedAt: 200,
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(f.delivered).toEqual([]);
  });

  it("既存のブランチを使ったときは、失敗してもブランチを消さない", async () => {
    const deleteBranch = vi.fn();
    const f = fixture({
      record: { ...record, branchCreated: false },
      git: {
        add: async () => err({ code: "worktree_failed", message: "fatal: hook failed" }),
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
        exists: async () => ok(true),
        removeForce: async () => ok(undefined),
        branchTip: async () => ok("sha-1"),
        deleteBranch,
      },
    });
    const { lease: held } = lease();

    await runWorktreePreparation(
      { conversationId: "c1", worktreeId: "w1", projectId: "p1", lease: held },
      f.deps,
    );

    expect(deleteBranch).not.toHaveBeenCalled();
    expect(f.current()).toMatchObject({ state: "failed" });
  });

  it("照合できない worktree は残し、場所を失敗の理由に添える", async () => {
    const removeForce = vi.fn();
    const f = fixture({
      git: {
        add: async () => err({ code: "worktree_failed", message: "fatal: hook failed" }),
        list: async () => ok([{ path: record.path, branch: "other", head: "sha-1", locked: null }]),
        exists: async () => ok(true),
        removeForce,
      },
    });
    const { lease: held } = lease();

    await runWorktreePreparation(
      { conversationId: "c1", worktreeId: "w1", projectId: "p1", lease: held },
      f.deps,
    );

    expect(removeForce).not.toHaveBeenCalled();
    expect(f.current()?.error).toContain(record.path);
  });

  it("ほかの会話が使う worktree は残し、場所を失敗の理由に添える", async () => {
    const removeForce = vi.fn();
    const f = fixture({
      usedByOther: true,
      git: {
        add: async () => err({ code: "worktree_failed", message: "fatal: hook failed" }),
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
        exists: async () => ok(true),
        removeForce,
      },
    });
    const { lease: held } = lease();

    await runWorktreePreparation(
      { conversationId: "c1", worktreeId: "w1", projectId: "p1", lease: held },
      f.deps,
    );

    expect(removeForce).not.toHaveBeenCalled();
    expect(f.current()?.error).toContain(record.path);
  });

  it("中断の合図では、作成を止めて途中の worktree を片付けてから理由を残す", async () => {
    const controller = new AbortController();
    const f = fixture({
      git: {
        add: async () => {
          controller.abort(worktreeProjectRemovedMessage);
          return err({ code: "worktree_failed", message: "fatal: aborted" });
        },
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
        exists: async () => ok(true),
        removeForce: async () => ok(undefined),
        branchTip: async () => ok("sha-1"),
        deleteBranch: async () => ok(undefined),
      },
    });
    const { lease: held } = lease();

    await runWorktreePreparation(
      {
        conversationId: "c1",
        worktreeId: "w1",
        projectId: "p1",
        lease: held,
        signal: controller.signal,
      },
      f.deps,
    );

    expect(f.current()).toMatchObject({
      state: "failed",
      error: worktreeProjectRemovedMessage,
    });
  });
});

describe("失敗した worktree の作り直し", () => {
  it("作成中の会話では 409 の理由を返す", async () => {
    const f = fixture({ preparation: preparation({ state: "preparing" }) });
    const result = await retryWorktreePreparation("c1", f.deps);
    expect(result._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "worktree を作成中です。",
    });
  });

  it("作成済みの会話では 409 の理由を返す", async () => {
    const f = fixture({ preparation: preparation({ state: "ready" }) });
    const result = await retryWorktreePreparation("c1", f.deps);
    expect(result._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "worktree は作成済みです。",
    });
  });

  it("準備の行が無い会話では 409 の理由を返す", async () => {
    const f = fixture({ preparation: null });
    const result = await retryWorktreePreparation("c1", f.deps);
    expect(result._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "worktree を作成する会話ではありません。",
    });
  });

  it("終了した会話では 409 の理由を返す", async () => {
    const f = fixture({
      preparation: preparation({ state: "failed", error: "fatal: x" }),
      conversation: {
        id: "c1",
        projectId: "p1",
        kind: "chat",
        stage: "withdrawn",
        stageChangedAt: 1,
        stageManual: true,
        cwd: record.path,
        worktreeId: "w1",
        pullRequests: [],
      },
    });
    const result = await retryWorktreePreparation("c1", f.deps);
    expect(result._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "終了した会話では worktree を作り直せません。",
    });
  });

  it("解除済みのプロジェクトでは 409 の理由を返す", async () => {
    const f = fixture({
      preparation: preparation({ state: "failed", error: "fatal: x" }),
      project: { ...project, removedAt: 1 },
    });
    const result = await retryWorktreePreparation("c1", f.deps);
    expect(result._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: "プロジェクトの登録が解除されています。",
    });
  });

  it("失敗から作成中へ条件付きで書き換え、共有排他を取って途中の worktree を片付ける", async () => {
    const removed: string[] = [];
    const { lease: held, release } = lease();
    const f = fixture({
      preparation: preparation({
        state: "failed",
        phase: null,
        error: "fatal: x",
        finishedAt: 150,
      }),
      git: {
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
        exists: async () => ok(true),
        removeForce: async (_cwd, path) => {
          removed.push(path);
          return ok(undefined);
        },
        branchTip: async () => ok("sha-1"),
        deleteBranch: async () => ok(undefined),
      },
      acquire: () => ok(held),
    });

    const result = await retryWorktreePreparation("c1", f.deps);

    expect(result.isOk()).toBe(true);
    expect(result._unsafeUnwrap()).toEqual({
      conversationId: "c1",
      worktreeId: "w1",
      projectId: "p1",
      lease: held,
    });
    expect(f.calls).toEqual(["startRetry"]);
    expect(f.current()).toMatchObject({
      state: "preparing",
      phase: "starting",
      startedAt: 200,
      finishedAt: null,
      error: null,
      notice: null,
    });
    expect(removed).toEqual([record.path]);
    expect(release).not.toHaveBeenCalled();
    expect(f.changed).toEqual([["c1", "p1"]]);
  });

  it("共有排他を取れないときは failed に戻し、場所を添えた理由で 409 を返す", async () => {
    const f = fixture({
      preparation: preparation({ state: "failed", phase: null, error: "fatal: x" }),
      acquire: () =>
        err({
          code: "conflict",
          message: "worktree を削除しています。完了してから、もう一度操作してください",
        }),
    });

    const result = await retryWorktreePreparation("c1", f.deps);

    expect(result._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: `worktree を削除しています。完了してから、もう一度操作してください (${record.path})`,
    });
    expect(f.calls).toEqual(["startRetry", "failRetry"]);
    expect(f.current()).toMatchObject({
      state: "failed",
      phase: null,
      error: `worktree を削除しています。完了してから、もう一度操作してください (${record.path})`,
      finishedAt: 200,
    });
    expect(f.changed).toEqual([["c1", "p1"]]);
  });

  it("途中の worktree を片付けられないときは failed に戻し、場所を添えた理由で 409 を返す", async () => {
    const { lease: held, release } = lease();
    const f = fixture({
      preparation: preparation({ state: "failed", phase: null, error: "fatal: x" }),
      acquire: () => ok(held),
      git: {
        list: async () => ok([{ path: record.path, branch: "other", head: "sha-1", locked: null }]),
        exists: async () => ok(true),
      },
    });

    const result = await retryWorktreePreparation("c1", f.deps);

    expect(result._unsafeUnwrapErr()).toEqual({
      code: "conflict",
      message: `${record.path} は予約したブランチと一致しないため片付けられませんでした`,
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(f.current()).toMatchObject({ state: "failed", phase: null, finishedAt: 200 });
  });
});

describe("起動時とプロジェクト解除の片付け", () => {
  it("起動時に準備中だった行を失敗にし、中断された理由を書く", () => {
    const f = fixture({ preparation: preparation({ state: "preparing" }) });
    const ids = recoverInterruptedPreparations(f.deps);
    expect(ids).toEqual(["c1"]);
    expect(f.current()).toMatchObject({
      state: "failed",
      phase: null,
      error: worktreeInterruptedMessage,
      finishedAt: 200,
    });
  });

  it("プロジェクトの解除では、そのプロジェクトの準備中の行を止めて途中の worktree を片付け、理由を書く", async () => {
    const removed: string[] = [];
    const { lease: held } = lease();
    const f = fixture({
      preparation: preparation({ state: "preparing" }),
      git: {
        list: async () => ok([{ path: record.path, branch: "draft", head: "sha-1", locked: null }]),
        exists: async () => ok(true),
        removeForce: async (_cwd, path) => {
          removed.push(path);
          return ok(undefined);
        },
        branchTip: async () => ok("sha-1"),
        deleteBranch: async () => ok(undefined),
      },
      acquire: () => ok(held),
    });

    await abortPreparingForProject("p1", worktreeProjectRemovedMessage, f.deps);

    expect(removed).toEqual([record.path]);
    expect(f.current()).toMatchObject({
      state: "failed",
      error: worktreeProjectRemovedMessage,
    });
  });
});
