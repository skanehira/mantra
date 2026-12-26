import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { acquireLock } from "../shared/db/startup";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../shared/db/test-helpers";
import { xdgDirectoriesIn, xdgVariablesIn } from "../test/directories";
import { compressBackupFile } from "../shared/settings/backup-codec";

const childCode = `
  import { createServer } from "vite";
  import Database from "better-sqlite3";
  import { join } from "node:path";
  let at = Number(process.argv[1]);
  Date.now = () => at;
  process.once("message", (next) => {
    at = next;
    process.send({ kind: "clock", at });
  });
  const lockPath = process.argv[2];
  const exec = Database.prototype.exec;
  let waiting = false;
  Database.prototype.exec = function(sql) {
    try {
      return exec.call(this, sql);
    } catch (error) {
      if (!waiting && error.code === "SQLITE_BUSY" && this.name === lockPath) {
        waiting = true;
        process.send({ kind: "waiting", at });
      }
      throw error;
    }
  };
  const server = await createServer({
    configFile: false,
    cacheDir: process.argv[3],
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { entries: [] },
  });
  await server.ssrLoadModule("/src/runner/main.ts");
  process.send({ kind: "ready" });
`;

it.each([
  { case: "03:00の直前に開始", start: -2, open: 1, saved: false, expected: true },
  { case: "03:00の前に開く", start: -4_000, open: -3_000, saved: false, expected: false },
  { case: "03:00の分は保存済み", start: 0, open: 2, saved: true, expected: false },
])(
  "ランナーのDBロック待ちを含めて日次バックアップを判定する ($case)",
  async ({ start, open, saved, expected }) => {
    const home = createTempHome();
    const directories = xdgDirectoriesIn(home);
    mkdirSync(directories.state, { recursive: true });
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const at = new Date(2026, 10, 21, 3).getTime();
    const yesterday = "mantra-2026-11-20.db.zst";
    const today = "mantra-2026-11-21.db.zst";
    const existing = join(directories.data, "backups", saved ? today : yesterday);
    const database = openMigratedDatabase(directories.data);
    const backups = join(directories.data, "backups");
    mkdirSync(backups);
    const raw = join(backups, "existing.tmp");
    await database.sqlite.backup(raw);
    await compressBackupFile(raw, existing);
    rmSync(raw, { force: true });
    database.close();
    const mtime = new Date(saved ? at + 1 : at - 86_400_000 + 100);
    utimesSync(existing, mtime, mtime);
    const lock = (
      await acquireLock({ lockPath: join(directories.state, "db.lock") })
    )._unsafeUnwrap();
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        childCode,
        String(at + start),
        join(directories.state, "db.lock.guard"),
        join(home, "vite-cache"),
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          HOME: home,
          NODE_ENV: "development",
          ...xdgVariablesIn(home),
          MANTRA_RUNNER_SOCKET: join(home, "runner.sock"),
          MANTRA_AGENT: "fake",
          MANTRA_AGENT_SCRIPT: join(root, "e2e", "agent-scripts", "conversation.json"),
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const exited = once(child, "exit");
    const next = () =>
      Promise.race([
        once(child, "message").then(([message]) => message),
        exited.then(([code]) => {
          throw new Error(`ランナーが終了しました: ${code}\n${stderr}`);
        }),
      ]);
    try {
      expect(await next()).toEqual({ kind: "waiting", at: at + start });
      const clockSet = next();
      child.send(at + open);
      expect(await clockSet).toEqual({ kind: "clock", at: at + open });
      const ready = next();
      lock.release();
      expect(await ready).toEqual({ kind: "ready" });
      child.kill("SIGTERM");
      expect(await exited).toEqual([0, null]);

      expect(readdirSync(join(directories.data, "backups")).sort()).toEqual(
        saved
          ? ["chunks", today]
          : expected
            ? ["chunks", yesterday, "mantra-2026-11-21.db.idx"]
            : ["chunks", yesterday],
      );
      const verified = openMigratedDatabase(directories.data);
      try {
        const result = verified.sqlite
          .prepare("SELECT value FROM settings WHERE key = 'backup_status'")
          .get();
        expect(result).toEqual(
          expected ? { value: JSON.stringify({ lastAt: at + open, lastError: null }) } : undefined,
        );
      } finally {
        verified.close();
      }
    } finally {
      lock.release();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await exited;
      }
      removeTempHome(home);
    }
  },
  15_000,
);
