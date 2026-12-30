import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vite-plus/test";
import * as schema from "../../../../shared/db/schema";
import { createApp } from "../../../app";
import { WsHub, type HubClient } from "../../../ws-hub";
import { incomingWith } from "../../identity/test-support";
import { createInboxRepository, formatResetTime } from "../../inbox/adapter/inbox-repository";
import type { InboxRepositoryPort } from "../../inbox/domain/ports";
import { buildInbox } from "../../inbox/usecase/build-inbox";
import { createRecapDependencies } from "./dependencies";
import type { ServerMessage } from "../../../../shared/ws";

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

type Targets = {
  working: { id: string; projectId: string; lastSeq: number };
  idle: { id: string; projectId: string; lastSeq: number };
  thread: { id: string; parentId: string; lastSeq: number };
};

function pickTargets(sqlite: Database.Database): Targets {
  const working = sqlite
    .prepare(
      `SELECT c.id AS id, c.project_id AS projectId, c.last_seq AS lastSeq
       FROM conversations c JOIN projects p ON p.id = c.project_id AND p.removed_at IS NULL
       WHERE p.name = 'mantra' AND c.kind = 'chat'
         AND c.last_seq > 100
         AND NOT EXISTS (SELECT 1 FROM conversations t WHERE t.parent_conversation_id = c.id)
       ORDER BY c.last_seq DESC LIMIT 1`,
    )
    .get() as Targets["working"] | undefined;
  const idle = sqlite
    .prepare(
      `SELECT c.id AS id, c.project_id AS projectId, c.last_seq AS lastSeq
       FROM conversations c JOIN projects p ON p.id = c.project_id AND p.removed_at IS NULL
       WHERE p.name = 'mantra' AND c.kind = 'chat'
         AND c.last_seq > 100 AND c.id <> ?
         AND NOT EXISTS (SELECT 1 FROM conversations t WHERE t.parent_conversation_id = c.id)
         AND EXISTS (SELECT 1 FROM conversation_events e WHERE e.conversation_id = c.id AND e.type = 'assistant_text')
       ORDER BY c.last_seq DESC LIMIT 1`,
    )
    .get(working?.id ?? "") as Targets["idle"] | undefined;
  const thread = sqlite
    .prepare(
      `SELECT t.id AS id, t.parent_conversation_id AS parentId, t.last_seq AS lastSeq
       FROM conversations t JOIN conversations p ON p.id = t.parent_conversation_id
       WHERE t.kind = 'thread' AND p.kind = 'chat'
         AND p.stage NOT IN ('done', 'design_completed', 'withdrawn')
         AND t.last_seq > 0
         AND EXISTS (SELECT 1 FROM conversation_events e WHERE e.conversation_id = t.id AND e.type = 'assistant_text')
       ORDER BY t.last_seq DESC LIMIT 1`,
    )
    .get() as Targets["thread"] | undefined;
  if (!working || !idle || !thread) throw new Error("前提を満たす会話が複製にありません");
  return { working, idle, thread };
}

function prepareCopy(dbPath: string, targets: Targets) {
  const sqlite = new Database(dbPath);
  try {
    const clear = (id: string) => {
      sqlite.prepare("DELETE FROM conversation_pr_merges WHERE conversation_id = ?").run(id);
      sqlite.prepare("DELETE FROM conversation_merge_approvals WHERE conversation_id = ?").run(id);
      sqlite.prepare("DELETE FROM conversation_merge_queue WHERE conversation_id = ?").run(id);
      sqlite.prepare("DELETE FROM conversation_pull_requests WHERE conversation_id = ?").run(id);
      sqlite.prepare("UPDATE questions SET answered = 1 WHERE conversation_id = ?").run(id);
    };
    clear(targets.working.id);
    sqlite
      .prepare(
        "UPDATE conversations SET run_state = 'working', stage = 'reply', stage_manual = 0, background_tasks = 0, background_wait = NULL, closed_at = NULL, last_read_seq = 0, last_position = NULL WHERE id = ?",
      )
      .run(targets.working.id);
    clear(targets.idle.id);
    sqlite
      .prepare(
        "UPDATE conversations SET run_state = 'idle', stage = 'reply', stage_manual = 0, background_tasks = 0, background_wait = NULL, closed_at = NULL, last_read_seq = 0, last_position = NULL WHERE id = ?",
      )
      .run(targets.idle.id);
    clear(targets.thread.parentId);
    sqlite
      .prepare(
        "UPDATE conversations SET run_state = 'idle', stage = 'reply', stage_manual = 0, background_tasks = 0, background_wait = NULL, closed_at = NULL WHERE id = ?",
      )
      .run(targets.thread.parentId);
    sqlite
      .prepare(
        "UPDATE conversations SET run_state = 'idle', closed_at = NULL, last_read_seq = 0 WHERE id = ?",
      )
      .run(targets.thread.id);
  } finally {
    sqlite.close();
  }
}

