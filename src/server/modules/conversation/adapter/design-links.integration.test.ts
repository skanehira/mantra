import { afterEach, describe, expect, it } from "vite-plus/test";
import { ok } from "neverthrow";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { createConversationDependencies } from "./dependencies";
import type { ConversationSnapshot } from "../../../../shared/conversation/api";
import { createLifecycleRepository } from "./lifecycle-repository";
import { deleteConversation } from "../usecase/delete";
import type { LifecycleDependencies } from "../domain/lifecycle";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  cleanups.push(() => {
    database.close();
    removeTempHome(home);
  });
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','shop-api',?,'main','w')",
    )
    .run(home);
  const insertConversation = database.sqlite.prepare(
    "INSERT INTO conversations (id,project_id,kind,cwd,title,stage,stage_changed_at,last_seq,last_activity_at) VALUES (?, 'p', ?, ?, ?, ?, ?, ?, 10)",
  );
  insertConversation.run(
    "design",
    "chat",
    home,
    "予約の取消期限の設計",
    "design_completed",
    500,
    5,
  );
  insertConversation.run("design2", "chat", home, "別の設計", null, null, 0);
  insertConversation.run("impl", "chat", home, "実装 · 予約の取消期限", "implement", 600, 1);
  insertConversation.run("thread", "thread", home, "スレッド", null, null, 0);
  database.sqlite
    .prepare(
      "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('impl',1,'user_message',?,1)",
    )
    .run(
      JSON.stringify({
        text: "予約の取消期限を実装してください。",
        images: [],
        origin: "implementation",
      }),
    );
  const insertCompletion = database.sqlite.prepare(
    "INSERT INTO design_completions (source_id,approval_seq,request_hash,mode,base_commit,worktree_id,target_id,source_seq,completed_at) VALUES (?, ?, 'h','implement',?,?,?,?,?)",
  );
  insertCompletion.run("design", 1, "a".repeat(40), "w1", "impl", 4, 500);
  const deps = createConversationDependencies({
    sqlite: database.sqlite,
    runner: { call: async () => ok({ status: 200, body: {} }) },
    id: () => "unused",
    now: () => 1000,
    changed: () => {},
    reopened: () => {},
  });
  const app = createApp({ build: "test", conversations: deps });
  const snapshot = async (id: string) => {
    const response = await app.request(
      `/api/conversations/${id}`,
      {},
      incomingWith("127.0.0.1", 1),
    );
    return (await response.json()) as ConversationSnapshot;
  };
  return { database, snapshot, app };
}

