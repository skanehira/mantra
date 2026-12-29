import { ok } from "neverthrow";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { registerStageTool } from "../../../../runner/modules/conversation/adapter/stage-tool";
import { createGhPullRequests } from "../../../../runner/modules/pull-request/adapter/gh-pull-requests";
import { createSqlitePullRequestStore } from "../../../../runner/modules/pull-request/adapter/sqlite-pull-request-store";
import { createWatchPullRequests } from "../../../../runner/modules/pull-request/usecase/watch-pull-requests";
import { ScriptedGh } from "../../../../shared/gh/scripted-gh";
import { AppToolRegistry } from "../../../../runner/modules/conversation/usecase/app-tool-registry";
import { openDatabase, type OpenedDatabase } from "../../../../shared/db/open";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { stockSendReceipt } from "../../../../shared/stock-send-receipts";
import { directoriesIn } from "../../../../test/directories";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import { createStockDependencies } from "../../stock/adapter/dependencies";
import { createWorkspaceDependencies } from "../../workspace/adapter/dependencies";
import { createConversationDependencies } from "./dependencies";
import { createLifecycleRepository } from "./lifecycle-repository";

const reportedAt = 200;
const inputAt = 400;
const laterAt = 500;

let home: string;
let runnerDb: OpenedDatabase;
let server: OpenedDatabase;
let published: { id: string; parts: string[] }[];
let retried: string[];
let forwarded: { method: string; path: string; input: unknown }[];
let pullRequests: ReturnType<typeof createWatchPullRequests>;
let tool: {
  handler: (
    value: unknown,
    context: { conversationId: string; projectId: string },
  ) => Promise<{ text: string; isError: boolean }>;
};
let app: ReturnType<typeof createApp>;

