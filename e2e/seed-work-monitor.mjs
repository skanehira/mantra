import { join } from "node:path";
import Database from "better-sqlite3";

const [home] = process.argv.slice(2);
const id = "00000000000000000000000101";
const sessionId = "e2e-work-monitor-session";
const project = join(home, "shop-api");
const database = new Database(join(home, "data", "sukuna", "sukuna.db"), { fileMustExist: true });
try {
  database
    .prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, title, session_id) VALUES (?, 'e2e-shop-api', 'chat', ?, '注文 CSV の準備', ?)",
    )
    .run(id, project, sessionId);
  const tailId = "00000000000000000000000110";
  database
    .prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, title, session_id) VALUES (?, 'e2e-shop-api', 'chat', ?, '作業の末尾の確認', ?)",
    )
    .run(tailId, project, "e2e-tail-session");
  const text = Array.from({ length: 40 }, (_, index) => `履歴 ${index + 1}`).join("\n");
  database
    .prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
    )
    .run(tailId, JSON.stringify({ text, parent_tool_use_id: null }), Date.now() - 1000);
  database
    .prepare("UPDATE conversations SET last_seq = 1, last_read_seq = 1 WHERE id = ?")
    .run(tailId);
} finally {
  database.close();
}
