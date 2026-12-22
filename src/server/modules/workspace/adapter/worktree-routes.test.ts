import { createImageStore } from "../../../../runner/modules/conversation/adapter/image-store";
import type { AgentPort } from "../../../../runner/modules/conversation/domain/agent-port";
import type { Clock } from "../../../../runner/modules/conversation/domain/clock";
import { createWorkspaceAgent, WorkspaceClock } from "./worktree-conversation-test-support";
import { openDatabase } from "../../../../shared/db/open";
import { createWorktreeActivity } from "../../../../shared/workspace/sqlite-worktree-activity";
import { createIpcRoutes } from "../../../../runner/modules/conversation/adapter/ipc-routes";
import { ConversationRuntime } from "../../../../runner/modules/conversation/usecase/runtime";
import { SqliteConversationStore } from "../../../../runner/modules/conversation/adapter/sqlite-conversation-store";
import { ScriptedAgent } from "../../../../runner/modules/conversation/adapter/scripted-agent";
import { systemClock } from "../../../../runner/modules/conversation/adapter/system-clock";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { err } from "neverthrow";
import type { WorktreeDependencies } from "../domain/worktree-ports";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { worktreeCreatedSchema, worktreeListSchema } from "../../../../shared/api/worktree";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import { createWorktreeDependencies } from "./worktree-dependencies";
import type { WorktreeGitPort } from "../domain/worktree-ports";
import { FakeGit } from "../../../../test/fake-git";
import { directoriesIn } from "../../../../test/directories";