describe("会話の現在の工程と対応する会話", () => {
  it("設計の会話は設計完了と実装先へのリンクを返し、実装の会話は実装と設計元へのリンクを返す", async () => {
    const f = setup();
    expect(await f.snapshot("design")).toMatchObject({
      currentStage: "design_completed",
      relatedConversations: [
        {
          direction: "implementation",
          id: "impl",
          title: "実装 · 予約の取消期限",
          anchorSeq: 4,
        },
      ],
    });
    expect(await f.snapshot("impl")).toMatchObject({
      currentStage: "implement",
      relatedConversations: [
        {
          direction: "design",
          id: "design",
          title: "予約の取消期限の設計",
          anchorSeq: 1,
        },
      ],
    });
  });

  it("相手の会話を改題すると、リンクの題名は相手の現在の題名になる", async () => {
    const f = setup();
    f.database.sqlite
      .prepare("UPDATE conversations SET title='新しい実装の題名' WHERE id='impl'")
      .run();
    expect((await f.snapshot("design")).relatedConversations).toEqual([
      { direction: "implementation", id: "impl", title: "新しい実装の題名", anchorSeq: 4 },
    ]);
  });

  it("相手の会話を削除するとリンクが消え、閉じた相手へのリンクは残す", async () => {
    const f = setup();
    f.database.sqlite.prepare("DELETE FROM conversations WHERE id='impl'").run();
    expect((await f.snapshot("design")).relatedConversations).toEqual([]);
    f.database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,stage,last_seq) VALUES ('impl2','p','chat',?,'実装 · 閉じた','implement',1)",
      )
      .run(
        f.database.sqlite.prepare("SELECT path FROM projects WHERE id='p'").get()
          ? "/tmp/impl2"
          : "/tmp",
      );
    f.database.sqlite.prepare("UPDATE conversations SET closed_at=700 WHERE id='impl2'").run();
    f.database.sqlite
      .prepare(
        "INSERT INTO design_completions (source_id,approval_seq,request_hash,mode,target_id,source_seq,completed_at) VALUES ('design',2,'h2','implement','impl2',2,700)",
      )
      .run();
    expect((await f.snapshot("design")).relatedConversations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ direction: "implementation", id: "impl2", anchorSeq: 2 }),
      ]),
    );
  });

  it("同じ会話で別の設計を完了しても、それぞれのリンクから対応する相手を開ける", async () => {
    const f = setup();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,stage,last_seq) VALUES ('impl2','p','chat','/tmp/impl2','実装 · 別の設計','implement',1)",
      )
      .run();
    f.database.sqlite
      .prepare(
        "INSERT INTO design_completions (source_id,approval_seq,request_hash,mode,target_id,source_seq,completed_at) VALUES ('design',2,'h2','implement','impl2',2,700)",
      )
      .run();
    expect((await f.snapshot("design")).relatedConversations).toEqual([
      { direction: "implementation", id: "impl2", title: "実装 · 別の設計", anchorSeq: 2 },
      { direction: "implementation", id: "impl", title: "実装 · 予約の取消期限", anchorSeq: 4 },
    ]);
  });

  it("PR が open のあいだは設計完了より PR の工程を優先し、設計完了のあとに PR が merge されても設計完了のままで、スレッドは現在の工程を返さない", async () => {
    const f = setup();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_pull_requests (conversation_id,url,source,number,state,created_at) VALUES ('design','https://github.com/o/r/pull/1','branch',1,'open',1)",
      )
      .run();
    expect((await f.snapshot("design")).currentStage).toBe("pr");
    f.database.sqlite
      .prepare(
        "UPDATE conversation_pull_requests SET state='merged', merged_at=400 WHERE conversation_id='design'",
      )
      .run();
    expect((await f.snapshot("design")).currentStage).toBe("design_completed");
    f.database.sqlite
      .prepare("UPDATE conversation_pull_requests SET merged_at=600 WHERE conversation_id='design'")
      .run();
    expect((await f.snapshot("design")).currentStage).toBe("design_completed");
    expect((await f.snapshot("thread")).currentStage).toBeNull();
    expect((await f.snapshot("thread")).relatedConversations).toEqual([]);
    expect((await f.snapshot("design2")).currentStage).toBe("reply");
  });

  it("閉じた相手の会話を削除しても、実装先を残した設計の完了表示は消えない", async () => {
    const f = setup();
    f.database.sqlite.prepare("DELETE FROM conversations WHERE id='impl'").run();
    expect((await f.snapshot("design")).currentStage).toBe("design_completed");
    expect((await f.snapshot("design")).relatedConversations).toEqual([]);
  });
});

describe("AI が作った会話へのリンク", () => {
  const insertCreation = (
    database: ReturnType<typeof openMigratedDatabase>,
    sourceId: string,
    title: string,
    targetId: string,
    sourceSeq: number,
    completedAt: number,
  ) =>
    database.sqlite
      .prepare(
        "INSERT INTO conversation_creations (source_id,title,request_hash,target_id,source_seq,completed_at) VALUES (?,?,'h',?,?,?)",
      )
      .run(sourceId, title, targetId, sourceSeq, completedAt);

  const insertConversation = (
    database: ReturnType<typeof openMigratedDatabase>,
    id: string,
    projectId: string,
    title: string,
    closedAt: number | null = null,
  ) =>
    database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,last_seq,closed_at) VALUES (?,?,'chat',?,?,10,?)",
      )
      .run(id, projectId, `/tmp/${id}`, title, closedAt);

  it("元の会話は作った会話へのリンクを現在の題名と起点の番号で返し、閉じた会話へのリンクも残す", async () => {
    const f = setup();
    f.database.sqlite
      .prepare(
        "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p2','other','/tmp/p2','main','w')",
      )
      .run();
    insertConversation(f.database, "created-a", "p", "#12 予約の重複を直す");
    insertConversation(f.database, "created-b", "p", "#13 取消の期限を直す");
    insertConversation(f.database, "created-closed", "p", "閉じた会話", 700);
    insertConversation(f.database, "other", "p2", "別のプロジェクトの会話");
    insertCreation(f.database, "design2", "#12 予約の重複を直す", "created-a", 5, 100);
    insertCreation(f.database, "design2", "#13 取消の期限を直す", "created-b", 5, 200);
    insertCreation(f.database, "design2", "閉じた会話", "created-closed", 2, 50);
    insertCreation(f.database, "design2", "削除した会話", "created-deleted", 4, 60);
    insertCreation(f.database, "design2", "別のプロジェクトの会話", "other", 1, 70);

    expect((await f.snapshot("design2")).relatedConversations).toEqual([
      { direction: "created", id: "created-closed", title: "閉じた会話", anchorSeq: 2 },
      { direction: "created", id: "created-a", title: "#12 予約の重複を直す", anchorSeq: 5 },
      { direction: "created", id: "created-b", title: "#13 取消の期限を直す", anchorSeq: 5 },
    ]);
    expect((await f.snapshot("created-a")).relatedConversations).toEqual([]);
    f.database.sqlite
      .prepare("UPDATE conversations SET title='新しい題名' WHERE id='created-b'")
      .run();
    f.database.sqlite.prepare("DELETE FROM conversations WHERE id='created-a'").run();
    expect((await f.snapshot("design2")).relatedConversations).toEqual([
      { direction: "created", id: "created-closed", title: "閉じた会話", anchorSeq: 2 },
      { direction: "created", id: "created-b", title: "新しい題名", anchorSeq: 5 },
    ]);
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversation_creations").get(),
    ).toEqual({ count: 5 });
  });
});

