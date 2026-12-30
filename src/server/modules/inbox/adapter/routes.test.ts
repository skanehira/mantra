import { describe, expect, it } from "vite-plus/test";
import { eventSchema } from "../../../../shared/events";
import {
  conversationMergeApprovals,
  conversationMergeQueue,
  conversationPrMerges,
  conversationPullRequests,
  conversations,
  projects,
  questions,
  scheduledTaskInvolvements,
  scheduledTasks,
  settings,
} from "../../../../shared/db/schema";
import { boardOf, emptyBoard, expectedCard, inboxFixture } from "../test-support";
import {
  inboxResponseSchema,
  projectsResponseSchema,
  switcherResponseSchema,
} from "../../../../shared/inbox/schema";
import { createInboxRepository } from "./inbox-repository";
import { eq } from "drizzle-orm";

describe("一覧のHTTP APIとSQLite", () => {
  const f = inboxFixture();

  it("ツリーの取得から終了した単独会話を外し、完了ボードには終了した会話と開いたまま merge した会話を含める", async () => {
    f.conversation("closed", { stage: "withdrawn", stageManual: true, stageChangedAt: 30 });
    f.conversation("open");
    f.conversation("waiting-thread", {
      kind: "thread",
      parentConversationId: "open",
      runState: "waiting_answer",
    });
    const repository = createInboxRepository(() => f.db);
    const snapshot = repository
      .load(undefined, { includeClosedStandaloneChats: false })
      ._unsafeUnwrap();
    expect(snapshot.projects[0]!.conversations.map(({ id }) => id)).toEqual([
      "open",
      "waiting-thread",
    ]);
    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());
    expect(tree.urgent.map(({ id }) => id)).toEqual(["open"]);
    const board = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(boardOf(board).done?.map(({ id }) => id)).toContain("closed");
  });

  it("完了や設計完了の会話はツリーのプロジェクトの一覧に出さない", async () => {
    f.conversation("done", { stage: "done", stageChangedAt: 30, runState: "idle" });
    f.conversation("design-done", {
      stage: "design_completed",
      stageChangedAt: 30,
      runState: "idle",
    });
    f.conversation("done-question", {
      stage: "done",
      stageChangedAt: 30,
      runState: "waiting_answer",
    });
    f.conversation("done-working", { stage: "done", stageChangedAt: 30, runState: "working" });
    f.conversation("open", { stage: "implement", stageChangedAt: 30, runState: "working" });
    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());
    expect(tree.projects[0]!.conversations.map(({ id }) => id)).toEqual(["open"]);
  });

  it("（US-002）マージ承認で開発者の承認を待つ会話はツリーのプロジェクトの一覧にマージ承認待ちの記号で出し、PR 待ちの会話は待ちの記号のままにし、完了や設計完了や手動のステータスの会話は出さない", async () => {
    f.conversation("1-merge", { stage: "merge_approval", stageChangedAt: 30, runState: "idle" });
    f.event("1-merge", 1, "assistant_text", { text: "承認してください" }, 20);
    f.conversation("2-merge-working", {
      stage: "merge_approval",
      stageChangedAt: 30,
      runState: "working",
    });
    f.conversation("3-merge-question", {
      stage: "merge_approval",
      stageChangedAt: 30,
      runState: "waiting_answer",
    });
    f.conversation("4-done", { stage: "done", stageChangedAt: 30, runState: "idle" });
    f.conversation("4-queued", { stage: "merge_approval", stageChangedAt: 30, runState: "idle" });
    f.db
      .insert(conversationMergeApprovals)
      .values({
        conversationId: "4-queued",
        worktreeId: "wt",
        branch: "feature/queued",
        commit: "abc",
        issues: [],
        createdAt: 30,
      })
      .run();
    f.db
      .insert(conversationMergeQueue)
      .values({ conversationId: "4-queued", queuedAt: 30, autoMerges: 0 })
      .run();
    f.conversation("5-design-done", {
      stage: "design_completed",
      stageChangedAt: 30,
      runState: "idle",
    });
    f.conversation("5-pr-creating", {
      stage: "merge_approval",
      stageChangedAt: 30,
      runState: "idle",
    });
    f.db
      .insert(conversationPrMerges)
      .values({ conversationId: "5-pr-creating", state: "creating", createdAt: 30 })
      .run();
    f.conversation("6-manual", {
      stage: "pending",
      stageChangedAt: 30,
      stageManual: true,
      runState: "idle",
    });
    f.conversation("7-pr-waiting", { stage: "implement", stageChangedAt: 30, runState: "idle" });
    f.db
      .insert(conversationPullRequests)
      .values({
        conversationId: "7-pr-waiting",
        url: "https://github.com/o/r/pull/12",
        source: "reported",
        number: 12,
        state: "open",
        checks: "running",
        createdAt: 1,
      })
      .run();
    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());
    expect(tree.projects[0]!.conversations).toEqual([
      {
        id: "1-merge",
        title: "1-merge",
        sign: "merge_approval",
        unread: false,
        scheduleTasks: [],
        scheduleTaskCount: 0,
      },
      {
        id: "2-merge-working",
        title: "2-merge-working",
        sign: "working",
        unread: false,
        scheduleTasks: [],
        scheduleTaskCount: 0,
      },
      {
        id: "3-merge-question",
        title: "3-merge-question",
        sign: "decision",
        unread: false,
        scheduleTasks: [],
        scheduleTaskCount: 0,
      },
      {
        id: "4-queued",
        title: "4-queued",
        sign: "merge_approval",
        unread: false,
        scheduleTasks: [],
        scheduleTaskCount: 0,
      },
      {
        id: "5-pr-creating",
        title: "5-pr-creating",
        sign: "merge_approval",
        unread: false,
        scheduleTasks: [],
        scheduleTaskCount: 0,
      },
      {
        id: "7-pr-waiting",
        title: "7-pr-waiting",
        sign: "waiting",
        unread: false,
        scheduleTasks: [],
        scheduleTaskCount: 0,
      },
    ]);
  });

  it("（US-028）プロジェクトの会話の数は、スマホのプロジェクトの画面の 4 つのセクションに出す会話の数になる", async () => {
    f.conversation("urgent");
    f.conversation("working", { runState: "working" });
    f.conversation("merge", { stage: "merge_approval", stageChangedAt: 30, runState: "idle" });
    f.conversation("done", { stage: "done", stageChangedAt: 30, runState: "idle" });
    f.conversation("closed", { stage: "withdrawn", stageManual: true, stageChangedAt: 30 });
    f.conversation("closed2", { closedAt: 40, stage: "implement" });
    f.conversation("manual", {
      stage: "pending",
      stageChangedAt: 30,
      stageManual: true,
      runState: "idle",
    });
    f.conversation("thread", { kind: "thread", parentConversationId: "urgent", runState: "idle" });

    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());

    expect(tree.projects[0]!.conversationTotal).toBe(6);
  });

  it("（US-002）複数プロジェクトの会話を、要対応を左端に置いた 8 つのカラムに分けて返す", async () => {
    f.conversation("c", { lastSeq: 2, lastReadSeq: 1 });
    f.event("c", 1, "assistant_text", { text: "応答\n二行目" });
    f.event("c", 2, "turn_end");
    f.conversation("design", {
      projectId: "q",
      title: "設計の会話",
      stage: "design",
      stageChangedAt: 30,
      runState: "working",
    });
    f.conversation("work", { runState: "working", lastSeq: 2, lastReadSeq: 1 });
    f.conversation("pending", {
      stage: "pending",
      stageChangedAt: 40,
      stageManual: true,
      runState: "idle",
    });
    f.event("work", 1, "user_message", { origin: "developer", text: "開始" }, 20);
    f.event("work", 2, "tool_use", { name: "Bash", input: { command: "vp test\n次" } }, 30);
    const response = await f.request("/api/inbox");
    const parsed = inboxResponseSchema.parse(await response.json());
    expect({
      status: response.status,
      columns: parsed.columns.map(({ name, total }) => [name, total]),
    }).toEqual({
      status: 200,
      columns: [
        ["urgent", 1],
        ["reply", 1],
        ["design", 1],
        ["implement", 0],
        ["merge", 0],
        ["pr", 0],
        ["pending", 1],
        ["done", 0],
      ],
    });
    expect(boardOf(parsed)).toEqual({
      ...emptyBoard,
      urgent: [
        expectedCard({
          key: "conversation:c",
          id: "c",
          title: "c",
          sign: "instruction",
          section: "instruction",
          reason: "turn_ended",
          status: "応答",
          notice: "応答",
          unread: true,
        }),
      ],
      reply: [
        expectedCard({
          key: "conversation:work",
          id: "work",
          title: "work",
          sign: "working",
          section: "working",
          reason: "working",
          stage: null,
          unread: false,
          activity: {
            stage: "reply",
            stageLabel: "応答",
            lastAction: "Bash(vp test)",
            lastActionAt: 30,
          },
        }),
      ],
      design: [
        expectedCard({
          key: "conversation:design",
          id: "design",
          project: { id: "q", name: "project-q" },
          title: "設計の会話",
          sign: "working",
          section: "working",
          reason: "working",
          stage: null,
          activity: {
            stage: "design",
            stageLabel: "設計",
            lastAction: "応答を作成中",
            lastActionAt: null,
          },
        }),
      ],
      pending: [
        expectedCard({
          key: "conversation:pending",
          id: "pending",
          title: "pending",
          sign: "waiting",
          section: null,
          reason: null,
          stage: null,
          stageLabel: "ペンディング",
          stageChangedAt: 40,
        }),
      ],
    });
  });

  it("（US-078）閉じていないカードにはランナーが保存した作業時間を入れ、閉じたカードでは null にする", async () => {
    f.conversation("open", { runState: "working", stage: "implement", stageChangedAt: 10 });
    f.work("open", 660_000, 1_000);
    f.conversation("closed", { stage: "withdrawn", stageManual: true, stageChangedAt: 30 });
    f.work("closed", 660_000);
    const board = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    const cards = board.columns.flatMap((column) => column.cards);
    expect({
      open: cards.find(({ id }) => id === "open")?.workTime,
      closed: cards.find(({ id }) => id === "closed")?.workTime,
    }).toEqual({
      open: { workTimeMs: 660_000, growingSince: 1_000 },
      closed: null,
    });
  });

  it("開いた PR の会話は PR のカラムに待ちとして出て、PR の段階の行を持つ", async () => {
    f.conversation("pr-open", { runState: "idle", stage: "implement" });
    f.conversation("pr-closed", {
      runState: "idle",
      stage: "withdrawn",
      stageManual: true,
      stageChangedAt: 50,
    });
    f.db
      .insert(conversationPullRequests)
      .values([
        {
          conversationId: "pr-open",
          url: "https://github.com/o/r/pull/12",
          source: "reported",
          number: 12,
          state: "open",
          checks: "running",
          createdAt: 1,
        },
        {
          conversationId: "pr-closed",
          url: "https://github.com/o/r/pull/13",
          source: "reported",
          number: 13,
          state: "open",
          checks: "failed",
          createdAt: 1,
        },
      ])
      .run();
    const board = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(
      boardOf(board).pr?.map(({ id, sign, status, pullRequests }) => ({
        id,
        sign,
        status,
        pullRequests,
      })),
    ).toEqual([
      {
        id: "pr-open",
        sign: "waiting",
        status: "PR #12 · CI の実行中",
        pullRequests: "PR #12 · CI の実行中",
      },
    ]);
    expect(
      boardOf(board).done?.map(({ id, sign, status, pullRequests }) => ({
        id,
        sign,
        status,
        pullRequests,
      })),
    ).toEqual([
      {
        id: "pr-closed",
        sign: "done",
        status: "PR を残して取り下げの会話",
        pullRequests: "PR #13 · CI の失敗",
      },
    ]);
  });

  it("スレッドの判断待ちを畳み、元の会話の行の未読とスレッドの回答件数に数える", async () => {
    f.conversation("parent", { lastSeq: 1, lastReadSeq: 1 });
    f.conversation("thread", {
      kind: "thread",
      parentConversationId: "parent",
      runState: "waiting_answer",
      title: "スレッドの会話",
    });
    f.conversation("answered", {
      kind: "thread",
      parentConversationId: "parent",
      runState: "idle",
      lastSeq: 1,
      lastReadSeq: 0,
      title: "答えたスレッド",
    });
    f.event("answered", 1, "assistant_text", { text: "回答" });
    const board = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(
      boardOf(board).urgent?.map(({ key, reason, section, status, threadAnswers }) => ({
        key,
        reason,
        section,
        status,
        threadAnswers,
      })),
    ).toEqual([
      expect.objectContaining({
        key: "conversation:parent",
        reason: "thread",
        section: "decision",
        threadAnswers: 1,
      }),
    ]);
  });

  it("完了のカードは完了の時刻の新しい順に並び、終了した会話は工程の名前と時刻を持つ", async () => {
    f.conversation("closed1", { stage: "done", stageManual: true, stageChangedAt: 10 });
    f.conversation("closed2", { stage: "done", stageManual: true, stageChangedAt: 20 });
    f.conversation("open-done", { stage: "done", stageChangedAt: 30 });
    const board = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    const done = boardOf(board).done ?? [];
    expect(
      done.map(({ id, stageLabel, stageChangedAt }) => ({ id, stageLabel, stageChangedAt })),
    ).toEqual([
      { id: "open-done", stageLabel: "完了", stageChangedAt: 30 },
      { id: "closed2", stageLabel: "完了", stageChangedAt: 20 },
      { id: "closed1", stageLabel: "完了", stageChangedAt: 10 },
    ]);
  });

  it("完了が 10 件を超えるときは新しい順に 10 枚を返し、総数は全件を数える。closed=all で全件を返す", async () => {
    for (let i = 1; i <= 12; i++)
      f.conversation(`closed-${i}`, { stage: "done", stageManual: true, stageChangedAt: i });
    const limited = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    const done = limited.columns.find(({ name }) => name === "done")!;
    expect([done.total, done.cards.length, done.cards[0]?.id]).toEqual([12, 10, "closed-12"]);
    const all = inboxResponseSchema.parse(await (await f.request("/api/inbox?closed=all")).json());
    expect(all.columns.find(({ name }) => name === "done")!.cards).toHaveLength(12);
  });

  it("project を付けるとそのプロジェクトだけのボードを返し、無いプロジェクトは 404 を返す", async () => {
    f.conversation("p1", { projectId: "p" });
    f.conversation("q1", { projectId: "q", runState: "idle", stage: "design" });
    const board = inboxResponseSchema.parse(await (await f.request("/api/inbox?project=q")).json());
    expect(boardOf(board).urgent?.map(({ id }) => id)).toEqual(["q1"]);
    expect(board.columns.map(({ name }) => name)).toEqual([
      "urgent",
      "reply",
      "design",
      "implement",
      "merge",
      "pr",
      "pending",
      "done",
    ]);
    const missing = await f.request("/api/inbox?project=missing");
    expect({ status: missing.status, body: await missing.json() }).toEqual({
      status: 404,
      body: {
        error: { code: "not_found", message: "プロジェクトが見つかりません。読み直してください。" },
      },
    });
  });

  it("保存したカラムの並びで一覧のカラムを返し、保存値が無ければ既定の順で返す", async () => {
    f.db
      .insert(settings)
      .values({
        key: "board_column_order",
        value: ["done", "pending", "urgent", "pr", "merge", "implement", "design", "reply"],
      })
      .run();
    const saved = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(saved.columns.map(({ name }) => name)).toEqual([
      "done",
      "pending",
      "urgent",
      "pr",
      "merge",
      "implement",
      "design",
      "reply",
    ]);
    f.db
      .update(settings)
      .set({ value: ["done", "done", "unknown"] })
      .where(eq(settings.key, "board_column_order"))
      .run();
    const normalized = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(normalized.columns.map(({ name }) => name)).toEqual([
      "done",
      "urgent",
      "reply",
      "design",
      "implement",
      "merge",
      "pr",
      "pending",
    ]);
  });

  it("保存したプロジェクトの並びでツリーと切り替えの窓を返し、colorIndex は登録順の位置にする", async () => {
    f.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "r",
        name: "project-r",
        path: "/r",
        defaultBranch: "main",
        sortOrder: 0,
      })
      .run();
    f.db.update(projects).set({ sortOrder: 10 }).where(eq(projects.id, "q")).run();
    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());
    expect(tree.projects.map(({ id, colorIndex }) => [id, colorIndex])).toEqual([
      ["r", 2],
      ["p", 0],
      ["q", 1],
    ]);
    const switcher = switcherResponseSchema.parse(await (await f.request("/api/switcher")).json());
    expect(switcher.projects.map(({ id, colorIndex }) => [id, colorIndex])).toEqual([
      ["r", 2],
      ["p", 0],
      ["q", 1],
    ]);
    expect(switcher.workspaces.map(({ id, projectIds }) => [id, projectIds])).toEqual([
      ["w", ["r", "p"]],
      ["w2", ["q"]],
    ]);
  });

  it("sort_order が同じプロジェクトと値の無いプロジェクトは登録順 (rowid) で並べる", async () => {
    f.db
      .insert(projects)
      .values([
        {
          workspaceId: "w",
          id: "r",
          name: "project-r",
          path: "/r",
          defaultBranch: "main",
          sortOrder: 5,
        },
        {
          workspaceId: "w",
          id: "s",
          name: "project-s",
          path: "/s",
          defaultBranch: "main",
          sortOrder: 5,
        },
        {
          workspaceId: "w",
          id: "t",
          name: "project-t",
          path: "/t",
          defaultBranch: "main",
          sortOrder: 2,
        },
      ])
      .run();
    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());
    expect(tree.projects.map(({ id, colorIndex }) => [id, colorIndex])).toEqual([
      ["p", 0],
      ["q", 1],
      ["t", 4],
      ["r", 2],
      ["s", 3],
    ]);
  });

  it("ツリーは登録順にプロジェクトを返し、解除したプロジェクトを除く", async () => {
    f.conversation("p1", { projectId: "p" });
    f.conversation("q1", { projectId: "q", runState: "idle", stage: "design" });
    f.db.update(projects).set({ removedAt: 1 }).where(eq(projects.id, "q")).run();
    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());
    expect(tree.projects.map(({ id }) => id)).toEqual(["p"]);
    expect(tree.urgent.map(({ id }) => id)).toEqual(["p1"]);
  });

  it("読んだあとに送った発言を取り消しても、会話を未読にしない", async () => {
    f.conversation("c", { lastSeq: 4, lastReadSeq: 2 });
    f.event("c", 1, "assistant_text", { text: "応答" }, 10);
    f.event("c", 2, "turn_end", {}, 10);
    f.event("c", 3, "user_message", { origin: "developer", text: "取り消す発言" }, 20);
    f.event("c", 4, "retracted", { seq: 3, client_id: "reply" }, 30);

    const body = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());

    expect(boardOf(body).urgent).toEqual([expectedCard({ status: "応答", notice: "応答" })]);
  });

  it("ツールの結果・差分・サブエージェントの応答が後に続いても、最後のツールの実行と応答と未読を出す", async () => {
    f.conversation("c", { lastSeq: 4, lastReadSeq: 2 });
    f.event("c", 1, "user_message", { origin: "developer", text: "開始" }, 10);
    f.event("c", 2, "assistant_text", { text: "応答" }, 20);
    f.event("c", 3, "tool_result", { content: "結果" }, 30);
    f.event("c", 4, "assistant_text", { text: "子の応答", parent_tool_use_id: "t" }, 40);
    f.conversation("work", { runState: "working" });
    f.event("work", 1, "user_message", { origin: "developer", text: "開始" }, 20);
    f.event("work", 2, "tool_use", { name: "Bash", input: { command: "vp test" } }, 30);
    f.event("work", 3, "tool_result", { content: "結果" }, 40);
    f.event("work", 4, "diff", { path: "/p/a.ts" }, 50);
    f.event("work", 5, "assistant_text", { text: "作業中の応答" }, 60);
    const body = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(boardOf(body)).toEqual({
      ...emptyBoard,
      urgent: [expectedCard({ unread: true, status: "応答", notice: "応答" })],
      reply: [
        expectedCard({
          key: "conversation:work",
          id: "work",
          title: "work",
          sign: "working",
          section: "working",
          reason: "working",
          stage: null,
          activity: {
            stage: "reply",
            stageLabel: "応答",
            lastAction: "Bash(vp test)",
            lastActionAt: 30,
          },
        }),
      ],
    });
  });

  it("（US-082）裏で動くサブエージェントの記録だけが既読の位置より後に届いても未読にせず、最後にしたことは会話の AI のツールの実行にする", async () => {
    const subagentRecords = (id: string, from: number) => {
      f.event(id, from, "subagent_started", { agent_tool_use_id: "agent", task_id: "a1" });
      f.event(id, from + 1, "tool_use", { name: "Read", parent_tool_use_id: "agent" }, 50);
      f.event(id, from + 2, "tool_result", { content: "x", parent_tool_use_id: "agent" });
      f.event(id, from + 3, "assistant_text", { text: "子の応答", parent_tool_use_id: "agent" });
      f.event(id, from + 4, "subagent_ended", { agent_tool_use_id: "agent", status: "completed" });
    };
    f.conversation("c", { lastSeq: 8, lastReadSeq: 3 });
    f.event("c", 1, "user_message", { origin: "developer", text: "開始" }, 10);
    f.event("c", 2, "assistant_text", { text: "応答" }, 20);
    f.event("c", 3, "turn_end", {}, 30);
    subagentRecords("c", 4);
    f.conversation("work", { runState: "working" });
    f.event("work", 1, "user_message", { origin: "developer", text: "開始" }, 20);
    f.event("work", 2, "tool_use", { name: "Agent", input: { description: "調査" } }, 30);
    subagentRecords("work", 3);
    const body = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(boardOf(body)).toEqual({
      ...emptyBoard,
      urgent: [expectedCard({ status: "応答", notice: "応答" })],
      reply: [
        expectedCard({
          key: "conversation:work",
          id: "work",
          title: "work",
          sign: "working",
          section: "working",
          reason: "working",
          stage: null,
          activity: {
            stage: "reply",
            stageLabel: "応答",
            lastAction: "Agent(調査)",
            lastActionAt: 30,
          },
        }),
      ],
    });
  });

  it("番が終わると待たずに文章の質問で判断待ちに置き、文章の質問と開発者発言以外の未読だけを数える", async () => {
    f.conversation("c", { lastSeq: 3 });
    f.event("c", 1, "user_message", { text: "依頼", origin: "developer" }, 10);
    f.event("c", 2, "assistant_text", { text: "方針は?" }, 20);
    f.event("c", 3, "turn_end", {}, 100);
    f.db
      .insert(questions)
      .values({ id: "question", conversationId: "c", seq: 2, kind: "text", text: "方針は?\n次" })
      .run();
    const board = async () =>
      boardOf(inboxResponseSchema.parse(await (await f.request("/api/inbox")).json()));
    expect((await board()).urgent).toEqual([
      expectedCard({
        sign: "decision",
        section: "decision",
        reason: "question",
        status: "質問 1 件: 方針は?",
        notice: "方針は?",
        unread: true,
      }),
    ]);
    f.db.update(questions).set({ answered: true }).run();
    f.db.update(conversations).set({ lastReadSeq: 3 }).where(eq(conversations.id, "c")).run();
    f.event("c", 4, "user_message", { origin: "developer", text: "次" });
    expect((await board()).urgent).toEqual([
      expectedCard({ status: "方針は?", notice: "方針は?" }),
    ]);
  });

  it("US-073: 文章の質問の後に開発者が発言した会話は、判断待ちでなく指示待ちに置く", async () => {
    f.conversation("c", { lastSeq: 6, lastReadSeq: 6 });
    f.event("c", 1, "user_message", { text: "依頼", origin: "developer" });
    f.event("c", 2, "assistant_text", { text: "方針は?" });
    f.event("c", 3, "turn_end");
    f.event("c", 4, "user_message", { text: "別の作業をして", origin: "developer" });
    f.event("c", 5, "assistant_text", { text: "済みました" });
    f.event("c", 6, "turn_end");
    f.db
      .insert(questions)
      .values({ id: "question", conversationId: "c", seq: 2, kind: "text", text: "方針は?" })
      .run();
    expect(
      boardOf(inboxResponseSchema.parse(await (await f.request("/api/inbox")).json())),
    ).toEqual({
      ...emptyBoard,
      urgent: [expectedCard({ status: "済みました", notice: "済みました" })],
    });
  });

  it("（US-078）開発者が始めた会話で、終わった裏のタスクが残って AI が続きを進めているあいだは、応答のカラムに作業中として返す", async () => {
    f.conversation("c", { runState: "idle", lastSeq: 2, backgroundTasks: 1 });
    f.event("c", 1, "user_message", { text: "実装して", origin: "developer" });
    f.event("c", 2, "turn_end");

    const body = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());

    expect(boardOf(body)).toEqual({
      ...emptyBoard,
      reply: [
        expectedCard({
          sign: "working",
          section: "working",
          reason: "background_finished",
          stage: null,
          status: "裏の作業が終わり、続きを進めています",
        }),
      ],
    });
  });

  it("スレッドの判断待ちを畳み、未読のidleスレッドを数え、最新活動を全会話から取る", async () => {
    f.conversation("c");
    f.conversation("t", {
      kind: "thread",
      parentConversationId: "c",
      runState: "failed",
      stopReason: "error",
      lastActivityAt: 500,
    });
    f.event("t", 1, "error", { message: "失敗\n続き" });
    f.conversation("answer", { kind: "thread", parentConversationId: "c", lastActivityAt: 400 });
    f.event("answer", 1, "assistant_text", { text: "回答" });
    f.conversation("closed-thread", {
      kind: "thread",
      parentConversationId: "c",
      runState: "waiting_permission",
      closedAt: 1,
      lastActivityAt: 800,
    });
    expect(
      boardOf(inboxResponseSchema.parse(await (await f.request("/api/inbox")).json())),
    ).toEqual({
      ...emptyBoard,
      urgent: [
        expectedCard({
          key: "conversation:c",
          id: "c",
          title: "c",
          sign: "decision",
          section: "decision",
          reason: "thread",
          status: "スレッド: 失敗: 失敗",
          notice: "失敗: 失敗",
          stage: "応答",
          unread: true,
          threadAnswers: 1,
          lastActivityAt: 800,
        }),
      ],
    });
  });

  it("idleスレッドの未読回答は既読の位置を進めると件数と印が消える", async () => {
    f.conversation("c");
    f.conversation("t", { kind: "thread", parentConversationId: "c", closedAt: 1 });
    f.event("t", 1, "assistant_text", { text: "回答" });
    const urgent = async () =>
      boardOf(inboxResponseSchema.parse(await (await f.request("/api/inbox")).json())).urgent;
    expect(await urgent()).toEqual([expectedCard({ threadAnswers: 1, unread: true })]);
    f.db.update(conversations).set({ lastReadSeq: 1 }).where(eq(conversations.id, "t")).run();
    expect(await urgent()).toEqual([expectedCard({})]);
  });

  it("最後の発言を使い、閉じたスレッドの更新も経過に反映する", async () => {
    f.conversation("c", { lastSeq: 5 });
    f.event("c", 1, "assistant_text", { text: "前の番" });
    f.event("c", 2, "turn_end");
    f.event("c", 3, "user_message", { origin: "developer" });
    f.event("c", 4, "assistant_text", { text: "最新の発言\n二行目" });
    f.event("c", 5, "turn_end");
    f.conversation("t", {
      kind: "thread",
      parentConversationId: "c",
      closedAt: 200,
      lastActivityAt: 300,
    });
    expect(
      boardOf(inboxResponseSchema.parse(await (await f.request("/api/inbox")).json())).urgent,
    ).toEqual([
      expectedCard({
        status: "最新の発言",
        notice: "最新の発言",
        unread: true,
        lastActivityAt: 300,
      }),
    ]);
  });

  it("利用枠切れで停止した会話は、戻る時刻から再開の文を出し、無いときは再試行を案内する", async () => {
    f.conversation("c", { runState: "usage_limited", resetsAt: 1000 });
    const expected = expectedCard({
      sign: "decision",
      section: "decision",
      reason: "usage_limited",
      status: "利用枠切れで停止 (12:34 に再開)",
      notice: "利用枠を使い切りました。12:34 に自動で再開します",
    });
    const urgent = async () =>
      boardOf(inboxResponseSchema.parse(await (await f.request("/api/inbox")).json())).urgent;
    expect(await urgent()).toEqual([expected]);
    f.db.update(conversations).set({ resetsAt: null }).where(eq(conversations.id, "c")).run();
    expect(await urgent()).toEqual([
      {
        ...expected,
        status: "利用枠切れで停止 (15 分ごとに再開を試みる)",
        notice: "利用枠を使い切りました。15 分ごとに再開を試みます",
      },
    ]);
  });

  it.each([
    { tool: "Read", field: "file_path", target: "src/config.ts", length: "短い" },
    {
      tool: "Read",
      field: "file_path",
      target: "config/application-application-application-application-production.env",
      length: "60字を超える",
    },
    {
      tool: "Read",
      field: "file_path",
      target: `config/application-application-application-application-production.env/${"additional/".repeat(14)}end`,
      length: "通知120字を超える",
    },
  ])(
    "許可通知の $tool の $length 対象は入力を保ち最終通知だけを整形する",
    async ({ tool, field, target }) => {
      const value = `/p/${target}`;
      const input = { [field]: value };
      f.conversation("c", { runState: "waiting_permission" });
      record(f, "c", 1, {
        type: "permission_request",
        payload: { request_id: "permission-1", tool_name: tool, input },
      });
      f.conversation("w", { runState: "working" });
      record(
        f,
        "w",
        1,
        { type: "user_message", payload: { origin: "developer", text: "依頼", images: [] } },
        20,
      );
      record(
        f,
        "w",
        2,
        {
          type: "tool_use",
          payload: { tool_use_id: "tool-1", parent_tool_use_id: null, name: tool, input },
        },
        30,
      );
      const notice = `許可の確認: ${tool}(${target})`;
      const action = `${tool}(${target})`;
      const response = await f.request("/api/inbox");
      expect({
        status: response.status,
        body: boardOf(inboxResponseSchema.parse(await response.json())),
      }).toEqual({
        status: 200,
        body: {
          ...emptyBoard,
          urgent: [
            expectedCard({
              sign: "decision",
              section: "decision",
              reason: "permission",
              status: `許可の確認: ${tool}`,
              notice: notice.length > 120 ? `${notice.slice(0, 120)}…` : notice,
              unread: true,
            }),
          ],
          reply: [
            expectedCard({
              key: "conversation:w",
              id: "w",
              title: "w",
              sign: "working",
              section: "working",
              reason: "working",
              stage: null,
              activity: {
                stage: "reply",
                stageLabel: "応答",
                lastAction: action.length > 60 ? `${action.slice(0, 60)}…` : action,
                lastActionAt: 30,
              },
            }),
          ],
        },
      });
    },
  );

  it.each(["mcp__server__list"])(
    "対象の無い許可 %s は対象を付けずworkingのツール名も保つ",
    async (tool) => {
      const input = {
        command: "unrelated",
        file_path: "/p/unrelated",
        pattern: "unrelated",
        description: "unrelated",
      };
      f.conversation("c", { runState: "waiting_permission" });
      record(f, "c", 1, {
        type: "permission_request",
        payload: { request_id: "permission-1", tool_name: tool, input },
      });
      f.conversation("w", { runState: "working" });
      record(
        f,
        "w",
        1,
        {
          type: "tool_use",
          payload: { tool_use_id: "tool-1", parent_tool_use_id: null, name: tool, input },
        },
        30,
      );
      expect(
        boardOf(inboxResponseSchema.parse(await (await f.request("/api/inbox")).json())),
      ).toEqual({
        ...emptyBoard,
        urgent: [
          expectedCard({
            sign: "decision",
            section: "decision",
            reason: "permission",
            status: `許可の確認: ${tool}`,
            notice: `許可の確認: ${tool}`,
            unread: true,
          }),
        ],
        reply: [
          expectedCard({
            key: "conversation:w",
            id: "w",
            title: "w",
            sign: "working",
            section: "working",
            reason: "working",
            stage: null,
            activity: {
              stage: "reply",
              stageLabel: "応答",
              lastAction: "list",
              lastActionAt: 30,
            },
          }),
        ],
      });
    },
  );

  it("DBの取得に失敗したときはJSONのinternalを返す", async () => {
    f.sqlite.exec("DROP TABLE conversation_events");
    const response = await f.request("/api/inbox");
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 500,
      body: {
        error: { code: "internal", message: "一覧を取得できませんでした。読み直してください。" },
      },
    });
  });
});

