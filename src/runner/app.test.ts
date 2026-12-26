import { fork, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../shared/db/test-helpers";
import { startRunnerApp } from "./app";
import { readEnvironment } from "../shared/env";
import type { LogEntry } from "../shared/log";
import type { RunnerNotice } from "../shared/ipc";
import { noUsageWindows, ScriptedAgent } from "./modules/conversation/adapter/scripted-agent";
import { testEnvironment, xdgDirectoriesIn, xdgVariablesIn } from "../test/directories";

type RunnerRootsReport = { appRoot: string; appBin: string; repository: string };
type RunnerMainReport = {
  selfUpdate: boolean;
  buildOutDir: string | null;
  runnerRoots: RunnerRootsReport;
};

async function runnerMainSelfUpdate(options: {
  nodeEnv: string;
  ipc: boolean;
  args?: string[];
  env?: Record<string, string>;
}): Promise<RunnerMainReport> {
  const home = createTempHome();
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const script = join(home, "load-runner.mjs");
  writeFileSync(
    script,
    `
    import { createRequire } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const require = createRequire(process.cwd() + '/package.json');
    const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
    const server = await createServer({ configFile: false, root: process.cwd(), cacheDir: process.env.XDG_STATE_HOME + '/vite-cache-' + process.pid, envDir: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom', optimizeDeps: { entries: [] } });
    const { runnerApp, runnerRoots } = await server.ssrLoadModule('/src/runner/main.ts');
    console.log("SELF_UPDATE " + JSON.stringify({
      selfUpdate: runnerApp.selfUpdate !== undefined,
      buildOutDir: process.env.MANTRA_BUILD_OUT_DIR ?? null,
      runnerRoots,
    }));
    await runnerApp.shutdown();
    process.exit(0);
    `,
  );
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "MANTRA_AGENT",
    "MANTRA_AGENT_SCRIPT",
    "MANTRA_GH",
    "MANTRA_APP_REPOSITORY",
    "MANTRA_BUILD_OUT_DIR",
  ])
    delete env[key];
  Object.assign(env, {
    NODE_ENV: options.nodeEnv,
    ...xdgVariablesIn(home),
    MANTRA_RUNNER_SOCKET: join(home, "runner.sock"),
    ...options.env,
  });
  const args = options.args ?? [];
  const child = options.ipc
    ? fork(script, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe", "ipc"] })
    : spawn(process.execPath, [script, ...args], {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  try {
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    if (code !== 0) throw new Error(`runner/main.ts を読み込めませんでした (${code}): ${stderr}`);
    const line = stdout.split("\n").find((entry) => entry.startsWith("SELF_UPDATE "));
    if (!line) throw new Error(`自動の更新の有無を受け取れませんでした: ${stdout}\n${stderr}`);
    return JSON.parse(line.slice("SELF_UPDATE ".length)) as RunnerMainReport;
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    removeTempHome(home);
  }
}

it("並行する2会話の全ログに対象の会話とissueを載せる", async () => {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const entries: LogEntry[] = [];
  const agent = new ScriptedAgent({
    rules: [],
    fallback: [
      { rate_limit: { status: "rejected", resetsAt: 123 } },
      { end: "error_during_execution" },
    ],
  });
  const app = await startRunnerApp({
    database,
    environment: testEnvironment(home),
    agent,
    log: (entry) => {
      entries.push(entry);
    },
  });
  const until = (id: string, predicate: () => boolean) =>
    predicate()
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          const off = app.runtime.subscribe((s) => {
            if (s.conversationId === id && predicate()) {
              off();
              resolve();
            }
          });
        });
  try {
    const ids = await Promise.all(
      ["会話 A", "会話 B"].map(
        async (title) =>
          (
            await app.runtime.start({
              projectId: "p",
              kind: "chat",
              title,
              cwd: home,
              message: "limit",
            })
          )._unsafeUnwrap().conversationId,
      ),
    );
    await Promise.all(
      ids.map((id) => until(id, () => app.runtime.store.get(id)?.runState === "usage_limited")),
    );
    const listenerError = new Error("listener");
    const off = app.runtime.subscribe(() => {
      throw listenerError;
    });
    await Promise.all(ids.map((id) => app.runtime.resume(id, "usage_limit")));
    off();
    await Promise.all(
      ids.map((id) => until(id, () => app.runtime.store.get(id)?.runState === "usage_limited")),
    );
    await Promise.all(
      ids.map((id) => app.runtime.serial(id, () => Promise.reject(new Error("operation")))),
    );
    await Promise.all(ids.map((id) => app.runtime.release(id)));
    agent.open = () => ({
      output: {
        [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error("stream")) }),
      },
      send: () => {},
      stopBackgroundTasks: () => Promise.resolve(),
      interrupt: () => Promise.resolve(),
      close: () => {},
      commands: () => Promise.resolve([]),
      usageWindows: noUsageWindows,
    });
    await Promise.all(
      ids.map((id) => app.runtime.send(id, { text: "retry", images: [], origin: "developer" })),
    );
    await Promise.all(
      ids.map((id) => until(id, () => app.runtime.store.get(id)?.runState === "failed")),
    );
    for (const id of ids) {
      const messages = entries.filter((entry) => entry.conversation_id === id);
      expect([...new Set(messages.map((entry) => entry.message))].sort()).toEqual(
        [
          JSON.stringify({ rate_limit_info: { status: "rejected", resetsAt: 123 } }),
          "番が終わりました: error_during_execution; duration_ms=0",
          "会話が止まりました: usage_limit",
          "会話が止まりました: error",
          "会話の合図の受け手が失敗しました。",
          "会話の操作に失敗しました。",
          "AI の実行に失敗しました。",
        ].sort(),
      );
      expect(
        messages
          .filter((entry) => entry.error)
          .map((entry) => (entry.error instanceof Error ? entry.error.message : entry.error)),
      ).toEqual([
        ...messages.filter((entry) => entry.error === listenerError).map(() => "listener"),
        "operation",
        "stream",
      ]);
    }
    expect(entries.filter((entry) => !entry.conversation_id)).toEqual([]);
  } finally {
    await app.shutdown();
    database.close();
    removeTempHome(home);
  }
});
it.each(["working", "waiting_answer", "waiting_permission", "idle"] as const)(
  "%s のランナーは SIGTERM でAIを停止し未保存出力を残して20秒以内に終わり、次の起動で復旧する",
  async (state) => {
    const home = createTempHome();
    const directories = xdgDirectoriesIn(home);
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const script = join(home, "agent.json");
    writeFileSync(
      script,
      JSON.stringify({ rules: [], fallback: [{ text: "保存済み" }, { hold: true }] }),
    );
    const actionsPath = join(home, "shutdown.jsonl");
    const code = `
    import { createServer } from 'vite';
    import { appendFileSync } from 'node:fs';
    const server = await createServer({ configFile: false, root: process.cwd(), cacheDir: process.env.XDG_STATE_HOME + '/vite-cache-' + process.pid, envDir: false, server: { middlewareMode: true, ws: false, watch: null }, appType: 'custom', optimizeDeps: { entries: [] } });
    const { runnerApp } = await server.ssrLoadModule('/src/runner/main.ts');
    const { AsyncQueue } = await server.ssrLoadModule('/src/shared/async-queue.ts');
    const { initOutput, noUsageWindows, turnEnd } = await server.ssrLoadModule('/src/runner/modules/conversation/adapter/scripted-agent.ts');
    let params;
    const output = new AsyncQueue();
    const action = name => appendFileSync(${JSON.stringify(actionsPath)}, JSON.stringify(name) + '\\n');
    const pendingOutput = { kind: 'assistant_text', uuid: 'pending', text: '終了時まで保存待ち', parentToolUseId: null };
    let flushed = false;
    const flush = () => {
      if (flushed) return;
      flushed = true;
      output.push(pendingOutput);
    };
    runnerApp.runtime.options.agent = {
      open: p => {
        params = p;
        output.push(initOutput(p.sessionId));
        return {
          output,
          send: () => { output.push({ kind: 'assistant_text', uuid: 'ready', text: '保存済み', parentToolUseId: null }); if (${JSON.stringify(state)} === 'idle') output.push(turnEnd('success')); },
          interrupt: async () => { action('interrupt'); flush(); output.push(turnEnd('error_during_execution')); },
          close: () => { action('close'); flush(); output.close(); },
          commands: async () => [],
          usageWindows: noUsageWindows,
        };
      },
      fork: () => { throw new Error('unused'); }, complete: () => { throw new Error('unused'); },
    };
    const created = await runnerApp.runtime.start({ projectId: 'p', kind: 'chat', title: '実行', cwd: process.cwd(), message: 'run' });
    const id = created._unsafeUnwrap().conversationId;
    const ready = () => ${JSON.stringify(state)} === 'idle' ? runnerApp.runtime.store.get(id).runState === 'idle' : runnerApp.runtime.store.events(id).some(e => e.type === 'assistant_text');
    if (!ready()) await new Promise(resolve => { const off = runnerApp.runtime.subscribe(() => { if (ready()) { off(); resolve(); } }); });
    if (${JSON.stringify(state)} === 'waiting_answer') void params.onQuestion({ requestId: 'question', questions: [{ question: '方針', header: '方針', options: [], multi_select: false }] }).catch(() => {});
    if (${JSON.stringify(state)} === 'waiting_permission') void params.onPermission({ requestId: 'permission', toolName: 'Bash', input: {} });
    console.log(JSON.stringify({ready: id}));
  `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "development",
        ...xdgVariablesIn(home),
        MANTRA_AGENT: "fake",
        MANTRA_AGENT_SCRIPT: script,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const lines = createInterface({ input: child.stdout });
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    try {
      const id = await new Promise<string>((resolve, reject) => {
        lines.on("line", (line) => {
          if (line.startsWith('{"ready":')) resolve((JSON.parse(line) as { ready: string }).ready);
        });
        child.once("exit", () => reject(new Error(stderr)));
      });
      const start = performance.now();
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
      expect(performance.now() - start).toBeLessThan(20000);
      const opened = openMigratedDatabase(directories.data);
      expect(
        opened.sqlite
          .prepare("SELECT type FROM conversation_events WHERE conversation_id = ? ORDER BY seq")
          .all(id),
      ).toEqual([
        { type: "user_message" },
        { type: "assistant_text" },
        ...(state === "idle"
          ? [{ type: "turn_end" }]
          : state === "waiting_answer"
            ? [{ type: "question" }]
            : state === "waiting_permission"
              ? [{ type: "permission_request" }]
              : []),
        { type: "assistant_text" },
      ]);
      expect(
        readFileSync(actionsPath, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ).toEqual(state === "idle" ? ["close"] : ["interrupt", "close"]);
      expect(
        opened.sqlite
          .prepare("SELECT payload FROM conversation_events WHERE sdk_uuid = 'pending'")
          .get(),
      ).toEqual({
        payload: JSON.stringify({ text: "終了時まで保存待ち", parent_tool_use_id: null }),
      });
      expect(
        opened.sqlite.prepare("SELECT run_state FROM conversations WHERE id = ?").get(id),
      ).toEqual({ run_state: state });
      opened.close();
      const environment = readEnvironment(
        "runner",
        {
          ...xdgVariablesIn(home),
          MANTRA_AGENT: "fake",
          MANTRA_AGENT_SCRIPT: script,
        },
        home,
        () => true,
      )._unsafeUnwrap();
      const recovered = openMigratedDatabase(directories.data);
      const next = await startRunnerApp({
        database: recovered,
        environment,
        log: () => {},
      });
      try {
        expect(
          recovered.sqlite
            .prepare("SELECT run_state, stop_reason FROM conversations WHERE id = ?")
            .get(id),
        ).toEqual(
          state === "idle"
            ? { run_state: "idle", stop_reason: null }
            : { run_state: "stopped", stop_reason: "restarted" },
        );
        expect(
          recovered.sqlite
            .prepare("SELECT payload FROM conversation_events WHERE type = 'stopped'")
            .all(),
        ).toEqual(
          state === "idle"
            ? []
            : [{ payload: JSON.stringify({ reason: "restarted", previous_run_state: state }) }],
        );
        expect(readFileSync(join(directories.state, "runner/children"), "utf8")).toBe("");
      } finally {
        await next.shutdown();
        recovered.close();
      }
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
      lines.close();
      removeTempHome(home);
    }
  },
  25000,
);
it("台本の text の段の usage を出力トークンの数として知らせ、次の指示を保存すると 0 を知らせる", async () => {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const timers: { at: number; callback: () => void | Promise<void> }[] = [];
  let offset = 0;
  const base = Date.now();
  const clock = {
    now: () => base + offset,
    setTimeout: (callback: () => void | Promise<void>, ms: number) => {
      const timer = { at: offset + ms, callback };
      timers.push(timer);
      return () => {
        if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1);
      };
    },
  };
  const advance = async (ms: number) => {
    offset += ms;
    for (const timer of timers.filter(({ at }) => at <= offset)) {
      timers.splice(timers.indexOf(timer), 1);
      await timer.callback();
    }
  };
  const agent = new ScriptedAgent({
    rules: [{ match: "^待って$", steps: [{ hold: true }] }],
    fallback: [{ text: "了解しました。", usage: 300 }, { end: "success" }],
  });
  const app = await startRunnerApp({
    database,
    environment: testEnvironment(home),
    agent,
    clock,
    log: () => {},
  });
  const tokens: RunnerNotice[] = [];
  app.changes.subscribe((notice) => {
    if (notice.kind === "output_tokens") tokens.push(notice);
  });
  const until = (id: string, predicate: () => boolean) =>
    predicate()
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          const off = app.runtime.subscribe((s) => {
            if (s.conversationId === id && predicate()) {
              off();
              resolve();
            }
          });
        });
  try {
    const id = (
      await app.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "会話",
        cwd: home,
        message: "はじめて",
      })
    )._unsafeUnwrap().conversationId;
    await until(id, () => app.runtime.store.get(id)?.runState === "idle");
    await advance(500);
    expect(tokens).toEqual([
      {
        kind: "output_tokens",
        conversation_id: id,
        tokens: 300,
        decode: { tokens: 300, ms: 0, streaming: false },
      },
    ]);
    await app.runtime.send(id, { text: "待って", images: [], origin: "developer" });
    await advance(500);
    expect(tokens).toEqual([
      {
        kind: "output_tokens",
        conversation_id: id,
        tokens: 300,
        decode: { tokens: 300, ms: 0, streaming: false },
      },
      { kind: "output_tokens", conversation_id: id, tokens: 0, decode: null },
    ]);
  } finally {
    await app.shutdown();
    database.close();
    removeTempHome(home);
  }
});

