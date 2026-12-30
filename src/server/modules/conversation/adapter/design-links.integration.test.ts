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
  database.sqlite
    .prepare(
      "INSERT INTO design_completions (source_id,approval_seq,request_hash,mode,completed_at) VALUES ('design',1,'h','implement',500)",
    )
    .run();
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
  it("設計と実装の会話のリンクは relatedConversations に出さず、設計完了の会話は現在の工程を設計完了と返す", async () => {
    const f = setup();
    expect(await f.snapshot("design")).toMatchObject({
      currentStage: "design_completed",
      relatedConversations: [],
    });
    expect(await f.snapshot("impl")).toMatchObject({
      currentStage: "implement",
      relatedConversations: [],
    });
    expect((await f.snapshot("thread")).currentStage).toBeNull();
    expect((await f.snapshot("thread")).relatedConversations).toEqual([]);
    expect((await f.snapshot("design2")).currentStage).toBe("reply");
  });

  it("PR が open のあいだは設計完了より PR の工程を優先し、設計完了のあとに PR が merge されても設計完了のままである", async () => {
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
  });

  it("実装先の会話を削除しても、設計完了の表示は消えない", async () => {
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
      { id: "created-closed", title: "閉じた会話", anchorSeq: 2 },
      { id: "created-a", title: "#12 予約の重複を直す", anchorSeq: 5 },
      { id: "created-b", title: "#13 取消の期限を直す", anchorSeq: 5 },
    ]);
    expect((await f.snapshot("created-a")).relatedConversations).toEqual([]);
    f.database.sqlite
      .prepare("UPDATE conversations SET title='新しい題名' WHERE id='created-b'")
      .run();
    f.database.sqlite.prepare("DELETE FROM conversations WHERE id='created-a'").run();
    expect((await f.snapshot("design2")).relatedConversations).toEqual([
      { id: "created-closed", title: "閉じた会話", anchorSeq: 2 },
      { id: "created-b", title: "新しい題名", anchorSeq: 5 },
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
      removeEnded: async () => null,
    },
    git: async () => ({ git: false, remaining: {} }),
    reserve: async (id) => ok({ id, token: "t", complete: async () => {} }),
    withdraw: async () => {},
    removeImages: async () => {},
    changed: () => {},
    conversationChanged: (ids) => notified.push(ids),
    scheduleDetach: () => {},
    logWithdrawalFailure: () => {},
    logWorktreeKept: () => {},
    now: () => 1000,
    serial: (_id, run) => run(),
  });

  it("実装先の会話や設計側の会話を削除しても、設計と実装のリンクの相手には知らせない", async () => {
    const f = setup();
    const notified: string[][] = [];
    const result = await deleteConversation("impl", lifecycleDeps(f.database, notified));
    expect(result.isOk()).toBe(true);
    expect(notified).toEqual([]);
    const second = setup();
    const notifiedSecond: string[][] = [];
    const removed = await deleteConversation(
      "design",
      lifecycleDeps(second.database, notifiedSecond),
    );
    expect(removed.isOk()).toBe(true);
    expect(notifiedSecond).toEqual([]);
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
