import type Database from "better-sqlite3";
import { toolResultLineCount } from "../../../../shared/events";
import { compressToolResultContent } from "../../../../shared/conversation/event-storage";
import { compactToolInput } from "../../../../shared/conversation/tool-input";

const batchSize = 500;
const compactedKey = "conversation_events_storage_compacted";

export type EventCompaction = {
  toolResults: number;
  toolUses: number;
};

export function compactConversationEvents(sqlite: Database.Database): EventCompaction {
  const compaction: EventCompaction = { toolResults: 0, toolUses: 0 };
  if (sqlite.prepare("SELECT 1 FROM settings WHERE key=?").get(compactedKey)) return compaction;
  for (;;) {
    const processed = sqlite
      .transaction(() => {
        const rows = sqlite
          .prepare(
            `SELECT rowid AS id, payload FROM conversation_events
             WHERE type='tool_result' AND content_z IS NULL AND json_valid(payload)
               AND json_type(payload,'$.content')='text'
             ORDER BY rowid LIMIT ?`,
          )
          .all(batchSize) as { id: number; payload: string }[];
        if (!rows.length) return 0;
        const update = sqlite.prepare(
          "UPDATE conversation_events SET payload=?, content_z=? WHERE rowid=?",
        );
        for (const row of rows) {
          const payload = JSON.parse(row.payload) as Record<string, unknown>;
          const content = payload.content;
          if (typeof content !== "string") continue;
          const { content: _content, ...rest } = payload;
          update.run(
            JSON.stringify({ ...rest, lines: toolResultLineCount(content) }),
            compressToolResultContent(content),
            row.id,
          );
        }
        return rows.length;
      })
      .immediate();
    compaction.toolResults += processed;
    if (processed < batchSize) break;
  }
  let lastRowId = 0;
  for (;;) {
    const rows = sqlite
      .prepare(
        `SELECT rowid AS id, payload FROM conversation_events
         WHERE type='tool_use' AND rowid > ? AND json_valid(payload)
         ORDER BY rowid LIMIT ?`,
      )
      .all(lastRowId, batchSize) as { id: number; payload: string }[];
    if (!rows.length) break;
    lastRowId = rows.at(-1)!.id;
    sqlite
      .transaction(() => {
        const update = sqlite.prepare("UPDATE conversation_events SET payload=? WHERE rowid=?");
        for (const row of rows) {
          const payload = JSON.parse(row.payload) as Record<string, unknown>;
          if (typeof payload.name !== "string" || !("input" in payload)) continue;
          const compact = compactToolInput(payload.name, payload.input);
          if (JSON.stringify(compact) === JSON.stringify(payload.input)) continue;
          update.run(JSON.stringify({ ...payload, input: compact }), row.id);
          compaction.toolUses++;
        }
      })
      .immediate();
    if (rows.length < batchSize) break;
  }
  sqlite
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, 'true')")
    .run(compactedKey);
  return compaction;
}