describe("会話を削除したときの相手への連絡", () => {
  const lifecycleDeps = (
    database: ReturnType<typeof openMigratedDatabase>,
    notified: string[][],
  ): LifecycleDependencies => ({
    repository: {
      ...createLifecycleRepository(() => database),
      activeReservations: () => true,
    },
    worktree: {
      workspace: () => ({ worktreeId: null, background: false }),
      removeClosed: async () => null,
      removeDeleted: async () => null,
    },
    git: async () => ({ git: false, remaining: {} }),
    reserve: async (id) => ok({ id, token: "t", complete: async () => {} }),
    withdraw: async () => {},
    removeImages: async () => {},
    changed: () => {},
    conversationChanged: (ids) => notified.push(ids),
    scheduleDetach: () => {},
    logWithdrawalFailure: () => {},
    now: () => 1000,
    serial: (_id, run) => run(),
  });

  it("実装先を削除すると、削除前に控えた設計側の会話へ詳細の更新を知らせる", async () => {
    const f = setup();
    const notified: string[][] = [];
    const result = await deleteConversation("impl", lifecycleDeps(f.database, notified));
    expect(result.isOk()).toBe(true);
    expect(notified).toEqual([["design"]]);
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversations WHERE id='impl'")
        .get(),
    ).toEqual({ count: 0 });
    expect((await f.snapshot("design")).relatedConversations).toEqual([]);
  });

  it("設計側を削除すると、削除前に控えた実装先の会話へ詳細の更新を知らせる", async () => {
    const f = setup();
    const notified: string[][] = [];
    const result = await deleteConversation("design", lifecycleDeps(f.database, notified));
    expect(result.isOk()).toBe(true);
    expect(notified).toEqual([["impl"]]);
    expect((await f.snapshot("impl")).relatedConversations).toEqual([]);
  });

  it("作った会話を削除すると元の会話へ詳細の更新を知らせ、元の会話を削除しても作った会話には知らせない", async () => {
    const f = setup();
    const insert = f.database.sqlite.prepare(
      "INSERT INTO conversations (id,project_id,kind,cwd,title,last_seq) VALUES (?,'p','chat',?,?,1)",
    );
    insert.run("source", "/tmp/source", "元の会話");
    insert.run("created", "/tmp/created", "#12 予約の重複を直す");
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_creations (source_id,title,request_hash,target_id,source_seq,completed_at) VALUES ('source','#12 予約の重複を直す','h','created',1,500)",
      )
      .run();
    const notified: string[][] = [];
    const removed = await deleteConversation("created", lifecycleDeps(f.database, notified));
    expect(removed.isOk()).toBe(true);
    expect(notified).toEqual([["source"]]);
    expect((await f.snapshot("source")).relatedConversations).toEqual([]);

    const second = setup();
    second.database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,last_seq) VALUES ('source','p','chat','/tmp/source','元の会話',1), ('created','p','chat','/tmp/created','#12',1)",
      )
      .run();
    second.database.sqlite
      .prepare(
        "INSERT INTO conversation_creations (source_id,title,request_hash,target_id,source_seq,completed_at) VALUES ('source','#12','h','created',1,500)",
      )
      .run();
    const notifiedSecond: string[][] = [];
    const removedSource = await deleteConversation(
      "source",
      lifecycleDeps(second.database, notifiedSecond),
    );
    expect(removedSource.isOk()).toBe(true);
    expect(notifiedSecond).toEqual([]);
    expect(
      second.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_creations WHERE source_id='source'")
        .get(),
    ).toEqual({ count: 0 });
  });
});
