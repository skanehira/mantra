import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { directoriesIn } from "../../test/directories";
import { applyMigrations, migrations } from "./migrate";
import { openDatabase, type OpenedDatabase } from "./open";
import { decompressEventContent } from "../conversation/event-storage";

export type { OpenedDatabase };

export function createTempHome(): string {
  return mkdtempSync(join(tmpdir(), "mantra-db-"));
}

export function removeTempHome(homeDir: string): void {
  rmSync(homeDir, { recursive: true, force: true });
}

let migratedTemplate: string | undefined;

function migratedTemplatePath(): string {
  if (migratedTemplate !== undefined) return migratedTemplate;
  const home = createTempHome();
  const opened = openDatabase(directoriesIn(home));
  const result = applyMigrations(opened.sqlite, migrations);
  opened.close();
  if (result.isErr()) {
    removeTempHome(home);
    throw new Error(`マイグレーションを当てられませんでした: ${result.error.message}`);
  }
  migratedTemplate = join(home, "mantra.db");
  process.once("exit", () => removeTempHome(home));
  return migratedTemplate;
}

export function openMigratedDatabase(homeDir: string): OpenedDatabase {
  const directories = directoriesIn(homeDir);
  const databasePath = join(directories.data, "mantra.db");
  if (!existsSync(databasePath)) {
    mkdirSync(directories.data, { recursive: true });
    copyFileSync(migratedTemplatePath(), databasePath);
    return openDatabase(directories);
  }
  const opened = openDatabase(directories);
  const result = applyMigrations(opened.sqlite, migrations);
  if (result.isErr()) {
    opened.close();
    throw new Error(`マイグレーションを当てられませんでした: ${result.error.message}`);
  }
  return opened;
}

export function toolResultContent(
  sqlite: Database.Database,
  conversationId: string,
  seq: number,
): string | null {
  const row = sqlite
    .prepare(
      "SELECT payload, content_z AS contentZ FROM conversation_events WHERE conversation_id = ? AND seq = ? AND type = 'tool_result'",
    )
    .get(conversationId, seq) as { payload: string; contentZ: Buffer | null } | undefined;
  if (!row) return null;
  if (row.contentZ && row.contentZ.length > 0) return decompressEventContent(row.contentZ);
  try {
    const payload = JSON.parse(row.payload) as { content?: unknown };
    return typeof payload.content === "string" ? payload.content : null;
  } catch {
    return null;
  }
}

export function tableNames(sqlite: Database.Database): string[] {
  return sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations' ORDER BY name",
    )
    .all()
    .map((row) => (row as { name: string }).name);
}

export function columnNames(sqlite: Database.Database, table: string): string[] {
  return sqlite
    .prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid")
    .all(table)
    .map((row) => (row as { name: string }).name);
}

export type IndexInfo = {
  name: string;
  unique: boolean;
  partial: boolean;
  origin: string;
  columns: (string | null)[];
};

export function indexesOf(sqlite: Database.Database, table: string): IndexInfo[] {
  const rows = sqlite
    .prepare("SELECT name, [unique], origin, partial FROM pragma_index_list(?)")
    .all(table) as {
    name: string;
    unique: number;
    origin: string;
    partial: number;
  }[];
  return rows.map((row) => ({
    name: row.name,
    unique: row.unique === 1,
    partial: row.partial === 1,
    origin: row.origin,
    columns: sqlite
      .prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
      .all(row.name)
      .map((column) => (column as { name: string | null }).name),
  }));
}
