import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import Database from "better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import { openMigratedDatabase } from "../../../../shared/db/test-helpers";
import { compactConversationEvents } from "../../../../runner/modules/conversation/adapter/compact-conversation-events";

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
  const call = async () => {
    const start = performance.now();
    const response = await fetch(base + path);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    await response.arrayBuffer();
    return performance.now() - start;
  };
  await call();
  const samples: number[] = [];
  for (let count = 0; count < 5; count++) samples.push(await call());
  return { samples, median: median(samples), p95: percentile(samples, 0.95) };
}

describe.skipIf(!copyPath || !baselineDir)("実データの写しでの会話と結果の API の応答時間", () => {
  it("イベントの一覧は変更前の1.2倍以内、本文の取得は100ms以内に収まる", async () => {
    const source = new Database(copyPath!, { readonly: true, fileMustExist: true });
    let conversationId: string;
    let seq: number;
    try {
      const conversation = source
        .prepare(
          `SELECT conversation_id AS id, SUM(length(payload)) AS bytes
               FROM conversation_events
               WHERE type = 'tool_result' AND json_valid(payload)
                 AND json_type(payload, '$.content') = 'text'
               GROUP BY conversation_id
               ORDER BY bytes DESC
               LIMIT 1`,
        )
        .get() as { id: string; bytes: number } | undefined;
      if (!conversation) throw new Error("本文を持つツールの結果がありません");
      conversationId = conversation.id;
      const result = source
        .prepare(
          `SELECT seq FROM conversation_events
               WHERE conversation_id = ? AND type = 'tool_result' AND json_valid(payload)
                 AND json_type(payload, '$.content') = 'text'
               ORDER BY length(payload) DESC
               LIMIT 1`,
        )
        .get(conversationId) as { seq: number } | undefined;
      if (!result) throw new Error("本文を持つツールの結果がありません");
      seq = result.seq;
    } finally {
      source.close();
    }

    const root = mkdtempSync(join(tmpdir(), "mp-"));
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
      const compacted = openMigratedDatabase(afterData);
      try {
        compactConversationEvents(compacted.sqlite);
      } finally {
        compacted.close();
      }

      const baselineScript = join(baselineDir!, "dist", "server", "main.js");
      if (!existsSync(baselineScript))
        throw new Error(`変更前のビルドがありません: ${baselineScript}`);
      baseline = await startServer(baselineScript, baselineDir!, baselineRoot);
      after = await startServer(
        join(process.cwd(), "dist", "server", "main.js"),
        process.cwd(),
        afterRoot,
      );
      const eventsPath = `/api/conversations/${encodeURIComponent(conversationId)}/events`;
      const contentPath = `/api/conversations/${encodeURIComponent(conversationId)}/events/${seq}/content`;
      const baselineEvents = await measure(baseline.base, eventsPath);
      const afterEvents = await measure(after.base, eventsPath);
      const baselineContent = await measure(baseline.base, contentPath);
      const afterContent = await measure(after.base, contentPath);
      console.log(
        `MANTRA_STORAGE_PERFORMANCE ${JSON.stringify({
          conversationId,
          seq,
          baselineEvents,
          afterEvents,
          baselineContent,
          afterContent,
        })}`,
      );
      expect(afterEvents.median).toBeLessThanOrEqual(baselineEvents.median * 1.2);
      expect(afterContent.median).toBeLessThanOrEqual(100);
    } finally {
      await baseline?.stop();
      await after?.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 900_000);
});
