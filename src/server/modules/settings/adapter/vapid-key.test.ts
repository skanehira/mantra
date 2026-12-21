import Database from "better-sqlite3";
import { expect, it } from "vite-plus/test";
import { ensureVapidKey, readVapidKeyFromSqlite, vapidKeySetting } from "./vapid-key";

it("鍵が無ければ持ち主だけが読める場所に保存し、あれば作り直さない", () => {
  const sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)");
  ensureVapidKey(sqlite);
  const first = readVapidKeyFromSqlite(sqlite);
  ensureVapidKey(sqlite);
  const second = readVapidKeyFromSqlite(sqlite);

  expect(first).not.toBeNull();
  expect({
    publicKey: Buffer.from(first!.publicKey, "base64url").length,
    privateKey: Buffer.from(first!.privateKey, "base64url").length,
    kept: JSON.stringify(second) === JSON.stringify(first),
    rows: (
      sqlite.prepare("SELECT count(*) AS n FROM settings WHERE key = ?").get(vapidKeySetting) as {
        n: number;
      }
    ).n,
  }).toEqual({ publicKey: 65, privateKey: 32, kept: true, rows: 1 });
});