it("ランナーは操作を受け付ける前に Ollama Cloud の月枠と Fireworks の利用枠だけを消す", async () => {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const keep = { fiveHour: null, sevenDay: { percent: 78, resetsAt: 90 }, observedAt: 1 };
  const insert = database.sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)");
  insert.run("usage.windows", JSON.stringify(keep));
  insert.run("usage.windows.codex", JSON.stringify(keep));
  insert.run(
    "usage.windows.ollama-cloud",
    JSON.stringify({ ...keep, sevenDay: null, monthly: { percent: 27.5, resetsAt: 99 } }),
  );
  insert.run(
    "usage.windows.fireworks",
    JSON.stringify({
      fiveHour: { percent: 2, resetsAt: 100 },
      sevenDay: null,
      monthly: { percent: 43, resetsAt: 200 },
      observedAt: 1,
    }),
  );
  const app = await startRunnerApp({
    database,
    environment: testEnvironment(home),
    agent: new ScriptedAgent({ rules: [] }),
    log: () => {},
  });
  try {
    expect(
      database.sqlite
        .prepare("SELECT key,value FROM settings WHERE key LIKE 'usage.windows%' ORDER BY key")
        .all(),
    ).toEqual([
      { key: "usage.windows", value: JSON.stringify(keep) },
      { key: "usage.windows.codex", value: JSON.stringify(keep) },
    ]);
  } finally {
    await app.shutdown();
    database.close();
    removeTempHome(home);
  }
});

