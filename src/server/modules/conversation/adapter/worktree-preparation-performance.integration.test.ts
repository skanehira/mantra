import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const serverEntry = join(repoRoot, "dist/server/main.js");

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
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

const fakeRunnerSource = `
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";

const require = createRequire(process.env.REPO_ROOT + "/package.json");
const Database = require("better-sqlite3");
const socket = process.env.MANTRA_RUNNER_SOCKET;
const dbPath = process.env.DB_PATH;
let db;
const database = () => {
  if (!db) {
    db = new Database(dbPath);
    db.pragma("busy_timeout = 5000");
  }
  return db;
};
try {
  unlinkSync(socket);
} catch {}
const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/changes") {
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.flushHeaders();
    if (process.env.READY_FILE) {
      import("node:fs").then(({ writeFileSync }) => writeFileSync(process.env.READY_FILE, "ok"));
    }
    return;
  }
  if (req.method === "POST" && req.url === "/conversations") {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part) => {
      body += part;
    });
    req.on("end", () => {
      const input = JSON.parse(body);
      const tx = database();
      const existing = tx
        .prepare("SELECT conversation_id AS id FROM worktree_preparations WHERE worktree_id=?")
        .get(input.worktree_id);
      if (existing) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ conversation_id: existing.id }));
        return;
      }
      const id = randomUUID();
      const now = Date.now();
      tx.transaction(() => {
        tx.prepare(
          "INSERT INTO conversations (id, project_id, kind, title, cwd, worktree_id, run_state) VALUES (?, ?, 'chat', '新しい会話', ?, ?, 'idle')",
        ).run(id, input.project_id, input.cwd, input.worktree_id);
        tx.prepare(
          "INSERT INTO conversation_work (conversation_id, work_time_ms, growing_since) VALUES (?, 0, NULL)",
        ).run(id);
        tx.prepare(
          "INSERT INTO worktree_preparations (conversation_id, worktree_id, state, phase, started_at) VALUES (?, ?, 'preparing', 'starting', ?)",
        ).run(id, input.worktree_id, now);
      })();
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ conversation_id: id }));
    });
    return;
  }
  res.writeHead(404);
  res.end("Not Found");
});
server.listen(socket);
`;

