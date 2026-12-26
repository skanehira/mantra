import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { SqliteConversationStore, backfillConversationWork } from "./sqlite-conversation-store";
import { decompressToolResultContent } from "../../../../shared/conversation/event-storage";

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

const userMessage = (text: string) => ({
  type: "user_message" as const,
  payload: { text, images: [], origin: "developer" as const },
});
const turnEnd = {
  type: "turn_end" as const,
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
};
const workRow = (id: string) =>
  database.sqlite
    .prepare(
      "SELECT work_time_ms AS workTimeMs, growing_since AS growingSince FROM conversation_work WHERE conversation_id=?",
    )
    .get(id);

it("記録を保存すると、会話の作業時間を記録から求めた値に更新する", () => {
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  store.append("c", userMessage("依頼"), 1_000);
  expect(workRow("c")).toEqual({ workTimeMs: 0, growingSince: 1_000 });
  store.append("c", turnEnd, 4_000);
  expect(workRow("c")).toEqual({ workTimeMs: 3_000, growingSince: null });
  store.append("c", userMessage("次"), 10_000);
  expect(workRow("c")).toEqual({ workTimeMs: 3_000, growingSince: 10_000 });
});

it("取り消しの記録を保存すると、作業時間を記録から作り直す", () => {
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  store.append(
    "c",
    {
      type: "user_message",
      payload: {
        text: "取り消す",
        images: [],
        origin: "developer",
        client_ids: ["client-1"],
        retract: {
          sdk_uuid: "sent",
          resume_at: null,
          first: true,
          before: { run_state: "idle", stop_reason: null, resets_at: null },
        },
      },
    },
    1_000,
  );
  store.append(
    "c",
    { type: "assistant_text", payload: { text: "途中", parent_tool_use_id: null } },
    2_000,
  );
  expect(workRow("c")).toEqual({ workTimeMs: 0, growingSince: 1_000 });
  store.append("c", { type: "retracted", payload: { seq: 1, client_id: "client-1" } }, 5_000);
  expect(workRow("c")).toEqual({ workTimeMs: 0, growingSince: null });
  store.append("c", userMessage("次の依頼"), 6_000);
  expect(workRow("c")).toEqual({ workTimeMs: 0, growingSince: 6_000 });
});

it("再起動で止まった記録は、前の記録の時刻で止まったものとして作業時間を数える", () => {
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  store.append("c", userMessage("依頼"), 1_000);
  store.append("c", turnEnd, 4_000);
  store.append("c", userMessage("続き"), 5_000);
  store.append("c", { type: "stopped", payload: { reason: "restarted" } }, 50_000);
  expect(workRow("c")).toEqual({ workTimeMs: 3_000, growingSince: null });
});

it("サブエージェントの記録が最後にある状態で再起動で止まった記録は、その記録の時刻で止まったものとして作業時間を数える", () => {
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  store.append("c", userMessage("依頼"), 1_000);
  store.append("c", turnEnd, 4_000);
  store.append("c", userMessage("続き"), 5_000);
  store.append(
    "c",
    { type: "assistant_text", payload: { text: "調べた", parent_tool_use_id: "agent-1" } },
    8_000,
  );
  store.append("c", { type: "stopped", payload: { reason: "restarted" } }, 50_000);
  expect(workRow("c")).toEqual({ workTimeMs: 6_000, growingSince: null });
});

it("作業時間の状態が無い会話に記録を足すと、既存の記録から作業時間を作り直して足す", () => {
  const first = new SqliteConversationStore(database.sqlite, database.directories.state);
  first.append("c", userMessage("依頼"), 1_000);
  first.append("c", turnEnd, 4_000);
  const restarted = new SqliteConversationStore(database.sqlite, database.directories.state);
  restarted.append("c", userMessage("続き"), 10_000);
  expect(workRow("c")).toEqual({ workTimeMs: 3_000, growingSince: 10_000 });
});

it("会話を作ると、作業時間の行を 0 で作る", () => {
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  store.create({
    id: "created",
    projectId: "p",
    kind: "chat",
    apiProvider: null,
    agent: "claude",
    parentConversationId: null,
    title: "会話",
    sessionId: null,
    cwd: "/p",
    worktreeId: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 0,
    lastActivityAt: null,
    backgroundTasks: 0,
    closedAt: null,
  });
  expect(workRow("created")).toEqual({ workTimeMs: 0, growingSince: null });
});

it("起動時の写しは、作業時間の行が無い会話に記録から求めた行を作り、ある行は変えない", () => {
  database.sqlite
    .prepare("INSERT INTO conversations (id,project_id,kind,cwd) VALUES ('old','p','chat','/p')")
    .run();
  const insert = database.sqlite.prepare(
    "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('old',?,?,?,?)",
  );
  insert.run(1, "user_message", JSON.stringify(userMessage("依頼").payload), 1_000);
  insert.run(2, "turn_end", JSON.stringify(turnEnd.payload), 5_000);
  insert.run(3, "user_message", JSON.stringify(userMessage("続き").payload), 9_000);
  database.sqlite
    .prepare(
      "INSERT INTO conversation_work (conversation_id, work_time_ms, growing_since) VALUES ('c', 999, NULL)",
    )
    .run();

  expect(backfillConversationWork(database.sqlite)).toBe(true);
  expect(workRow("old")).toEqual({ workTimeMs: 4_000, growingSince: 9_000 });
  expect(workRow("c")).toEqual({ workTimeMs: 999, growingSince: null });
  expect(backfillConversationWork(database.sqlite)).toBe(false);
});

it("ツールの結果は本文を圧縮した列に置き、実行の入力は表示に要る項目だけを保存する", () => {
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  const content = "一行目\n\n三行目\n";
  store.append(
    "c",
    {
      type: "tool_result",
      payload: {
        tool_use_id: "t1",
        is_error: false,
        content,
        truncated: false,
        bytes: Buffer.byteLength(content),
      },
    },
    1,
  );
  store.append(
    "c",
    {
      type: "tool_use",
      payload: {
        tool_use_id: "t2",
        name: "Bash",
        input: { command: "echo one\necho two", description: "表示", timeout: 10 },
        parent_tool_use_id: null,
      },
    },
    2,
  );
  store.append(
    "c",
    {
      type: "tool_use",
      payload: {
        tool_use_id: "t3",
        name: "Edit",
        input: { file_path: "/p/a.ts", old_string: "a", new_string: "b" },
        parent_tool_use_id: null,
      },
    },
    3,
  );
  const rows = database.sqlite
    .prepare("SELECT seq, payload, content_z FROM conversation_events ORDER BY seq")
    .all() as { seq: number; payload: string; content_z: Buffer | null }[];
  expect(JSON.parse(rows[0]!.payload)).toEqual({
    tool_use_id: "t1",
    is_error: false,
    lines: 2,
    truncated: false,
    bytes: Buffer.byteLength(content),
  });
  expect(decompressToolResultContent(rows[0]!.content_z!)).toBe(content);
  expect(JSON.parse(rows[1]!.payload).input).toEqual({ command: "echo one", description: "表示" });
  expect(JSON.parse(rows[2]!.payload).input).toEqual({ file_path: "/p/a.ts" });
  expect(store.events("c").find((event) => event.type === "tool_result")?.payload).toEqual({
    tool_use_id: "t1",
    is_error: false,
    lines: 2,
    truncated: false,
    bytes: Buffer.byteLength(content),
  });
});