it("起動の後始末で、前の版のハーネスの取得物と改善案の clone を消す", async () => {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const environment = testEnvironment(home);
  const state = environment.directories.state;
  const leftovers = [
    join(state, "harness", "repo.git"),
    join(state, "harness", "versions", "abc"),
    join(state, "improvements", "repos", "harness"),
  ];
  for (const path of leftovers) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "x"), "x");
  }
  const app = await startRunnerApp({
    database,
    environment,
    agent: new ScriptedAgent({ rules: [] }),
    log: () => {},
  });
  try {
    expect(leftovers.map((path) => existsSync(path))).toEqual([false, false, false]);
  } finally {
    await app.shutdown();
    database.close();
    removeTempHome(home);
  }
});

const runnerRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const defaultRunnerRoots = {
  appRoot: runnerRoot,
  appBin: join(runnerRoot, "node_modules", ".bin"),
  repository: runnerRoot,
};

it.each([
  { nodeEnv: "development", ipc: false },
  { nodeEnv: "development", ipc: true },
  { nodeEnv: "production", ipc: false },
])(
  "NODE_ENV=$nodeEnv・IPC=$ipc のランナーには自動の更新を用意しない",
  async ({ nodeEnv, ipc }) => {
    expect(await runnerMainSelfUpdate({ nodeEnv, ipc })).toEqual({
      selfUpdate: false,
      buildOutDir: null,
      runnerRoots: defaultRunnerRoots,
    });
  },
  20_000,
);

