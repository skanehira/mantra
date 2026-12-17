import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import {
  conversationPullRequests,
  conversationStageEvents,
  conversations,
  issues,
  notifications,
  projects,
  questions,
} from "../../../../shared/db/schema";
import { inboxResponseSchema } from "../../../../shared/inbox/schema";
import { serverMessageSchema, type ServerMessage } from "../../../../shared/ws";
import { WsHub } from "../../../ws-hub";
import { inboxFixture } from "../test-support";
import { createInboxRepository } from "./inbox-repository";

describe("一覧の通知と配信", () => {
  const f = inboxFixture();
  function fixture() {
    let at = 1000;
    let id = 0;
    const hub = new WsHub(f.sqlite, {
      inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
      now: () => at,
      id: () => String(++id),
    });
    function connect() {
      const messages: ServerMessage[] = [];
      const client = {
        bufferedAmount: 0,
        send: (raw: string) => messages.push(serverMessageSchema.parse(JSON.parse(raw))),
        close: () => {},
      };
      hub.add(client);
      return {
        client,
        notices: () => messages.filter((m) => m.type === "notification").map((m) => m.payload),
      };
    }
    const first = connect();
    const second = connect();
    function changed(
      id: string,
      runState: "waiting_answer" | "idle" | "working" | "stopped",
      issueId: string | null = null,
    ) {
      hub.notice({
        kind: "conversation",
        conversation_id: id,
        project_id: "p",
        issue_id: issueId,
        seq: 1,
        run_state: runState,
      });
    }
    return {
      hub,
      first,
      second,
      changed,
      at: (value: number) => {
        at = value;
      },
    };
  }
  function question(id: string) {
    f.event(id, 1, "assistant_text", { text: "確認します" });
    f.db
      .insert(questions)
      .values({
        id: "q-" + id,
        conversationId: id,
        seq: 1,
        kind: "text",
        text: "どちらですか\n次の行",
      })
      .run();
    f.db
      .update(conversations)
      .set({ lastSeq: 1, runState: "waiting_answer" })
      .where(eq(conversations.id, id))
      .run();
  }
  const stored = () => f.db.select().from(notifications).all();

  it("新しい通知がすでにあっても、別端末に残る古いIDだけを取り下げる", async () => {
    const sent: unknown[] = [];
    const hub = new WsHub(f.sqlite, {
      inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
      now: () => 1000,
      id: () => "unused",
      notificationPush: async (message) => {
        sent.push(message);
      },
    });
    f.conversation("chat");
    f.db
      .insert(notifications)
      .values(
        ["old", "new"].map((id, index) => ({
          id,
          targetKind: "conversation",
          targetId: "chat",
          reason: "question",
          title: "確認",
          body: "どちらですか",
          createdAt: 100 + index,
        })),
      )
      .run();

    await hub.withdrawNotifications({ kind: "notifications", ids: ["old"] });
    expect(stored()).toMatchObject([
      { id: "old", dismissedAt: 1000 },
      { id: "new", dismissedAt: null },
    ]);
    expect(sent).toEqual([{ type: "dismiss", tag: "conversation:chat", ids: ["old"] }]);
  });

  it("判断待ちの会話をSQLiteに1回だけ記録し、全接続に知らせる", () => {
    const x = fixture();
    f.conversation("c", { runState: "working" });
    x.changed("c", "working");
    question("c");
    x.changed("c", "waiting_answer");
    x.changed("c", "waiting_answer");
    const payload = {
      id: "1",
      kind: "decision",
      level: "info",
      title: "c (project-p)",
      body: "どちらですか",
      url: "/conversations/c",
      created_at: "1970-01-01T00:00:01.000Z",
      workspace: { id: "w", name: "仕事" },
    };
    expect([x.first.notices(), x.second.notices(), stored()]).toEqual([
      [payload],
      [payload],
      [
        {
          id: "1",
          targetKind: "conversation",
          targetId: "c",
          reason: "question",
          title: "c (project-p)",
          body: "どちらですか",
          createdAt: 1000,
          dismissedAt: null,
        },
      ],
    ]);
  });

  it("issueの判断待ちを担当の会話に重ねず、issueの通知として送る", () => {
    const x = fixture();
    f.issue("i", 13, { state: "design" });
    f.conversation("design", { kind: "design", issueId: "i", runState: "working" });
    x.changed("design", "working", "i");
    f.db.update(issues).set({ state: "design_review" }).where(eq(issues.id, "i")).run();
    x.hub.notice({ kind: "issue", issue_id: "i", project_id: "p", seq: 1 });
    expect([x.first.notices(), stored()]).toEqual([
      [
        {
          id: "1",
          kind: "decision",
          level: "info",
          title: "#13 i (project-p)",
          body: "設計の承認を待っています",
          url: "/issues/i",
          created_at: "1970-01-01T00:00:01.000Z",
          workspace: { id: "w", name: "仕事" },
        },
      ],
      [
        {
          id: "1",
          targetKind: "issue",
          targetId: "i",
          reason: "design_review",
          title: "#13 i (project-p)",
          body: "設計の承認を待っています",
          createdAt: 1000,
          dismissedAt: null,
        },
      ],
    ]);
  });

  it.each([
    { kind: "chat", parent: null },
    { kind: "thread", parent: "parent" },
  ] as const)(
    "$kind の番が終わると、待たずに一行目を 1 回だけ知らせる",
    async ({ kind, parent }) => {
      const x = fixture();
      if (parent) f.conversation(parent);
      f.conversation("c", { kind, parentConversationId: parent, runState: "working" });
      x.changed("c", "working");
      f.event("c", 1, "assistant_text", { text: "応答一行目\n応答二行目" });
      f.event("c", 2, "turn_end");
      f.db
        .update(conversations)
        .set({ lastSeq: 2, runState: "idle" })
        .where(eq(conversations.id, "c"))
        .run();
      x.changed("c", "idle");
      x.hub.notice({ kind: "conversation_parts", conversation_id: "c", parts: ["draft"] });
      x.hub.notice({ kind: "conversation_parts", conversation_id: "c", parts: ["draft"] });
      const title = parent ? "スレッド: c (project-p)" : "c (project-p)";
      expect([x.first.notices(), stored()]).toEqual([
        [
          {
            id: "1",
            kind: "instruction",
            level: "info",
            title,
            body: "応答一行目",
            url: parent ? "/conversations/parent?thread=c" : "/conversations/c",
            created_at: "1970-01-01T00:00:01.000Z",
            workspace: { id: "w", name: "仕事" },
          },
        ],
        [
          {
            id: "1",
            targetKind: "conversation",
            targetId: "c",
            reason: "turn_ended",
            title,
            body: "応答一行目",
            createdAt: 1000,
            dismissedAt: null,
          },
        ],
      ]);
      if (parent) {
        const body = inboxResponseSchema.parse(await (await f.request("/api/inbox")).json());
        expect(
          body.columns.flatMap((column) =>
            column.cards.map(({ id, threadAnswers }) => ({ id, threadAnswers })),
          ),
        ).toEqual([{ id: parent, threadAnswers: 1 }]);
      }
    },
  );

  it("一端末が会話を見ていれば通知を取り下げ済みで記録し、他端末にも送らない", () => {
    const x = fixture();
    f.conversation("c", { runState: "working" });
    x.changed("c", "working");
    x.hub.receive(x.first.client, { op: "shown", topics: ["conversation:c"] });
    question("c");
    x.changed("c", "waiting_answer");
    expect([x.first.notices(), x.second.notices(), stored()]).toEqual([
      [],
      [],
      [
        {
          id: "1",
          targetKind: "conversation",
          targetId: "c",
          reason: "question",
          title: "c (project-p)",
          body: "どちらですか",
          createdAt: 1000,
          dismissedAt: 1000,
        },
      ],
    ]);
  });

  it.each([{ action: "shown" }, { action: "working" }])(
    "$action になった時刻で既存の通知を取り下げる",
    ({ action }) => {
      const x = fixture();
      f.conversation("c", { runState: "working" });
      x.changed("c", "working");
      question("c");
      x.changed("c", "waiting_answer");
      x.at(2000);
      if (action === "shown")
        x.hub.receive(x.second.client, { op: "shown", topics: ["conversation:c"] });
      else {
        f.db
          .update(conversations)
          .set({ runState: "working" })
          .where(eq(conversations.id, "c"))
          .run();
        x.changed("c", "working");
      }
      expect(stored()).toEqual([
        {
          id: "1",
          targetKind: "conversation",
          targetId: "c",
          reason: "question",
          title: "c (project-p)",
          body: "どちらですか",
          createdAt: 1000,
          dismissedAt: 2000,
        },
      ]);
    },
  );

  it("自分で止めた会話では通知せず、その後に新たに判断待ちに入ったときだけ通知する", () => {
    const x = fixture();
    f.conversation("c", { runState: "working" });
    x.changed("c", "working");
    f.event("c", 1, "assistant_text", { text: "途中まで" });
    f.db
      .update(conversations)
      .set({ lastSeq: 1, runState: "stopped", stopReason: "user" })
      .where(eq(conversations.id, "c"))
      .run();
    x.changed("c", "stopped");
    expect(stored()).toEqual([]);
    f.db
      .update(conversations)
      .set({ runState: "working", stopReason: null })
      .where(eq(conversations.id, "c"))
      .run();
    x.changed("c", "working");
    f.db
      .insert(questions)
      .values({ id: "new-q", conversationId: "c", seq: 1, kind: "text", text: "再開後の質問" })
      .run();
    f.db
      .update(conversations)
      .set({ runState: "waiting_answer" })
      .where(eq(conversations.id, "c"))
      .run();
    x.changed("c", "waiting_answer");
    expect(x.first.notices()).toEqual([
      {
        id: "1",
        kind: "decision",
        level: "info",
        title: "c (project-p)",
        body: "再開後の質問",
        url: "/conversations/c",
        created_at: "1970-01-01T00:00:01.000Z",
        workspace: { id: "w", name: "仕事" },
      },
    ]);
  });

  it("プロジェクトを外すと会話とissueの通知を取り下げ、登録を戻しても再通知しない", () => {
    const x = fixture();
    f.conversation("c", { runState: "working" });
    f.issue("i", 13, { state: "design" });
    x.changed("c", "working");
    question("c");
    x.changed("c", "waiting_answer");
    f.db.update(issues).set({ state: "design_review" }).where(eq(issues.id, "i")).run();
    x.hub.notice({ kind: "issue", issue_id: "i", project_id: "p", seq: 1 });
    x.at(2000);
    f.db.update(projects).set({ removedAt: 2000 }).where(eq(projects.id, "p")).run();
    x.hub.projectRemoved("p", 2000);
    x.hub.notice({ kind: "project", project_id: "p" });
    x.at(3000);
    f.db.update(projects).set({ removedAt: null }).where(eq(projects.id, "p")).run();
    x.hub.projectRestored("p");
    x.hub.notice({ kind: "project", project_id: "p" });
    expect(stored()).toEqual([
      {
        id: "1",
        targetKind: "conversation",
        targetId: "c",
        reason: "question",
        title: "c (project-p)",
        body: "どちらですか",
        createdAt: 1000,
        dismissedAt: 2000,
      },
      {
        id: "2",
        targetKind: "issue",
        targetId: "i",
        reason: "design_review",
        title: "#13 i (project-p)",
        body: "設計の承認を待っています",
        createdAt: 1000,
        dismissedAt: 2000,
      },
    ]);
  });
});

