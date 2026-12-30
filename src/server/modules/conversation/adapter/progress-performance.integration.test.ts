import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import * as schema from "../../../../shared/db/schema";
import { createProgressRepository } from "./progress-repository";

const copyPath = process.env.MANTRA_STORAGE_COPY;
const baselineDir = process.env.MANTRA_STORAGE_BASELINE_DIR;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function percentile(values: number[], ratio: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(ratio * sorted.length) - 1)]!;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("ポートを決められませんでした"));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

function serverEnvironment(root: string, port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(port),
    XDG_DATA_HOME: join(root, "d"),
    XDG_STATE_HOME: join(root, "s"),
    XDG_RUNTIME_DIR: join(root, "r"),
    MANTRA_RUNNER_SOCKET: join(root, "runner.sock"),
  };
  delete env.MANTRA_GH;
  delete env.MANTRA_INBOX_CLOSED_SHOWN;
  return env;
}

async function startServer(script: string, cwd: string, root: string) {
  const port = await freePort();
  const child = spawn(process.execPath, [script], {
    cwd,
    env: serverEnvironment(root, port),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`サーバーが起動前に終了しました: ${output}`);
    try {
      const response = await fetch(`${base}/api/me`);
      if (response.ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`サーバーが起動しませんでした: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    base,
    output: () => output,
    async stop() {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await exited;
      clearTimeout(timer);
    },
  };
}

async function measure(base: string, path: string) {
  const start = performance.now();
  const response = await fetch(base + path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const text = await response.text();
  return { ms: performance.now() - start, text };
}

type CapturedQuery = { sql: string; params: unknown[] };

function captureEventQueries(
  sqlite: Database.Database,
  run: (sqlite: Database.Database) => void,
): CapturedQuery[] {
  const captured: CapturedQuery[] = [];
  const proxied = new Proxy(sqlite, {
    get(target, property) {
      if (property === "prepare") {
        return (sqlText: string) => {
          const statement = target.prepare(sqlText);
          if (!/\bfrom\s+"?conversation_events"?/i.test(sqlText)) return statement;
          const wrapped: Database.Statement = new Proxy(statement, {
            get(stmtTarget, stmtProperty) {
              if (stmtProperty === "raw") {
                return (...args: unknown[]) => {
                  (stmtTarget.raw as unknown as (...rawArgs: unknown[]) => unknown)(...args);
                  return wrapped;
                };
              }
              if (stmtProperty === "all" || stmtProperty === "get") {
                return (...args: unknown[]) => {
                  captured.push({ sql: sqlText, params: args });
                  return stmtProperty === "all" ? [] : undefined;
                };
              }
              const value = Reflect.get(stmtTarget, stmtProperty, stmtTarget);
              return typeof value === "function" ? value.bind(stmtTarget) : value;
            },
          });
          return wrapped;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  run(proxied);
  return captured;
}

const conversations = {
  large: "01MADFVNR8367F4DGV3WGDYP5S",
  medium: "01M98E3MD4F0MVEN0YV89BXX0K",
};

describe.skipIf(!copyPath || !baselineDir)("実データの写しでの進捗の API の応答時間", () => {
  it("2 つの会話で、変更後の中央値が変更前の 90% 以下 (11,187 件は 80% 以下) で、応答の SHA-256 が一致する", async () => {
    const source = new Database(copyPath!, { readonly: true, fileMustExist: true });
    let plan = "";
    try {
      const captured = captureEventQueries(source, (sqlite) => {
        const db = drizzle(sqlite, { schema });
        createProgressRepository(db, sqlite).conversationEvents(conversations.large);
      }).find((query) => /order by/i.test(query.sql) && query.sql.includes("conversation_events"));
      if (!captured) throw new Error("進捗の問い合わせを取得できませんでした");
      plan = (
        source.prepare(`EXPLAIN QUERY PLAN ${captured.sql}`).all(...captured.params) as {
          detail: string;
        }[]
      )
        .map((row) => row.detail)
        .join("\n");
    } finally {
      source.close();
    }
    expect(plan).toContain("USING INDEX");
    expect(plan).toContain("sqlite_autoindex_conversation_events_1");

    const root = mkdtempSync(join(tmpdir(), "mp-progress-"));
    const baselineRoot = join(root, "baseline");
    const afterRoot = join(root, "after");
    let baseline: Awaited<ReturnType<typeof startServer>> | undefined;
    let after: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      const baselineData = join(baselineRoot, "d", "mantra");
      mkdirSync(baselineData, { recursive: true });
      copyFileSync(copyPath!, join(baselineData, "mantra.db"));
      const afterData = join(afterRoot, "d", "mantra");
      mkdirSync(afterData, { recursive: true });
      copyFileSync(copyPath!, join(afterData, "mantra.db"));
      const baselineScript = join(baselineDir!, "dist", "server", "main.js");
      if (!existsSync(baselineScript))
        throw new Error(`変更前のビルドがありません: ${baselineScript}`);
      baseline = await startServer(baselineScript, baselineDir!, baselineRoot);
      after = await startServer(
        join(process.cwd(), "dist", "server", "main.js"),
        process.cwd(),
        afterRoot,
      );
      const results: Record<string, unknown> = {};
      for (const [label, id] of Object.entries(conversations)) {
        const path = `/api/conversations/${encodeURIComponent(id)}/progress`;
        await measure(baseline.base, path);
        await measure(after.base, path);
        const baselineSamples: number[] = [];
        const afterSamples: number[] = [];
        let baselineText = "";
        let afterText = "";
        for (let count = 0; count < 5; count++) {
          const before = await measure(baseline.base, path);
          baselineSamples.push(before.ms);
          baselineText = before.text;
          const current = await measure(after.base, path);
          afterSamples.push(current.ms);
          afterText = current.text;
        }
        const baselineMedian = median(baselineSamples);
        const afterMedian = median(afterSamples);
        const ratio = label === "large" ? 0.8 : 0.9;
        results[label] = {
          id,
          baseline: {
            samples: baselineSamples,
            median: baselineMedian,
            p95: percentile(baselineSamples, 0.95),
            sha256: sha256(baselineText),
          },
          after: {
            samples: afterSamples,
            median: afterMedian,
            p95: percentile(afterSamples, 0.95),
            sha256: sha256(afterText),
          },
          plan,
        };
        expect(sha256(afterText)).toBe(sha256(baselineText));
        expect(afterMedian).toBeLessThanOrEqual(baselineMedian * ratio);
        expect(afterMedian).toBeLessThanOrEqual(baselineMedian);
      }
      console.log(`MANTRA_PROGRESS_PERFORMANCE ${JSON.stringify(results)}`);
    } finally {
      await baseline?.stop();
      await after?.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 900_000);
});
