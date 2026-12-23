import { describe, expect, it, vi } from "vite-plus/test";
import { once } from "node:events";
import { Server } from "node:http";
import { serve } from "@hono/node-server";
import { WebSocket, WebSocketServer } from "ws";
import { eq } from "drizzle-orm";
import { conversationPullRequests, conversations } from "../../../../shared/db/schema";
import { clientMessageSchema } from "../../../../shared/ws";
import { InboxStore, createInboxApi } from "../../../../front/lib/inbox-store";
import { Realtime, type RealtimeSocket } from "../../../../front/lib/realtime";
import { WsHub } from "../../../ws-hub";
import { inboxFixture } from "../test-support";

describe("一覧のHTTP・SQLite・WebSocketの接続", () => {
  const f = inboxFixture();
  it("同じ会話で設計完了や判断待ちを行き来し、次の作業や PR に移っても、ツリーとボードの記号が揃い、セクションの無い会話はツリーに出ない", async () => {
    f.conversation("c");
    const api = createInboxApi(async (path) =>
      f.request(path instanceof Request ? path.url : path.toString()),
    );
    const placement = async () => {
      const tree = await api.projects();
      const board = await api.inbox({ project: "p", closed: false });
      return {
        tree: tree.projects.find(({ id }) => id === "p")?.conversations[0]?.sign,
        board: board.columns.flatMap(({ name, cards }) => cards.map(({ sign }) => [name, sign])),
      };
    };
    for (const [stage, runState, stopReason, column, sign] of [
      ["reply", "working", null, "reply", "working"],
      ["design", "working", null, "design", "working"],
      ["design_review", "idle", null, "urgent", "instruction"],
      ["design_completed", "working", null, "done", "working"],
      ["design_completed", "idle", null, "done", "done"],
      ["design_completed", "waiting_answer", null, "urgent", "decision"],
      ["design_completed", "waiting_permission", null, "urgent", "decision"],
      ["design_completed", "failed", "error", "urgent", "decision"],
      ["design_completed", "usage_limited", "usage_limit", "urgent", "decision"],
      ["design_completed", "stopped", "restarted", "urgent", "decision"],
      ["design_completed", "stopped", "user", "done", "done"],
      ["implement", "working", null, "implement", "working"],
      ["impl_review", "idle", null, "urgent", "instruction"],
    ] as const) {
      f.db
        .update(conversations)
        .set({ stage, stageChangedAt: 100, runState, stopReason })
        .where(eq(conversations.id, "c"))
        .run();
      expect(await placement(), [stage, runState, stopReason].join("/")).toEqual({
        tree: column === "done" && sign === "done" ? undefined : sign,
        board: [[column, sign]],
      });
    }
    f.db
      .insert(conversationPullRequests)
      .values({
        conversationId: "c",
        url: "https://github.com/o/r/pull/1",
        source: "reported",
        number: 1,
        state: "open",
        checks: "running",
        createdAt: 200,
      })
      .run();
    expect(await placement()).toEqual({ tree: "waiting", board: [["pr", "waiting"]] });
    f.db
      .update(conversationPullRequests)
      .set({ state: "merged", mergedAt: 300 })
      .where(eq(conversationPullRequests.conversationId, "c"))
      .run();
    expect(await placement()).toEqual({
      tree: "instruction",
      board: [["urgent", "instruction"]],
    });
    const completionTimes = async () =>
      (await api.inbox({ project: "p", closed: false })).columns.flatMap(({ cards }) =>
        cards.map(({ designCompletedAt, doneAt }) => ({ designCompletedAt, doneAt })),
      );
    expect(await completionTimes()).toEqual([{ designCompletedAt: null, doneAt: null }]);
    f.db
      .update(conversations)
      .set({ stage: "design_completed", stageChangedAt: 400 })
      .where(eq(conversations.id, "c"))
      .run();
    expect(await completionTimes()).toEqual([{ designCompletedAt: 400, doneAt: null }]);
    f.db
      .update(conversations)
      .set({ stage: "done", stageChangedAt: 500 })
      .where(eq(conversations.id, "c"))
      .run();
    expect(await placement()).toEqual({ tree: undefined, board: [["done", "done"]] });
    expect(await completionTimes()).toEqual([{ designCompletedAt: null, doneAt: 500 }]);
  });

  it("設計完了の前に始めたツリーの取得が応答しなくても、変更通知で完了と件数を取り直す", async () => {
    f.conversation("c", { stage: "design_review", stageChangedAt: 100 });
    vi.useFakeTimers();
    const deadline = new AbortController();
    let blocked = false;
    const api = createInboxApi(
      async (path, init) => {
        if (!blocked) return f.request(path instanceof Request ? path.url : path.toString());
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        });
      },
      () => (blocked ? deadline : new AbortController()).signal,
    );
    const store = new InboxStore(api, {
      now: () => Date.now(),
      schedule: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      storage: { getItem: () => null, setItem: () => {} },
    });
    const tree = () => {
      const data = store.projects.snapshot().data;
      const project = data?.projects.find(({ id }) => id === "p");
      return {
        sign: project?.conversations[0]?.sign,
        counts: project?.counts,
        urgent: data?.urgent.map(({ id }) => id),
      };
    };
    const stop = store.projects.subscribe(() => {});
    try {
      await store.projects.load();
      expect(tree()).toEqual({
        sign: "instruction",
        counts: { decision: 0, instruction: 1, working: 0 },
        urgent: ["c"],
      });
      blocked = true;
      void store.projects.refresh();
      f.db
        .update(conversations)
        .set({ stage: "design_completed", stageChangedAt: 200 })
        .where(eq(conversations.id, "c"))
        .run();
      store.receive({ topic: "inbox", type: "changed", seq: 1, payload: { project_ids: ["p"] } });
      await vi.advanceTimersByTimeAsync(1000);
      blocked = false;
      deadline.abort();
      await vi.advanceTimersToNextTimerAsync();
      expect(tree()).toEqual({
        sign: undefined,
        counts: { decision: 0, instruction: 0, working: 0 },
        urgent: [],
      });
    } finally {
      stop();
      store.dispose();
      vi.useRealTimers();
    }
  });

  it("（US-002）開いたままrun_stateが変わると、changedを購読してカードが新しいカラムへ移る", async () => {
    f.conversation("c", { runState: "working" });
    const server = serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => f.request(new URL(request.url).pathname),
    });
    await once(server, "listening");
    if (!(server instanceof Server)) throw new Error("HTTPのサーバーではありません");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("HTTPのポートがありません");
    const origin = `http://127.0.0.1:${address.port}`;
    const hub = new WsHub(f.sqlite);
    const wss = new WebSocketServer({ server });
    let inboxSubscribed = false;
    wss.on("connection", (socket) => {
      hub.add(socket);
      socket.on("message", (data) => {
        const message = clientMessageSchema.parse(
          JSON.parse(
            (data instanceof ArrayBuffer
              ? Buffer.from(data)
              : Array.isArray(data)
                ? Buffer.concat(data)
                : data
            ).toString(),
          ),
        );
        hub.receive(socket, message);
        if (message.op === "subscribe" && message.topic === "inbox") inboxSubscribed = true;
      });
      socket.on("close", () => hub.remove(socket));
    });
    const timers = new Map<() => void, number>();
    let now = 120000;
    const schedule = (fn: () => void, ms: number) => {
      let active = true;
      if (ms === 0)
        queueMicrotask(() => {
          if (active) fn();
        });
      else timers.set(fn, ms);
      return () => {
        active = false;
        timers.delete(fn);
      };
    };
    const store = new InboxStore(
      createInboxApi((input, init) =>
        fetch(new URL(input instanceof Request ? input.url : input.toString(), origin), init),
      ),
      { now: () => now, schedule, storage: { getItem: () => null, setItem: () => {} } },
    );
    const realtime = new Realtime({
      connect: () => new WebSocket(origin.replace("http", "ws")) as unknown as RealtimeSocket,
      setTimeout: schedule,
      unavailable: () => {},
      reload: () => {
        void store.reload();
      },
      gap: () => {},
      message: store.receive,
    });
    const stop = store.inbox.subscribe(() => {});
    realtime.subscribe("inbox");
    realtime.start();
    try {
      await vi.waitFor(() =>
        expect(
          store.inbox
            .snapshot()
            .data?.columns.map((column) => [column.name, column.cards.map((card) => card.key)]),
        ).toEqual([
          ["urgent", []],
          ["reply", ["conversation:c"]],
          ["design", []],
          ["implement", []],
          ["merge", []],
          ["pr", []],
          ["pending", []],
          ["done", []],
        ]),
      );
      await vi.waitFor(() => expect(inboxSubscribed).toBe(true));
      f.db
        .update(conversations)
        .set({ runState: "waiting_answer" })
        .where(eq(conversations.id, "c"))
        .run();
      hub.notice({
        kind: "conversation",
        conversation_id: "c",
        project_id: "p",
        run_state: "waiting_answer",
        seq: 0,
      });
      await vi.waitFor(() => expect([...timers.values()]).toContain(1000));
      now += 1000;
      for (const [fn] of Array.from(timers).filter(([, ms]) => ms === 1000)) {
        timers.delete(fn);
        fn();
      }
      await vi.waitFor(() =>
        expect(
          store.inbox
            .snapshot()
            .data?.columns.map((column) => [column.name, column.cards.map((card) => card.key)]),
        ).toEqual([
          ["urgent", ["conversation:c"]],
          ["reply", []],
          ["design", []],
          ["implement", []],
          ["merge", []],
          ["pr", []],
          ["pending", []],
          ["done", []],
        ]),
      );
    } finally {
      stop();
      store.dispose();
      realtime.stop();
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
