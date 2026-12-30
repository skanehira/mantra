import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { SqliteConversationStore } from "./sqlite-conversation-store";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture(events: { type: string; payload: unknown }[], kind = "chat") {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  cleanups.push(() => {
    database.close();
    removeTempHome(home);
  });
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','p',?,'main','w')",
    )
    .run(home);
  database.sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,cwd,title) VALUES ('c','p',? ,?,'会話')",
    )
    .run(kind, home);
  const insert = database.sqlite.prepare(
    "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('c',?,?,?,?)",
  );
  events.forEach((event, index) => {
    insert.run(index + 1, event.type, JSON.stringify(event.payload), index + 1);
  });
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  return { store };
}

const implementation = {
  type: "user_message",
  payload: { text: "予約の取消期限を実装してください。", images: [], origin: "implementation" },
};

describe("実装の最初の依頼", () => {
  it("最初の依頼の後に応答の開始や開発者の指示が無ければ、保存した依頼を返す", () => {
    const f = fixture([implementation]);
    expect(f.store.initialImplementationRequest("c")).toEqual({
      seq: 1,
      text: "予約の取消期限を実装してください。",
    });
  });

  it.each([
    [
      "AI の発言",
      { type: "assistant_text", payload: { text: "始めます", parent_tool_use_id: null } },
    ],
    [
      "ツールの実行",
      {
        type: "tool_use",
        payload: { tool_use_id: "t", name: "Read", input: {}, parent_tool_use_id: null },
      },
    ],
    ["質問", { type: "question", payload: { request_id: "q", questions: [] } }],
    [
      "許可の確認",
      { type: "permission_request", payload: { request_id: "p", tool_name: "Bash", input: {} } },
    ],
    [
      "開発者の指示",
      { type: "user_message", payload: { text: "次", images: [], origin: "developer" } },
    ],
    [
      "届く前の指示から届いた指示",
      { type: "user_message", payload: { text: "次", images: [], origin: "queued" } },
    ],
    [
      "ストックの指示",
      { type: "user_message", payload: { text: "次", images: [], origin: "stock" } },
    ],
    [
      "割り込みの指示",
      { type: "user_message", payload: { text: "次", images: [], origin: "interrupt" } },
    ],
    [
      "回答を本文にした指示",
      { type: "user_message", payload: { text: "次", images: [], origin: "answer_text" } },
    ],
    ["回答", { type: "answer", payload: { request_id: "q", answers: {}, as_message: false } }],
  ])("最初の依頼の後に%sが届いたら、元の依頼を返さない", (_name, event) => {
    const f = fixture([implementation, event]);
    expect(f.store.initialImplementationRequest("c")).toBeNull();
  });

  it("再開の記録やセッション ID の保存だけでは、元の依頼を返し続ける", () => {
    const f = fixture([
      implementation,
      { type: "stopped", payload: { reason: "restarted" } },
      {
        type: "user_message",
        payload: { text: "中断したところから続けてください。", images: [], origin: "resume" },
      },
      { type: "stopped", payload: { reason: "usage_limit", resets_at: 1 } },
      {
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          duration_ms: 0,
          permission_denials: 0,
        },
      },
    ]);
    expect(f.store.initialImplementationRequest("c")).toEqual({
      seq: 1,
      text: "予約の取消期限を実装してください。",
    });
  });

  it("最初の依頼の後に取り消された開発者の指示は数えず、最初の依頼を返す", () => {
    const f = fixture([
      implementation,
      { type: "user_message", payload: { text: "取り消す指示", images: [], origin: "developer" } },
      { type: "retracted", payload: { seq: 2, client_id: "c1" } },
    ]);
    expect(f.store.initialImplementationRequest("c")).toEqual({
      seq: 1,
      text: "予約の取消期限を実装してください。",
    });
  });

  it("最初の依頼そのものが取り消されたら返さない", () => {
    const f = fixture([
      implementation,
      { type: "retracted", payload: { seq: 1, client_id: "c1" } },
    ]);
    expect(f.store.initialImplementationRequest("c")).toBeNull();
  });

  it("スレッドや開発者が始めた会話以外では返さない", () => {
    const thread = fixture([implementation], "thread");
    expect(thread.store.initialImplementationRequest("c")).toBeNull();
  });

  it("実装の指示が複数あれば最後に保存した実装の指示を返す", () => {
    const f = fixture([
      implementation,
      { type: "assistant_text", payload: { text: "1 回目を進めます", parent_tool_use_id: null } },
      {
        type: "user_message",
        payload: { text: "別の対象を実装してください。", images: [], origin: "implementation" },
      },
    ]);
    expect(f.store.initialImplementationRequest("c")).toEqual({
      seq: 3,
      text: "別の対象を実装してください。",
    });
  });

  it("実装の指示が無ければ、AI が作った会話の最初の指示を返す", () => {
    const f = fixture([
      {
        type: "user_message",
        payload: { text: "予約の取消期限を実装してください。", images: [], origin: "delegation" },
      },
    ]);
    expect(f.store.initialImplementationRequest("c")).toEqual({
      seq: 1,
      text: "予約の取消期限を実装してください。",
    });
  });

  it("取り消した実装の指示は数えず、応答が始まっていない最後の実装の指示を返す", () => {
    const f = fixture([
      implementation,
      {
        type: "user_message",
        payload: { text: "取り消した実装の指示", images: [], origin: "implementation" },
      },
      { type: "retracted", payload: { seq: 2, client_id: "c1" } },
    ]);
    expect(f.store.initialImplementationRequest("c")).toEqual({
      seq: 1,
      text: "予約の取消期限を実装してください。",
    });
  });
});
