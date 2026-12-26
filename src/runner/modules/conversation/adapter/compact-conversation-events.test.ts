import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import {
  decompressToolResultContent,
  readToolResultContent,
} from "../../../../shared/conversation/event-storage";
import { compactConversationEvents } from "./compact-conversation-events";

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

function insert(seq: number, type: string, payload: unknown) {
  database.sqlite
    .prepare(
      "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('c',?,?,?,1)",
    )
    .run(seq, type, JSON.stringify(payload));
}

it("古いツールの結果の本文を圧縮し、実行の入力は表示に要る形に縮める", () => {
  const content = "一行目\n\n三行目\n";
  insert(1, "tool_result", {
    tool_use_id: "t1",
    is_error: false,
    content,
    truncated: false,
    bytes: Buffer.byteLength(content),
  });
  insert(2, "tool_use", {
    tool_use_id: "t2",
    name: "Bash",
    input: { command: "echo one\necho two", description: "表示", timeout: 10 },
    parent_tool_use_id: null,
  });
  insert(3, "tool_use", {
    tool_use_id: "t3",
    name: "Edit",
    input: { file_path: "/p/a.ts", old_string: "a", new_string: "b" },
    parent_tool_use_id: null,
  });
  insert(4, "tool_use", {
    tool_use_id: "t4",
    name: "Agent",
    input: { description: "調べる", prompt: "本文" },
    parent_tool_use_id: null,
  });
  expect(compactConversationEvents(database.sqlite)).toEqual({ toolResults: 1, toolUses: 2 });
  const rows = database.sqlite
    .prepare("SELECT seq, payload, content_z FROM conversation_events ORDER BY seq")
    .all() as { seq: number; payload: string; content_z: Buffer | null }[];
  const result = JSON.parse(rows[0]!.payload) as Record<string, unknown>;
  expect(result).toEqual({
    tool_use_id: "t1",
    is_error: false,
    lines: 2,
    truncated: false,
    bytes: Buffer.byteLength(content),
  });
  expect(decompressToolResultContent(rows[0]!.content_z!)).toBe(content);
  expect(readToolResultContent(result, rows[0]!.content_z)).toBe(content);
  expect(JSON.parse(rows[1]!.payload).input).toEqual({
    command: "echo one",
    description: "表示",
  });
  expect(JSON.parse(rows[2]!.payload).input).toEqual({ file_path: "/p/a.ts" });
  expect(JSON.parse(rows[3]!.payload).input).toEqual({ description: "調べる", prompt: "本文" });
});

it("一度縮めた記録はもう一度縮めても変わらない", () => {
  insert(1, "tool_result", {
    tool_use_id: "t1",
    is_error: false,
    content: "本文",
    truncated: false,
    bytes: 6,
  });
  insert(2, "tool_use", {
    tool_use_id: "t2",
    name: "Bash",
    input: { command: "echo one\necho two" },
    parent_tool_use_id: null,
  });
  compactConversationEvents(database.sqlite);
  const before = database.sqlite
    .prepare("SELECT seq, payload, content_z FROM conversation_events ORDER BY seq")
    .all();
  expect(compactConversationEvents(database.sqlite)).toEqual({ toolResults: 0, toolUses: 0 });
  expect(
    database.sqlite
      .prepare("SELECT seq, payload, content_z FROM conversation_events ORDER BY seq")
      .all(),
  ).toEqual(before);
});
