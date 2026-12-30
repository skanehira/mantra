import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import Database from "better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { conversationEventsPageSchema } from "../../../../shared/conversation/api";
import { createConversationApi } from "../../../../front/lib/conversation/api";
import { ConversationStore } from "../../../../front/lib/conversation/conversation-store";
import { createConversationRepository } from "./repository";
import { eventLines, groupedLines } from "../../../../front/lib/conversation/lines";
import type { Event } from "../../../../front/lib/conversation/types";

const copyPath = process.env.MANTRA_STORAGE_COPY;
const afterMode = process.env.MANTRA_STORAGE_AFTER === "1";

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function percentile(values: number[], ratio: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(ratio * sorted.length) - 1)]!;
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

async function openConversation(base: string, id: string, cwd: string) {
  const started = performance.now();
  const pages: string[] = [];
  let requests = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const target = url.startsWith("http") ? url : base + url;
    const response = await fetch(target, init);
    if (url.includes(`/api/conversations/${id}/events`) && !url.includes("/content")) {
      requests += 1;
      pages.push(await response.clone().text());
    }
    return response;
  };
  const api = createConversationApi(fetcher);
  const store = new ConversationStore(id, api, {
    clientId: "tab",
    id: () => "perf",
    now: () => 0,
    schedule: () => () => {},
  });
  await store.load();
  let bytes = 0;
  const events: Event[] = [];
  for (const text of pages) {
    const parsed = conversationEventsPageSchema.parse(JSON.parse(text));
    bytes += Buffer.byteLength(JSON.stringify(parsed));
    events.push(...(parsed.events as unknown as Event[]));
  }
  const blocks = events.map((event) => ({ event, lines: eventLines(event, id, cwd) }));
  groupedLines(
    blocks,
    null,
    () => false,
    () => {},
  );
  const ms = performance.now() - started;
  return { requests, bytes, ms, eventCount: events.length };
}

async function fullResponseBytes(base: string, id: string) {
  let bytes = 0;
  let after = 0;
  for (;;) {
    const response = await fetch(
      `${base}/api/conversations/${encodeURIComponent(id)}/events?after=${after}&limit=2000`,
    );
    if (!response.ok) throw new Error(`${id}: ${response.status}`);
    const parsed = conversationEventsPageSchema.parse(await response.json());
    bytes += Buffer.byteLength(JSON.stringify(parsed));
    if (!parsed.hasMore) return bytes;
    const next = parsed.events.at(-1)?.seq ?? after;
    if (next <= after) return bytes;
    after = next;
  }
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

const targets = {
  large: { id: "01MADFVNR8367F4DGV3WGDYP5S", prepare: true },
  medium: { id: "01MAYEEJ9MH3BSYPAWY3490299", prepare: false },
};

describe.skipIf(!copyPath)("実データの写しでの会話を開くときの読み込み", () => {
  it("末尾の 1 ページと未読の先頭までを 1 回で読み、取得と解釈と行の組み立てを 50ms 以内に終える", async () => {
    const source = new Database(copyPath!, { readonly: true, fileMustExist: true });
    let plan = "";
    const cwds: Record<string, string> = {};
    try {
      const captured = captureEventQueries(source, (sqlite) => {
        createConversationRepository(sqlite).events(targets.large.id, {
          before: 20000,
          limit: 2001,
        });
      }).find((query) => query.sql.includes("AND seq<? ORDER BY seq DESC"));
      if (!captured) throw new Error("before の問い合わせを取得できませんでした");
      plan = (
        source.prepare(`EXPLAIN QUERY PLAN ${captured.sql}`).all(...captured.params) as {
          detail: string;
        }[]
      )
        .map((row) => row.detail)
        .join("\n");
      const rows = source
        .prepare("SELECT id, cwd FROM conversations WHERE id IN (?, ?)")
        .all(targets.large.id, targets.medium.id) as { id: string; cwd: string }[];
      for (const row of rows) cwds[row.id] = row.cwd;
    } finally {
      source.close();
    }
    expect(plan).toContain("USING INDEX");
    expect(plan).toContain("sqlite_autoindex_conversation_events_1");

    const root = mkdtempSync(join(tmpdir(), "mp-conversation-load-"));
    const data = join(root, "d", "mantra");
    mkdirSync(data, { recursive: true });
    const dbPath = join(data, "mantra.db");
    copyFileSync(copyPath!, dbPath);
    if (targets.large.prepare) {
      const db = new Database(dbPath);
      try {
        db.prepare(
          "UPDATE conversations SET last_read_seq = 10987, last_position = NULL WHERE id = ?",
        ).run(targets.large.id);
      } finally {
        db.close();
      }
    }
    let server: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      const script = join(process.cwd(), "dist", "server", "main.js");
      if (!existsSync(script)) throw new Error(`ビルドがありません: ${script}`);
      server = await startServer(script, process.cwd(), root);
      const results: Record<string, unknown> = {};
      for (const [label, target] of Object.entries(targets)) {
        const targetCwd = cwds[target.id] ?? "";
        await openConversation(server.base, target.id, targetCwd);
        const runs = [];
        for (let count = 0; count < 5; count++)
          runs.push(await openConversation(server.base, target.id, targetCwd));
        const samples = runs.map((run) => run.ms);
        const summary = {
          id: target.id,
          requests: runs[0]!.requests,
          bytes: runs[0]!.bytes,
          eventCount: runs[0]!.eventCount,
          samples,
          median: median(samples),
          p95: percentile(samples, 0.95),
        };
        results[label] = summary;
        if (afterMode) {
          if (label === "large") {
            expect(summary.requests).toBe(1);
            expect(summary.bytes).toBeLessThanOrEqual(640_985);
            expect(summary.median).toBeLessThanOrEqual(50);
          } else {
            expect(summary.requests).toBe(1);
            expect(summary.bytes).toBe(await fullResponseBytes(server.base, target.id));
          }
        }
      }
      console.log(`MANTRA_CONVERSATION_LOAD_PERFORMANCE ${JSON.stringify(results)}`);
    } finally {
      await server?.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 900_000);
});