describe("表示と再起動からの通知", () => {
  const f = inboxFixture();
  function connect(now: number, suffix: string) {
    const hub = new WsHub(f.sqlite, {
      inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
      now: () => now,
      id: () => suffix,
    });
    const notices: ServerMessage[] = [];
    const client = {
      bufferedAmount: 0,
      send(raw: string) {
        const message = serverMessageSchema.parse(JSON.parse(raw));
        if (message.type === "notification") notices.push(message);
      },
      close() {},
    };
    hub.add(client);
    return { hub, client, notices };
  }

  it("起動時の判断待ちを見えていないタブにも通知し、作成時刻が同じ通知は再起動で増やさない", () => {
    const first = connect(1000, "initial");
    f.conversation("c", { lastActivityAt: 1000, lastSeq: 1, runState: "waiting_answer" });
    f.event("c", 1, "assistant_text", { text: "質問" }, 1000);
    f.db
      .insert(questions)
      .values({ id: "q-c", conversationId: "c", seq: 1, kind: "text", text: "どちらですか" })
      .run();
    first.hub.receive(first.client, { op: "visibility", visible: false });
    first.hub.receive(first.client, { op: "shown", topics: ["conversation:c"] });
    const next = connect(2000, "next");
    next.hub.receive(next.client, { op: "shown", topics: [] });
    expect([first.notices, next.notices, f.db.select().from(notifications).all()]).toEqual([
      [
        {
          topic: "app",
          seq: 1,
          type: "notification",
          payload: {
            id: "initial",
            kind: "decision",
            level: "info",
            title: "c (project-p)",
            body: "どちらですか",
            url: "/conversations/c",
            created_at: "1970-01-01T00:00:01.000Z",
            workspace: { id: "w", name: "仕事" },
          },
        },
      ],
      [],
      [
        {
          id: "initial",
          targetKind: "conversation",
          targetId: "c",
          reason: "question",
          title: "c (project-p)",
          body: "どちらですか",
          createdAt: 1000,
          dismissedAt: null,
        },
      ],
    ]);
  });
});

