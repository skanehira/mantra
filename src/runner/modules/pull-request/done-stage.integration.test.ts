import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createApp } from "../../../server/app";
import { incomingWith } from "../../../server/modules/identity/test-support";
import { createInboxRepository } from "../../../server/modules/inbox/adapter/inbox-repository";
import { inboxResponseSchema } from "../../../shared/inbox/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../shared/db/test-helpers";
import { conversationEvents, timelineEntries } from "../../../shared/db/schema";
import type { ConversationEvent } from "../../../shared/events";
import type { LogEntry } from "../../../shared/log";
import { createGitCli } from "../../../shared/workspace/git-cli";
import { testEnvironment } from "../../../test/directories";
import { startRunnerApp } from "../../app";
import { ScriptedAgent } from "../conversation/adapter/scripted-agent";
import { createWorktreeChanges } from "../conversation/adapter/worktree-changes";
import { createRunnerGitPorts } from "../../git-ports";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup(options: { gitDeadline?: () => AbortSignal; agentRules?: unknown[] } = {}) {
  const home = realpathSync(createTempHome());
  const database = openMigratedDatabase(home);
  const project = join(home, "project");
  mkdirSync(project);
  database.sqlite
    .prepare("INSERT INTO workspaces (id,name,created_at) VALUES ('w','仕事',0)")
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','shop-api',?,'main','w')",
    )
    .run(project);
  const agent = new ScriptedAgent({
    rules: [...((options.agentRules as never[]) ?? [])],
    fallback: [{ text: "対応しました。" }, { end: "success" }],
  });
  const logs: LogEntry[] = [];
  const { gitDeadline } = options;
  const runner = await startRunnerApp({
    database,
    agent,
    environment: testEnvironment(home),
    log: (entry) => logs.push(entry),
    git:
      gitDeadline &&
      (() => ({
        ...createRunnerGitPorts(),
        worktreeChanges: createWorktreeChanges(createGitCli(), gitDeadline),
      })),
  });
  cleanups.push(async () => {
    await runner.shutdown();
    database.close();
    removeTempHome(home);
  });
  const app = createApp({
    build: "test",
    inbox: { repository: createInboxRepository(() => database.db), resetTime: () => "12:34" },
  });
  const tool = runner.runtime.tools
    .all("chat")
    .find((entry) => entry.name === "report_conversation_stage")!;
  const stageNotices: string[] = [];
  runner.runtime.subscribe((signal) => {
    if (signal.type === "parts" && signal.parts.includes("stage"))
      stageNotices.push(signal.conversationId);
  });
  const idle = (id: string) =>
    vi.waitFor(() => expect(runner.runtime.store.get(id)?.runState).toBe("idle"));
  return {
    runner,
    database,
    project,
    idle,
    stageNotices,
    stageLogs: () => logs.filter((entry) => entry.component === "runner.stage"),
    doneWorkLogs: () =>
      logs.filter(
        (entry) => entry.message === "完了のカードの作業にかかった時間を保存できませんでした。",
      ),
    directory: (name: string) => {
      const path = join(home, name);
      mkdirSync(path);
      return path;
    },
    repository: (name: string) => {
      const path = join(home, name);
      mkdirSync(path);
      execFileSync("git", ["init", "--quiet"], { cwd: path });
      execFileSync("git", ["config", "status.showUntrackedFiles", "normal"], { cwd: path });
      return path;
    },
    start: async (options: { cwd?: string; worktree?: boolean } = {}) => {
      const cwd = options.cwd ?? project;
      const id = (
        await runner.runtime.start({ projectId: "p", kind: "chat", title: "会話", cwd })
      )._unsafeUnwrap().conversationId;
      if (options.worktree) {
        database.sqlite
          .prepare(
            "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES (?, 'p', ?, ?, 'conversation')",
          )
          .run(`wt-${id}`, cwd, `branch-${id}`);
        database.sqlite
          .prepare("UPDATE conversations SET worktree_id = ? WHERE id = ?")
          .run(`wt-${id}`, id);
      }
      return id;
    },
    report: (id: string, stage: string) =>
      tool.handler({ stage }, { conversationId: id, projectId: "p" }),
    send: async (id: string, origin: "developer" | "flow") => {
      expect((await runner.runtime.send(id, { text: "続けて", images: [], origin })).isOk()).toBe(
        true,
      );
      await idle(id);
    },
    stage: (id: string) =>
      database.sqlite.prepare("SELECT stage FROM conversations WHERE id = ?").get(id) as {
        stage: string | null;
      },
    stageChangedAt: (id: string) =>
      (
        database.sqlite
          .prepare("SELECT stage_changed_at AS at FROM conversations WHERE id = ?")
          .get(id) as { at: number }
      ).at,
    doneWork: (id: string) =>
      database.sqlite
        .prepare(
          "SELECT completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id = ?",
        )
        .get(id) as { completedAt: number; workDurationMs: number | null } | undefined,
    events: (id: string) =>
      database.sqlite
        .prepare(
          "SELECT stage, trigger FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
        )
        .all(id),
    card: async (column: string, id: string) => {
      const board = inboxResponseSchema.parse(
        await (await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 5000))).json(),
      );
      return board.columns.find((c) => c.name === column)?.cards.find((c) => c.id === id) ?? null;
    },
  };
}

