import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { SqliteConversationStore } from "./sqlite-conversation-store";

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
  database.sqlite
    .prepare("INSERT INTO conversations (id,project_id,kind,cwd) VALUES ('c','p','chat','/p')")
    .run();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

const mainText = { type: "assistant_text", payload: { text: "見ます", parent_tool_use_id: null } };
it.each([
  {
    case: "主の記録の後のサブエージェントの発言",
    records: [
      { ...mainText, uuid: "a:text:1" },
      {
        type: "assistant_text",
        payload: { text: "調べます", parent_tool_use_id: "agent-1" },
        uuid: "s:text:0",
      },
    ],
  },
  {
    case: "主の記録の後のサブエージェントのツールの結果",
    records: [
      { ...mainText, uuid: "a:text:1" },
      {
        type: "tool_result",
        payload: {
          tool_use_id: "t1",
          is_error: false,
          content: "結果",
          truncated: false,
          bytes: 6,
          parent_tool_use_id: "agent-1",
        },
        uuid: "s:result:0",
      },
    ],
  },
])(
  "作り直しの位置は、$case を飛ばし、最後の主の記録の識別子から接尾辞を外したものになる",
  ({ records }) => {
    const insert = database.sqlite.prepare(
      "INSERT INTO conversation_events (conversation_id,seq,type,payload,sdk_uuid,created_at) VALUES ('c',?,?,?,?,1)",
    );
    records.forEach((record, index) =>
      insert.run(index + 1, record.type, JSON.stringify(record.payload), record.uuid),
    );

    const store = new SqliteConversationStore(database.sqlite, database.directories.state);

    expect(store.resumePoint("c")).toBe("a");
  },
);

it.each(["stock", "queued", "interrupt", "answer_text"] as const)(
  "%s の最初の指示では仮の題名を書く",
  (origin) => {
    const store = new SqliteConversationStore(database.sqlite, database.directories.state);
    store.append(
      "c",
      {
        type: "user_message",
        payload: { text: "最初の指示\n二行目", images: [], origin },
      },
      1,
    );
    expect(store.get("c")?.title).toBe("最初の指示");
  },
);

it.each(["delegation", "implementation"] as const)(
  "%s の最初の指示では仮の題名を書かない",
  (origin) => {
    const store = new SqliteConversationStore(database.sqlite, database.directories.state);
    store.append(
      "c",
      {
        type: "user_message",
        payload: { text: "最初の指示\n二行目", images: [], origin },
      },
      1,
    );
    expect(store.get("c")?.title).toBe("");
  },
);

it("default_agent のキーが無ければ、解除していないプロジェクトのいちばん多い保存したエージェントで、会話のエージェントを決める", () => {
  database.sqlite.exec(
    "DELETE FROM settings WHERE key IN ('default_agent','default_api_provider','default_model')",
  );
  database.sqlite.exec(
    "INSERT INTO projects (id,name,path,default_branch,workspace_id,agent) VALUES ('codex','codex','/codex','main','w','codex'), ('removed-claude','removed-claude','/rc','main','w','claude')",
  );
  database.sqlite.exec("UPDATE projects SET removed_at = 1 WHERE id = 'removed-claude'");
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);

  expect(
    (
      database.sqlite.prepare("SELECT agent FROM projects WHERE id = 'p'").get() as {
        agent: string | null;
      }
    ).agent,
  ).toBeNull();
  expect(store.projectOptions("p")).toEqual({
    agent: "codex",
    apiProvider: null,
    model: null,
    permissionMode: "bypassPermissions",
  });
});
