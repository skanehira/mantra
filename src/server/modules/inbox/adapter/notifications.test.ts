import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import {
  conversationPullRequests,
  conversationStageEvents,
  conversations,
  notifications,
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
    function changed(id: string, runState: "waiting_answer" | "idle" | "working" | "stopped") {
      hub.notice({
        kind: "conversation",
        conversation_id: id,
        project_id: "p",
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
      refresh: (projectId = "p") => hub.inbox([], [projectId]),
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
      return (projectId = "p") => hub.inbox([], [projectId]);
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
      return (projectId = "p") => hub.inbox([], [projectId]);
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
        refresh: (projectId = "p") => hub.inbox([], [projectId]),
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

  it("PR がすべて merge されて完了も知らせていない会話は、要対応に指示待ちとして通知を出し、完了を知らせると通知を取り下げる", () => {
    const x = fixture();
    prConversation("c");
    f.event("c", 1, "assistant_text", { text: "PR を作りました" }, 100);
    f.db
      .update(conversations)
      .set({ runState: "idle", lastSeq: 1, lastReadSeq: 0 })
      .where(eq(conversations.id, "c"))
      .run();
    addPullRequest("c", { checks: "running" });
    x.refresh();
    expect(x.stored()).toEqual([]);

    x.at(2000);
    setPr({ state: "merged", mergedAt: 2000 });
    x.refresh();
    expect(x.stored().map(({ reason, body }) => ({ reason, body }))).toEqual([
      { reason: "turn_ended", body: "PR #12 · merge 済み · PR を作りました" },
    ]);

    x.at(3000);
    f.db
      .update(conversations)
      .set({ stage: "done", stageChangedAt: 3000 })
      .where(eq(conversations.id, "c"))
      .run();
    x.refresh();
    expect(x.stored().map(({ dismissedAt }) => dismissedAt)).toEqual([3000]);
  });

  it("PR がすべて merge 済みの会話は、既読でも指示待ちに入ると通知を出し、同じ PR の段階のままなら再起動しても通知し直さない", () => {
    let nextId = 0;
    const restart = (now: number) => {
      const hub = new WsHub(f.sqlite, {
        inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
        now: () => now,
        id: () => String(++nextId),
      });
      const client = { bufferedAmount: 0, send: () => {}, close: () => {} };
      hub.add(client);
      hub.receive(client, { op: "shown", topics: [] });
      return (projectId = "p") => hub.inbox([], [projectId]);
    };
    const x = restart(1000);
    f.conversation("c", {
      runState: "idle",
      stage: "implement",
      stageChangedAt: 100,
      lastSeq: 1,
      lastReadSeq: 1,
      lastActivityAt: 100,
    });
    f.event("c", 1, "assistant_text", { text: "PR を作りました" }, 100);
    addPullRequest("c", { state: "merged", mergedAt: 2000, headCommit: "aaa" });
    x();
    expect(
      f.db
        .select()
        .from(notifications)
        .all()
        .map(({ reason, body }) => ({ reason, body })),
    ).toEqual([{ reason: "turn_ended", body: "PR #12 · merge 済み · PR を作りました" }]);

    f.db
      .update(conversations)
      .set({ lastActivityAt: 2000, lastSeq: 2, lastReadSeq: 2 })
      .where(eq(conversations.id, "c"))
      .run();
    f.event("c", 2, "turn_end", {}, 2000);
    restart(3000)();
    expect(f.db.select().from(notifications).all()).toHaveLength(1);
  });
});

describe("消した会話の通知の取り下げ", () => {
  const f = inboxFixture();

  it("知らせの通知IDをそのまま取り下げ、取り下げを配信してから一覧の変更を送る", async () => {
    const sent: unknown[] = [];
    const hub = new WsHub(f.sqlite, {
      inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
      now: () => 1000,
      id: () => "unused",
      notificationPush: async (message) => {
        sent.push(message);
      },
    });
    const messages: ServerMessage[] = [];
    const client = {
      bufferedAmount: 0,
      send: (raw: string) => messages.push(serverMessageSchema.parse(JSON.parse(raw))),
      close: () => {},
    };
    hub.add(client);
    hub.receive(client, { op: "subscribe", topic: "inbox", ack: true });
    messages.length = 0;

    hub.notice({
      kind: "conversations_deleted",
      conversations: [{ conversation_id: "c", project_id: "p" }],
      notifications: [{ conversation_id: "c", ids: ["n1", "n2"] }],
    });

    await expect.poll(() => sent.length).toBe(1);
    expect(sent).toEqual([{ type: "dismiss", tag: "conversation:c", ids: ["n1", "n2"] }]);
    await expect
      .poll(() => messages.filter((message) => message.type === "changed").length)
      .toBe(1);
    const dismissedIndex = messages.findIndex(
      (message) => message.type === "notification_dismissed",
    );
    const changedIndex = messages.findIndex((message) => message.type === "changed");
    expect(dismissedIndex).toBeGreaterThanOrEqual(0);
    expect(dismissedIndex).toBeLessThan(changedIndex);
    expect(messages[dismissedIndex]).toEqual({
      topic: "app",
      seq: expect.any(Number),
      type: "notification_dismissed",
      payload: { ids: ["n1", "n2"] },
    });
    expect(messages[changedIndex]).toMatchObject({
      topic: "inbox",
      type: "changed",
      payload: { conversation_ids: ["c"], project_ids: ["p"] },
    });
  });
});