function insertConversation(
  id: string,
  values: {
    kind?: "chat" | "thread";
    parent?: string | null;
    stage?: string | null;
    stageManual?: boolean;
    stageChangedAt?: number | null;
  } = {},
) {
  runnerDb.sqlite
    .prepare(
      `INSERT INTO conversations
         (id,project_id,kind,parent_conversation_id,cwd,stage,stage_changed_at,stage_manual)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      "p",
      values.kind ?? "chat",
      values.parent ?? null,
      home,
      values.stage ?? null,
      values.stageChangedAt ?? null,
      values.stageManual ? 1 : 0,
    );
}

function stageEvents(id: string) {
  return server.sqlite
    .prepare(
      "SELECT seq, stage, trigger FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
    )
    .all(id);
}

function stageRow(id: string) {
  return server.sqlite
    .prepare(
      "SELECT stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual FROM conversations WHERE id = ?",
    )
    .get(id) as { stage: string | null; stageChangedAt: number | null; stageManual: number };
}

beforeEach(() => {
  home = createTempHome();
  runnerDb = openMigratedDatabase(home);
  server = openDatabase(directoriesIn(home));
  runnerDb.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','p',?,'main','w')",
    )
    .run(home);
  pullRequests = createWatchPullRequests({
    store: createSqlitePullRequestStore(runnerDb.sqlite),
    gh: createGhPullRequests(
      new ScriptedGh({ responses: [], fallback: { stdout: "", stderr: "", exit_code: 1 } }),
    ),
    now: () => inputAt,
    changed: () => {},
    log: () => {},
  });
  const registry = new AppToolRegistry();
  registerStageTool(registry, {
    conversation: (id) => {
      const row = runnerDb.sqlite
        .prepare(
          "SELECT worktree_id AS worktreeId, cwd, last_seq AS lastSeq, stage FROM conversations WHERE id = ?",
        )
        .get(id) as
        | { worktreeId: string | null; cwd: string; lastSeq: number; stage: string | null }
        | undefined;
      return row ?? null;
    },
    worktree: () => null,
    uncommittedChanges: async () => ok([]),
    headCommit: async () => ok("0".repeat(40)),
    countedPullRequests: () => 0,
    resolvingSince: () => null,
    report: (id, stage) => pullRequests.reportConversationStage({ conversationId: id, stage }),
    changed: () => {},
    queueChanged: () => {},
    wakeQueue: () => {},
    log: () => {},
  });
  tool = registry.all("chat").find((entry) => entry.name === "report_conversation_stage")! as never;
  published = [];
  retried = [];
  forwarded = [];
  app = createApp({
    build: "test",
    conversations: createConversationDependencies({
      sqlite: server.sqlite,
      runner: {
        call: async (_method, path) => {
          const id = decodeURIComponent(path.split("/")[2]!);
          if (id === "after")
            await tool.handler({ stage: "implement" }, { conversationId: id, projectId: "p" });
          return ok({ status: 202, body: { result: "delivered", seq: 1 } });
        },
      },
      id: () => "unused",
      now: () => laterAt,
      changed: (id, parts) => published.push({ id, parts }),
      reopened: () => {},
      scheduleRetry: (id) => retried.push(id),
    }),
    stock: createStockDependencies({
      database: () => server,
      workspace: createWorkspaceDependencies(() => server.db),
      runner: () => ({
        forward: async (method, path, input) => {
          forwarded.push({ method, path, input });
          if (path === "/schedule/retry") return Response.json({});
          const id = decodeURIComponent(path.split("/")[2]!);
          const { attempt_id } = input as { attempt_id: string };
          const instructions = { count: 1, delivery: "delivered" } as const;
          runnerDb.db.transaction(
            (tx) => {
              const receipt = stockSendReceipt(tx, attempt_id, id);
              receipt.start([]);
              receipt.instructions(instructions, true);
            },
            { behavior: "immediate" },
          );
          if (id === "after")
            await tool.handler({ stage: "implement" }, { conversationId: id, projectId: "p" });
          return Response.json({ instructions, questions: [] });
        },
      }),
      changed: (id, parts) => published.push({ id, parts }),
      id: () => "unused",
      now: () => laterAt,
    }),
  });
});
afterEach(() => {
  server.close();
  runnerDb.close();
  removeTempHome(home);
});

it.each(["done", "design_completed", "withdrawn", "pending"] as const)(
  "%s の会話に開発者の入力が届くと、工程を応答に戻し、手動の印を外し、終了の後始末の記録を消す",
  (stage) => {
    insertConversation("c", { stage, stageManual: true, stageChangedAt: reportedAt });
    runnerDb.sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id,seq,stage,trigger,at) VALUES ('c',1,?,'manual',?)",
      )
      .run(stage, reportedAt);
    runnerDb.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals
           (conversation_id, worktree_id, branch, "commit", issues, created_at, merged_at, cleanup_requested_at)
         VALUES ('c','wt','b','abc','[]',1,2,3)`,
      )
      .run();
    runnerDb.sqlite
      .prepare(`INSERT INTO conversation_merge_queue (conversation_id, queued_at) VALUES ('c', 1)`)
      .run();
    runnerDb.sqlite
      .prepare(
        `INSERT INTO conversation_pr_merges (conversation_id, state, auto_fixes, created_at)
         VALUES ('c','waiting_ci',0,1)`,
      )
      .run();
    const result = pullRequests.developerInputRecorded("c");
    expect(result).toMatchObject({ stageChanged: true, queueChanged: true });
    expect(stageRow("c")).toEqual({ stage: "reply", stageChangedAt: inputAt, stageManual: 0 });
    expect(stageEvents("c")).toEqual([
      { seq: 1, stage, trigger: "manual" },
      { seq: 2, stage: "reply", trigger: "input" },
    ]);
    expect(
      runnerDb.sqlite
        .prepare(
          "SELECT cleanup_requested_at AS at FROM conversation_merge_approvals WHERE conversation_id='c'",
        )
        .get(),
    ).toEqual({ at: null });
    expect(
      runnerDb.sqlite.prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue").get(),
    ).toEqual({ count: 0 });
    expect(
      runnerDb.sqlite.prepare("SELECT COUNT(*) AS count FROM conversation_pr_merges").get(),
    ).toEqual({ count: 0 });
  },
);

it("マージ承認の会話に開発者の入力が届くと、工程を実装に戻し、承認の行と列の行を消す", () => {
  insertConversation("c", { stage: "merge_approval", stageChangedAt: reportedAt });
  runnerDb.sqlite
    .prepare(
      `INSERT INTO conversation_merge_approvals
         (conversation_id, worktree_id, branch, "commit", issues, created_at)
       VALUES ('c','wt','b','abc','[]',1)`,
    )
    .run();
  runnerDb.sqlite
    .prepare("INSERT INTO conversation_merge_queue (conversation_id, queued_at) VALUES ('c', 1)")
    .run();
  expect(pullRequests.developerInputRecorded("c")).toMatchObject({
    stageChanged: true,
    queueChanged: true,
  });
  expect(stageRow("c")).toEqual({ stage: "implement", stageChangedAt: inputAt, stageManual: 0 });
  expect(
    runnerDb.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='c'",
      )
      .get(),
  ).toEqual({ count: 0 });
  expect(
    runnerDb.sqlite.prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue").get(),
  ).toEqual({ count: 0 });
});

