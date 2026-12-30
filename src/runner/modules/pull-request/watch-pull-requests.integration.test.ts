import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createApp } from "../../../server/app";
import { incomingWith } from "../../../server/modules/identity/test-support";
import { createInboxRepository } from "../../../server/modules/inbox/adapter/inbox-repository";
import { WsHub } from "../../../server/ws-hub";
import { inboxResponseSchema } from "../../../shared/inbox/schema";
import { recordDoneWork } from "../../../shared/progress/done-work";
import { ScriptedGh } from "../../../shared/gh/scripted-gh";
import type { GhScript } from "../../../shared/gh-script";
import { createGhPullRequests } from "./adapter/gh-pull-requests";
import { createSqlitePullRequestStore } from "./adapter/sqlite-pull-request-store";
import { createWatchPullRequests } from "./usecase/watch-pull-requests";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../shared/db/test-helpers";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup(responses: GhScript["responses"], existingHome?: string) {
  const home = existingHome ?? createTempHome();
  const database = openMigratedDatabase(home);
  cleanups.push(() => {
    database.close();
    removeTempHome(home);
  });
  database.sqlite
    .prepare("INSERT INTO workspaces (id,name,created_at) VALUES ('w','仕事',0)")
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','project-p',?,'main','w')",
    )
    .run(home);
  const gh = new ScriptedGh({
    responses,
    fallback: { stdout: "", stderr: "unexpected gh call", exit_code: 1 },
  });
  let at = 1000;
  const changes: string[] = [];
  const store = createSqlitePullRequestStore(database.sqlite);
  const watch = createWatchPullRequests({
    store,
    gh: createGhPullRequests(gh),
    now: () => at,
    changed: (id) => changes.push(id),
    completed: (id) => recordDoneWork(database.sqlite, id),
    saveDoneWork: (id) => recordDoneWork(database.sqlite, id),
    log: () => {},
  });
  const app = createApp({
    build: "test",
    inbox: {
      repository: createInboxRepository(() => database.db),
      resetTime: () => "12:34",
    },
  });
  let noticeIds = 0;
  const hub = new WsHub(database.sqlite, {
    inbox: { repository: createInboxRepository(() => database.db), resetTime: () => "12:34" },
    now: () => at,
    id: () => `n-${++noticeIds}`,
  });
  const client = { bufferedAmount: 0, send: () => {}, close: () => {} };
  hub.add(client);
  hub.receive(client, { op: "shown", topics: [] });
  const withResponses = (next: GhScript["responses"]) => {
    const fakeGh = new ScriptedGh({
      responses: next,
      fallback: { stdout: "", stderr: "unexpected gh call", exit_code: 1 },
    });
    const nextWatch = createWatchPullRequests({
      store,
      gh: createGhPullRequests(fakeGh),
      now: () => at,
      changed: (id) => changes.push(id),
      completed: (id) => recordDoneWork(database.sqlite, id),
      saveDoneWork: (id) => recordDoneWork(database.sqlite, id),
      log: () => {},
    });
    return { gh: fakeGh, watch: nextWatch };
  };
  return {
    home,
    database,
    gh,
    store,
    changes,
    watch,
    withResponses,
    notify: () => hub.inbox([], ["p"]),
    notifications: () =>
      database.sqlite
        .prepare("SELECT id, target_id AS targetId, reason, body FROM notifications ORDER BY id")
        .all(),
    advance: (ms: number) => {
      at += ms;
    },
    inbox: async () => {
      const response = await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 5000));
      return inboxResponseSchema.parse(await response.json());
    },
    card: async (column: string, id: string) => {
      const board = inboxResponseSchema.parse(
        await (await app.request("/api/inbox", {}, incomingWith("127.0.0.1", 5000))).json(),
      );
      return board.columns.find((c) => c.name === column)?.cards.find((c) => c.id === id) ?? null;
    },
    conversation: (
      id: string,
      values: {
        stage?: string | null;
        stage_changed_at?: number | null;
        closed_at?: number | null;
        worktree_id?: string | null;
      } = {},
    ) => {
      database.sqlite
        .prepare(
          "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,closed_at,worktree_id,last_seq,last_read_seq,last_activity_at) VALUES (?, 'p','chat',?,?, 'idle', ?, ?, ?, ?, 0, 0, 1000)",
        )
        .run(
          id,
          home,
          id,
          values.stage ?? null,
          values.stage_changed_at ?? null,
          values.closed_at ?? null,
          values.worktree_id ?? null,
        );
    },
    events: (conversationId: string) =>
      database.sqlite
        .prepare(
          "SELECT seq, stage, trigger, at FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
        )
        .all(conversationId),
  };
}