function resetRead(dbPath: string, id: string) {
  const sqlite = new Database(dbPath);
  try {
    sqlite.prepare("UPDATE conversations SET last_read_seq = 0 WHERE id = ?").run(id);
  } finally {
    sqlite.close();
  }
}

async function postRead(base: string, id: string, body: unknown) {
  const start = performance.now();
  const response = await fetch(`${base}/api/conversations/${encodeURIComponent(id)}/read`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status !== 204) throw new Error(`read: ${response.status}`);
  await response.arrayBuffer();
  return performance.now() - start;
}

describe.skipIf(!copyPath || !baselineDir)("実データの写しでの既読の位置の保存", () => {
  it("実行中の会話への POST /read の中央値が変更前の 50% 以下になり、通知を再計算せず、区分に応じて一覧へ知らせる", async () => {
    const source = new Database(copyPath!, { readonly: true, fileMustExist: true });
    let targets: Targets;
    try {
      targets = pickTargets(source);
    } finally {
      source.close();
    }

    const root = mkdtempSync(join(tmpdir(), "mp-read-"));
    const baselineRoot = join(root, "baseline");
    const afterRoot = join(root, "after");
    let baseline: Awaited<ReturnType<typeof startServer>> | undefined;
    let after: Awaited<ReturnType<typeof startServer>> | undefined;
    let results: unknown;
    try {
      const baselineDb = join(baselineRoot, "d", "mantra", "mantra.db");
      mkdirSync(join(baselineRoot, "d", "mantra"), { recursive: true });
      copyFileSync(copyPath!, baselineDb);
      prepareCopy(baselineDb, targets);
      const afterDb = join(afterRoot, "d", "mantra", "mantra.db");
      mkdirSync(join(afterRoot, "d", "mantra"), { recursive: true });
      copyFileSync(copyPath!, afterDb);
      prepareCopy(afterDb, targets);
      const baselineScript = join(baselineDir!, "dist", "server", "main.js");
      if (!existsSync(baselineScript))
        throw new Error(`変更前のビルドがありません: ${baselineScript}`);
      baseline = await startServer(baselineScript, baselineDir!, baselineRoot);
      after = await startServer(
        join(process.cwd(), "dist", "server", "main.js"),
        process.cwd(),
        afterRoot,
      );
      const body = { readSeq: targets.working.lastSeq };
      resetRead(baselineDb, targets.working.id);
      await postRead(baseline.base, targets.working.id, body);
      resetRead(afterDb, targets.working.id);
      await postRead(after.base, targets.working.id, body);
      const baselineSamples: number[] = [];
      const afterSamples: number[] = [];
      for (let count = 0; count < 5; count++) {
        resetRead(baselineDb, targets.working.id);
        baselineSamples.push(await postRead(baseline.base, targets.working.id, body));
        resetRead(afterDb, targets.working.id);
        afterSamples.push(await postRead(after.base, targets.working.id, body));
      }
      const baselineMedian = median(baselineSamples);
      const afterMedian = median(afterSamples);
      results = {
        targets,
        baseline: {
          samples: baselineSamples,
          median: baselineMedian,
          p95: percentile(baselineSamples, 0.95),
        },
        after: {
          samples: afterSamples,
          median: afterMedian,
          p95: percentile(afterSamples, 0.95),
        },
      };
      expect(afterMedian).toBeLessThanOrEqual(baselineMedian * 0.5);
      await after.stop();
      after = undefined;
      await baseline.stop();
      baseline = undefined;

      const sqlite = new Database(afterDb);
      try {
        const db = drizzle(sqlite, { schema });
        const baseRepository = createInboxRepository(() => db);
        let loadCalls = 0;
        const repository: InboxRepositoryPort = {
          ...baseRepository,
          load: (projectId, options) => {
            loadCalls += 1;
            return baseRepository.load(projectId, options);
          },
        };
        let nextId = 0;
        const hub = new WsHub(sqlite, {
          inbox: { repository, resetTime: formatResetTime },
          now: () => 1_700_000_000_000,
          id: () => `read-${++nextId}`,
        });
        const sent: ServerMessage[] = [];
        const client: HubClient = {
          bufferedAmount: 0,
          send: (data) => sent.push(JSON.parse(data)),
          close: () => {},
        };
        hub.add(client);
        hub.receive(client, { op: "subscribe", topic: "inbox" });
        hub.receive(client, {
          op: "subscribe",
          topic: `conversation:${targets.thread.parentId}`,
        });
        const deps = createRecapDependencies(
          () => db,
          (id) => hub.conversationRead(id),
          (parentId) => hub.threadRead(parentId),
        );
        const app = createApp({ build: "test", recap: deps });
        const post = async (id: string, payload: unknown) => {
          const response = await app.request(
            `/api/conversations/${id}/read`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(payload),
            },
            incomingWith("127.0.0.1", 1),
          );
          expect(response.status).toBe(204);
        };
        const inboxMessages = () => sent.filter((message) => message.topic === "inbox");
        const conversationMessages = (id: string) =>
          sent.filter((message) => message.topic === `conversation:${id}`);
        const unreadOf = async (projectId: string, conversationId: string) => {
          const snapshot = baseRepository.load(projectId)._unsafeUnwrap();
          const board = await buildInbox(
            snapshot,
            { repository: baseRepository, resetTime: formatResetTime },
            { projectId, allClosed: false },
          );
          return board.columns
            .flatMap((column) => column.cards)
            .find((card) => card.id === conversationId)?.unread;
        };
        const threadAnswersOf = async (projectId: string, parentId: string) => {
          const snapshot = baseRepository.load(projectId)._unsafeUnwrap();
          const board = await buildInbox(
            snapshot,
            { repository: baseRepository, resetTime: formatResetTime },
            { projectId, allClosed: false },
          );
          return board.columns
            .flatMap((column) => column.cards)
            .find((card) => card.id === parentId)?.threadAnswers;
        };

        sent.length = 0;
        loadCalls = 0;
        resetRead(afterDb, targets.working.id);
        await post(targets.working.id, { readSeq: targets.working.lastSeq });
        const working = {
          inbox: inboxMessages().length,
          loadCalls,
        };

        const unreadBefore = await unreadOf(targets.idle.projectId, targets.idle.id);
        sent.length = 0;
        loadCalls = 0;
        resetRead(afterDb, targets.idle.id);
        await post(targets.idle.id, { readSeq: targets.idle.lastSeq });
        const idle = {
          inbox: inboxMessages().length,
          loadCalls,
          unreadBefore,
          unreadAfter: await unreadOf(targets.idle.projectId, targets.idle.id),
        };

        const parentProject = sqlite
          .prepare("SELECT project_id AS projectId FROM conversations WHERE id = ?")
          .get(targets.thread.parentId) as { projectId: string };
        const answersBefore = await threadAnswersOf(
          parentProject.projectId,
          targets.thread.parentId,
        );
        sent.length = 0;
        loadCalls = 0;
        resetRead(afterDb, targets.thread.id);
        await post(targets.thread.id, { readSeq: targets.thread.lastSeq });
        const thread = {
          inbox: inboxMessages().length,
          conversation: conversationMessages(targets.thread.parentId),
          loadCalls,
          answersBefore,
          answersAfter: await threadAnswersOf(parentProject.projectId, targets.thread.parentId),
        };

        sent.length = 0;
        loadCalls = 0;
        await post(targets.idle.id, { position: 1 });
        const positionOnly = { sent: sent.length, loadCalls };

        expect({
          working,
          idle: { ...idle },
          thread: { ...thread },
          positionOnly,
        }).toEqual({
          working: { inbox: 0, loadCalls: 0 },
          idle: { inbox: 1, loadCalls: 0, unreadBefore: true, unreadAfter: false },
          thread: {
            inbox: 1,
            conversation: [
              {
                topic: `conversation:${targets.thread.parentId}`,
                seq: expect.any(Number),
                type: "changed",
                payload: { parts: ["threads"] },
              },
            ],
            loadCalls: 0,
            answersBefore: answersBefore ?? 0,
            answersAfter: (answersBefore ?? 0) - 1,
          },
          positionOnly: { sent: 0, loadCalls: 0 },
        });
        expect(answersBefore).toBeGreaterThan(0);
        console.log(
          `MANTRA_READ_PERFORMANCE ${JSON.stringify({
            ...(results as object),
            working,
            idle,
            thread,
            positionOnly,
          })}`,
        );
      } finally {
        sqlite.close();
      }
    } finally {
      await baseline?.stop();
      await after?.stop();
      rmSync(root, { recursive: true, force: true });
    }
  }, 900_000);
});