const recorded = { text: "記録しました", isError: false };
const developerInputs = {
  発言: {
    type: "user_message",
    payload: { text: "もう 1 つ直して", images: [], origin: "developer" },
  },
  質問への回答: {
    type: "answer",
    payload: {
      request_id: "q1",
      answers: { 形式: { choices: ["Markdown"], text: null } },
      as_message: false,
    },
  },
} satisfies Record<string, ConversationEvent>;
const scheduleInput: ConversationEvent = {
  type: "user_message",
  payload: {
    text: "定期タスク「デプロイの確認」(id: task-1) から届いた指示です。次の指示を実行してください。\n\n状態を確認してください。",
    images: [],
    origin: "schedule",
    schedule: { task_id: "task-1", title: "デプロイの確認", occurrence_at: 1000 },
  },
};

describe("完了の知らせの受け付け", () => {
  it.each([
    {
      count: "4 件",
      files: ["src/d.ts", "src/a.ts", "src/c.ts", "src/b.ts"],
      text: "作業場所に未コミットの変更が 4 件あるので、完了を記録しませんでした (例: src/a.ts、src/b.ts、src/c.ts)。変更をコミットして依頼どおりに反映してから、もう一度 done を知らせてください。自分の作業でない変更は、コミットせずに扱いを開発者に確かめてください。開発者が変更を残したまま終えると決めたときは、done を知らせず、取り下げるよう開発者に伝えてください。",
    },
    {
      count: "1 件",
      files: ["notes.md"],
      text: "作業場所に未コミットの変更が 1 件あるので、完了を記録しませんでした (例: notes.md)。変更をコミットして依頼どおりに反映してから、もう一度 done を知らせてください。自分の作業でない変更は、コミットせずに扱いを開発者に確かめてください。開発者が変更を残したまま終えると決めたときは、done を知らせず、取り下げるよう開発者に伝えてください。",
    },
  ])(
    "（US-093）会話の worktree に未コミットの変更が残っているあいだ ($count) に AI が完了を知らせると、ツールの失敗が返り、会話の工程は変わらない",
    async ({ files, text }) => {
      const f = await setup();
      const worktree = f.repository("worktree");
      mkdirSync(join(worktree, "src"));
      for (const file of files) writeFileSync(join(worktree, file), "");
      const id = await f.start({ cwd: worktree, worktree: true });
      expect(await f.report(id, "implement")).toEqual(recorded);

      expect(await f.report(id, "done")).toEqual({ text, isError: true });

      expect(f.stage(id)).toEqual({ stage: "implement" });
      expect(f.events(id)).toEqual([{ stage: "implement", trigger: "report" }]);
    },
  );

  it("（US-076）AI の完了の知らせで会話が完了になると、作業中のスレッドを止めて完了の合図を出す", async () => {
    const f = await setup({
      agentRules: [{ match: "^作業中$", steps: [{ text: "作業中" }, { hold: true }] }],
    });
    const id = await f.start();
    const thread = (
      await f.runner.runtime.start({
        projectId: "p",
        kind: "thread",
        parentConversationId: id,
        cwd: f.project,
        title: "スレッド",
      })
    )._unsafeUnwrap().conversationId;
    expect(
      (
        await f.runner.runtime.send(thread, {
          text: "作業中",
          images: [],
          origin: "developer",
        })
      ).isOk(),
    ).toBe(true);
    await expect.poll(() => f.runner.runtime.store.get(thread)?.runState).toBe("working");
    const completed: string[] = [];
    f.runner.runtime.subscribe((signal) => {
      if (signal.type === "conversationCompleted") completed.push(signal.conversationId);
    });
    expect(await f.report(id, "done")).toEqual(recorded);
    expect(completed).toEqual([id]);
    await expect.poll(() => f.runner.runtime.store.get(thread)?.runState).toBe("stopped");
  });

  it("AI の完了の知らせで終了したときの作業にかかった時間を保存し、設計完了からの完了でも新しい完了の時刻で上書きする", async () => {
    const f = await setup();
    const id = await f.start();
    f.database.db
      .insert(timelineEntries)
      .values([
        {
          conversationId: id,
          phase: 1,
          seq: 1,
          at: 1_000,
          toolUseId: "call-1",
          ops: [{ op: "add", id: "a", title: "調べる", status: "in_progress" }],
        },
        {
          conversationId: id,
          phase: 1,
          seq: 2,
          at: 5_000,
          toolUseId: "call-2",
          ops: [{ op: "update", id: "a", status: "completed" }],
        },
      ])
      .run();
    f.database.db
      .insert(conversationEvents)
      .values([
        {
          conversationId: id,
          seq: 1,
          type: "assistant_text",
          payload: { text: "作業", parent_tool_use_id: null },
          createdAt: 1_000,
        },
        {
          conversationId: id,
          seq: 2,
          type: "turn_end",
          payload: { subtype: "success" },
          createdAt: 5_000,
        },
      ])
      .run();

    expect(await f.report(id, "done")).toEqual(recorded);
    expect(f.doneWork(id)).toEqual({
      completedAt: f.stageChangedAt(id),
      workDurationMs: 4_000,
    });

    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'design_completed', stage_changed_at = 1000, stage_manual = 0 WHERE id = ?",
      )
      .run(id);
    f.database.sqlite
      .prepare(
        "UPDATE conversation_done_work SET completed_at = 1000, work_duration_ms = 1 WHERE conversation_id = ?",
      )
      .run(id);
    expect(await f.report(id, "done")).toEqual(recorded);
    const updatedAt = f.stageChangedAt(id);
    expect(updatedAt).not.toBe(1_000);
    expect(f.doneWork(id)).toEqual({ completedAt: updatedAt, workDurationMs: 4_000 });
  });

  it("（US-093）会話が worktree を使わずプロジェクトの clone で作業しているときは、未コミットの変更があっても、AI の完了の知らせが記録される", async () => {
    const f = await setup();
    const clone = f.repository("clone");
    writeFileSync(join(clone, "notes.md"), "");
    const id = await f.start({ cwd: clone });

    expect(await f.report(id, "done")).toEqual(recorded);

    expect(f.stage(id)).toEqual({ stage: "done" });
  });

  it.each([
    {
      failure: "作業場所が git のリポジトリでない",
      gitDeadline: undefined,
      workplace: (f: Awaited<ReturnType<typeof setup>>) => f.directory("not-repository"),
      error: expect.any(String),
    },
    {
      failure: "git status が 10 秒で終わらない",
      gitDeadline: () => AbortSignal.abort(),
      workplace: (f: Awaited<ReturnType<typeof setup>>) => f.repository("worktree"),
      error: "The operation was aborted",
    },
  ])(
    "（US-093）未コミットの変更を数える git が失敗したとき ($failure) は、AI の完了の知らせが記録され、ランナーのログに警告が残る",
    async ({ gitDeadline, workplace, error }) => {
      const f = await setup({ gitDeadline });
      const cwd = workplace(f);
      writeFileSync(join(cwd, "notes.md"), "");
      const id = await f.start({ cwd, worktree: true });

      expect(await f.report(id, "done")).toEqual(recorded);

      expect(f.stage(id)).toEqual({ stage: "done" });
      expect(f.stageLogs()).toEqual([
        {
          level: "warn",
          component: "runner.stage",
          conversation_id: id,
          message: "未コミットの変更を数えられなかったので、検査せずに完了を記録します。",
          error,
        },
      ]);
    },
  );

  it("完了を知らせる前に届いていた開発者の発言では、AI の完了の知らせは止まらない", async () => {
    const f = await setup();
    const id = await f.start({ cwd: f.repository("worktree"), worktree: true });
    f.runner.runtime.record(id, [developerInputs.発言]);

    expect(await f.report(id, "done")).toEqual(recorded);

    expect(f.stage(id)).toEqual({ stage: "done" });
  });

  it("AI の完了の知らせで作業にかかった時間を計算できないときは、理由をログに残して値を保存せず、完了の知らせは成功させる", async () => {
    const f = await setup();
    const id = await f.start();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, 1, "assistant_text", "{invalid", 1_000);

    expect(await f.report(id, "done")).toEqual(recorded);

    expect(f.stage(id)).toEqual({ stage: "done" });
    expect(f.doneWork(id)).toBeUndefined();
    expect(f.doneWorkLogs()).toEqual([
      {
        level: "error",
        component: "runner.agent",
        conversation_id: id,
        message: "完了のカードの作業にかかった時間を保存できませんでした。",
        error: expect.any(Error),
      },
    ]);
  });

  it.each(["発言", "質問への回答"] as const)(
    "（US-093）完了を確かめているあいだに開発者の%sが届くと、AI の完了の知らせは記録されない",
    async (input) => {
      const f = await setup();
      const id = await f.start({ cwd: f.repository("worktree"), worktree: true });
      expect(await f.report(id, "implement")).toEqual(recorded);

      const reporting = f.report(id, "done");
      f.runner.runtime.record(id, [developerInputs[input]]);

      expect(await reporting).toEqual({
        text: "完了を確かめているあいだに開発者から新しい入力が届いたので、完了を記録しませんでした。その入力に応えてください。",
        isError: true,
      });
      expect(f.stage(id)).toEqual({ stage: "implement" });
    },
  );
});

