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

const closedAt = 200;
const reportedBeforeClose = closedAt;
const reportedAfterAcceptance = closedAt + 1;
const reopenedAt = 400;

let home: string;
let runnerDb: OpenedDatabase;
let server: OpenedDatabase;
let published: { id: string; parts: string[] }[];
let retried: string[];
let forwarded: { method: string; path: string; input: unknown }[];
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  home = createTempHome();
  runnerDb = openMigratedDatabase(home);
  server = openDatabase(directoriesIn(home));
  runnerDb.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','p',?,'main','w')",
    )
    .run(home);
  const insert = runnerDb.sqlite.prepare(
    "INSERT INTO conversations (id,project_id,kind,cwd,stage,stage_changed_at,closed_at) VALUES (?,'p','chat',?,'implement',?,?)",
  );
  for (const id of ["before", "after"]) insert.run(id, home, reportedBeforeClose, closedAt);
  const registry = new AppToolRegistry();
  const pullRequests = createWatchPullRequests({
    store: createSqlitePullRequestStore(runnerDb.sqlite),
    gh: createGhPullRequests(
      new ScriptedGh({ responses: [], fallback: { stdout: "", stderr: "", exit_code: 1 } }),
    ),
    now: () => reportedAfterAcceptance,
    changed: () => {},
    log: () => {},
  });
  registerStageTool(registry, {
    conversation: () => null,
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
  const tool = registry.all("chat").find((t) => t.name === "report_conversation_stage")!;
  const accepted = async (id: string) => {
    if (id === "after")
      await tool.handler({ stage: "implement" }, { conversationId: id, projectId: "p" });
  };
  published = [];
  retried = [];
  forwarded = [];
  app = createApp({
    build: "test",
    conversations: createConversationDependencies({
      sqlite: server.sqlite,
      runner: {
        call: async (_method, path) => {
          await accepted(decodeURIComponent(path.split("/")[2]!));
          return ok({ status: 202, body: { result: "delivered", seq: 1 } });
        },
      },
      id: () => "unused",
      now: () => reopenedAt,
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
              receipt.instructions(instructions, closedAt);
            },
            { behavior: "immediate" },
          );
          await accepted(id);
          return Response.json({ instructions, questions: [] });
        },
      }),
      changed: (id, parts) => published.push({ id, parts }),
      id: () => "unused",
      now: () => reopenedAt,
    }),
  });
});
afterEach(() => {
  server.close();
  runnerDb.close();
  removeTempHome(home);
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
  "%sで実装の工程のまま閉じた会話を開き直すと、閉じる前に知らせた工程は応答に戻り、受け付けた後に知らせた工程は残る",
  async (path) => {
    for (const id of ["before", "after"]) expect((await send[path](id)).ok).toBe(true);
    expect(
      server.sqlite
        .prepare(
          "SELECT id, stage, stage_changed_at AS changedAt, closed_at AS closedAt FROM conversations ORDER BY id",
        )
        .all(),
    ).toEqual([
      { id: "after", stage: "implement", changedAt: reportedAfterAcceptance, closedAt: null },
      { id: "before", stage: null, changedAt: null, closedAt: null },
    ]);
    expect(published.filter(({ parts }) => parts.includes("stage"))).toEqual([
      { id: "before", parts: ["stage"] },
    ]);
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
  },
);

it("工程が完了で閉じた会話を開き直すと、保存した工程を空にして応答の工程を記録する", async () => {
  runnerDb.sqlite
    .prepare("UPDATE conversations SET stage = 'done', stage_changed_at = ? WHERE id = 'before'")
    .run(closedAt);
  runnerDb.sqlite
    .prepare(
      "INSERT INTO conversation_stage_events (conversation_id,seq,stage,trigger,at) VALUES ('before',1,'done','report',?)",
    )
    .run(closedAt);
  expect((await send.指示の送信("before")).ok).toBe(true);
  expect(
    server.sqlite
      .prepare(
        "SELECT stage, stage_changed_at AS changedAt, closed_at AS closedAt FROM conversations WHERE id='before'",
      )
      .get(),
  ).toEqual({ stage: null, changedAt: null, closedAt: null });
  expect(
    server.sqlite
      .prepare(
        "SELECT seq, stage, trigger, at FROM conversation_stage_events WHERE conversation_id='before' ORDER BY seq",
      )
      .all(),
  ).toEqual([
    { seq: 1, stage: "done", trigger: "report", at: closedAt },
    { seq: 2, stage: "reply", trigger: "reopen", at: reopenedAt },
  ]);
});

it.each(Object.keys(send) as (keyof typeof send)[])(
  "%sで手動で設定したステータスで閉じた会話を開き直すと、保存した工程と手動で設定した印を空にする",
  async (path) => {
    runnerDb.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'pending', stage_changed_at = ?, stage_manual = 1 WHERE id = 'before'",
      )
      .run(closedAt);
    runnerDb.sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id,seq,stage,trigger,at) VALUES ('before',1,'pending','manual',?)",
      )
      .run(closedAt);
    expect((await send[path]("before")).ok).toBe(true);
    expect(
      server.sqlite
        .prepare(
          "SELECT stage, stage_changed_at AS changedAt, stage_manual AS manual, closed_at AS closedAt FROM conversations WHERE id='before'",
        )
        .get(),
    ).toEqual({ stage: null, changedAt: null, manual: 0, closedAt: null });
    expect(
      server.sqlite
        .prepare(
          "SELECT seq, stage, trigger FROM conversation_stage_events WHERE conversation_id='before' ORDER BY seq",
        )
        .all(),
    ).toEqual([
      { seq: 1, stage: "pending", trigger: "manual" },
      { seq: 2, stage: "reply", trigger: "reopen" },
    ]);
  },
);

