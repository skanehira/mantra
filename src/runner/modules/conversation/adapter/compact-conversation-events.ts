import type Database from "better-sqlite3";
import { storedToolResult } from "../../../../shared/conversation/event-storage";
import { shrinkToolInput } from "../../../../shared/conversation/tool-input";

export const conversationEventsStorageCompactedKey = "conversation_events_storage_compacted";
const defaultBatchSize = 500;

type ToolResultRow = {
  conversationId: string;
  seq: number;
  payload: string;
};

type ToolUseRow = {
  rowid: number;
  payload: string;
};

function compactToolResults(sqlite: Database.Database, batchSize: number): void {
  const select = sqlite.prepare(
    `SELECT conversation_id AS conversationId, seq, payload
     FROM conversation_events
     WHERE type = 'tool_result' AND (content_z IS NULL OR length(content_z) = 0)
       AND json_valid(payload) AND (conversation_id, seq) > (?, ?)
     ORDER BY conversation_id, seq
     LIMIT ?`,
  );
  const update = sqlite.prepare(
    "UPDATE conversation_events SET payload = ?, content_z = ? WHERE conversation_id = ? AND seq = ?",
  );
  let conversationId = "";
  let seq = 0;
  for (;;) {
    const rows = select.all(conversationId, seq, batchSize) as ToolResultRow[];
    if (rows.length === 0) return;
    const last = rows.at(-1)!;
    conversationId = last.conversationId;
    seq = last.seq;
    sqlite
      .transaction(() => {
        for (const row of rows) {
          const payload = JSON.parse(row.payload) as Record<string, unknown>;
          if (typeof payload.content !== "string") continue;
          const stored = storedToolResult(payload, payload.content);
          update.run(JSON.stringify(stored.payload), stored.contentZ, row.conversationId, row.seq);
        }
      })
      .immediate();
    if (rows.length < batchSize) return;
  }
}

function compactToolUses(sqlite: Database.Database, batchSize: number): void {
  const select = sqlite.prepare(
    `SELECT rowid, payload FROM conversation_events
     WHERE type = 'tool_use' AND rowid > ?
     ORDER BY rowid
     LIMIT ?`,
  );
  const update = sqlite.prepare("UPDATE conversation_events SET payload = ? WHERE rowid = ?");
  let lastRowId = 0;
  for (;;) {
    const rows = select.all(lastRowId, batchSize) as ToolUseRow[];
    if (rows.length === 0) return;
    lastRowId = rows.at(-1)!.rowid;
    sqlite
      .transaction(() => {
        for (const row of rows) {
          const payload = JSON.parse(row.payload) as {
            name?: unknown;
            input?: unknown;
            [key: string]: unknown;
          };
          if (typeof payload.name !== "string" || !("input" in payload)) continue;
          const input = shrinkToolInput(payload.name, payload.input);
          if (JSON.stringify(input) === JSON.stringify(payload.input)) continue;
          update.run(JSON.stringify({ ...payload, input }), row.rowid);
        }
      })
      .immediate();
    if (rows.length < batchSize) return;
  }
}

export function compactConversationEvents(
  sqlite: Database.Database,
  { batchSize = defaultBatchSize }: { batchSize?: number } = {},
): boolean {
  if (!Number.isInteger(batchSize) || batchSize <= 0)
    throw new RangeError("batchSize は 1 以上の整数で指定してください");
  if (
    sqlite
      .prepare("SELECT 1 FROM settings WHERE key = ?")
      .get(conversationEventsStorageCompactedKey)
  )
    return false;
  compactToolResults(sqlite, batchSize);
  compactToolUses(sqlite, batchSize);
  sqlite
    .prepare(
      "INSERT INTO settings (key, value) VALUES (?, 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(conversationEventsStorageCompactedKey);
  return true;
}
