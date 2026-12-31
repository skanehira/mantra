import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { openDatabase } from "../../../../shared/db/open";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import { createRecapDependencies } from "./dependencies";
import { createStockRepository } from "../../stock/adapter/stock-repository";
import type { RecapDependencies } from "../domain/ports";
import { directoriesIn } from "../../../../test/directories";
import { WsHub, type HubClient } from "../../../ws-hub";
import type { ServerMessage } from "../../../../shared/ws";

describe("会話の既読の API", () => {
  let home: string;
  let database: OpenedDatabase;
  let root: string;
  let deps: RecapDependencies;
  let notices: string[];
  let threadNotices: string[];
  beforeEach(() => {
    home = createTempHome();
    database = openMigratedDatabase(home);
    root = join(home, "project");
    mkdirSync(root);
    database.sqlite
      .prepare(
        "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','test',?,'main','w')",
      )
      .run(root);
    database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,last_seq) VALUES ('c','p','chat',?,'予約 API',20)",
      )
      .run(join(home, "worktree"));
    notices = [];
    threadNotices = [];
    deps = createRecapDependencies(
      () => database.db,
      (id) => notices.push(id),
      (id) => threadNotices.push(id),
    );
  });
  afterEach(() => {
    database.close();
    removeTempHome(home);
  });
  function request(path: string, method = "GET", body?: unknown) {
    return createApp({
      build: "test",
      recap: deps,
    }).request(
      `/api/conversations/${path}`,
      {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      },
      incomingWith("127.0.0.1", 50000),
    );
  }
  it("SQLite が書き込み中でも内部のエラーコードを公開せず再操作を案内する", async () => {
    const other = openDatabase(directoriesIn(home));
    database.sqlite.pragma("busy_timeout = 0");
    other.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const response = await request("c/read", "POST", { readSeq: 12 });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: {
          code: "internal",
          message: "会話の状況を読み書きできませんでした。もう一度操作してください。",
        },
      });
    } finally {
      other.sqlite.exec("ROLLBACK");
      other.close();
    }
    expect(
      database.sqlite.prepare("SELECT last_read_seq FROM conversations WHERE id='c'").get(),
    ).toEqual({ last_read_seq: 0 });
  });
  it("既読は増やす方向に last_seq まで進め、位置は後着の端末の値にする", async () => {
    for (const [body, expected] of [
      [
        { readSeq: 12, position: 10 },
        { last_read_seq: 12, last_position: 10 },
      ],
      [
        { readSeq: 3, position: 2 },
        { last_read_seq: 12, last_position: 2 },
      ],
      [{ readSeq: 50 }, { last_read_seq: 20, last_position: 2 }],
      [
        { readSeq: 21, position: 0 },
        { last_read_seq: 20, last_position: 0 },
      ],
      [{ position: 2 }, { last_read_seq: 20, last_position: 2 }],
      [{}, { last_read_seq: 20, last_position: 2 }],
    ]) {
      expect((await request("c/read", "POST", body)).status).toBe(204);
      expect(
        database.sqlite
          .prepare("SELECT last_read_seq,last_position FROM conversations WHERE id='c'")
          .get(),
      ).toEqual(expected);
    }
    expect(notices).toEqual(["c", "c"]);
    expect(threadNotices).toEqual([]);
  });
  it("位置だけの保存では既読が進まず、知らせを出さない", async () => {
    expect((await request("c/read", "POST", { position: 10 })).status).toBe(204);
    expect((await request("c/read", "POST", { readSeq: 0, position: 11 })).status).toBe(204);
    expect(notices).toEqual([]);
    expect(
      database.sqlite
        .prepare("SELECT last_read_seq,last_position FROM conversations WHERE id='c'")
        .get(),
    ).toEqual({ last_read_seq: 0, last_position: 11 });
  });
  it("（US-021）スレッドの既読の位置が進むと、元の会話の購読に threads の変化が届き、一覧の未読が消える。進まなければ届かない", async () => {
    database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,parent_conversation_id,last_seq) VALUES ('t','p','thread',?,'質問','c',1)",
      )
      .run(root);
    database.sqlite
      .prepare(
        "INSERT INTO stock_items (id,conversation_id,kind,text,quote,state,thread_conversation_id) VALUES ('q','c','question','質問',?,'sent','t')",
      )
      .run(JSON.stringify({ kind: "terminal", mode: "line", text: "引用" }));
    database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('t',1,'assistant_text',?,1)",
      )
      .run(JSON.stringify({ text: "回答", parent_tool_use_id: null }));
    const hub = new WsHub(database.sqlite);
    const sent: ServerMessage[] = [];
    const client: HubClient = {
      bufferedAmount: 0,
      send: (data) => sent.push(JSON.parse(data)),
      close: () => {},
    };
    hub.add(client);
    hub.receive(client, { op: "subscribe", topic: "conversation:c" });
    hub.receive(client, { op: "subscribe", topic: "inbox" });
    sent.length = 0;
    deps = createRecapDependencies(
      () => database.db,
      () => {},
      (id) => hub.threadRead(id),
    );
    const unread = () =>
      createStockRepository(() => database.db)
        .threads("c")
        ._unsafeUnwrap()
        .map((thread) => thread.unread);
    expect(unread()).toEqual([true]);

    expect((await request("t/read", "POST", { readSeq: 1 })).status).toBe(204);
    expect((await request("t/read", "POST", { readSeq: 1, position: 3 })).status).toBe(204);

    expect(sent).toEqual([
      { topic: "conversation:c", seq: 20, type: "changed", payload: { parts: ["threads"] } },
      {
        topic: "inbox",
        seq: expect.any(Number),
        type: "changed",
        payload: { conversation_ids: ["c"], project_ids: ["p"] },
      },
    ]);
    expect(unread()).toEqual([false]);
  });
  it("無い会話の既読は見つからない応答を返す", async () => {
    const response = await request("missing/read", "POST", {});
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: "not_found",
        message: "会話が見つかりません。会話を開き直してください。",
      },
    });
  });
  it.each([{ readSeq: -1 }, { position: 1.5 }, { readSeq: 8, extra: true }])(
    "不正な既読入力 %j は拒否する",
    async (body) => {
      expect((await request("c/read", "POST", body)).status).toBe(400);
      expect(
        database.sqlite
          .prepare("SELECT last_read_seq,last_position FROM conversations WHERE id='c'")
          .get(),
      ).toEqual({ last_read_seq: 0, last_position: null });
    },
  );
});