describe("完了の会話への開発者の入力", () => {
  const inputs = {
    発言: (f: Awaited<ReturnType<typeof setup>>, id: string) => f.send(id, "developer"),
    質問への回答: async (f: Awaited<ReturnType<typeof setup>>, id: string) => {
      f.runner.runtime.record(id, [developerInputs.質問への回答]);
    },
  };

  it.each(Object.keys(inputs) as (keyof typeof inputs)[])(
    "（US-093）完了の会話に開発者が%sを送ると、会話の工程が応答に戻る",
    async (input) => {
      const f = await setup();
      const id = await f.start();
      expect(await f.report(id, "done")).toEqual(recorded);

      await inputs[input](f, id);

      expect(f.stage(id)).toEqual({ stage: "reply" });
      expect(f.events(id)).toEqual([
        { stage: "done", trigger: "report" },
        { stage: "reply", trigger: "input" },
      ]);
      expect(f.stageNotices).toEqual([id, id]);
    },
  );

  it.each([
    ["PR が無い", []],
    ["PR がすべて merge 済みの", ["merged"]],
  ] as const)(
    "（US-093）%s完了の会話に開発者が発言を送ると、カードが完了のカラムから出る",
    async (_case, states) => {
      const f = await setup();
      const id = await f.start();
      for (const [index, state] of states.entries())
        f.database.sqlite
          .prepare(
            "INSERT INTO conversation_pull_requests (conversation_id,url,source,number,state,merged_at,fetched_at,created_at) VALUES (?, ?, 'reported', ?, ?, 1, 1, 1)",
          )
          .run(id, `https://github.com/o/r/pull/${index + 1}`, index + 1, state);
      expect(await f.report(id, "done")).toEqual(recorded);
      f.database.sqlite
        .prepare("UPDATE conversations SET stage_changed_at = 0 WHERE id = ?")
        .run(id);
      expect(await f.card("done", id)).not.toBeNull();

      await f.send(id, "developer");

      expect(await f.card("done", id)).toBeNull();
      expect(await f.card("urgent", id)).toMatchObject({ sign: "instruction", stage: "応答" });
    },
  );

  it("（US-093）完了の会話で、止まった AI を再開したときと、アプリが発言を送ったときは、会話の工程は完了のままである", async () => {
    const f = await setup();
    const id = await f.start();
    expect(await f.report(id, "done")).toEqual(recorded);

    f.runner.runtime.record(id, [{ type: "stopped", payload: { reason: "user" } }]);
    expect((await f.runner.runtime.resume(id, "developer")).isOk()).toBe(true);
    await f.idle(id);
    await f.send(id, "flow");

    expect(
      f.runner.runtime.store
        .events(id)
        .filter((event) => event.type === "user_message" || event.type === "resumed")
        .map((event) => [event.type, event.payload]),
    ).toMatchObject([
      ["resumed", { by: "developer" }],
      ["user_message", { origin: "resume" }],
      ["user_message", { origin: "flow" }],
    ]);
    expect(f.stage(id)).toEqual({ stage: "done" });
    expect(f.events(id)).toEqual([{ stage: "done", trigger: "report" }]);
    expect(f.stageNotices).toEqual([id]);
  });

  it("（US-103）完了の会話に定期タスクの指示が届くと、会話の工程が応答に戻り、入力の工程のイベントが足される", async () => {
    const f = await setup();
    const id = await f.start();
    expect(await f.report(id, "done")).toEqual(recorded);

    f.runner.runtime.record(id, [scheduleInput]);

    expect(f.stage(id)).toEqual({ stage: "reply" });
    expect(f.events(id)).toEqual([
      { stage: "done", trigger: "report" },
      { stage: "reply", trigger: "input" },
    ]);
    expect(f.stageNotices).toEqual([id, id]);
  });
});

