import { eq } from "drizzle-orm";
import { once } from "node:events";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  conversationMergeApprovals,
  conversationMergeQueue,
  conversations,
  notifications,
  questions,
} from "../../../../shared/db/schema";
import { inboxResponseSchema } from "../../../../shared/inbox/schema";
import { serverMessageSchema, type ServerMessage } from "../../../../shared/ws";
import { WsHub } from "../../../ws-hub";
import { inboxFixture } from "../test-support";
import { createInboxRepository } from "./inbox-repository";

function decode(data: RawData): unknown {
  const bytes =
    data instanceof ArrayBuffer
      ? Buffer.from(data)
      : Array.isArray(data)
        ? Buffer.concat(data)
        : data;
  return JSON.parse(bytes.toString("utf8"));
}
describe("通知の再起動対照", () => {
  const f = inboxFixture();
  let ids = 0;
  const handles = new Set<() => Promise<void>>();
  afterEach(async () => {
    for (const stop of handles) await stop();
  });
  async function connect(now: number) {
    const hub = new WsHub(f.sqlite, {
      inbox: { repository: createInboxRepository(() => f.db), resetTime: () => "12:34" },
      now: () => now,
      id: () => String(++ids),
    });
    const messages: ServerMessage[] = [];
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    server.on("connection", (client) => {
      hub.add(client);
      client.on("message", (raw) => hub.receive(client, decode(raw)));
      client.on("close", () => hub.remove(client));
    });
    await once(server, "listening");
    const addr = server.address();
    if (addr === null || typeof addr === "string") throw new Error("expected TCP address");
    const client = new WebSocket("ws://127.0.0.1:" + addr.port);
    const stop = async () => {
      handles.delete(stop);
      client.terminate();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    };
    handles.add(stop);
    client.on("message", (raw) => messages.push(serverMessageSchema.parse(decode(raw))));
    await once(client, "open");
    client.send(JSON.stringify({ op: "visibility", visible: true }));
    client.send(JSON.stringify({ op: "shown", topics: [] }));
    const flush = async () => {
      const pong = once(client, "pong");
      client.ping();
      await pong;
    };
    await flush();
    return {
      hub,
      flush,
      close: stop,
      tags: () =>
        messages.flatMap((m) => (m.type === "notification" ? [tagOf(m.payload.url)] : [])),
    };
  }

  it("別のスレッドの作業で理由が変わらなかった親の質問を再起動で重ねない", async () => {
    f.conversation("c", { runState: "waiting_answer", lastActivityAt: 1000, lastSeq: 1 });
    f.event("c", 1, "assistant_text", { text: "親の質問" }, 1000);
    f.db
      .insert(questions)
      .values({ id: "ask", conversationId: "c", seq: 1, kind: "text", text: "親の質問" })
      .run();
    f.conversation("t", {
      kind: "thread",
      parentConversationId: "c",
      runState: "working",
      lastActivityAt: 900,
    });
    const first = await connect(1100);
    expect(first.tags()).toEqual(["conversation:c"]);
    f.event("t", 1, "assistant_text", { text: "子の途中の発言" }, 1500);
    f.db
      .update(conversations)
      .set({ lastActivityAt: 1500, lastSeq: 1 })
      .where(eq(conversations.id, "t"))
      .run();
    first.hub.notice({
      kind: "conversation",
      conversation_id: "t",
      project_id: "p",
      seq: 1,
      run_state: "working",
    });
    expect(first.tags()).toEqual(["conversation:c"]);
    await first.flush();
    await first.close();
    const second = await connect(1600);
    expect({
      newTags: second.tags(),
      createdAt: f.db
        .select()
        .from(notifications)
        .all()
        .map((n) => n.createdAt),
    }).toEqual({ newTags: [], createdAt: [1100] });
  });

  it.each([
    { restart: true, newTurn: false },
    { restart: false, newTurn: false },
    { restart: true, newTurn: true },
  ] as const)(
    "子の許可待ちを外した親の通知を照合する restart=$restart newTurn=$newTurn",
    async ({ restart, newTurn }) => {
      const tag = "conversation:c";
      const seq = 2;
      f.conversation("c", { runState: "idle", lastActivityAt: 1000, lastSeq: seq });
      f.event("c", seq - 1, "assistant_text", { text: "親は回答済み" }, 950);
      f.event("c", seq, "turn_end", { subtype: "success" }, 1000);
      f.conversation("t", {
        kind: "thread",
        parentConversationId: "c",
        runState: "working",
        lastActivityAt: 1000,
      });
      const first = await connect(1100);
      expect(first.tags()).toEqual([tag]);
      f.event("t", 1, "permission_request", { tool_name: "Read" }, 1100);
      f.db
        .update(conversations)
        .set({ runState: "waiting_permission", lastActivityAt: 1100, lastSeq: 1 })
        .where(eq(conversations.id, "t"))
        .run();
      first.hub.notice({
        kind: "conversation",
        conversation_id: "t",
        project_id: "p",
        seq: 1,
        run_state: "waiting_permission",
      });
      await first.flush();
      expect(first.tags()).toEqual([tag, "conversation:t"]);
      if (restart) {
        await first.close();
        f.db.delete(conversations).where(eq(conversations.id, "t")).run();
      } else {
        f.db.update(conversations).set({ closedAt: 1400 }).where(eq(conversations.id, "t")).run();
      }
      if (newTurn) {
        f.event("c", seq + 1, "assistant_text", { text: "親からの新しい回答" }, 1100);
        f.event("c", seq + 2, "turn_end", { subtype: "success" }, 1100);
        f.db
          .update(conversations)
          .set({ lastActivityAt: 1100, lastSeq: seq + 2 })
          .where(eq(conversations.id, "c"))
          .run();
      }
      const inbox = await f.request("/api/inbox");
      const { columns } = inboxResponseSchema.parse(await inbox.json());
      expect(
        columns
          .find(({ name }) => name === "urgent")
          ?.cards.map(({ key, section, reason }) => ({ key, section, reason })),
      ).toEqual([{ key: tag, section: "instruction", reason: "turn_ended" }]);

      let received: string[];
      if (restart) {
        received = (await connect(1400)).tags();
      } else {
        first.hub.notice({ kind: "project", project_id: "p" });
        await first.flush();
        received = first.tags().slice(2);
      }
      const saved = f.db.select().from(notifications).all();
      expect({
        received,
        parentNotifications: saved
          .filter(({ targetId }) => targetId === "c")
          .map(({ reason, createdAt }) => ({ reason, createdAt })),
        stillShowing: saved.filter(
          ({ targetId, dismissedAt }) => targetId === "t" && dismissedAt === null,
        ),
      }).toEqual({
        received: newTurn ? [tag] : [],
        parentNotifications: [
          { reason: "turn_ended", createdAt: 1100 },
          ...(newTurn ? [{ reason: "turn_ended", createdAt: 1400 }] : []),
        ],
        stillShowing: [],
      });
    },
  );

  it("マージ承認を待つ状態の通知は同じ状態のまま再起動しても出し直さず、工程がマージ承認から離れて戻ると新しく出す", async () => {
    f.conversation("c", {
      stage: "merge_approval",
      stageChangedAt: 100,
      runState: "idle",
      lastActivityAt: 100,
    });
    f.db
      .insert(conversationMergeApprovals)
      .values({
        conversationId: "c",
        worktreeId: "wt",
        branch: "feature/x",
        commit: "abc",
        issues: [],
        createdAt: 100,
      })
      .run();
    f.db
      .insert(conversationMergeQueue)
      .values({ conversationId: "c", queuedAt: null, autoMerges: 0 })
      .run();
    const first = await connect(1100);
    expect(first.tags()).toEqual(["conversation:c"]);
    await first.close();
    const second = await connect(1600);
    expect(second.tags()).toEqual([]);
    f.db
      .update(conversations)
      .set({ stage: "implement", stageChangedAt: 2000, runState: "working" })
      .where(eq(conversations.id, "c"))
      .run();
    second.hub.inbox([], ["p"]);
    await second.flush();
    f.db
      .update(conversations)
      .set({ stage: "merge_approval", stageChangedAt: 3000, runState: "idle" })
      .where(eq(conversations.id, "c"))
      .run();
    second.hub.inbox([], ["p"]);
    await second.flush();
    expect({
      newTags: second.tags(),
      stored: f.db
        .select()
        .from(notifications)
        .all()
        .map(({ reason, createdAt, dismissedAt }) => ({ reason, createdAt, dismissedAt })),
    }).toEqual({
      newTags: ["conversation:c"],
      stored: [
        { reason: "merge_approval", createdAt: 1100, dismissedAt: 1600 },
        { reason: "merge_approval", createdAt: 1600, dismissedAt: null },
      ],
    });
  });
});

function tagOf(url: string | null): string {
  const { pathname, searchParams } = new URL(url ?? "", "http://mantra.test");
  const thread = searchParams.get("thread");
  if (thread) return "conversation:" + thread;
  const [, kind, id] = pathname.split("/");
  return (kind === "issues" ? "issue:" : "conversation:") + decodeURIComponent(id!);
}