it("PR の自動マージの記録があり開いている PR があるときは、工程を戻さず自動マージの記録を残す", () => {
  insertConversation("c", { stage: "done", stageManual: true, stageChangedAt: reportedAt });
  runnerDb.sqlite
    .prepare(
      `INSERT INTO conversation_pull_requests
         (conversation_id, url, source, number, state, is_draft, review_decision, review_requested, checks, fetch_error, created_at)
       VALUES ('c','https://github.com/o/r/pull/1','reported',1,'open',0,'',0,'running','',1)`,
    )
    .run();
  runnerDb.sqlite
    .prepare(
      `INSERT INTO conversation_pr_merges (conversation_id, url, number, state, auto_fixes, created_at)
       VALUES ('c','https://github.com/o/r/pull/1',1,'waiting_ci',2,1)`,
    )
    .run();
  expect(pullRequests.developerInputRecorded("c")).toMatchObject({
    stageChanged: false,
    prMergeContinued: true,
  });
  expect(stageRow("c")).toEqual({
    stage: "done",
    stageChangedAt: reportedAt,
    stageManual: 1,
  });
  expect(
    runnerDb.sqlite
      .prepare(
        "SELECT auto_fixes AS autoFixes, state FROM conversation_pr_merges WHERE conversation_id='c'",
      )
      .get(),
  ).toEqual({ autoFixes: 0, state: "waiting_ci" });
});

it("取り下げの会話では工程の知らせを受け付けず、取り下げのまま残る", async () => {
  insertConversation("c", { stage: "withdrawn", stageManual: true, stageChangedAt: reportedAt });
  expect(await tool.handler({ stage: "design" }, { conversationId: "c", projectId: "p" })).toEqual({
    text: "取り下げの会話なので工程を記録しませんでした。開発者が続きを送ると応答に戻ります。",
    isError: true,
  });
  expect(stageRow("c")).toEqual({
    stage: "withdrawn",
    stageChangedAt: reportedAt,
    stageManual: 1,
  });
});

it("完了と入力のどちらが後に確定しても後から書いた側が残る", () => {
  insertConversation("c", { stage: "done", stageManual: true, stageChangedAt: reportedAt });
  const repository = createLifecycleRepository(() => runnerDb);
  repository.end("c", { at: laterAt, stage: "done", conversationIds: ["c"] });
  pullRequests.developerInputRecorded("c");
  expect(stageRow("c")).toEqual({ stage: "reply", stageChangedAt: inputAt, stageManual: 0 });
  repository.end("c", { at: laterAt, stage: "done", conversationIds: ["c"] });
  expect(stageRow("c")).toEqual({ stage: "done", stageChangedAt: laterAt, stageManual: 1 });
});

it("終了した会話のスレッドへ入力が届くと、元の会話の工程も応答に戻る", () => {
  insertConversation("p", { stage: "done", stageManual: true, stageChangedAt: reportedAt });
  runnerDb.sqlite
    .prepare(
      "INSERT INTO conversation_stage_events (conversation_id,seq,stage,trigger,at) VALUES ('p',1,'done','manual',?)",
    )
    .run(reportedAt);
  insertConversation("t", { kind: "thread", parent: "p" });
  const result = pullRequests.developerInputRecorded("t");
  expect(result.parentChangedId).toBe("p");
  expect(stageRow("p")).toEqual({ stage: "reply", stageChangedAt: inputAt, stageManual: 0 });
  expect(stageEvents("p")).toEqual([
    { seq: 1, stage: "done", trigger: "manual" },
    { seq: 2, stage: "reply", trigger: "input" },
  ]);
});

const send = {
  指示の送信: (id: string) =>
    app.request(
      `/api/conversations/${id}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "続き", images: [], mode: "send", clientMessageId: id }),
      },
      incomingWith("127.0.0.1", 1),
    ),
  ストックの送信: (id: string) =>
    app.request(
      `/api/conversations/${id}/stock/send`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kinds: "instructions" }),
      },
      incomingWith("127.0.0.1", 1),
    ),
};

it.each(Object.keys(send) as (keyof typeof send)[])(
  "%sで終了した会話に入力を送ると、受け付けたあとに定期タスクを試し直す",
  async (path) => {
    insertConversation("before", {
      stage: "done",
      stageManual: true,
      stageChangedAt: reportedAt,
    });
    insertConversation("after", {
      stage: "done",
      stageManual: true,
      stageChangedAt: reportedAt,
    });
    for (const id of ["before", "after"]) expect((await send[path](id)).ok).toBe(true);
    expect(
      path === "指示の送信" ? retried : forwarded.filter(({ path }) => path === "/schedule/retry"),
    ).toEqual(
      path === "指示の送信"
        ? ["before", "after"]
        : [
            { method: "POST", path: "/schedule/retry", input: { conversation_id: "before" } },
            { method: "POST", path: "/schedule/retry", input: { conversation_id: "after" } },
          ],
    );
    expect(stageRow("before")).toEqual({
      stage: "done",
      stageChangedAt: reportedAt,
      stageManual: 1,
    });
  },
);

it("終了した会話のスレッドへ指示を送ると、元の会話の ID で定期タスクを試し直す", async () => {
  insertConversation("p", { stage: "done", stageManual: true, stageChangedAt: reportedAt });
  insertConversation("t", { kind: "thread", parent: "p" });
  expect((await send.指示の送信("t")).ok).toBe(true);
  expect(retried).toEqual(["p"]);
});
