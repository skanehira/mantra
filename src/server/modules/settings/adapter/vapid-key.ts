import type Database from "better-sqlite3";
import { createECDH } from "node:crypto";
import { z } from "zod";

export const vapidKeySetting = "vapid_key";

const vapidKeySchema = z.object({
  publicKey: z.string().min(1),
  privateKey: z.string().min(1),
});
export type VapidKey = z.infer<typeof vapidKeySchema>;

export function readVapidKeyFromSqlite(sqlite: Database.Database): VapidKey | null {
  const row = sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(vapidKeySetting) as
    | { value: string }
    | undefined;
  if (!row) return null;
  const parsed: unknown = JSON.parse(row.value);
  return vapidKeySchema.parse(parsed);
}

export function ensureVapidKey(sqlite: Database.Database): void {
  if (readVapidKeyFromSqlite(sqlite)) return;
  const keys = createECDH("prime256v1");
  keys.generateKeys();
  const scalar = keys.getPrivateKey();
  const privateKey = Buffer.alloc(32);
  scalar.copy(privateKey, privateKey.length - scalar.length);
  const value: VapidKey = {
    publicKey: keys.getPublicKey().toString("base64url"),
    privateKey: privateKey.toString("base64url"),
  };
  sqlite
    .prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)")
    .run(vapidKeySetting, JSON.stringify(value));
}