const prJson = (values: Record<string, unknown>) =>
  JSON.stringify({
    url: "https://github.com/o/r/pull/12",
    number: 12,
    state: "OPEN",
    isDraft: false,
    reviewDecision: "",
    reviewRequests: [],
    mergedAt: null,
    headRefOid: "abcdef0123456789abcdef0123456789abcdef01",
    statusCheckRollup: [],
    ...values,
  });

describe("PR の確認の結合テスト", () => {
  it("（US-093）AI が作った PR の URL を知らせると、その PR が会話に結びつき、会話の工程が PR になり、一覧のカードが実装中に作業中として移る", async () => {
    const f = setup([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              workflowName: "CI",
              name: "test",
              status: "IN_PROGRESS",
              conclusion: null,
            },
          ],
        }),
        exit_code: 0,
      },
    ]);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.watch.reportPullRequest({
      conversationId: "c",
      url: "https://github.com/o/r/pull/12",
      number: 12,
    });
    await f.watch.idle();
    expect(
      f.database.sqlite
        .prepare(
          "SELECT source, number, state, checks FROM conversation_pull_requests WHERE conversation_id='c'",
        )
        .all(),
    ).toEqual([{ source: "reported", number: 12, state: "open", checks: "running" }]);
    expect(f.events("c")).toEqual([{ seq: 1, stage: "pr", trigger: "pull_request", at: 1000 }]);
    const card = await f.card("pr", "c");
    expect(card).toMatchObject({ sign: "waiting", pullRequests: "PR #12 · CI の実行中" });
    expect(f.changes).toEqual(["c", "c"]);
  });

  it("（US-093）AI が設計・設計レビュー・実装・実装レビュー・応答・完了のどれかを知らせると、その工程が記録され、一覧のカードが工程のカラムへ移る", async () => {
    const f = setup([]);
    f.conversation("c");
    f.database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state,last_seq,last_read_seq,last_activity_at) VALUES ('d','p','chat',?,'d','working',0,0,1000)",
      )
      .run(f.home);
    f.watch.reportConversationStage({ conversationId: "d", stage: "design" });
    expect(await f.card("design", "d")).toMatchObject({ sign: "working" });
    f.watch.reportConversationStage({ conversationId: "d", stage: "design_review" });
    expect(f.events("d")).toEqual([
      { seq: 1, stage: "design", trigger: "report", at: 1000 },
      { seq: 2, stage: "design_review", trigger: "report", at: 1000 },
    ]);
    expect(await f.card("design", "d")).toMatchObject({ sign: "working" });
    f.watch.reportConversationStage({ conversationId: "d", stage: "implement" });
    expect(await f.card("implement", "d")).toMatchObject({ sign: "working" });
    f.watch.reportConversationStage({ conversationId: "d", stage: "impl_review" });
    expect(await f.card("implement", "d")).toMatchObject({ sign: "working" });
    f.watch.reportConversationStage({ conversationId: "d", stage: "reply" });
    expect(await f.card("reply", "d")).toMatchObject({ sign: "working" });
    f.watch.reportConversationStage({ conversationId: "d", stage: "done" });
    expect(await f.card("done", "d")).toMatchObject({ sign: "done" });
    expect(f.events("d")).toEqual([
      { seq: 1, stage: "design", trigger: "report", at: 1000 },
      { seq: 2, stage: "design_review", trigger: "report", at: 1000 },
      { seq: 3, stage: "implement", trigger: "report", at: 1000 },
      { seq: 4, stage: "impl_review", trigger: "report", at: 1000 },
      { seq: 5, stage: "reply", trigger: "report", at: 1000 },
      { seq: 6, stage: "done", trigger: "report", at: 1000 },
    ]);
  });

  it("（US-093）AI が知らせなくても、会話の worktree のブランチの PR は番の終わりに会話へ結びつく", async () => {
    const f = setup([
      {
        match: "^pr list --head feature/x --state all --json url,number,createdAt --limit 5$",
        stdout: JSON.stringify([
          { url: "https://github.com/o/r/pull/12", number: 12, createdAt: "2026-01-01T00:00:02Z" },
          { url: "https://github.com/o/r/pull/2", number: 2, createdAt: "2026-01-01T00:00:01Z" },
          { url: "https://github.com/o/r/pull/1", number: 1, createdAt: "2025-01-01T00:00:00Z" },
        ]),
        exit_code: 0,
      },
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              workflowName: "CI",
              name: "test",
              status: "COMPLETED",
              conclusion: "SUCCESS",
            },
          ],
        }),
        exit_code: 0,
      },
    ]);
    f.database.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('w1','p','/work/feature-x','feature/x','user')",
      )
      .run();
    f.conversation("c", { stage: "implement", stage_changed_at: 100, worktree_id: "w1" });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES ('c', 1, 'user_message', '{}', ?)",
      )
      .run(Date.parse("2026-01-01T00:00:01Z"));
    await f.watch.turnEnded("c");
    expect(
      f.database.sqlite
        .prepare(
          "SELECT url, source, number FROM conversation_pull_requests WHERE conversation_id='c'",
        )
        .all(),
    ).toEqual([{ url: "https://github.com/o/r/pull/12", source: "branch", number: 12 }]);
    expect(f.events("c")).toEqual([{ seq: 1, stage: "pr", trigger: "pull_request", at: 1000 }]);
  });

  it("同じ会話に結びついた PR が merge されずに閉じていれば、同じ URL を AI が知らせ直すと読み直す", async () => {
    const home = createTempHome();
    const reopenedMarker = `${home}/reopened`;
    const responses = [
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({ statusCheckRollup: [] }),
        exit_code: 0,
        whenFileExists: reopenedMarker,
      },
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({ state: "CLOSED", statusCheckRollup: [] }),
        exit_code: 0,
      },
    ];
    const f = setup(responses, home);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_pull_requests (conversation_id,url,source,number,state,is_draft,review_decision,review_requested,checks,merged_at,head_commit,fetched_at,fetch_error,created_at) VALUES ('c','https://github.com/o/r/pull/12','reported',12,'closed',0,'',0,'none',NULL,NULL,1000,'',1000)",
      )
      .run();
    writeFileSync(reopenedMarker, "");
    f.watch.reportPullRequest({
      conversationId: "c",
      url: "https://github.com/o/r/pull/12",
      number: 12,
    });
    await f.watch.idle();
    expect(f.gh.calls.length).toBe(1);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT state FROM conversation_pull_requests WHERE conversation_id='c' AND url='https://github.com/o/r/pull/12'",
        )
        .get(),
    ).toEqual({ state: "open" });
  });

  it("（US-093）工程が変わるたびに、工程と時刻ときっかけが記録される", async () => {
    const f = setup([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({ statusCheckRollup: [] }),
        exit_code: 0,
      },
    ]);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.watch.reportConversationStage({ conversationId: "c", stage: "impl_review" });
    f.advance(200);
    f.watch.reportConversationStage({ conversationId: "c", stage: "done" });
    f.advance(300);
    f.watch.reportPullRequest({
      conversationId: "c",
      url: "https://github.com/o/r/pull/12",
      number: 12,
    });
    await f.watch.idle();
    expect(f.events("c")).toEqual([
      { seq: 1, stage: "impl_review", trigger: "report", at: 1000 },
      { seq: 2, stage: "done", trigger: "report", at: 1200 },
      { seq: 3, stage: "pr", trigger: "pull_request", at: 1500 },
    ]);
  });

  it("PR を残したまま閉じた会話は、完了のカラムに PR の段階の行を持つ", async () => {
    const f = setup([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({ statusCheckRollup: [] }),
        exit_code: 0,
      },
    ]);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.watch.reportPullRequest({
      conversationId: "c",
      url: "https://github.com/o/r/pull/12",
      number: 12,
    });
    await f.watch.idle();
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'done', stage_changed_at = 500, stage_manual = 1 WHERE id = 'c'",
      )
      .run();
    expect(await f.card("done", "c")).toMatchObject({
      sign: "done",
      stageLabel: "完了",
      stageChangedAt: 500,
      pullRequests: "PR #12 · merge 待ち",
      status: "PR を残して完了にした会話",
    });
  });

  it("（US-093）会話に結びついた PR がすべて merge されても、完了も設計完了も知らせておらず、merge より後に別の工程も知らせていなければ、会話の工程は merge 済みのままで、カードは完了のカラムへ移らない", async () => {
    const f = setup([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({ statusCheckRollup: [] }),
        exit_code: 0,
      },
    ]);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.watch.reportPullRequest({
      conversationId: "c",
      url: "https://github.com/o/r/pull/12",
      number: 12,
    });
    await f.watch.idle();
    expect(await f.card("done", "c")).toBeNull();
    f.gh.calls.length = 0;
    const merged = new ScriptedGh({
      responses: [
        {
          match: "^pr view https://github.com/o/r/pull/12",
          stdout: prJson({
            state: "MERGED",
            mergedAt: "2026-12-01T10:00:00Z",
            statusCheckRollup: [],
          }),
          exit_code: 0,
        },
      ],
      fallback: { stdout: "", stderr: "unexpected", exit_code: 1 },
    });
    const watch = createWatchPullRequests({
      store: f.store,
      gh: createGhPullRequests(merged),
      now: () => 2000,
      changed: (id) => f.changes.push(id),
      log: () => {},
    });
    await watch.poll();
    expect(await f.card("done", "c")).toBeNull();
    expect(await f.card("urgent", "c")).toMatchObject({
      sign: "instruction",
      reason: "turn_ended",
      stage: null,
      pullRequests: "PR #12 · merge 済み",
    });
    expect(f.events("c")).toEqual([
      { seq: 1, stage: "pr", trigger: "pull_request", at: 1000 },
      { seq: 2, stage: "merged", trigger: "pull_request", at: 2000 },
    ]);
  });

  it("（US-093）完了や設計完了を知らせたあとに PR が merge されても、会話の工程は完了のままで、カードは完了のカラムに出る", async () => {
    const f = setup([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({ statusCheckRollup: [] }),
        exit_code: 0,
      },
    ]);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.watch.reportPullRequest({
      conversationId: "c",
      url: "https://github.com/o/r/pull/12",
      number: 12,
    });
    await f.watch.idle();
    f.watch.reportConversationStage({ conversationId: "c", stage: "done" });
    expect(
      f.database.sqlite
        .prepare("SELECT 1 FROM conversation_done_work WHERE conversation_id = 'c'")
        .get(),
    ).toBeUndefined();
    expect(await f.card("done", "c")).toBeNull();
    expect(await f.card("urgent", "c")).toMatchObject({
      sign: "instruction",
      stage: "PR",
      pullRequests: "PR #12 · merge 待ち",
    });

    f.advance(60_000);
    const merged = f.withResponses([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({
          state: "MERGED",
          mergedAt: "1970-01-01T00:01:00.000Z",
          statusCheckRollup: [],
        }),
        exit_code: 0,
      },
    ]);
    await merged.watch.poll();
    expect(await f.card("done", "c")).toMatchObject({
      sign: "done",
      stageLabel: "完了",
      stageChangedAt: 1000,
      pullRequests: "PR #12 · merge 済み",
    });
    expect(f.events("c")).toEqual([
      { seq: 1, stage: "pr", trigger: "pull_request", at: 1000 },
      { seq: 2, stage: "done", trigger: "pull_request", at: 61_000 },
    ]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id = 'c'",
        )
        .get(),
    ).toEqual({ completedAt: 1000, workDurationMs: null });
  });

  it("（US-093）PR の CI が実行中のまま AI が番を終えると、カードは実装中のカラムに待ちの記号で残り、通知も出ない。CI が失敗すると、次の確認で要対応に移り通知が 1 件記録される", async () => {
    const f = setup([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              workflowName: "CI",
              name: "test",
              status: "IN_PROGRESS",
              conclusion: null,
            },
          ],
        }),
        exit_code: 0,
      },
    ]);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES ('c', 1, 'assistant_text', ?, 100)",
      )
      .run(JSON.stringify({ text: "PR を作りました" }));
    f.database.sqlite.prepare("UPDATE conversations SET last_seq = 1 WHERE id = 'c'").run();
    f.watch.reportPullRequest({
      conversationId: "c",
      url: "https://github.com/o/r/pull/12",
      number: 12,
    });
    await f.watch.idle();
    f.notify();
    expect(await f.card("pr", "c")).toMatchObject({
      sign: "waiting",
      reason: "pr_waiting",
      pullRequests: "PR #12 · CI の実行中",
    });
    expect(f.notifications()).toEqual([]);

    f.advance(60_000);
    const failed = f.withResponses([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              workflowName: "CI",
              name: "test",
              status: "COMPLETED",
              conclusion: "FAILURE",
            },
          ],
        }),
        exit_code: 0,
      },
    ]);
    await failed.watch.poll();
    f.notify();
    expect(await f.card("urgent", "c")).toMatchObject({
      sign: "instruction",
      reason: "turn_ended",
      pullRequests: "PR #12 · CI の失敗",
    });
    expect(f.notifications()).toEqual([
      {
        id: "n-1",
        targetId: "c",
        reason: "turn_ended",
        body: "PR #12 · CI の失敗 · PR を作りました",
      },
    ]);
  });

  it("（US-093）PR がすべて merge されて完了も設計完了も知らせていない会話で AI が番を終えると、カードは要対応に指示待ちとして出て通知が 1 件記録され、完了を知らせると完了のカラムへ移る", async () => {
    const f = setup([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              workflowName: "CI",
              name: "test",
              status: "IN_PROGRESS",
              conclusion: null,
            },
          ],
        }),
        exit_code: 0,
      },
    ]);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.watch.reportPullRequest({
      conversationId: "c",
      url: "https://github.com/o/r/pull/12",
      number: 12,
    });
    await f.watch.idle();
    f.notify();
    expect(await f.card("pr", "c")).toMatchObject({
      sign: "waiting",
      reason: "pr_waiting",
    });
    expect(f.notifications()).toEqual([]);

    f.advance(60_000);
    const merged = f.withResponses([
      {
        match: "^pr view https://github.com/o/r/pull/12",
        stdout: prJson({
          state: "MERGED",
          mergedAt: "1970-01-01T00:00:01.500Z",
          statusCheckRollup: [],
        }),
        exit_code: 0,
      },
    ]);
    await merged.watch.poll();
    f.notify();
    expect(await f.card("urgent", "c")).toMatchObject({
      sign: "instruction",
      reason: "turn_ended",
      stage: null,
      pullRequests: "PR #12 · merge 済み",
    });
    expect(f.notifications()).toEqual([
      { id: "n-1", targetId: "c", reason: "turn_ended", body: "PR #12 · merge 済み" },
    ]);

    f.advance(60_000);
    f.watch.reportConversationStage({ conversationId: "c", stage: "done" });
    expect(await f.card("done", "c")).toMatchObject({
      sign: "done",
      stageLabel: "完了",
      stageChangedAt: 121_000,
      pullRequests: "PR #12 · merge 済み",
    });
  });
});