describe("worktree API", () => {
  let root: string;
  let cwd: string;
  let fake: FakeGit;
  let home: string;
  let database: OpenedDatabase;
  let sequence: number;

  function add(name: string) {
    const path = join(cwd, ".claude/worktrees", name);
    fake.addWorktree(cwd, path, { branch: name, start: "refs/heads/main" });
    return path;
  }
  function record(
    id: string,
    path: string,
    branch: string,
    origin = "user",
    branchCreated = false,
  ) {
    database.sqlite
      .prepare(
        "INSERT INTO worktrees (id, project_id, path, branch, origin, branch_created) VALUES (?, 'p', ?, ?, ?, ?)",
      )
      .run(id, path, branch, origin, Number(branchCreated));
  }
  function conversation(id: string, path: string, state = "idle", closedAt: number | null = null) {
    database.sqlite
      .prepare(
        "INSERT INTO conversations (id, project_id, kind, title, cwd, worktree_id, run_state, closed_at) VALUES (?, 'p', 'chat', ?, ?, 'w', ?, ?)",
      )
      .run(id, `会話 ${id}`, path, state, closedAt);
  }
  function request(
    path: string,
    method = "GET",
    body?: unknown,
    git: WorktreeGitPort = fake.worktreePort(),
    configure?: (deps: WorktreeDependencies) => WorktreeDependencies,
  ) {
    const deps = createWorktreeDependencies(() => database, {
      now: () => 12345,
      id: () => `w${++sequence}`,
      inboxChanged: () => {},
      git,
    });
    const app = createApp({
      build: "test",
      worktrees: configure ? configure(deps) : deps,
    });
    return app.request(
      path,
      {
        method,
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      },
      incomingWith("127.0.0.1", 50000),
    );
  }
  function row(name: string, overrides: object = {}) {
    return {
      id: expect.any(String),
      name,
      path: join(cwd, ".claude/worktrees", name),
      branch: name,
      origin: "user",
      conversations: [],
      uncommittedCount: 0,
      uncommittedSample: [],
      unpushedCount: 0,
      locked: null,
      missing: false,
      terminalId: null,
      ...overrides,
    };
  }
  function placeImage(
    sqlite: ReturnType<typeof openDatabase>["sqlite"],
    conversationId: string,
    imageId: string,
    data: Buffer,
  ) {
    const hash = `hash-${conversationId}-${imageId}`;
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO image_blobs (hash, media_type, bytes, data) VALUES (?, ?, ?, ?)",
      )
      .run(hash, "image/png", data.length, data);
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO conversation_images (conversation_id, image_id, blob_hash, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(conversationId, imageId, hash, 1000);
  }

  async function create(name: string) {
    const response = await request("/api/projects/p/worktrees", "POST", { name });
    expect(response.status).toBe(201);
    return worktreeCreatedSchema.parse(await response.json());
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "mantra-worktree-")));
    cwd = join(root, "repo");
    fake = new FakeGit();
    fake.init(cwd, { files: { "README.md": "initial\n" } });
    fake.addRemote(cwd);
    home = createTempHome();
    database = openMigratedDatabase(home);
    database.sqlite
      .prepare(
        "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('p', 'test', ?, 'main', 'w')",
      )
      .run(cwd);
    sequence = 0;
  });
  afterEach(() => {
    database.close();
    removeTempHome(home);
    rmSync(root, { recursive: true, force: true });
  });

  it("（US-065）未コミットの変更と未 push のコミットが無い worktree を消すと、worktree とアプリが作ったブランチが消え、開いた会話も閉じた会話も作り直しの印を付けてプロジェクトへ移る", async () => {
    const created = await create("safe");
    conversation("c", created.path);
    conversation("closed", created.path, "idle", 1);
    conversation("elsewhere", cwd);
    const response = await request(`/api/worktrees/${created.id}`, "DELETE");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      removedBranch: true,
      keptBranch: null,
      movedConversationIds: ["c", "closed"],
    });
    expect(existsSync(created.path)).toBe(false);
    expect(fake.branches(cwd)).toEqual(["main"]);
    expect(
      database.sqlite.prepare("SELECT removed_at FROM worktrees WHERE id = ?").get(created.id),
    ).toEqual({ removed_at: 12345 });
    expect(
      database.sqlite
        .prepare("SELECT id, cwd, worktree_id, removed_worktree_id FROM conversations ORDER BY id")
        .all(),
    ).toEqual([
      { id: "c", cwd, worktree_id: null, removed_worktree_id: created.id },
      { id: "closed", cwd, worktree_id: null, removed_worktree_id: created.id },
      { id: "elsewhere", cwd, worktree_id: "w", removed_worktree_id: null },
    ]);
    const repeated = await request(`/api/worktrees/${created.id}`, "DELETE");
    expect(repeated.status).toBe(404);
    expect(await repeated.json()).toEqual({
      error: { code: "not_found", message: "worktree がありません" },
    });
  });

  it("一覧は main を先頭に会話と件数を返し、外部の worktree だけ登録する", async () => {
    const path = add("try-cache");
    record("w", path, "try-cache");
    conversation("a", cwd);
    conversation("b", path);
    conversation("closed", path, "idle", 1);
    fake.commit(path, "local");
    fake.edit(path, "new.ts", "new");
    const external = add("external");

    const response = await request("/api/projects/p/worktrees");

    expect(response.status).toBe(200);
    expect(worktreeListSchema.parse(await response.json())).toEqual({
      worktrees: [
        {
          id: null,
          name: "main",
          path: cwd,
          branch: "main",
          origin: "main",
          conversations: [{ id: "a", title: "会話 a", runState: "idle" }],
          uncommittedCount: 0,
          uncommittedSample: [],
          unpushedCount: 0,
          locked: null,
          missing: false,
          terminalId: null,
        },
        row("external"),
        row("try-cache", {
          id: "w",
          conversations: [{ id: "b", title: "会話 b", runState: "idle" }],
          uncommittedCount: 1,
          uncommittedSample: ["new.ts"],
          unpushedCount: 1,
        }),
      ],
    });
    expect(
      database.sqlite
        .prepare("SELECT path, origin, branch_created, removed_at FROM worktrees ORDER BY path")
        .all(),
    ).toEqual([
      { path: external, origin: "user", branch_created: 0, removed_at: null },
      { path, origin: "user", branch_created: 0, removed_at: null },
    ]);
    expect((await request("/api/projects/p/worktrees")).status).toBe(200);
    expect(database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 2,
    });
  });

  it("origin の既定ブランチを fetch して新しい HEAD から作り、ローカル exclude だけ足す", async () => {
    const remoteHead = fake.commitOnRemote(cwd, "main", "remote only");

    const created = await create("try-2");

    expect(created).toEqual({ ...row("try-2"), notice: null });
    expect(fake.head(created.path)).toBe(remoteHead);
    expect(fake.currentBranch(created.path)).toBe("try-2");
    expect(fake.calls.filter(({ method }) => ["exclude", "fetch", "add"].includes(method))).toEqual(
      [
        { method: "exclude", args: [cwd] },
        { method: "fetch", args: [cwd, "main"] },
        { method: "add", args: [cwd, created.path, "try-2", "refs/remotes/origin/main"] },
      ],
    );
    expect(database.sqlite.prepare("SELECT * FROM worktrees").get()).toEqual({
      id: created.id,
      project_id: "p",
      path: created.path,
      branch: "try-2",
      branch_created: 1,
      origin: "user",
      keep_after_conversation: 0,
      removed_at: null,
    });
  });

  it("消せたときだけ、inbox の changed を worktree のプロジェクト付きで出す", async () => {
    const path = add("kept");
    record("w", path, "kept");
    fake.edit(path, "draft.ts", "new");
    const changed: string[][] = [];
    const withInbox = (deps: WorktreeDependencies): WorktreeDependencies => ({
      ...deps,
      inboxChanged: (projectIds) => changed.push(projectIds),
    });

    const refused = await request("/api/worktrees/w", "DELETE", undefined, undefined, withInbox);
    const refusedChanges = [...changed];
    rmSync(join(path, "draft.ts"));
    fake.markUncommitted(path, []);
    const removed = await request("/api/worktrees/w", "DELETE", undefined, undefined, withInbox);

    expect({ refused: refused.status, refusedChanges, removed: removed.status, changed }).toEqual({
      refused: 409,
      refusedChanges: [],
      removed: 200,
      changed: [["p"]],
    });
  });

  it("（US-065）アプリが作っていない既存のブランチで作った worktree を消しても、ブランチは残る", async () => {
    fake.branch(cwd, "existing");
    const created = await create("existing");
    expect(database.sqlite.prepare("SELECT branch_created FROM worktrees").get()).toEqual({
      branch_created: 0,
    });
    const response = await request(`/api/worktrees/${created.id}`, "DELETE");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      removedBranch: false,
      keptBranch: null,
      movedConversationIds: [],
    });
    expect(fake.branches(cwd)).toEqual(["existing", "main"]);
  });

  it("アプリの外の場所にある worktree を消すと、会話はプロジェクトへ移るが作り直しの印は付かない", async () => {
    const path = join(root, "external");
    fake.addWorktree(cwd, path, { branch: "external", start: "refs/heads/main" });
    record("w", path, "external");
    conversation("c", path);

    const response = await request("/api/worktrees/w", "DELETE");

    expect({
      status: response.status,
      row: database.sqlite
        .prepare("SELECT cwd, worktree_id, removed_worktree_id FROM conversations WHERE id='c'")
        .get(),
    }).toEqual({
      status: 200,
      row: { cwd, worktree_id: null, removed_worktree_id: null },
    });
  });

  it("会話に結びついた merge 済み PR の head_commit に含まれるコミットは未 push に数えず削除する", async () => {
    const path = add("merged-pr");
    record("w", path, "merged-pr", "user", true);
    const head = fake.commit(path, "squashed elsewhere");
    conversation("c", path);
    database.sqlite
      .prepare(
        `INSERT INTO conversation_pull_requests
          (conversation_id, url, source, number, state, head_commit, created_at)
         VALUES ('c', 'https://github.com/test/repo/pull/1', 'reported', 1, 'open', ?, 0),
                ('c', 'https://github.com/test/repo/pull/2', 'reported', 2, 'merged', ?, 0),
                ('c', 'https://github.com/test/repo/pull/3', 'reported', 3, 'merged', 'other', 0)`,
      )
      .run(head, head);
    const list = await request("/api/projects/p/worktrees");
    const listed = worktreeListSchema.parse(await list.json());
    expect(listed.worktrees).toEqual([
      {
        id: null,
        name: "main",
        path: cwd,
        branch: "main",
        origin: "main",
        conversations: [],
        uncommittedCount: 0,
        uncommittedSample: [],
        unpushedCount: 0,
        locked: null,
        missing: false,
        terminalId: null,
      },
      row("merged-pr", {
        id: "w",
        conversations: [{ id: "c", title: "会話 c", runState: "idle" }],
      }),
    ]);
    const response = await request("/api/worktrees/w", "DELETE");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      removedBranch: true,
      keptBranch: null,
      movedConversationIds: ["c"],
    });
    expect(fake.branches(cwd)).toEqual(["main"]);
  });

  it("マージ承認済みのコミットは未 push に数えず、worktree とブランチを削除する", async () => {
    const path = add("merged-approval");
    record("w", path, "merged-approval", "user", true);
    const head = fake.commit(path, "squashed elsewhere");
    conversation("c", path);
    database.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals
          (conversation_id, worktree_id, branch, "commit", issues, created_at, merged_at)
         VALUES ('c', 'w', 'merged-approval', ?, '[]', 0, 100)`,
      )
      .run(head);
    const list = await request("/api/projects/p/worktrees");
    const listed = worktreeListSchema.parse(await list.json());
    expect(listed.worktrees).toEqual([
      {
        id: null,
        name: "main",
        path: cwd,
        branch: "main",
        origin: "main",
        conversations: [],
        uncommittedCount: 0,
        uncommittedSample: [],
        unpushedCount: 0,
        locked: null,
        missing: false,
        terminalId: null,
      },
      row("merged-approval", {
        id: "w",
        conversations: [{ id: "c", title: "会話 c", runState: "idle" }],
      }),
    ]);
    const response = await request("/api/worktrees/w", "DELETE");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      removedBranch: true,
      keptBranch: null,
      movedConversationIds: ["c"],
    });
    expect(fake.branches(cwd)).toEqual(["main"]);
  });

  it("マージ承認の merged_at が空のコミットは未 push に数え、worktree を削除しない", async () => {
    const path = add("unmerged-approval");
    record("w", path, "unmerged-approval", "user", true);
    const head = fake.commit(path, "not merged yet");
    conversation("c", path);
    database.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals
          (conversation_id, worktree_id, branch, "commit", issues, created_at)
         VALUES ('c', 'w', 'unmerged-approval', ?, '[]', 0)`,
      )
      .run(head);
    const list = await request("/api/projects/p/worktrees");
    const listed = worktreeListSchema.parse(await list.json());
    expect(listed.worktrees[1]).toEqual(
      row("unmerged-approval", {
        id: "w",
        conversations: [{ id: "c", title: "会話 c", runState: "idle" }],
        unpushedCount: 1,
      }),
    );
    const response = await request("/api/worktrees/w", "DELETE");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: {
        code: "conflict",
        message: "未 push のコミットがあるため消していません",
        details: { reason: "unpushed", count: 1, sample: [] },
      },
    });
    expect(fake.branches(cwd)).toEqual(["main", "unmerged-approval"]);
  });

  it("フォルダの無い worktree は一覧に missing を出し、削除時だけ prune する", async () => {
    const path = add("missing");
    record("w", path, "missing");
    rmSync(path, { recursive: true, force: true });
    const list = await request("/api/projects/p/worktrees");
    expect(worktreeListSchema.parse(await list.json()).worktrees.at(1)).toEqual(
      row("missing", { id: "w", missing: true }),
    );
    expect(fake.worktreePaths(cwd)).toContain(path);
    const response = await request("/api/worktrees/w", "DELETE");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      removedBranch: false,
      keptBranch: null,
      movedConversationIds: [],
    });
    expect(fake.worktreePaths(cwd)).not.toContain(path);
    expect(fake.methods()).toContain("prune");
  });

  it.each(["main"])("不正な名前 %s は理由を返す", async (name) => {
    const response = await request("/api/projects/p/worktrees", "POST", { name });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: "invalid_input",
        message:
          "名前は 1〜60 字の英数字・.・_・- で、先頭を英数字にしてください。.lock で終わる名前、main、mantra、sukuna は使えません",
      },
    });
  });

  it.each(["folder", "worktree", "branch"])(
    "同じ名前の %s があると conflict を返す",
    async (kind) => {
      if (kind === "folder")
        mkdirSync(join(cwd, ".claude/worktrees", "duplicate"), { recursive: true });
      if (kind === "worktree") add("duplicate");
      if (kind === "branch")
        fake.addWorktree(cwd, join(root, "elsewhere"), {
          branch: "duplicate",
          start: "refs/heads/main",
        });
      const response = await request("/api/projects/p/worktrees", "POST", { name: "duplicate" });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: {
          code: "conflict",
          message: "同じ名前の worktree、フォルダ、または使用中のブランチがあります",
        },
      });
    },
  );

  it("同時に同じ名前を作っても 1 件だけ成功する", async () => {
    const responses = await Promise.all([
      request("/api/projects/p/worktrees", "POST", { name: "race" }),
      request("/api/projects/p/worktrees", "POST", { name: "race" }),
    ]);
    expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([201, 409]);
    expect(
      database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM worktrees WHERE removed_at IS NULL")
        .get(),
    ).toEqual({ count: 1 });
  });

  it("git の失敗は git のエラーの行を worktree_failed で返す", async () => {
    fake.failNext("list", "fatal: test failure");
    const response = await request("/api/projects/p/worktrees", "POST", { name: "error" });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "worktree_failed", message: "fatal: test failure" },
    });
  });

  it("存在しないか解除したプロジェクトと削除済み worktree は 404", async () => {
    database.sqlite.prepare("UPDATE projects SET removed_at = 1").run();
    for (const [path, method, body] of [
      ["/api/projects/p/worktrees", "GET", undefined],
      ["/api/projects/p/worktrees", "POST", { name: "try" }],
      ["/api/projects/unknown/worktrees", "GET", undefined],
      ["/api/projects/unknown/worktrees", "POST", { name: "try" }],
      ["/api/worktrees/unknown", "DELETE", undefined],
    ] as const) {
      const response = await request(path, method, body);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: {
          code: "not_found",
          message: method === "DELETE" ? "worktree がありません" : "プロジェクトがありません",
        },
      });
    }
  });

  it("detached HEAD の外部 worktree は branch を null として一覧に出す", async () => {
    const path = join(root, "detached");
    fake.addWorktree(cwd, path, { detach: "refs/heads/main" });
    const response = await request("/api/projects/p/worktrees");
    expect(response.status).toBe(200);
    expect(worktreeListSchema.parse(await response.json()).worktrees.at(1)).toEqual(
      row("detached", { path, branch: null }),
    );
  });

  it("git add が失敗すると予約した記録を削除済みにし、同じ名前でやり直せる", async () => {
    fake.failNext("add", "fatal: add failed");
    const response = await request("/api/projects/p/worktrees", "POST", { name: "retry" });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "worktree_failed", message: "fatal: add failed" },
    });
    expect(database.sqlite.prepare("SELECT removed_at FROM worktrees").all()).toEqual([
      { removed_at: 12345 },
    ]);
    expect(await create("retry")).toEqual({ ...row("retry"), notice: null });
  });

  it("消す検査の間に AI が動き始めたら、最新の状態で拒否する", async () => {
    const created = await create("started");
    conversation("busy", created.path);
    fake.after("status", () => {
      database.sqlite
        .prepare("UPDATE conversations SET run_state = 'working' WHERE id = 'busy'")
        .run();
    });
    const response = await request(`/api/worktrees/${created.id}`, "DELETE");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: {
        code: "conflict",
        message: "会話 busy の AI が動いています。止めてから消してください",
        details: { reason: "running", count: 0, sample: [] },
      },
    });
    expect(existsSync(created.path)).toBe(true);
  });

  function ipcRunner(
    agent: AgentPort & Pick<ScriptedAgent, "opened"> = new ScriptedAgent({
      rules: [],
      fallback: [{ hold: true }],
    }),
    clock: Clock = systemClock,
  ) {
    const runnerDb = openDatabase(directoriesIn(home));
    let nextId = 0;
    const runtime = new ConversationRuntime({
      store: new SqliteConversationStore(runnerDb.sqlite, runnerDb.directories.state),
      agent,
      images: createImageStore(runnerDb.sqlite),
      clock,
      id: () => `new-c-${++nextId}`,
      uuid: () => "new-session",
      log: () => {},
      notice: () => {},
    });
    const ipc = createIpcRoutes(runtime, () => {});
    return {
      runnerDb,
      agent,
      runtime,
      async until(predicate: () => boolean) {
        if (predicate()) return;
        await new Promise<void>((resolve) => {
          const off = runtime.subscribe(() => {
            if (predicate()) {
              off();
              resolve();
            }
          });
        });
      },
      async post(path: string, body: unknown) {
        const response = await ipc.request(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      },
      async close() {
        await runtime.shutdown();
        runnerDb.close();
      },
    };
  }

  it.each([
    { backend: "scripted", delivery: "messages", shutdown: "while-waiting" },
    { backend: "sdk", delivery: "messages", shutdown: "after-delivery" },
    { backend: "scripted", delivery: "queue", shutdown: "after-delivery" },
    { backend: "sdk", delivery: "queue", shutdown: "while-waiting" },
    { backend: "scripted", delivery: "resume", shutdown: "while-waiting" },
    { backend: "sdk", delivery: "resume", shutdown: "after-delivery" },
    { backend: "scripted", delivery: "timer", shutdown: "after-delivery" },
    { backend: "sdk", delivery: "timer", shutdown: "while-waiting" },
  ] as const)(
    "$backend は $delivery の古い出力待ちと終了が重なっても指示を失わない: $shutdown",
    async ({ backend, delivery, shutdown }) => {
      const path = add("shutdown-target");
      record("w", path, "shutdown-target");
      const observed = createWorkspaceAgent(backend);
      const clock = new WorkspaceClock();
      const runner = ipcRunner(observed.agent, clock);
      let finishTurn: (() => void) | undefined;
      let finishOutput: (() => void) | undefined;
      let stopping: Promise<void> | undefined;
      let cleanup = false;
      const outputEnded = new Promise<void>((resolve) => {
        observed.delayOutputEnd((finish) => {
          finishOutput = finish;
          resolve();
          if (cleanup) finish();
        });
      });
      const firstEnded = new Promise<void>((resolve) => {
        observed.delayTurnEnd((finish) => {
          finishTurn = finish;
          resolve();
        });
      });
      try {
        expect(
          await runner.post("/conversations", {
            project_id: "p",
            kind: "chat",
            cwd: path,
            worktree_id: "w",
            title: "終了と配達",
          }),
        ).toEqual({ status: 200, body: { conversation_id: "new-c-1" } });
        const send = (text: string, images: string[] = []) =>
          runner.post("/conversations/new-c-1/messages", {
            text,
            images,
            interrupt: false,
            client_id: text,
            origin: "developer",
          });
        const first =
          delivery === "timer"
            ? "first-usage"
            : delivery === "resume"
              ? "first-failed"
              : "first-hold";
        expect(await send(first)).toEqual({ status: 200, body: { result: "delivered", seq: 1 } });
        await runner.until(() =>
          runner.runtime.store.events("new-c-1").some((event) => event.type === "tool_result"),
        );
        expect(
          runner.runtime.store.events("new-c-1").find((event) => event.type === "tool_result")
            ?.payload,
        ).toEqual({
          tool_use_id: expect.any(String),
          content: `${path}\n`,
          is_error: false,
          bytes: Buffer.byteLength(`${path}\n`),
          truncated: false,
        });
        const image = Buffer.from([137, 80, 78, 71]);
        placeImage(runner.runnerDb.sqlite, "new-c-1", "one", image);
        expect(await send("queued", ["one"])).toEqual({
          status: 200,
          body: { result: "queued", queued_id: "new-c-2" },
        });
        if (first === "first-hold") {
          const stopped = runner.post("/conversations/new-c-1/stop", {});
          await firstEnded;
          finishTurn!();
          expect(await stopped).toEqual({ status: 200, body: { run_state: "stopped" } });
        } else {
          await firstEnded;
          finishTurn!();
          await runner.until(() => runner.runtime.store.get("new-c-1")?.runState !== "working");
        }
        const removed = await request("/api/worktrees/w", "DELETE");
        expect({ status: removed.status, body: await removed.json() }).toEqual({
          status: 200,
          body: { removedBranch: false, keptBranch: null, movedConversationIds: ["new-c-1"] },
        });
        expect(existsSync(path)).toBe(false);
        const queue = runner.runtime.store.queue("new-c-1");
        const reads: string[] = [];
        const imageFiles = runner.runtime.options.images;
        runner.runtime.options.images = {
          read(id, imageId) {
            reads.push(imageId);
            return imageFiles.read(id, imageId);
          },
        };
        expect(clock.timers.size).toBe(delivery === "timer" ? 1 : 0);
        const pending =
          delivery === "messages"
            ? send("again", ["one"])
            : delivery === "queue"
              ? runner.post("/conversations/new-c-1/queue/deliver", {})
              : delivery === "resume"
                ? runner.post("/conversations/new-c-1/resume", {})
                : clock.advance(69000);
        await Promise.race([
          outputEnded,
          pending.then(() => {
            throw new Error("古い実行の出力の消費完了を待っていません");
          }),
        ]);
        expect(reads).toEqual(
          delivery === "messages" ? ["one", "one"] : delivery === "queue" ? ["one"] : [],
        );
        expect({ opened: observed.opened.length, closed: observed.closed }).toEqual({
          opened: 1,
          closed: [0],
        });
        const events = runner.runtime.store.events("new-c-1");
        const state = runner.runtime.store.get("new-c-1");
        if (shutdown === "while-waiting") stopping = runner.runtime.shutdown();
        finishOutput!();
        const result = await pending;
        if (shutdown === "while-waiting") {
          expect(result).toEqual(
            delivery === "timer"
              ? undefined
              : {
                  status: 409,
                  body: {
                    error: {
                      code: "conflict",
                      message: "会話の状態が変わりました。もう一度操作してください。",
                    },
                  },
                },
          );
          await stopping;
          expect({
            events: runner.runtime.store.events("new-c-1"),
            queue: runner.runtime.store.queue("new-c-1"),
            conversation: runner.runtime.store.get("new-c-1"),
            duplicate: runner.runtime.store.duplicate("new-c-1", "again", 0),
            queuedDuplicate: runner.runtime.store.duplicate("new-c-1", "queued", 0),
            delivered: observed.delivered,
            opened: observed.opened.length,
            image,
          }).toEqual({
            events,
            queue,
            conversation: state,
            duplicate: null,
            queuedDuplicate: { result: "queued", queuedId: "new-c-2" },
            delivered: [{ text: first, images: [], uuid: "new-session" }],
            opened: 1,
            image,
          });
        } else {
          if (delivery !== "timer")
            expect(result).toEqual({
              status: 200,
              body:
                delivery === "messages"
                  ? { result: "delivered", seq: expect.any(Number) }
                  : { seq: expect.any(Number) },
            });
          const expected = [
            { text: first, images: [], uuid: "new-session" },
            ...(delivery === "resume" || delivery === "timer"
              ? [{ text: "中断したところから続けてください。", images: [], uuid: "new-session" }]
              : []),
            {
              text: delivery === "messages" ? "queued\n\nagain" : "queued",
              images: Array.from({ length: delivery === "messages" ? 2 : 1 }, () => ({
                data: image,
                mediaType: "image/png",
              })),
              uuid: "new-session",
            },
          ];
          await runner.until(
            () =>
              observed.delivered.length === expected.length &&
              runner.runtime.store.get("new-c-1")?.runState === "idle",
          );
          expect(observed.delivered).toEqual(expected);
          expect(
            observed.opened.map(({ cwd, sessionId, resume }) => ({ cwd, sessionId, resume })),
          ).toEqual([
            { cwd: path, sessionId: "new-session", resume: false },
            { cwd, sessionId: "new-session", resume: true },
          ]);
          expect(runner.runtime.store.queue("new-c-1")).toEqual([]);
          stopping = runner.runtime.shutdown();
          await stopping;
        }
        expect({
          closed: [...new Set(observed.closed)],
          executions: runner.runtime.executions.size,
          timers: clock.timers.size,
        }).toEqual({ closed: observed.opened.map((_, index) => index), executions: 0, timers: 0 });
        expect(await send("after-shutdown", ["one"])).toEqual({
          status: 503,
          body: {
            error: {
              code: "runner_unavailable",
              message:
                "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。",
            },
          },
        });
        const opened = observed.opened.length;
        await clock.advance(900000);
        expect({ opened: observed.opened.length, timers: clock.timers.size }).toEqual({
          opened,
          timers: 0,
        });
      } finally {
        cleanup = true;
        finishTurn?.();
        finishOutput?.();
        await stopping;
        await runner.runtime.shutdown();
        await observed.dispose();
        await runner.close();
      }
    },
  );

  it.each([
    { backend: "scripted", mode: "success" },
    { backend: "sdk", mode: "stopped" },
    { backend: "scripted", mode: "queue" },
    { backend: "sdk", mode: "failed" },
    { backend: "scripted", mode: "usage" },
    { backend: "sdk", mode: "timer" },
    { backend: "scripted", mode: "keep" },
    { backend: "sdk", mode: "released" },
  ] as const)(
    "$backend は worktree 削除後の $mode を現在の作業場所と同じセッションで実行する",
    async ({ backend, mode }) => {
      const path = add("cached-session");
      record("w", path, "cached-session");
      const observed = createWorkspaceAgent(backend);
      const clock = new WorkspaceClock();
      const runner = ipcRunner(observed.agent, clock);
      try {
        expect(
          await runner.post("/conversations", {
            project_id: "p",
            kind: "chat",
            cwd: path,
            worktree_id: "w",
            title: "続きの作業",
          }),
        ).toEqual({ status: 200, body: { conversation_id: "new-c-1" } });
        let client = 0;
        const send = (text: string, images: string[] = []) =>
          runner.post("/conversations/new-c-1/messages", {
            text,
            images,
            interrupt: false,
            client_id: `input-${++client}`,
            origin: "developer",
          });
        const first =
          mode === "stopped" || mode === "queue"
            ? "first-hold"
            : mode === "failed"
              ? "first-failed"
              : mode === "usage" || mode === "timer"
                ? "first-usage"
                : "first-success";
        expect(await send(first)).toEqual({ status: 200, body: { result: "delivered", seq: 1 } });
        await runner.until(() =>
          runner.runtime.store.events("new-c-1").some((event) => event.type === "tool_result"),
        );
        const initialTool = runner.runtime.store
          .events("new-c-1")
          .find((event) => event.type === "tool_result");
        expect(initialTool?.payload).toEqual({
          tool_use_id: expect.any(String),
          content: `${path}\n`,
          is_error: false,
          bytes: Buffer.byteLength(`${path}\n`),
          truncated: false,
        });
        const image = Buffer.from([137, 80, 78, 71]);
        placeImage(runner.runnerDb.sqlite, "new-c-1", "one", image);
        if (first === "first-hold") {
          const busy = await request("/api/worktrees/w", "DELETE");
          expect(busy.status).toBe(409);
          if (mode === "queue")
            expect(await send("queued", ["one"])).toEqual({
              status: 200,
              body: { result: "queued", queued_id: "new-c-2" },
            });
          expect((await runner.post("/conversations/new-c-1/stop", {})).status).toBe(200);
        } else
          await runner.until(() => runner.runtime.store.get("new-c-1")?.runState !== "working");
        const sessionId = runner.runtime.store.get("new-c-1")?.sessionId;
        expect(sessionId).toBe("new-session");
        if (mode === "released")
          expect((await runner.post("/conversations/new-c-1/release", {})).status).toBe(200);
        if (mode !== "keep") {
          const removed = await request("/api/worktrees/w", "DELETE");
          expect({ status: removed.status, body: await removed.json() }).toEqual({
            status: 200,
            body: { removedBranch: false, keptBranch: null, movedConversationIds: ["new-c-1"] },
          });
          expect(existsSync(path)).toBe(false);
        }
        if (mode === "timer") {
          expect(clock.timers.size).toBe(1);
          await clock.advance(69000);
        } else if (mode === "usage" || mode === "failed") {
          expect((await runner.post("/conversations/new-c-1/resume", {})).status).toBe(200);
        } else if (mode === "queue") {
          expect((await runner.post("/conversations/new-c-1/queue/deliver", {})).status).toBe(200);
        } else expect((await send("again", ["one"])).status).toBe(200);
        await runner.until(() => runner.runtime.store.get("new-c-1")?.runState !== "working");
        const target = mode === "keep" ? path : cwd;
        const results = runner.runtime.store
          .events("new-c-1")
          .filter((event) => event.type === "tool_result");
        expect(results.map((event) => event.payload)).toEqual([
          {
            tool_use_id: expect.any(String),
            content: `${path}\n`,
            is_error: false,
            bytes: Buffer.byteLength(`${path}\n`),
            truncated: false,
          },
          {
            tool_use_id: expect.any(String),
            content: `${target}\n`,
            is_error: false,
            bytes: Buffer.byteLength(`${target}\n`),
            truncated: false,
          },
        ]);
        expect(
          observed.opened.map((params) => ({
            cwd: params.cwd,
            resume: params.resume,
            sessionId: params.sessionId,
          })),
        ).toEqual([
          { cwd: path, resume: false, sessionId },
          ...(mode === "keep" ? [] : [{ cwd: target, resume: true, sessionId }]),
        ]);
        expect({
          queue: runner.runtime.store.queue("new-c-1"),
          deadlines: [...clock.timers.values()].map(({ at }) => at),
          sessionId: runner.runtime.store.get("new-c-1")?.sessionId,
        }).toEqual({ queue: [], deadlines: [clock.time + 180_000], sessionId });
        if (!["usage", "failed", "timer"].includes(mode))
          expect(observed.delivered.at(-1)).toEqual({
            text: mode === "queue" ? "queued" : "again",
            images: [{ data: image, mediaType: "image/png" }],
            uuid: "new-session",
          });
      } finally {
        await runner.close();
      }
    },
  );

  const closeCases = [
    { backend: "scripted", change: "same-path-new-id" },
    { backend: "sdk", change: "same-path-cwd-only" },
    { backend: "scripted", change: "move-while-closing" },
    { backend: "sdk", change: "remove-while-closing" },
  ] as const;
  it.each(closeCases)("$backend は実行の終了待ちの後に作業場所を確かめ直す: $change", async (c) => {
    const { backend, change } = c;
    const path = add("close-target");
    record("w", path, "close-target");
    const observed = createWorkspaceAgent(backend);
    const runner = ipcRunner(observed.agent, new WorkspaceClock());
    let finishClose: (() => void) | undefined;
    let didClose: () => void;
    const closing = new Promise<void>((resolve) => {
      didClose = resolve;
    });
    observed.delayClose((finish) => {
      finishClose = finish;
      didClose();
    });
    const relocate = (path: string, worktreeId: string) =>
      createWorktreeActivity(runner.runnerDb.directories.state).run((reservation) => {
        reservation.acquire([worktreeId]);
        runner.runnerDb.sqlite
          .transaction(() => {
            runner.runnerDb.sqlite
              .prepare("UPDATE conversations SET cwd=?,worktree_id=? WHERE id='new-c-1' AND cwd=?")
              .run(path, change === "same-path-cwd-only" ? null : worktreeId, cwd);
          })
          .immediate();
      });
    try {
      expect(
        (
          await runner.post("/conversations", {
            project_id: "p",
            kind: "chat",
            cwd: path,
            worktree_id: change === "same-path-cwd-only" ? null : "w",
            title: "終了待ち",
          })
        ).status,
      ).toBe(200);
      const send = (text: string, images: string[] = []) =>
        runner.post("/conversations/new-c-1/messages", {
          text,
          images,
          interrupt: false,
          client_id: text,
          origin: "developer",
        });
      expect((await send("first-hold")).status).toBe(200);
      await runner.until(() =>
        runner.runtime.store.events("new-c-1").some((event) => event.type === "tool_result"),
      );
      const image = Buffer.from([137, 80, 78, 71]);
      placeImage(runner.runnerDb.sqlite, "new-c-1", "one", image);
      expect(await send("queued", ["one"])).toEqual({
        status: 200,
        body: { result: "queued", queued_id: "new-c-2" },
      });
      expect((await runner.post("/conversations/new-c-1/stop", {})).status).toBe(200);
      expect((await request("/api/worktrees/w", "DELETE")).status).toBe(200);
      if (change.startsWith("same-path")) {
        const replacement = await create("close-target");
        if (replacement.id === null) throw new Error("作成した worktree の id がありません");
        relocate(replacement.path, replacement.id);
      }
      const pending = runner.post("/conversations/new-c-1/queue/deliver", {});
      await Promise.race([
        closing,
        pending.then(() => {
          throw new Error("別の worktree では実行を閉じてから配達してください");
        }),
      ]);
      expect({
        opened: observed.opened.length,
        closed: observed.closed,
        queue: runner.runtime.store.queue("new-c-1"),
      }).toEqual({
        opened: 1,
        closed: [0],
        queue: [
          {
            id: "new-c-2",
            conversationId: "new-c-1",
            text: "queued",
            images: ["one"],
            position: 1,
            clientId: "queued",
            createdAt: 1000,
          },
        ],
      });
      let target = change.startsWith("same-path") ? path : cwd;
      if (!change.startsWith("same-path")) {
        const next = add("closing-next");
        record("next", next, "closing-next");
        relocate(next, "next");
        if (change === "remove-while-closing") {
          const removed = await request(
            "/api/worktrees/next",
            "DELETE",
            undefined,
            undefined,
            (deps) => ({
              ...deps,
              removals: {
                ...deps.removals,
                async save(project, id, plan) {
                  const saved = await deps.removals.save(project, id, plan);
                  finishClose!();
                  expect(await pending).toEqual({
                    status: 409,
                    body: {
                      error: {
                        code: "conflict",
                        message:
                          "worktree を削除しています。完了してから、もう一度操作してください",
                      },
                    },
                  });
                  return saved;
                },
              },
            }),
          );
          expect({ status: removed.status, body: await removed.json() }).toEqual({
            status: 200,
            body: { removedBranch: false, keptBranch: null, movedConversationIds: ["new-c-1"] },
          });
          expect((await runner.post("/conversations/new-c-1/queue/deliver", {})).status).toBe(200);
        } else {
          target = next;
          finishClose!();
          expect((await pending).status).toBe(200);
        }
      } else {
        finishClose!();
        expect((await pending).status).toBe(200);
      }
      await runner.until(() => runner.runtime.store.get("new-c-1")?.runState === "idle");
      expect(
        observed.opened.map((params) => ({
          cwd: params.cwd,
          sessionId: params.sessionId,
          resume: params.resume,
        })),
      ).toEqual([
        { cwd: path, sessionId: "new-session", resume: false },
        { cwd: target, sessionId: "new-session", resume: true },
      ]);
      expect(observed.delivered).toEqual([
        { text: "first-hold", images: [], uuid: "new-session" },
        { text: "queued", images: [{ data: image, mediaType: "image/png" }], uuid: "new-session" },
      ]);
      const results = runner.runtime.store
        .events("new-c-1")
        .filter((event) => event.type === "tool_result");
      expect(results.map((event) => event.payload)).toEqual([
        {
          tool_use_id: expect.any(String),
          content: `${path}\n`,
          is_error: false,
          bytes: Buffer.byteLength(`${path}\n`),
          truncated: false,
        },
        {
          tool_use_id: expect.any(String),
          content: `${target}\n`,
          is_error: false,
          bytes: Buffer.byteLength(`${target}\n`),
          truncated: false,
        },
      ]);
      expect({
        queue: runner.runtime.store.queue("new-c-1"),
        cached: runner.runtime.executions.size,
      }).toEqual({ queue: [], cached: 1 });
    } finally {
      finishClose?.();
      observed.delayClose((finish) => finish());
      await runner.close();
    }
  });

  it.each([
    { stage: "save", withId: true, message: true },
    { stage: "save", withId: false, message: false },
    { stage: "clear", withId: true, message: false },
    { stage: "clear", withId: false, message: true },
    { stage: "after", withId: true, message: true },
    { stage: "after", withId: false, message: false },
  ] as const)(
    "削除の $stage では古い作業場所の会話開始を拒否する (id=$withId, 初回指示=$message)",
    async ({ stage, withId, message }) => {
      const path = add("removed-start");
      record("w", path, "removed-start");
      const runner = ipcRunner();
      let outcome: unknown;
      let attempted = false;
      const attempt = async () => {
        if (attempted) return;
        attempted = true;
        outcome = await runner.post("/conversations", {
          project_id: "p",
          kind: "chat",
          cwd: path,
          worktree_id: withId ? "w" : null,
          title: "古い作業場所",
          ...(message ? { message: "start" } : {}),
        });
      };
      try {
        const removed = await request(
          "/api/worktrees/w",
          "DELETE",
          undefined,
          undefined,
          (deps) => ({
            ...deps,
            removals: {
              ...deps.removals,
              async save(project, id, plan) {
                const result = await deps.removals.save(project, id, plan);
                if (stage === "save") await attempt();
                return result;
              },
              async clear(project, id) {
                const result = await deps.removals.clear(project, id);
                if (stage === "clear") await attempt();
                return result;
              },
            },
          }),
        );
        if (stage === "after") await attempt();
        expect({ status: removed.status, body: await removed.json() }).toEqual({
          status: 200,
          body: { removedBranch: false, keptBranch: null, movedConversationIds: [] },
        });
        expect(outcome).toEqual({
          status: 409,
          body: {
            error: {
              code: "conflict",
              message:
                stage === "after"
                  ? "作業場所が変わりました。worktree の一覧を読み直してから、もう一度操作してください"
                  : "worktree を削除しています。完了してから、もう一度操作してください",
            },
          },
        });
        expect({
          conversations: runner.runnerDb.sqlite.prepare("SELECT id FROM conversations").all(),
          opened: runner.agent.opened.length,
          directory: existsSync(path),
          branch: fake.branches(cwd).includes("removed-start"),
        }).toEqual({ conversations: [], opened: 0, directory: false, branch: true });
      } finally {
        await runner.close();
      }
    },
  );

  it.each(
    ["clear", "after"].flatMap((stage) =>
      ["unrelated", "project", "moved", "fork", "recreated-id", "recreated-cwd", "stale-id"].map(
        (operation) => ({ stage, operation }),
      ),
    ),
  )(
    "削除の $stage では現在の作業場所に従って開始・送信する: $operation",
    async ({ stage, operation }) => {
      const path = add("deleted-control");
      record("w", path, "deleted-control");
      conversation("c", path);
      const other = add("valid-other");
      record("other", other, "valid-other");
      conversation("other-c", other);
      database.sqlite
        .prepare("UPDATE conversations SET worktree_id='other', session_id='s' WHERE id='other-c'")
        .run();
      const runner = ipcRunner();
      let outcome: unknown;
      let targetPath = cwd;
      let targetId: string | null = null;
      let conversationId = "new-c-1";
      const attempt = async () => {
        if (operation.startsWith("recreated") || operation === "stale-id") {
          const recreated = await create("deleted-control");
          targetPath = recreated.path;
          targetId =
            operation === "recreated-cwd" ? null : operation === "stale-id" ? "w" : recreated.id;
        } else if (operation === "unrelated") {
          targetPath = other;
          targetId = "other";
        }
        if (operation === "moved") {
          conversationId = "c";
          outcome = await runner.post("/conversations/c/messages", {
            text: "continue",
            images: [],
            interrupt: false,
            client_id: "moved",
            origin: "developer",
          });
        } else if (operation === "fork") {
          targetPath = other;
          targetId = "other";
          outcome = await runner.post("/conversations/other-c/fork", {
            title: "分岐",
            kind: "thread",
          });
          expect(outcome).toEqual({ status: 200, body: { conversation_id: conversationId } });
          outcome = await runner.post(`/conversations/${conversationId}/messages`, {
            text: "continue",
            images: [],
            interrupt: false,
            client_id: "forked",
            origin: "developer",
          });
        } else {
          outcome = await runner.post("/conversations", {
            project_id: "p",
            kind: "chat",
            cwd: targetPath,
            worktree_id: targetId,
            title: "有効な作業場所",
            message: "start",
          });
        }
      };
      try {
        const removed = await request(
          "/api/worktrees/w",
          "DELETE",
          undefined,
          undefined,
          (deps) => ({
            ...deps,
            removals: {
              ...deps.removals,
              async clear(project, id) {
                const result = await deps.removals.clear(project, id);
                if (stage === "clear") await attempt();
                return result;
              },
            },
          }),
        );
        if (stage === "after") await attempt();
        expect({ status: removed.status, body: await removed.json() }).toEqual({
          status: 200,
          body: { removedBranch: false, keptBranch: null, movedConversationIds: ["c"] },
        });
        if (operation === "stale-id") {
          expect(outcome).toEqual({
            status: 409,
            body: {
              error: {
                code: "conflict",
                message:
                  stage === "clear"
                    ? "worktree を削除しています。完了してから、もう一度操作してください"
                    : "作業場所が変わりました。worktree の一覧を読み直してから、もう一度操作してください",
              },
            },
          });
          expect({
            created: runner.runtime.store.get(conversationId),
            opened: runner.agent.opened.length,
          }).toEqual({ created: null, opened: 0 });
        } else {
          expect(outcome).toEqual({
            status: 200,
            body:
              operation === "moved" || operation === "fork"
                ? { result: "delivered", seq: 1 }
                : { conversation_id: conversationId },
          });
          expect(
            runner.runnerDb.sqlite
              .prepare("SELECT cwd, worktree_id, run_state FROM conversations WHERE id=?")
              .get(conversationId),
          ).toEqual({ cwd: targetPath, worktree_id: targetId, run_state: "working" });
          expect(
            runner.agent.opened.map((params) => ({
              cwd: params.cwd,
              id: params.context.conversationId,
            })),
          ).toEqual([{ cwd: targetPath, id: conversationId }]);
        }
      } finally {
        await runner.close();
      }
    },
  );

  it.each(
    ["missing", "mismatched"].flatMap((workspace) =>
      ["start", "send", "resume"].map((operation) => ({ workspace, operation })),
    ),
  )(
    "作業場所が $workspace の会話は $operation で AI を実行しない",
    async ({ workspace, operation }) => {
      const path = add("invalid-location");
      record("w", path, "invalid-location");
      const target = workspace === "missing" ? path : cwd;
      conversation("c", target, operation === "resume" ? "stopped" : "idle");
      if (operation === "resume")
        database.sqlite
          .prepare("UPDATE conversations SET stop_reason='restarted' WHERE id='c'")
          .run();
      if (workspace === "missing") fake.removeWorktree(path);
      const runner = ipcRunner();
      try {
        const outcome =
          operation === "start"
            ? await runner.post("/conversations", {
                project_id: "p",
                kind: "chat",
                cwd: target,
                worktree_id: "w",
                title: "無効な作業場所",
              })
            : operation === "resume"
              ? await runner.post("/conversations/c/resume", {})
              : await runner.post("/conversations/c/messages", {
                  text: "start",
                  images: [],
                  interrupt: false,
                  client_id: "invalid",
                  origin: "developer",
                });
        expect(outcome).toEqual({
          status: 409,
          body: {
            error: {
              code: "conflict",
              message:
                "作業場所が変わりました。worktree の一覧を読み直してから、もう一度操作してください",
            },
          },
        });
        expect({
          opened: runner.agent.opened.length,
          created: runner.runtime.store.get("new-c-1"),
          state: runner.runnerDb.sqlite
            .prepare("SELECT cwd, worktree_id, run_state, last_seq FROM conversations WHERE id='c'")
            .get(),
        }).toEqual({
          opened: 0,
          created: null,
          state: {
            cwd: target,
            worktree_id: "w",
            run_state: operation === "resume" ? "stopped" : "idle",
            last_seq: 0,
          },
        });
      } finally {
        await runner.close();
      }
    },
  );

  it("git で消す間に移動した会話の cwd と worktree_id は上書きしない", async () => {
    const created = await create("moved");
    conversation("c", created.path);
    fake.after("remove", () => {
      database.sqlite
        .prepare("UPDATE conversations SET cwd = ?, worktree_id = 'other' WHERE id = 'c'")
        .run(root);
    });
    const response = await request(`/api/worktrees/${created.id}`, "DELETE");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      removedBranch: true,
      keptBranch: null,
      movedConversationIds: [],
    });
    expect(
      database.sqlite.prepare("SELECT cwd, worktree_id FROM conversations WHERE id = 'c'").get(),
    ).toEqual({ cwd: root, worktree_id: "other" });
  });

  it.each(["after-list", "after-status"])(
    "削除の %s で増えたコミットへの参照を残す",
    async (stage) => {
      const created = await create("head-race");
      const originalHead = fake.head(created.path);
      conversation("c", created.path);
      database.sqlite
        .prepare(
          `INSERT INTO conversation_pull_requests
            (conversation_id, url, source, number, state, head_commit, created_at)
           VALUES ('c', 'https://github.com/test/repo/pull/1', 'reported', 1, 'merged', ?, 0)`,
        )
        .run(originalHead);
      let privateHead = "";
      fake[stage === "after-list" ? "after" : "before"](
        stage === "after-list" ? "list" : "status",
        () => {
          if (!privateHead) privateHead = fake.commit(created.path, "raced");
        },
      );
      const response = await request(`/api/worktrees/${created.id}`, "DELETE");
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: {
          code: "conflict",
          message: "未 push のコミットがあるため消していません",
          details: { reason: "unpushed", count: 1, sample: [] },
        },
      });
      expect(fake.branchHead(cwd, "head-race")).toBe(privateHead);
      expect(database.sqlite.prepare("SELECT cwd FROM conversations WHERE id = 'c'").get()).toEqual(
        { cwd: created.path },
      );
    },
  );

  it.each(["GET", "POST"])("%s の応答も status の後の現在の HEAD を使う", async (method) => {
    const name = method === "GET" ? "get-head" : "post-head";
    const path = join(cwd, ".claude/worktrees", name);
    if (method === "GET") {
      await create(name);
      const oldHead = fake.head(path);
      conversation("c", path);
      database.sqlite
        .prepare(
          `INSERT INTO conversation_pull_requests
            (conversation_id, url, source, number, state, head_commit, created_at)
           VALUES ('c', 'https://github.com/test/repo/pull/1', 'reported', 1, 'merged', ?, 0)`,
        )
        .run(oldHead);
    }
    let committed = false;
    fake.before("status", (_project: unknown, worktree: { path: string }) => {
      if (committed || worktree.path !== path) return;
      fake.commit(path, "new head");
      committed = true;
    });
    const response = await request(
      "/api/projects/p/worktrees",
      method,
      method === "POST" ? { name } : undefined,
    );
    expect(response.status).toBe(method === "POST" ? 201 : 200);
    if (method === "GET")
      expect(
        worktreeListSchema
          .parse(await response.json())
          .worktrees.find((entry) => entry.path === path),
      ).toEqual(
        row(name, {
          unpushedCount: 1,
          conversations: [{ id: "c", title: "会話 c", runState: "idle" }],
        }),
      );
    else
      expect(worktreeCreatedSchema.parse(await response.json())).toEqual({
        ...row(name, { unpushedCount: 1 }),
        notice: null,
      });
  });

  it.each(["branch", "other", "detached"])(
    "フォルダ削除中は %s の HEAD に未検証のコミットを追加できない",
    async (checkout) => {
      const created = await create("guarded");
      if (checkout === "detached") fake.checkout(created.path, { detach: "refs/heads/main" });
      if (checkout === "other") fake.checkout(created.path, { branch: "other" });
      let commitError: unknown = null;
      fake.before("remove", () => {
        try {
          fake.commit(created.path, "unverified");
        } catch (error) {
          commitError = error instanceof Error ? error.message : error;
        }
      });
      const response = await request(`/api/worktrees/${created.id}`, "DELETE");
      expect({ commitError, status: response.status, body: await response.json() }).toEqual({
        commitError: `fatal: cannot lock ref '${checkout === "detached" ? "HEAD" : checkout === "other" ? "other" : "guarded"}': File exists.`,
        status: 200,
        body: { removedBranch: true, keptBranch: null, movedConversationIds: [] },
      });
      expect(fake.branches(cwd)).toEqual(checkout === "other" ? ["main", "other"] : ["main"]);
    },
  );

  it.each([
    { owned: true, checkout: "same" },
    { owned: true, checkout: "other" },
    { owned: true, checkout: "detached" },
  ])(
    "現在の HEAD の未 push だけで $checkout / owned=$owned の削除を判定し保存ブランチを残す",
    async ({ owned, checkout }) => {
      const path = add("owned");
      record("w", path, "owned", "user", owned);
      const privateHead = fake.commit(path, "private");
      if (checkout === "other") {
        fake.branch(cwd, "other", fake.branchHead(cwd, "main")!);
        fake.checkout(path, { branch: "other" });
      }
      if (checkout === "detached") fake.checkout(path, { detach: "refs/heads/main" });
      const response = await request("/api/worktrees/w", "DELETE");
      const protectedCommit = checkout === "same";
      expect(response.status).toBe(protectedCommit ? 409 : 200);
      expect(await response.json()).toEqual(
        protectedCommit
          ? {
              error: {
                code: "conflict",
                message: "未 push のコミットがあるため消していません",
                details: { reason: "unpushed", count: 1, sample: [] },
              },
            }
          : {
              removedBranch: false,
              keptBranch: { name: "owned", message: "未 push のコミットがあるため残しました" },
              movedConversationIds: [],
            },
      );
      expect(existsSync(path)).toBe(protectedCommit);
      expect(fake.branchHead(cwd, "owned")).toBe(privateHead);
    },
  );

  it.each([
    { owned: true, scenario: "renamed" },
    { owned: true, scenario: "checked-out-elsewhere" },
  ])(
    "保存ブランチが $scenario / owned=$owned でも現在の worktree だけ削除する",
    async ({ owned, scenario }) => {
      const path = add("owned");
      record("w", path, "owned", "user", owned);
      conversation("c", path);
      if (scenario === "renamed") fake.renameBranch(cwd, "owned", "renamed");
      else {
        fake.checkout(path, { branch: "other" });
        fake.addWorktree(cwd, join(root, "other-tree"), { branch: "owned" });
      }
      const response = await request("/api/worktrees/w", "DELETE");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        removedBranch: false,
        keptBranch:
          scenario === "renamed"
            ? null
            : { name: "owned", message: "ほかの worktree で開いているため残しました" },
        movedConversationIds: ["c"],
      });
      expect(existsSync(path)).toBe(false);
      const remainingBranch = scenario === "renamed" ? "renamed" : "owned";
      expect(fake.branches(cwd)).toContain(remainingBranch);
      if (scenario === "checked-out-elsewhere")
        expect(fake.currentBranch(join(root, "other-tree"))).toBe("owned");
      expect(
        database.sqlite.prepare("SELECT cwd, worktree_id FROM conversations WHERE id = 'c'").get(),
      ).toEqual({ cwd, worktree_id: null });
    },
  );

  it.each([
    { owned: true, table: "worktrees" },
    { owned: true, table: "conversations" },
  ])(
    "$table 更新失敗は一括ロールバックし owned=$owned の削除を再試行できる",
    async ({ owned, table }) => {
      const path = add("retry-remove");
      record("w", path, "retry-remove", "user", owned);
      conversation("c", path);
      database.sqlite.exec(
        `CREATE TRIGGER reject_remove BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'temporary'); END`,
      );
      const first = await request("/api/worktrees/w", "DELETE");
      expect(first.status).toBe(500);
      expect(await first.json()).toEqual({
        error: { code: "internal", message: "worktree の記録を読み書きできませんでした" },
      });
      expect(existsSync(path)).toBe(false);
      expect(
        database.sqlite.prepare("SELECT removed_at FROM worktrees WHERE id = 'w'").get(),
      ).toEqual({ removed_at: null });
      expect(
        database.sqlite.prepare("SELECT cwd, worktree_id FROM conversations WHERE id = 'c'").get(),
      ).toEqual({ cwd: path, worktree_id: "w" });
      database.sqlite.exec("DROP TRIGGER reject_remove");
      const retried = await request("/api/worktrees/w", "DELETE");
      expect(retried.status).toBe(200);
      expect(await retried.json()).toEqual({
        removedBranch: true,
        keptBranch: null,
        movedConversationIds: ["c"],
      });
      expect(
        database.sqlite.prepare("SELECT removed_at FROM worktrees WHERE id = 'w'").get(),
      ).toEqual({ removed_at: 12345 });
      expect(
        database.sqlite.prepare("SELECT cwd, worktree_id FROM conversations WHERE id = 'c'").get(),
      ).toEqual({ cwd, worktree_id: null });
    },
  );

  it("保存ブランチがロック中でも現在の HEAD が安全なら worktree を消してブランチを残す", async () => {
    const created = await create("branch-locked");
    const originalHead = fake.head(created.path);
    fake.checkout(created.path, { detach: "refs/heads/main" });
    fake.holdRef(cwd, "branch-locked");
    conversation("c", created.path);
    const response = await request(`/api/worktrees/${created.id}`, "DELETE");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      removedBranch: false,
      keptBranch: {
        name: "branch-locked",
        message:
          "ブランチを消せませんでした: error: cannot lock ref 'refs/heads/branch-locked': File exists.",
      },
      movedConversationIds: ["c"],
    });
    expect(existsSync(created.path)).toBe(false);
    expect(fake.branchHead(cwd, "branch-locked")).toBe(originalHead);
    expect(
      database.sqlite.prepare("SELECT cwd, worktree_id FROM conversations WHERE id = 'c'").get(),
    ).toEqual({ cwd, worktree_id: null });
  });

  it("フォルダ削除後の途中記録の更新失敗でも会話を戻して再試行できる", async () => {
    const created = await create("journal-retry");
    conversation("c", created.path);
    let saves = 0;
    const first = await request(
      `/api/worktrees/${created.id}`,
      "DELETE",
      undefined,
      undefined,
      (deps) => ({
        ...deps,
        removals: {
          ...deps.removals,
          async save(project, id, plan) {
            saves += 1;
            return saves === 2
              ? err({
                  code: "internal" as const,
                  message: "worktree の削除の記録を読み書きできませんでした",
                })
              : deps.removals.save(project, id, plan);
          },
        },
      }),
    );
    expect(first.status).toBe(500);
    expect(await first.json()).toEqual({
      error: { code: "internal", message: "worktree の削除の記録を読み書きできませんでした" },
    });
    expect(
      database.sqlite.prepare("SELECT cwd, worktree_id FROM conversations WHERE id = 'c'").get(),
    ).toEqual({ cwd, worktree_id: null });
    const retried = await request(`/api/worktrees/${created.id}`, "DELETE");
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual({
      removedBranch: true,
      keptBranch: null,
      movedConversationIds: [],
    });
    expect(existsSync(created.path)).toBe(false);
  });

  it.each(
    [true, false].flatMap((originalPresent) =>
      ["git", "journal", "database"].map((failure) => ({ originalPresent, failure })),
    ),
  )(
    "削除失敗後は排他を解放し再試行できる ($originalPresent / $failure)",
    async ({ originalPresent, failure }) => {
      const path = add("retry-lease");
      record("w", path, "retry-lease", "user", true);
      conversation("c", path);
      if (!originalPresent) rmSync(path, { recursive: true, force: true });
      if (failure === "database")
        database.sqlite.exec(
          "CREATE TRIGGER reject_remove BEFORE UPDATE OF removed_at ON worktrees BEGIN SELECT RAISE(ABORT, 'temporary'); END",
        );
      if (failure === "git")
        fake.failNext(originalPresent ? "remove" : "prune", "fatal: temporary git failure");
      const first = await request("/api/worktrees/w", "DELETE", undefined, undefined, (deps) =>
        failure === "journal"
          ? {
              ...deps,
              removals: {
                ...deps.removals,
                save: async () => err({ code: "internal", message: "journal unavailable" }),
              },
            }
          : deps,
      );
      expect(first.status).toBe(500);
      const lease = createWorktreeActivity(database.directories.state).acquire(["w"]);
      expect(lease.isOk()).toBe(true);
      if (lease.isOk()) lease.value.release();
      if (failure === "database") database.sqlite.exec("DROP TRIGGER reject_remove");
      const retried = await request("/api/worktrees/w", "DELETE");
      expect({ status: retried.status, body: await retried.json() }).toEqual({
        status: 200,
        body: { removedBranch: true, keptBranch: null, movedConversationIds: ["c"] },
      });
      expect(fake.branches(cwd)).toEqual(["main"]);
      expect(existsSync(path)).toBe(false);
    },
  );

  it.each(
    [true, false].flatMap((originalPresent) =>
      ["none", "folder", "worktree", "missing-worktree"].flatMap((replacement) =>
        [true, false].map((journalWorks) => ({ originalPresent, replacement, journalWorks })),
      ),
    ),
  )(
    "削除再試行は元フォルダ=$originalPresent / 置換=$replacement / journal=$journalWorks を識別する",
    async ({ originalPresent, replacement, journalWorks }) => {
      const path = add("recreated");
      record("w", path, "recreated", "user", true);
      conversation("c", path);
      if (!originalPresent) rmSync(path, { recursive: true, force: true });
      database.sqlite.exec(
        "CREATE TRIGGER reject_remove BEFORE UPDATE OF removed_at ON worktrees BEGIN SELECT RAISE(ABORT, 'temporary'); END",
      );
      let saves = 0;
      const first = await request("/api/worktrees/w", "DELETE", undefined, undefined, (deps) => ({
        ...deps,
        removals: {
          ...deps.removals,
          save(project, id, plan) {
            saves += 1;
            return !journalWorks && saves === 2
              ? Promise.resolve(err({ code: "internal" as const, message: "journal unavailable" }))
              : deps.removals.save(project, id, plan);
          },
        },
      }));
      expect(first.status).toBe(500);
      database.sqlite.exec("DROP TRIGGER reject_remove");
      if (replacement === "folder") mkdirSync(path, { recursive: true });
      if (replacement === "worktree" || replacement === "missing-worktree")
        fake.addWorktree(cwd, path, { branch: "replacement", start: "refs/heads/main" });
      if (replacement === "folder") writeFileSync(join(path, "keep.txt"), "replacement data");
      if (replacement === "worktree" || replacement === "missing-worktree") {
        fake.commit(path, "replacement data", { "keep.txt": "replacement data" });
        fake.push(cwd, "replacement");
        if (replacement === "missing-worktree") rmSync(path, { recursive: true, force: true });
      }
      const response = await request("/api/worktrees/w", "DELETE");
      expect({ status: response.status, body: await response.json() }).toEqual(
        replacement === "none"
          ? {
              status: 200,
              body: { removedBranch: true, keptBranch: null, movedConversationIds: ["c"] },
            }
          : {
              status: 409,
              body: {
                error: {
                  code: "conflict",
                  message:
                    "worktree またはブランチの状態が変わりました。一覧を取り直してから、もう一度消してください",
                },
              },
            },
      );
      expect(existsSync(path)).toBe(replacement === "folder" || replacement === "worktree");
      expect(fake.worktreePaths(cwd).includes(path)).toBe(
        replacement === "worktree" || replacement === "missing-worktree",
      );
      if (replacement === "folder" || replacement === "worktree")
        expect(readFileSync(join(path, "keep.txt"), "utf8")).toBe("replacement data");
    },
  );

  // cross-product: src/server/modules/workspace/usecase/create-worktree.ts:54 が既存のブランチの有無で、59 の fetch の結果を読むかを決める
  it.each(
    [true, false].flatMap((existing) =>
      [true, false].map((fetchWorks) => ({ existing, fetchWorks })),
    ),
  )(
    "既存=$existing / fetch=$fetchWorks のnoticeは実際の開始点に一致する",
    async ({ existing, fetchWorks }) => {
      const remoteHead = fake.commitOnRemote(cwd, "main", "remote only");
      const localHead = fake.head(cwd);
      let existingHead = "";
      if (existing) {
        existingHead = fake.commitObject(localHead, "existing");
        fake.branch(cwd, "notice", existingHead);
      }
      if (!fetchWorks) fake.failNext("fetch", "fatal: unable to access the remote");
      const created = await create("notice");
      expect(created).toEqual({
        ...row("notice", { unpushedCount: existing ? 1 : 0 }),
        notice:
          !existing && !fetchWorks
            ? "GitHub から取得できなかったので、手元の既定ブランチから作りました"
            : null,
      });
      expect(fake.head(created.path)).toBe(
        existing ? existingHead : fetchWorks ? remoteHead : localHead,
      );
      expect(database.sqlite.prepare("SELECT branch_created FROM worktrees").get()).toEqual({
        branch_created: Number(!existing),
      });
    },
  );

  it.each(["remote", "fallback"])("新規ブランチの開始点は同名タグを避ける (%s)", async (mode) => {
    const localHead = fake.branchHead(cwd, "main")!;
    const remoteHead = fake.commitOnRemote(cwd, "main", "remote only");
    const tagHead = fake.commitObject(localHead, "tag only");
    fake.tag(cwd, mode === "remote" ? "origin/main" : "main", tagHead);
    if (mode === "fallback") fake.failNext("fetch", "fatal: unable to access the remote");
    const created = await create("from-default");
    expect({
      head: fake.head(created.path),
      notice: created.notice,
      branch: fake.currentBranch(created.path),
    }).toEqual({
      head: mode === "remote" ? remoteHead : localHead,
      notice:
        mode === "fallback"
          ? "GitHub から取得できなかったので、手元の既定ブランチから作りました"
          : null,
      branch: "from-default",
    });
  });

  it.each([
    { tag: false, checkout: "branch", branch: "label" },
    { tag: true, checkout: "branch", branch: "label" },
    { tag: true, checkout: "detached", branch: "label" },
    { tag: true, checkout: "external", branch: "heads/label" },
  ])(
    "完全refで branch を識別する（tag=$tag / checkout=$checkout / branch=$branch）",
    async ({ tag, checkout, branch }) => {
      if (tag) fake.tag(cwd, branch!);
      let id: string;
      let path: string;
      if (checkout === "external") {
        path = join(root, "external-label");
        fake.addWorktree(cwd, path, { branch: branch!, start: "refs/heads/main" });
        record("w", path, branch);
        id = "w";
      } else {
        const created = await create("label");
        expect(created).toEqual({ ...row("label"), notice: null });
        id = created.id!;
        path = created.path;
        if (checkout === "detached") fake.checkout(path, { detach: "refs/heads/main" });
      }
      const listing = await request("/api/projects/p/worktrees");
      expect(listing.status).toBe(200);
      const currentBranch = checkout === "detached" ? null : branch;
      expect(
        worktreeListSchema
          .parse(await listing.json())
          .worktrees.find((entry) => entry.path === path),
      ).toEqual(
        row(checkout === "external" ? "external-label" : "label", {
          id,
          path,
          branch: currentBranch,
        }),
      );
      const response = await request(`/api/worktrees/${id}`, "DELETE");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        removedBranch: checkout !== "external",
        keptBranch: null,
        movedConversationIds: [],
      });
      expect(existsSync(path)).toBe(false);
      expect(fake.branchHead(cwd, branch!)).toBe(
        checkout === "external" ? fake.branchHead(cwd, "main") : null,
      );
    },
  );

  it("信頼しないホスト名では一覧の処理を行わない", async () => {
    const app = createApp({
      build: "test",
      hostnames: new Set(["macstudio"]),
      worktrees: createWorktreeDependencies(() => database, {
        git: fake.worktreePort(),
        inboxChanged: () => {},
      }),
    });
    const response = await app.request(
      "/api/projects/p/worktrees",
      { headers: { host: "other.example.invalid" } },
      incomingWith("127.0.0.1", 50000),
    );
    expect(response.status).toBe(403);
    expect(database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 0,
    });
  });
});
