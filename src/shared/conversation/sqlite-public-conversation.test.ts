import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../db/test-helpers";
import { readPublicConversation } from "./sqlite-public-conversation";

describe("会話のスナップショットの最初の記録の origin", () => {
  let home: string;
  let database: OpenedDatabase;
  beforeEach(() => {
    home = createTempHome();
    database = openMigratedDatabase(home);
    database.sqlite
      .prepare(
        "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','test','/p','main','w')",
      )
      .run();
  });
  afterEach(() => {
    database.close();
    removeTempHome(home);
  });
  function conversation(id: string) {
    database.sqlite
      .prepare("INSERT INTO conversations (id,project_id,kind,cwd) VALUES (?,'p','chat','/p')")
      .run(id);
  }
  function event(conversationId: string, seq: number, type: string, payload: unknown) {
    database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES (?,?,?,?,?)",
      )
      .run(conversationId, seq, type, JSON.stringify(payload), seq * 100);
  }

  it("最初の記録が定期タスクの user_message なら schedule を返し、開発者の発言なら developer を返す", () => {
    conversation("schedule");
    event("schedule", 1, "user_message", {
      text: "定期タスクの指示",
      images: [],
      origin: "schedule",
    });
    event("schedule", 2, "assistant_text", { text: "応答", parent_tool_use_id: null });
    conversation("developer");
    event("developer", 1, "user_message", {
      text: "最初の指示",
      images: [],
      origin: "developer",
    });

    expect({
      schedule: readPublicConversation(database.sqlite, "schedule")?.firstEventOrigin,
      developer: readPublicConversation(database.sqlite, "developer")?.firstEventOrigin,
    }).toEqual({ schedule: "schedule", developer: "developer" });
  });

  it("最初の記録が user_message でない会話と記録が無い会話は null を返す", () => {
    conversation("assistant-first");
    event("assistant-first", 1, "assistant_text", { text: "先の応答", parent_tool_use_id: null });
    event("assistant-first", 2, "user_message", {
      text: "定期タスクの指示",
      images: [],
      origin: "schedule",
    });
    conversation("empty");

    expect({
      assistantFirst: readPublicConversation(database.sqlite, "assistant-first")?.firstEventOrigin,
      empty: readPublicConversation(database.sqlite, "empty")?.firstEventOrigin,
    }).toEqual({ assistantFirst: null, empty: null });
  });
});