function startFakeRunner(env: NodeJS.ProcessEnv, scriptPath: string): ChildProcess {
  const child = spawn(process.execPath, [scriptPath], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return child;
}

async function startServer(root: string, port: number, socket: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, [serverEntry], {
    cwd: root,
    env: {
      HOME: join(root, "home"),
      NODE_ENV: "production",
      PORT: String(port),
      XDG_DATA_HOME: join(root, "data"),
      XDG_STATE_HOME: join(root, "state"),
      XDG_RUNTIME_DIR: join(root, "runtime"),
      MANTRA_RUNNER_SOCKET: socket,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    output += String(chunk);
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`サーバーが起動前に終了しました: ${output}`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`サーバーが起動しませんでした: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return child;
}

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
  await exited;
  clearTimeout(timer);
}

function percentile(values: number[], ratio: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(ratio * sorted.length) - 1)]!;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

describe.skipIf(!existsSync(serverEntry))(
  "worktree を裏で作るときの応答時間 (vp build の成果物 dist/server/main.js があるときだけ実行する)",
  () => {
    let root: string | undefined;
    let server: ChildProcess | undefined;
    let runner: ChildProcess | undefined;

    afterEach(async () => {
      await stopChild(server);
      await stopChild(runner);
      server = undefined;
      runner = undefined;
      if (root) rmSync(root, { recursive: true, force: true });
      root = undefined;
    });

    it("3 秒の post-checkout フックでも、5 回とも応答が作成完了より先に返り、直後の状態が preparing である", async () => {
      root = mkdtempSync("/tmp/mantra-wtperf-");
      const project = join(root, "repo");
      const dataDir = join(root, "data");
      const stateDir = join(root, "state");
      const runtimeDir = join(root, "runtime");
      mkdirSync(join(root, "home"), { recursive: true });
      mkdirSync(join(dataDir, "mantra"), { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(runtimeDir, { recursive: true });
      const socket = join(root, "r.sock");
      const readyFile = join(root, "runner-ready");
      const { execFileSync } = await import("node:child_process");
      execFileSync("git", ["init", "-q", "-b", "main", project]);
      execFileSync("git", [
        "-C",
        project,
        "-c",
        "user.name=Perf",
        "-c",
        "user.email=perf@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-qm",
        "initial",
        "--allow-empty",
      ]);
      const hook = join(project, ".git", "hooks", "post-checkout");
      writeFileSync(hook, "#!/bin/sh\nsleep 3\n");
      chmodSync(hook, 0o755);

      const script = join(root, "fake-runner.mjs");
      writeFileSync(script, fakeRunnerSource);
      runner = startFakeRunner(
        {
          REPO_ROOT: repoRoot,
          MANTRA_RUNNER_SOCKET: socket,
          DB_PATH: join(dataDir, "mantra", "mantra.db"),
          READY_FILE: readyFile,
        },
        script,
      );
      const port = await freePort();
      server = await startServer(root, port, socket);
      const base = `http://127.0.0.1:${port}`;
      await expect.poll(() => existsSync(readyFile), { timeout: 10_000 }).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 300));

      const Database = (await import("better-sqlite3")).default;
      const db = new Database(join(dataDir, "mantra", "mantra.db"));
      db.prepare(
        "INSERT INTO workspaces (id, name, created_at) VALUES ('01J0000000000000000000000W', '仕事', 0)",
      ).run();
      db.close();
      const registered = await fetch(`${base}/api/projects`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: project, workspaceId: "01J0000000000000000000000W" }),
      });
      expect(registered.status).toBe(201);
      const { project: createdProject } = (await registered.json()) as { project: { id: string } };

      const measure = async (name: string) => {
        const start = performance.now();
        const response = await fetch(`${base}/api/conversations`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            projectId: createdProject.id,
            workspace: { kind: "new_worktree", name },
          }),
        });
        const responseMs = performance.now() - start;
        const body = (await response.json()) as {
          conversation: { id: string };
          notice: string | null;
        };
        expect(response.status).toBe(201);
        expect(body.notice).toBeNull();
        const immediate = await fetch(`${base}/api/conversations/${body.conversation.id}`);
        const snapshot = (await immediate.json()) as {
          worktreePreparation: { state: string; phase: string | null } | null;
        };
        const state = snapshot.worktreePreparation?.state;
        let completionMs = responseMs;
        for (;;) {
          const current = await fetch(`${base}/api/conversations/${body.conversation.id}`);
          const value = (await current.json()) as {
            worktreePreparation: { state: string; phase: string | null } | null;
          };
          if (value.worktreePreparation?.state !== "preparing") {
            completionMs = performance.now() - start;
            expect(value.worktreePreparation?.state).toBe("ready");
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return { name, responseMs, completionMs, state };
      };

      await measure("warmup");
      const runs = [];
      for (let index = 0; index < 5; index += 1) runs.push(await measure(`perf-${index + 1}`));

      const responses = runs.map(({ responseMs }) => responseMs);
      const completions = runs.map(({ completionMs }) => completionMs);
      console.log(
        JSON.stringify({
          hookMs: 3_000,
          runs: runs.map(({ name, responseMs, completionMs, state }) => ({
            name,
            responseMs: Math.round(responseMs),
            completionMs: Math.round(completionMs),
            state,
          })),
          responseMedianMs: Math.round(median(responses)),
          responseP95Ms: Math.round(percentile(responses, 0.95)),
          completionMedianMs: Math.round(median(completions)),
          completionP95Ms: Math.round(percentile(completions, 0.95)),
        }),
      );
      for (const run of runs) {
        expect(run.state).toBe("preparing");
        expect(run.responseMs).toBeLessThan(run.completionMs);
        expect(run.completionMs).toBeGreaterThanOrEqual(3_000);
      }
    }, 120_000);
  },
);