describe("PR の工程の会話の通知", () => {
  const f = inboxFixture();
  function fixture(now = 1000) {
    let at = now;
    let id = 0;
    const hub = new WsHub(f.sqlite, {
      inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
      now: () => at,
      id: () => String(++id),
    });
    const messages: ServerMessage[] = [];
    const client = {
      bufferedAmount: 0,
      send: (raw: string) => messages.push(serverMessageSchema.parse(JSON.parse(raw))),
      close: () => {},
    };
    hub.add(client);
    hub.receive(client, { op: "shown", topics: [] });
    return {
      hub,
      at: (value: number) => {
        at = value;
      },
      refresh: (projectId = "p") => hub.inbox([], [], [projectId]),
      stored: () => f.db.select().from(notifications).all(),
    };
  }
  function prConversation(id: string) {
    f.conversation(id, {
      runState: "working",
      stage: "implement",
      stageChangedAt: 100,
      lastActivityAt: 100,
    });
    f.db
      .insert(conversationStageEvents)
      .values({ conversationId: id, seq: 1, stage: "pr", trigger: "pull_request", at: 100 })
      .run();
  }
  function addPullRequest(
    conversationId: string,
    values: Partial<typeof conversationPullRequests.$inferInsert> = {},
  ) {
    f.db
      .insert(conversationPullRequests)
      .values({
        conversationId,
        url: "https://github.com/o/r/pull/12",
        source: "reported",
        number: 12,
        state: "open",
        isDraft: false,
        reviewDecision: "",
        reviewRequested: false,
        checks: "running",
        mergedAt: null,
        headCommit: "aaa",
        fetchedAt: 100,
        fetchError: "",
        createdAt: 100,
        ...values,
      })
      .run();
  }
  const setPr = (values: Partial<typeof conversationPullRequests.$inferInsert>) =>
    f.db
      .update(conversationPullRequests)
      .set(values)
      .where(eq(conversationPullRequests.conversationId, "c"))
      .run();

  it("PR の工程の会話は、PR の段階が CI の失敗で指示待ちに入ると、既読でも通知を出す", () => {
    const x = fixture();
    prConversation("c");
    f.event("c", 1, "assistant_text", { text: "PR を作りました" }, 100);
    f.db
      .update(conversations)
      .set({ runState: "idle", lastSeq: 1, lastReadSeq: 1 })
      .where(eq(conversations.id, "c"))
      .run();
    addPullRequest("c", { checks: "failed" });
    x.refresh();
    expect(x.stored().map(({ reason, body }) => ({ reason, body }))).toEqual([
      { reason: "turn_ended", body: "PR #12 · CI の失敗 · PR を作りました" },
    ]);
  });

  it("PR の工程の会話が CI の実行中で pr_waiting のあいだは通知せず、CI が失敗して指示待ちに戻ると通知を出す", () => {
    const x = fixture();
    prConversation("c");
    addPullRequest("c", { checks: "running" });
    f.db.update(conversations).set({ runState: "idle" }).where(eq(conversations.id, "c")).run();
    x.refresh();
    expect(x.stored()).toEqual([]);

    x.at(2000);
    setPr({ checks: "failed" });
    x.refresh();
    expect(x.stored().map(({ reason, createdAt }) => ({ reason, createdAt }))).toEqual([
      { reason: "turn_ended", createdAt: 2000 },
    ]);
  });

  it("pr_waiting から自分で止めた指示待ちに戻ったときも通知を出す", () => {
    const x = fixture();
    prConversation("c");
    addPullRequest("c", { checks: "running" });
    f.db.update(conversations).set({ runState: "idle" }).where(eq(conversations.id, "c")).run();
    x.refresh();
    expect(x.stored()).toEqual([]);

    x.at(2000);
    setPr({ checks: "failed" });
    f.db
      .update(conversations)
      .set({ runState: "stopped", stopReason: "user" })
      .where(eq(conversations.id, "c"))
      .run();
    x.refresh();
    expect(x.stored().map(({ reason, body }) => ({ reason, body }))).toEqual([
      { reason: "stopped_by_user", body: "PR #12 · CI の失敗 · 止めました" },
    ]);
  });

  it("PR の工程の会話は、同じ PR の段階のまま再起動しても通知し直さない。先頭のコミットが変わると新しい契機として通知する", () => {
    const x = fixture();
    prConversation("c");
    f.event("c", 1, "assistant_text", { text: "PR を作りました" }, 100);
    f.db
      .update(conversations)
      .set({ runState: "idle", lastSeq: 1, lastReadSeq: 0 })
      .where(eq(conversations.id, "c"))
      .run();
    addPullRequest("c", { checks: "failed", headCommit: "aaa" });
    x.refresh();
    expect(x.stored()).toHaveLength(1);

    const restarted = fixture(3000);
    restarted.refresh();
    expect(restarted.stored()).toHaveLength(1);

    setPr({ headCommit: "bbb" });
    const restartedAgain = fixture(4000);
    restartedAgain.refresh();
    expect(restartedAgain.stored().map(({ id }) => id)).toEqual(["1", "2"]);
  });

  it("PR の工程の会話は、いちばん遠い PR の段階か番号が変わると新しい契機として通知し、同じ組のままなら通知し直さない", () => {
    let nextId = 0;
    const restart = (now: number) => {
      let at = now;
      const hub = new WsHub(f.sqlite, {
        inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
        now: () => at,
        id: () => String(++nextId),
      });
      const client = { bufferedAmount: 0, send: () => {}, close: () => {} };
      hub.add(client);
      hub.receive(client, { op: "shown", topics: [] });
      return (projectId = "p") => hub.inbox([], [], [projectId]);
    };
    const x = fixture();
    prConversation("c");
    f.event("c", 1, "assistant_text", { text: "PR を作りました" }, 100);
    f.db
      .update(conversations)
      .set({ runState: "idle", lastSeq: 1, lastReadSeq: 0 })
      .where(eq(conversations.id, "c"))
      .run();
    addPullRequest("c", { checks: "failed", headCommit: "aaa" });
    f.db
      .insert(conversationPullRequests)
      .values({
        conversationId: "c",
        url: "https://github.com/o/r/pull/13",
        source: "reported",
        number: 13,
        state: "open",
        isDraft: false,
        reviewDecision: "REVIEW_REQUIRED",
        reviewRequested: false,
        checks: "passed",
        mergedAt: null,
        headCommit: "aaa",
        fetchedAt: 100,
        fetchError: "",
        createdAt: 100,
      })
      .run();
    x.refresh();
    expect(x.stored().map(({ id }) => id)).toEqual(["1"]);

    restart(1500)("p");
    expect(
      f.db
        .select()
        .from(notifications)
        .all()
        .map(({ id }) => id),
    ).toEqual(["1"]);

    setPr({ checks: "passed", reviewDecision: "REVIEW_REQUIRED" });
    restart(2000)("p");
    expect(
      f.db
        .select()
        .from(notifications)
        .all()
        .map(({ id }) => id),
    ).toEqual(["1", "2"]);

    restart(2500)("p");
    expect(
      f.db
        .select()
        .from(notifications)
        .all()
        .map(({ id }) => id),
    ).toEqual(["1", "2"]);

    f.db
      .update(conversationPullRequests)
      .set({ state: "closed" })
      .where(eq(conversationPullRequests.number, 12))
      .run();
    restart(3000)("p");
    expect(
      f.db
        .select()
        .from(notifications)
        .all()
        .map(({ id }) => id),
    ).toEqual(["1", "2", "3"]);
  });

  it("いちばん遠い PR の先頭のコミットが変わると、先頭でない PR ではなくその PR の値を照合して通知する", () => {
    let nextId = 0;
    const restart = (now: number) => {
      let at = now;
      const hub = new WsHub(f.sqlite, {
        inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
        now: () => at,
        id: () => String(++nextId),
      });
      const client = { bufferedAmount: 0, send: () => {}, close: () => {} };
      hub.add(client);
      hub.receive(client, { op: "shown", topics: [] });
      return (projectId = "p") => hub.inbox([], [], [projectId]);
    };
    prConversation("c");
    f.event("c", 1, "assistant_text", { text: "PR を作りました" }, 100);
    f.db
      .update(conversations)
      .set({ runState: "idle", lastSeq: 1, lastReadSeq: 0 })
      .where(eq(conversations.id, "c"))
      .run();
    addPullRequest("c", { number: 12, checks: "passed", headCommit: "first" });
    addPullRequest("c", {
      number: 13,
      url: "https://github.com/o/r/pull/13",
      checks: "failed",
      headCommit: "aaa",
    });
    restart(1000)("p");
    expect(
      f.db
        .select()
        .from(notifications)
        .all()
        .map(({ id }) => id),
    ).toEqual(["1"]);

    restart(1500)("p");
    expect(
      f.db
        .select()
        .from(notifications)
        .all()
        .map(({ id }) => id),
    ).toEqual(["1"]);

    f.db
      .update(conversationPullRequests)
      .set({ headCommit: "bbb" })
      .where(eq(conversationPullRequests.number, 13))
      .run();
    restart(2000)("p");
    expect(
      f.db
        .select()
        .from(notifications)
        .all()
        .map(({ id }) => id),
    ).toEqual(["1", "2"]);
  });

  it("pr_waiting から自分で止めた指示待ちに戻った通知は、再起動しても同じ PR の組なら出し直さず、指示待ちに移るとまた通知する", () => {
    let nextId = 0;
    const restart = (now: number) => {
      let at = now;
      const hub = new WsHub(f.sqlite, {
        inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
        now: () => at,
        id: () => String(++nextId),
      });
      const client = { bufferedAmount: 0, send: () => {}, close: () => {} };
      hub.add(client);
      hub.receive(client, { op: "shown", topics: [] });
      return {
        at: (value: number) => {
          at = value;
        },
        refresh: (projectId = "p") => hub.inbox([], [], [projectId]),
        stored: () => f.db.select().from(notifications).all(),
      };
    };
    const x = restart(1000);
    prConversation("c");
    f.event("c", 1, "assistant_text", { text: "PR を作りました" }, 900);
    f.event("c", 2, "stopped", { reason: "user" }, 950);
    f.db
      .update(conversations)
      .set({ runState: "stopped", stopReason: "user", lastSeq: 2, lastReadSeq: 0 })
      .where(eq(conversations.id, "c"))
      .run();
    addPullRequest("c", { checks: "running" });
    x.refresh();
    expect(x.stored()).toEqual([]);

    setPr({ checks: "failed" });
    x.at(2000);
    x.refresh();
    expect(x.stored().map(({ reason }) => reason)).toEqual(["stopped_by_user"]);

    const same = restart(2500);
    same.refresh();
    expect(same.stored().map(({ id, reason }) => ({ id, reason }))).toEqual([
      { id: "1", reason: "stopped_by_user" },
    ]);

    f.db
      .update(conversations)
      .set({ runState: "idle", stopReason: null })
      .where(eq(conversations.id, "c"))
      .run();
    const moved = restart(3000);
    moved.refresh();
    expect(moved.stored().map(({ reason }) => reason)).toEqual(["stopped_by_user", "turn_ended"]);
  });

  it("PR がすべて merge された会話は通知を出さず、前の待ちの状態も消すので、その後に指示待ちへ戻ると通知を出す", () => {
    const x = fixture();
    prConversation("c");
    f.db.update(conversations).set({ runState: "idle" }).where(eq(conversations.id, "c")).run();
    addPullRequest("c", { checks: "running" });
    x.refresh();
    expect(x.stored()).toEqual([]);

    x.at(2000);
    setPr({ state: "merged", mergedAt: 2000 });
    x.refresh();
    expect(x.stored()).toEqual([]);

    x.at(3000);
    f.db
      .update(conversations)
      .set({
        runState: "idle",
        stage: "implement",
        stageChangedAt: 3000,
        lastSeq: 1,
        lastReadSeq: 0,
      })
      .where(eq(conversations.id, "c"))
      .run();
    f.event("c", 1, "assistant_text", { text: "続きを進めます" }, 3000);
    x.refresh();
    expect(x.stored().map(({ reason, createdAt }) => ({ reason, createdAt }))).toEqual([
      { reason: "turn_ended", createdAt: 3000 },
    ]);
  });
});