it("NODE_ENV=production で親と IPC がつながったランナーには自動の更新を用意する", async () => {
  expect(await runnerMainSelfUpdate({ nodeEnv: "production", ipc: true })).toEqual({
    selfUpdate: true,
    buildOutDir: null,
    runnerRoots: defaultRunnerRoots,
  });
}, 20_000);

it("開発のランナーは起動のときに MANTRA_BUILD_OUT_DIR を消し、prod.mjs の子として渡された process.argv[3] からアプリのルートと node_modules/.bin を求め、MANTRA_APP_REPOSITORY はアプリのリポジトリだけに使う", async () => {
  const customRoot = join(tmpdir(), "mantra-runner-custom-root");
  const otherRepository = join(tmpdir(), "mantra-runner-app-repository");
  expect(
    await runnerMainSelfUpdate({
      nodeEnv: "development",
      ipc: false,
      args: ["runner", customRoot],
      env: {
        MANTRA_BUILD_OUT_DIR: ".mantra-prod/dist",
        MANTRA_APP_REPOSITORY: otherRepository,
      },
    }),
  ).toEqual({
    selfUpdate: false,
    buildOutDir: null,
    runnerRoots: {
      appRoot: customRoot,
      appBin: join(customRoot, "node_modules", ".bin"),
      repository: otherRepository,
    },
  });
}, 20_000);