function record(
  f: ReturnType<typeof inboxFixture>,
  id: string,
  seq: number,
  event: unknown,
  at = 100,
) {
  const parsed = eventSchema.parse(event);
  f.event(id, seq, parsed.type, parsed.payload, at);
}

describe("会話のステータスを手動で変える API と一覧", () => {
  const f = inboxFixture();
  const putStatus = (id: string, input: unknown) =>
    f.send(`/api/conversations/${id}/status`, "PUT", input);
  const saved = (id: string) =>
    f.sqlite
      .prepare(
        "SELECT stage, stage_manual AS manual, stage_changed_at AS changedAt FROM conversations WHERE id = ?",
      )
      .get(id);
  const events = (id: string) =>
    f.sqlite
      .prepare(
        "SELECT seq, stage, trigger, at FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
      )
      .all(id);

  it("（US-093）手動でステータスを変えた会話のカードは、要対応でないあいだ指定したステータスのカラムに置かれ、ペンディングと完了を除くステータスでは工程と作業時間が表示される", async () => {
    f.conversation("c", { runState: "idle" });
    f.work("c", 60_000, null);
    const response = await putStatus("c", { status: "implement" });
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 200,
      body: { status: "implement" },
    });
    expect(saved("c")).toEqual({ stage: "implement", manual: 1, changedAt: 1000 });
    expect(events("c")).toEqual([{ seq: 1, stage: "implement", trigger: "manual", at: 1000 }]);
    expect(f.changed).toEqual([{ id: "c", parts: ["stage"] }]);
    const board = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(boardOf(board).urgent).toEqual([]);
    expect(boardOf(board).pending).toEqual([]);
    expect(boardOf(board).implement).toEqual([
      expectedCard({
        key: "conversation:c",
        id: "c",
        title: "c",
        sign: "waiting",
        section: null,
        reason: null,
        stage: null,
        stageLabel: "実装",
        stageChangedAt: 1000,
        workTime: { workTimeMs: 60_000, growingSince: null },
      }),
    ]);
    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());
    expect(tree.projects[0]!.conversations.map(({ id }) => id)).toEqual([]);
  });

  it("（US-093）open の PR がある会話のステータスを手動で変えると、PR のカラムではなく指定したステータスのカラムに移り、カードに PR の段階の行が表示される", async () => {
    f.conversation("c", { runState: "idle", stage: "implement", stageChangedAt: 100 });
    f.db
      .insert(conversationPullRequests)
      .values({
        conversationId: "c",
        url: "https://github.com/o/r/pull/12",
        source: "reported",
        number: 12,
        state: "open",
        checks: "running",
        createdAt: 1,
      })
      .run();
    const before = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(boardOf(before).pr?.map(({ id, pullRequests }) => ({ id, pullRequests }))).toEqual([
      { id: "c", pullRequests: "PR #12 · CI の実行中" },
    ]);

    await putStatus("c", { status: "pending" });

    const after = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(boardOf(after).pr).toEqual([]);
    expect(boardOf(after).pending).toEqual([
      expectedCard({
        key: "conversation:c",
        id: "c",
        title: "c",
        sign: "waiting",
        section: null,
        reason: null,
        stage: null,
        pullRequests: "PR #12 · CI の実行中",
        stageLabel: "ペンディング",
        stageChangedAt: 1000,
      }),
    ]);
  });

  it("AI の知らせで入っている工程と同じステータスを手動で設定すると、手動の印を付けて時刻を書き直し、ステータスのカラムへ移す", async () => {
    f.conversation("c", { runState: "idle", stage: "implement", stageChangedAt: 100 });
    f.sqlite
      .prepare(
        "INSERT INTO conversation_stage_events (conversation_id, seq, stage, trigger, at) VALUES ('c', 1, 'implement', 'report', 100)",
      )
      .run();
    f.db
      .insert(conversationPullRequests)
      .values({
        conversationId: "c",
        url: "https://github.com/o/r/pull/12",
        source: "reported",
        number: 12,
        state: "open",
        checks: "running",
        createdAt: 1,
      })
      .run();
    await putStatus("c", { status: "implement" });
    expect(saved("c")).toEqual({ stage: "implement", manual: 1, changedAt: 1000 });
    expect(events("c")).toEqual([{ seq: 1, stage: "implement", trigger: "report", at: 100 }]);
    const board = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
    expect(boardOf(board).pr).toEqual([]);
    expect(boardOf(board).implement).toEqual([
      expectedCard({
        key: "conversation:c",
        id: "c",
        title: "c",
        sign: "waiting",
        section: null,
        reason: null,
        stage: null,
        pullRequests: "PR #12 · CI の実行中",
        stageLabel: "実装",
        stageChangedAt: 1000,
      }),
    ]);
  });

  it.each([
    ["waiting_answer", "question"],
    ["waiting_permission", "permission"],
  ] as const)(
    "（US-093）手動で設定したステータスの会話でも、AI が %s で判断を求めているあいだは要対応のカラムに出る",
    async (runState, reason) => {
      f.conversation("c", { runState });
      await putStatus("c", { status: "pending" });
      const board = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
      expect(boardOf(board).pending).toEqual([]);
      expect(boardOf(board).urgent).toEqual([
        expect.objectContaining({
          id: "c",
          sign: "decision",
          section: "decision",
          reason,
          stage: "ペンディング",
        }),
      ]);
    },
  );

  it("手動で設定したステータスが今の工程と同じなら、工程の移り変わりの記録を足さない", async () => {
    f.conversation("c", { runState: "working" });
    await putStatus("c", { status: "reply" });
    expect(saved("c")).toEqual({ stage: "reply", manual: 1, changedAt: 1000 });
    expect(events("c")).toEqual([]);
  });

  it("同じステータスが既に手動で設定されているときは、時刻も履歴も書き直さない", async () => {
    f.conversation("c", { runState: "idle" });
    await putStatus("c", { status: "pending" });
    f.setNow(2000);
    await putStatus("c", { status: "pending" });
    expect(saved("c")).toEqual({ stage: "pending", manual: 1, changedAt: 1000 });
    expect(events("c")).toEqual([{ seq: 1, stage: "pending", trigger: "manual", at: 1000 }]);
  });

  it("指定できないステータスや読めない本文は 400 invalid_input で、ステータスを変えない", async () => {
    f.conversation("c");
    const message =
      "ステータスは reply・design・design_review・implement・impl_review・pending・done のどれかを指定してください";
    const invalid = await putStatus("c", { status: "pr" });
    const broken = await putStatus("c", {});
    expect([
      { status: invalid.status, body: await invalid.json() },
      { status: broken.status, body: await broken.json() },
    ]).toEqual([
      { status: 400, body: { error: { code: "invalid_input", message } } },
      { status: 400, body: { error: { code: "invalid_input", message } } },
    ]);
    expect(saved("c")).toEqual({ stage: null, manual: 0, changedAt: null });
    expect(events("c")).toEqual([]);
    expect(f.changed).toEqual([]);
  });

  it("会話が無ければ 404 not_found を返す", async () => {
    const response = await putStatus("missing", { status: "pending" });
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 404,
      body: { error: { code: "not_found", message: "会話が見つかりません。" } },
    });
  });

  it("スレッドは 400 invalid_input で、ステータスを変えない", async () => {
    f.conversation("c");
    f.conversation("t", { kind: "thread", parentConversationId: "c" });
    const response = await putStatus("t", { status: "pending" });
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 400,
      body: {
        error: { code: "invalid_input", message: "スレッドのステータスは変えられません" },
      },
    });
    expect(saved("t")).toEqual({ stage: null, manual: 0, changedAt: null });
    expect(events("t")).toEqual([]);
    expect(f.changed).toEqual([]);
  });

  it("スレッドに done を送っても 400 invalid_input で、ステータスを変えない", async () => {
    f.conversation("c");
    f.conversation("t", { kind: "thread", parentConversationId: "c" });
    const response = await putStatus("t", { status: "done" });
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 400,
      body: {
        error: { code: "invalid_input", message: "スレッドのステータスは変えられません" },
      },
    });
    expect(saved("t")).toEqual({ stage: null, manual: 0, changedAt: null });
    expect(events("t")).toEqual([]);
    expect(f.changed).toEqual([]);
  });

  it("終了した会話のステータスも変えられ、手動の印を付ける", async () => {
    f.conversation("c", { stage: "withdrawn", stageManual: true, stageChangedAt: 50 });
    const response = await putStatus("c", { status: "pending" });
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 200,
      body: { status: "pending" },
    });
    expect(saved("c")).toEqual({ stage: "pending", manual: 1, changedAt: 1000 });
  });

  it("（US-103）左のツリーの要対応とプロジェクトの下の会話に、結び付いた有効な定期タスクの scheduleTasks と scheduleTaskCount を返す", async () => {
    f.conversation("urgent");
    f.conversation("work", { runState: "working" });
    f.conversation("closed", { closedAt: 30 });
    f.conversation("thread", { kind: "thread", parentConversationId: "urgent" });
    const seed = (id: string, values: Partial<typeof scheduledTasks.$inferInsert> = {}) =>
      f.db
        .insert(scheduledTasks)
        .values({
          id,
          title: id,
          prompt: "確認してください。",
          timing: { kind: "daily", time: "09:00" },
          targetKind: "new_once",
          status: "active",
          revision: 1,
          createdAt: 100,
          updatedAt: 100,
          ...values,
        })
        .run();
    seed("t-urgent-late", { targetConversationId: "urgent", nextRunAt: 3000 });
    seed("t-urgent-early", { targetConversationId: "urgent", nextRunAt: 2000 });
    seed("t-urgent-delivered", {
      targetKind: "new",
      targetConversationId: null,
      lastDeliveryConversationId: "urgent",
      nextRunAt: 1000,
    });
    seed("t-urgent-paused", {
      targetConversationId: "urgent",
      status: "paused",
      nextRunAt: null,
    });
    seed("t-urgent-ended", { targetConversationId: "urgent", status: "ended", nextRunAt: null });
    seed("t-work-involved", {
      targetKind: "new",
      targetConversationId: null,
      nextRunAt: 4000,
    });
    f.db
      .insert(scheduledTaskInvolvements)
      .values({ taskId: "t-work-involved", conversationId: "work" })
      .run();
    seed("t-work-target", { targetConversationId: "work", nextRunAt: 5000 });
    seed("t-work-delivered", {
      targetKind: "new",
      targetConversationId: null,
      lastDeliveryConversationId: "work",
      nextRunAt: 6000,
    });
    seed("t-work-edited", {
      targetKind: "new",
      targetConversationId: null,
      editConversationId: "work",
      nextRunAt: 7000,
    });
    seed("t-closed", { targetConversationId: "closed", nextRunAt: 100 });
    seed("t-thread", { targetConversationId: "thread", nextRunAt: 100 });

    const tree = projectsResponseSchema.parse(await (await f.request("/api/projects")).json());

    const summary = (id: string, nextRunAt: number) => ({
      id,
      title: id,
      frequency: "毎日 09:00",
      nextRunAt,
    });
    const urgentTasks = [summary("t-urgent-delivered", 1000), summary("t-urgent-early", 2000)];
    const workTasks = [summary("t-work-involved", 4000), summary("t-work-target", 5000)];
    expect(tree.urgent).toEqual([
      {
        key: "conversation:urgent",
        id: "urgent",
        project: { id: "p", name: "project-p" },
        title: "urgent",
        sign: "instruction",
        unread: false,
        lastActivityAt: 100,
        scheduleTasks: urgentTasks,
        scheduleTaskCount: 3,
      },
    ]);
    expect(tree.projects[0]!.conversations).toEqual([
      {
        id: "urgent",
        title: "urgent",
        sign: "instruction",
        unread: false,
        scheduleTasks: urgentTasks,
        scheduleTaskCount: 3,
      },
      {
        id: "work",
        title: "work",
        sign: "working",
        unread: false,
        scheduleTasks: workTasks,
        scheduleTaskCount: 4,
      },
    ]);
  });
});
