import { describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { decompressEventContent } from "../../../../shared/conversation/event-storage";
import { createConversationRepository } from "../../../../server/modules/conversation/adapter/repository";
import {
  compactConversationEvents,
  conversationEventsStorageCompactedKey,
} from "./compact-conversation-events";

function fixture() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  database.sqlite.exec(
    "INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c', 'p', 'chat', '/work')",
  );
  const insert = database.sqlite.prepare(
    "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES ('c', ?, ?, ?, 10)",
  );
  return {
    database,
    insert,
    close: () => {
      database.close();
      removeTempHome(home);
    },
  };
}

describe("起動時の会話の記録の圧縮", () => {
  it("旧いツールの結果の本文を圧縮して content_z に入れ、payload には行数だけを残す", () => {
    const f = fixture();
    try {
      f.insert.run(
        1,
        "tool_result",
        JSON.stringify({
          tool_use_id: "t1",
          is_error: false,
          content: "一行目\n\n三行目\n",
          truncated: false,
          bytes: 10,
        }),
      );
      f.insert.run(
        2,
        "tool_use",
        JSON.stringify({
          tool_use_id: "t1",
          name: "Bash",
          input: { command: "echo a\necho b", description: "調べる", timeout: 1000 },
          parent_tool_use_id: null,
        }),
      );
      expect(compactConversationEvents(f.database.sqlite)).toBe(true);
      const rows = f.database.sqlite
        .prepare("SELECT seq, payload, content_z AS contentZ FROM conversation_events ORDER BY seq")
        .all() as { seq: number; payload: string; contentZ: Buffer | null }[];
      expect(JSON.parse(rows[0]!.payload)).toEqual({
        tool_use_id: "t1",
        is_error: false,
        lines: 2,
        truncated: false,
        bytes: 10,
      });
      expect(decompressEventContent(rows[0]!.contentZ!)).toBe("一行目\n\n三行目\n");
      expect(JSON.parse(rows[1]!.payload)).toEqual({
        tool_use_id: "t1",
        name: "Bash",
        input: { command: "echo a", description: "調べる" },
        parent_tool_use_id: null,
      });
      expect(rows[1]!.contentZ).toBeNull();
      expect(
        f.database.sqlite
          .prepare("SELECT 1 FROM settings WHERE key = ?")
          .get(conversationEventsStorageCompactedKey),
      ).toBeDefined();
    } finally {
      f.close();
    }
  });

  it("旧い記録を縮めたあと、結果の本文を開く API と同じ読み出しで本文を読める", () => {
    const f = fixture();
    try {
      f.insert.run(
        1,
        "tool_result",
        JSON.stringify({
          tool_use_id: "t1",
          is_error: false,
          content: "一行目\n\n三行目\n",
          truncated: false,
          bytes: 10,
        }),
      );
      expect(compactConversationEvents(f.database.sqlite)).toBe(true);
      const repository = createConversationRepository(f.database.sqlite);
      expect(repository.toolResultContent("c", 1)).toBe("一行目\n\n三行目\n");
      expect(repository.events("c")[0]?.payload).toEqual({
        tool_use_id: "t1",
        is_error: false,
        lines: 2,
        truncated: false,
        bytes: 10,
      });
    } finally {
      f.close();
    }
  });

  it.each([0, 1.5])("バッチの件数が %s なら、何も縮めずにエラーにする", (batchSize) => {
    const f = fixture();
    try {
      f.insert.run(
        1,
        "tool_result",
        JSON.stringify({
          tool_use_id: "t1",
          is_error: false,
          content: "本文",
          truncated: false,
          bytes: 6,
        }),
      );
      expect(() => compactConversationEvents(f.database.sqlite, { batchSize })).toThrow(
        "batchSize は 1 以上の整数で指定してください",
      );
      expect(
        f.database.sqlite
          .prepare("SELECT content_z AS contentZ FROM conversation_events WHERE seq = 1")
          .get(),
      ).toEqual({ contentZ: null });
      expect(
        f.database.sqlite
          .prepare("SELECT 1 FROM settings WHERE key = ?")
          .get(conversationEventsStorageCompactedKey),
      ).toBeUndefined();
    } finally {
      f.close();
    }
  });

  it("印があるときは何もしない", () => {
    const f = fixture();
    try {
      f.insert.run(
        1,
        "tool_result",
        JSON.stringify({
          tool_use_id: "t1",
          is_error: false,
          content: "本文",
          truncated: false,
          bytes: 6,
        }),
      );
      f.database.sqlite
        .prepare("INSERT INTO settings (key, value) VALUES (?, 'true')")
        .run(conversationEventsStorageCompactedKey);
      expect(compactConversationEvents(f.database.sqlite)).toBe(false);
      const row = f.database.sqlite
        .prepare("SELECT payload, content_z AS contentZ FROM conversation_events WHERE seq = 1")
        .get() as { payload: string; contentZ: Buffer | null };
      expect(row.contentZ).toBeNull();
      expect(JSON.parse(row.payload).content).toBe("本文");
    } finally {
      f.close();
    }
  });
});