it.each(Object.keys(send) as (keyof typeof send)[])(
  "%sでマージ承認で閉じた会話を開き直すと、承認の記録も消す",
  async (path) => {
    runnerDb.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'merge_approval', stage_changed_at = ? WHERE id = 'before'",
      )
      .run(closedAt);
    runnerDb.sqlite
      .prepare(
        `INSERT INTO conversation_merge_approvals (conversation_id, worktree_id, branch, "commit", issues, created_at)
         VALUES ('before', 'wt', 'feature/x', 'abc', '[]', ?)`,
      )
      .run(closedAt);
    expect((await send[path]("before")).ok).toBe(true);
    expect(
      server.sqlite
        .prepare(
          "SELECT stage, stage_changed_at AS changedAt, closed_at AS closedAt FROM conversations WHERE id='before'",
        )
        .get(),
    ).toEqual({ stage: null, changedAt: null, closedAt: null });
    expect(
      server.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id='before'",
        )
        .get(),
    ).toEqual({ count: 0 });
  },
);

it("閉じた会話のスレッドへ指示を送ると、実装の工程のまま閉じた元の会話も開き直り、工程は応答に戻る", async () => {
  runnerDb.sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,parent_conversation_id,cwd,closed_at) VALUES ('thread','p','thread','before',?,?)",
    )
    .run(home, closedAt);
  expect((await send.指示の送信("thread")).ok).toBe(true);
  expect(
    server.sqlite
      .prepare(
        "SELECT id, stage, stage_changed_at AS changedAt, closed_at AS closedAt FROM conversations ORDER BY id",
      )
      .all(),
  ).toEqual([
    { id: "after", stage: "implement", changedAt: reportedBeforeClose, closedAt },
    { id: "before", stage: null, changedAt: null, closedAt: null },
    { id: "thread", stage: null, changedAt: null, closedAt: null },
  ]);
  expect(published.filter(({ parts }) => parts.includes("stage"))).toEqual([
    { id: "before", parts: ["stage"] },
  ]);
});