describe("ペンディングの会話への開発者の入力", () => {
  const pending = async (f: Awaited<ReturnType<typeof setup>>) => {
    const id = await f.start();
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'pending', stage_changed_at = 100, stage_manual = 1 WHERE id = ?",
      )
      .run(id);
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES (?, 1, 'pending', 'manual', 100)",
      )
      .run(id);
    expect(await f.card("pending", id)).toMatchObject({
      sign: "waiting",
      stageLabel: "ペンディング",
      stageChangedAt: 100,
    });
    return id;
  };
  const manual = (f: Awaited<ReturnType<typeof setup>>, id: string) =>
    f.database.sqlite
      .prepare("SELECT stage_manual AS manual FROM conversations WHERE id = ?")
      .get(id) as { manual: number };
  const inputs = {
    発言: (f: Awaited<ReturnType<typeof setup>>, id: string) => f.send(id, "developer"),
    質問への回答: async (f: Awaited<ReturnType<typeof setup>>, id: string) => {
      f.runner.runtime.record(id, [developerInputs.質問への回答]);
    },
  };

  it.each(Object.keys(inputs) as (keyof typeof inputs)[])(
    "（US-093）ペンディングの会話に開発者が%sを送ると、会話のステータスが応答に戻り、カードがペンディングのカラムから出る",
    async (input) => {
      const f = await setup();
      const id = await pending(f);

      await inputs[input](f, id);

      expect(f.stage(id)).toEqual({ stage: "reply" });
      expect(manual(f, id)).toEqual({ manual: 0 });
      expect(f.events(id)).toEqual([
        { stage: "pending", trigger: "manual" },
        { stage: "reply", trigger: "input" },
      ]);
      expect(await f.card("pending", id)).toBeNull();
    },
  );

  it("（US-103）ペンディングの会話に定期タスクの指示が届くと、会話の工程が応答に戻り、手動で設定した印を空にする", async () => {
    const f = await setup();
    const id = await pending(f);

    f.runner.runtime.record(id, [scheduleInput]);

    expect(f.stage(id)).toEqual({ stage: "reply" });
    expect(manual(f, id)).toEqual({ manual: 0 });
    expect(f.events(id)).toEqual([
      { stage: "pending", trigger: "manual" },
      { stage: "reply", trigger: "input" },
    ]);
  });
});