describe("手動で設定したステータスへの AI の工程の知らせ", () => {
  const saved = (f: ReturnType<typeof setup>, id: string) =>
    f.database.sqlite
      .prepare(
        "SELECT stage, stage_manual AS manual, stage_changed_at AS changedAt FROM conversations WHERE id = ?",
      )
      .get(id);

  it("（US-093）手動で変えたステータスは、AI が次に工程を知らせると AI の知らせた工程に変わる", () => {
    const f = setup([]);
    f.conversation("c", { stage: "pending", stage_changed_at: 100 });
    f.database.sqlite.prepare("UPDATE conversations SET stage_manual = 1 WHERE id = 'c'").run();
    expect(f.watch.reportConversationStage({ conversationId: "c", stage: "design" })).toBe(
      "recorded",
    );
    expect(saved(f, "c")).toEqual({ stage: "design", manual: 0, changedAt: 1000 });
    expect(f.events("c")).toEqual([{ seq: 1, stage: "design", trigger: "report", at: 1000 }]);
  });

  it("手動で設定したステータスと同じ工程を AI が知らせても、手動の印を外して時刻を書き直す", () => {
    const f = setup([]);
    f.conversation("c", { stage: "implement", stage_changed_at: 100 });
    f.database.sqlite.prepare("UPDATE conversations SET stage_manual = 1 WHERE id = 'c'").run();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES ('c', 1, 'implement', 'manual', 100)",
      )
      .run();
    expect(f.watch.reportConversationStage({ conversationId: "c", stage: "implement" })).toBe(
      "recorded",
    );
    expect(saved(f, "c")).toEqual({ stage: "implement", manual: 0, changedAt: 1000 });
    expect(f.events("c")).toEqual([{ seq: 1, stage: "implement", trigger: "manual", at: 100 }]);
  });
});
