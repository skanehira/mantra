import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it, onTestFinished } from "vite-plus/test";

type ProdOptions = {
  restore?: string;
  update?: string;
  runnerIgnoresStop?: boolean;
  stopDelayMs?: number;
  env?: Record<string, string>;
  cwd?: string;
};

const restoreThatFinishes = `
  const { readFileSync, writeFileSync } = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  writeFileSync(
    path.join(process.env.MANTRA_TEST_ARGS_DIR, "restore.json"),
    JSON.stringify({ script: process.argv[1], args: process.argv.slice(2) }),
  );
  const alive = ["runner", "server"].filter((role) => {
    try {
      process.kill(Number(readFileSync(role + ".pid", "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  });
  console.log("restore", process.env.NODE_ENV, alive.length === 0 ? "after both stopped" : "while " + alive);
`;
const updateThatSwaps = `
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const root = process.argv[2];
  const base = path.join(root, ".mantra-update");
  const old = path.join(base, "old");
  const dist = path.join(root, ".mantra-prod", "dist");
  fs.writeFileSync(
    path.join(process.env.MANTRA_TEST_ARGS_DIR, "update.json"),
    JSON.stringify(process.argv.slice(2)),
  );
  fs.mkdirSync(old, { recursive: true });
  if (fs.existsSync(dist)) fs.renameSync(dist, path.join(old, "dist"));
  fs.mkdirSync(path.dirname(dist), { recursive: true });
  fs.renameSync(path.join(base, "new", "dist"), dist);
  if (fs.existsSync(path.join(base, "new", "node_modules"))) {
    const modules = path.join(root, "node_modules");
    if (fs.existsSync(modules)) fs.renameSync(modules, path.join(old, "node_modules"));
    fs.renameSync(path.join(base, "new", "node_modules"), modules);
  }
  console.log("update", process.env.MANTRA_UPDATE_FROM, process.env.MANTRA_UPDATE_TARGET);
`;
const stopping = "復元のために画面のサーバーとランナーを止めます。";
const waiting = "復元の処理が終わるのを待ってから終わります。";
const shortRestoreKillMs = "1500";

function startProd(port?: string, options: ProdOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "mantra-prod-"));
  const argsDir = join(root, "args");
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  mkdirSync(argsDir);
  copyFileSync(new URL("./prod.mjs", import.meta.url), join(root, "scripts/prod.mjs"));
  const dist = join(root, ".mantra-prod", "dist");
  for (const role of ["server", "runner"]) {
    const dir = join(dist, role);
    mkdirSync(dir, { recursive: true });
    const ignoresStop = role === "runner" && options.runnerIgnoresStop === true;
    const stopWait =
      options.stopDelayMs === undefined
        ? ""
        : `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${options.stopDelayMs});`;
    writeFileSync(
      join(dir, "main.js"),
      `
        const role = "${role}";
        const build = "old";
        const fs = process.getBuiltinModule("node:fs");
        const path = process.getBuiltinModule("node:path");
        const root = process.argv[3] ?? process.cwd();
        fs.writeFileSync(
          path.join(process.env.MANTRA_TEST_ARGS_DIR, role + ".json"),
          JSON.stringify(process.argv.slice(2)),
        );
        process.on("error", () => {});
        if (fs.existsSync(path.join(root, "fail-start"))) {
          console.log(role, "exited before ready");
          process.exit(1);
        }
        setTimeout(() => process.exit(99), 10000);
        let requestedAt;
        process.on("message", (message) => {
          if (process.env.MANTRA_TEST_LOG_MESSAGES === "1" && message?.type)
            console.log(role, "message", message.type);
        });
        process.once("SIGTERM", () => {
          ${stopWait}
          if (requestedAt !== undefined) fs.writeFileSync(path.join(root, role + ".waited"), String(Date.now() - requestedAt));
          console.log(role, ${ignoresStop ? '"ignored"' : '"stopped"'});
          ${ignoresStop ? "" : "process.exit(0);"}
        });
        process.once("SIGUSR2", () => process.exit(17));
        process.once("SIGHUP", () => {
          requestedAt = Date.now();
          if (role === "runner") {
            process.send({ type: "update", from: "1".repeat(40), target: "2".repeat(40) });
            return;
          }
          process.send({ type: "restore" });
          process.send({ type: "restore" });
        });
        if (role === "runner" && process.env.MANTRA_TEST_UPDATE_AFTER_MS)
          setTimeout(
            () => process.send({ type: "update", from: "1".repeat(40), target: "2".repeat(40) }),
            Number(process.env.MANTRA_TEST_UPDATE_AFTER_MS),
          );
        if (role === "server" && process.env.MANTRA_TEST_RESTORE_AFTER_MS)
          setTimeout(() => process.send({ type: "restore" }), Number(process.env.MANTRA_TEST_RESTORE_AFTER_MS));
        if (role === "server" && fs.existsSync(path.join(root, "after-update")))
          setTimeout(() => process.send({ type: "restore" }), 50);
        fs.writeFileSync(path.join(root, role + ".pid"), String(process.pid));
        console.log(role, process.env.NODE_ENV, process.env.PORT, process.pid);
        const readyDelay = Number(process.env.MANTRA_TEST_READY_DELAY_MS ?? 0);
        const sendReady = () => {
          if (process.connected) process.send({ type: "ready" }, () => {});
        };
        if (readyDelay > 0) setTimeout(sendReady, readyDelay);
        else sendReady();
      `,
    );
  }
  writeFileSync(join(dist, "server", "restore.js"), options.restore ?? restoreThatFinishes);
  writeFileSync(join(dist, "server", "update.js"), options.update ?? updateThatSwaps);
  const child = spawn(process.execPath, [join(root, "scripts", "prod.mjs")], {
    cwd: options.cwd ?? root,
    env: {
      NODE_ENV: "development",
      PORT: port,
      MANTRA_RESTORE_DELAY_MS: "50",
      XDG_STATE_HOME: join(root, "state"),
      MANTRA_TEST_ARGS_DIR: argsDir,
      ...options.env,
    },
    stdio: ["ignore", "pipe", "inherit"],
    detached: true,
  });
  const closed = once(child, "close");
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function nextLine() {
    const line = await lines.next();
    if (line.done) throw new Error("起動・停止の通知を受け取る前に prod が終了しました");
    return line.value;
  }
  return { root, realRoot: realpathSync(root), argsDir, child, closed, nextLine };
}

it.each(["SIGTERM", "SIGINT", "SIGKILL"] as const)(
  "prod は本番設定で両方を起動し、グループに %s が届くと両方の終了処理が完了する",
  async (signal) => {
    const { realRoot, argsDir, child, closed, nextLine } = startProd();
    expect([await nextLine(), await nextLine()]).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^runner production 5173 \d+$/),
        expect.stringMatching(/^server production 5173 \d+$/),
      ]),
    );
    expect(JSON.parse(readFileSync(join(argsDir, "server.json"), "utf8"))).toEqual([
      "server",
      realRoot,
    ]);
    expect(JSON.parse(readFileSync(join(argsDir, "runner.json"), "utf8"))).toEqual([
      "runner",
      realRoot,
    ]);
    process.kill(-child.pid!, signal);
    expect(new Set([await nextLine(), await nextLine()])).toEqual(
      new Set(["runner stopped", "server stopped"]),
    );
    expect(await closed).toEqual(signal === "SIGKILL" ? [null, "SIGKILL"] : [0, null]);
  },
);

it.each([
  ["server", "SIGUSR2", "runner", 17],
  ["runner", "SIGKILL", "server", 1],
] as const)(
  "prod は指定したポートを使い、%s が %s で異常終了すると %s を止めて失敗を返す",
  async (role, signal, sibling, code) => {
    const { closed, nextLine } = startProd("5190");
    const started = [await nextLine(), await nextLine()];
    const target = started.find((line) => line.startsWith(`${role} production 5190 `));
    expect(target).toBeDefined();
    process.kill(Number(target!.split(" ").at(-1)), signal);
    expect(await nextLine()).toBe(`${sibling} stopped`);
    expect(await closed).toEqual([code, null]);
  },
);

function pidOf(lines: string[], role: "server" | "runner") {
  const line = lines.find((started) => started.startsWith(`${role} production 5173 `));
  if (line === undefined) throw new Error(`${role} の起動の行がありません: ${lines.join(" / ")}`);
  return Number(line.split(" ").at(-1));
}

const started = [
  expect.stringMatching(/^runner production 5173 \d+$/),
  expect.stringMatching(/^server production 5173 \d+$/),
];

it("画面のサーバーから復元を依頼されると、待ってから 2 つを止め、復元の処理を動かし、終わると 2 つを起動し直す", async () => {
  const { root, realRoot, argsDir, child, closed, nextLine } = startProd(undefined, {
    env: { MANTRA_RESTORE_DELAY_MS: "200" },
  });
  let current = [await nextLine(), await nextLine()];

  for (let round = 0; round < 2; round += 1) {
    process.kill(pidOf(current, "server"), "SIGHUP");
    expect(await nextLine()).toBe(stopping);
    expect(new Set([await nextLine(), await nextLine()])).toEqual(
      new Set(["runner stopped", "server stopped"]),
    );
    expect(Number(readFileSync(join(root, "server.waited"), "utf8"))).toBeGreaterThanOrEqual(190);
    expect(await nextLine()).toBe("restore production after both stopped");
    expect(JSON.parse(readFileSync(join(argsDir, "restore.json"), "utf8"))).toEqual({
      script: join(realRoot, ".mantra-prod", "dist", "server", "restore.js"),
      args: [],
    });
    current = [await nextLine(), await nextLine()];
    expect(current).toEqual(expect.arrayContaining(started));
  }
  process.kill(-child.pid!, "SIGTERM");
  expect(new Set([await nextLine(), await nextLine()])).toEqual(
    new Set(["runner stopped", "server stopped"]),
  );
  expect(await closed).toEqual([0, null]);
});

it("2 つの子の停止が遅くても、両方が止まってから復元の処理を動かす", async () => {
  const { child, closed, nextLine } = startProd(undefined, { stopDelayMs: 500 });
  const first = [await nextLine(), await nextLine()];

  process.kill(pidOf(first, "server"), "SIGHUP");

  expect(await nextLine()).toBe(stopping);
  expect(new Set([await nextLine(), await nextLine()])).toEqual(
    new Set(["runner stopped", "server stopped"]),
  );
  expect(await nextLine()).toBe("restore production after both stopped");
  expect([await nextLine(), await nextLine()]).toEqual(expect.arrayContaining(started));
  process.kill(-child.pid!, "SIGTERM");
  expect(new Set([await nextLine(), await nextLine()])).toEqual(
    new Set(["runner stopped", "server stopped"]),
  );
  expect(await closed).toEqual([0, null]);
});

it("復元で止めるよう伝えても終わらない子は、同じ起動の中の何回目の復元でも、上限の時間がたつと SIGKILL で止めてから復元の処理を動かす", async () => {
  const { child, closed, nextLine } = startProd(undefined, {
    runnerIgnoresStop: true,
    env: { MANTRA_RESTORE_KILL_MS: shortRestoreKillMs },
  });
  let current = [await nextLine(), await nextLine()];

  for (let round = 0; round < 2; round += 1) {
    process.kill(pidOf(current, "server"), "SIGHUP");
    expect(await nextLine()).toBe(stopping);
    expect(new Set([await nextLine(), await nextLine()])).toEqual(
      new Set(["runner ignored", "server stopped"]),
    );
    expect(await nextLine()).toBe("restore production after both stopped");
    current = [await nextLine(), await nextLine()];
    expect(current).toEqual(expect.arrayContaining(started));
  }
  process.kill(-child.pid!, "SIGTERM");
  expect(new Set([await nextLine(), await nextLine()])).toEqual(
    new Set(["runner ignored", "server stopped"]),
  );
  process.kill(pidOf(current, "runner"), "SIGKILL");
  expect(await closed).toEqual([0, null]);
}, 10_000);

it("復元の処理が失敗で終わっても、2 つを起動し直す", async () => {
  const { child, closed, nextLine } = startProd(undefined, {
    restore: `${restoreThatFinishes}\nprocess.exitCode = 1;`,
  });
  const first = [await nextLine(), await nextLine()];

  process.kill(pidOf(first, "server"), "SIGHUP");

  expect(await nextLine()).toBe(stopping);
  expect(new Set([await nextLine(), await nextLine()])).toEqual(
    new Set(["runner stopped", "server stopped"]),
  );
  expect(await nextLine()).toBe("restore production after both stopped");
  expect([await nextLine(), await nextLine()]).toEqual(expect.arrayContaining(started));
  process.kill(-child.pid!, "SIGTERM");
  expect(new Set([await nextLine(), await nextLine()])).toEqual(
    new Set(["runner stopped", "server stopped"]),
  );
  expect(await closed).toEqual([0, null]);
});

it("復元の処理が動いているあいだに停止の合図を受けると、復元の処理は止めずに待ち、2 つを起動し直さずに終わる", async () => {
  const { child, closed, nextLine } = startProd(undefined, {
    restore: `
      const exit = setTimeout(() => process.exit(99), 10000);
      process.once("SIGHUP", () => {
        console.log("restore done");
        clearTimeout(exit);
      });
      console.log("restore", process.pid);
    `,
  });
  const first = [await nextLine(), await nextLine()];
  process.kill(pidOf(first, "server"), "SIGHUP");
  expect([await nextLine(), await nextLine(), await nextLine()]).toContain(stopping);
  const restore = Number((await nextLine()).split(" ").at(-1));

  process.kill(-child.pid!, "SIGTERM");

  expect(await nextLine()).toBe(waiting);
  process.kill(restore, "SIGHUP");
  expect(await nextLine()).toBe("restore done");
  expect(await closed).toEqual([0, null]);
  await expect(nextLine()).rejects.toThrow("prod が終了しました");
});

it("復元のために止める前の待ちのあいだに停止の合図を受けると、待たずに 2 つを止め、終わらない子を上限の時間で SIGKILL し、復元の処理を動かさずに終わる", async () => {
  const { child, closed, nextLine } = startProd(undefined, {
    runnerIgnoresStop: true,
    env: { MANTRA_RESTORE_DELAY_MS: "60000", MANTRA_RESTORE_KILL_MS: shortRestoreKillMs },
  });
  const first = [await nextLine(), await nextLine()];
  process.kill(pidOf(first, "server"), "SIGHUP");
  expect(await nextLine()).toBe(stopping);

  process.kill(-child.pid!, "SIGTERM");

  expect(new Set([await nextLine(), await nextLine()])).toEqual(
    new Set(["runner ignored", "server stopped"]),
  );
  expect(await closed).toEqual([0, null]);
  await expect(nextLine()).rejects.toThrow("prod が終了しました");
});

async function nextMatching(nextLine: () => Promise<string>, pattern: RegExp | string) {
  let buffer = lineBuffers.get(nextLine);
  if (!buffer) {
    buffer = [];
    lineBuffers.set(nextLine, buffer);
  }
  for (;;) {
    const index = buffer.findIndex((line) =>
      typeof pattern === "string" ? line === pattern : pattern.test(line),
    );
    if (index >= 0) return buffer.splice(index, 1)[0]!;
    buffer.push(await nextLine());
  }
}
const lineBuffers = new WeakMap<() => Promise<string>, string[]>();

function writeNewBuild(
  root: string,
  options: { runnerCleansUp?: boolean; serverFails?: boolean } = {},
) {
  const script = (role: "server" | "runner") => `
    const role = "${role}";
    const build = "new";
    const fs = process.getBuiltinModule("node:fs");
    const path = process.getBuiltinModule("node:path");
    const root = process.argv[3] ?? process.cwd();
    fs.writeFileSync(
      path.join(process.env.MANTRA_TEST_ARGS_DIR, role + ".json"),
      JSON.stringify(process.argv.slice(2)),
    );
    process.on("error", () => {});
    if (fs.existsSync(path.join(root, "fail-start"))) {
      console.log(role, "exited before ready");
      process.exit(1);
    }
    if (role === "server" && ${JSON.stringify(options.serverFails === true)} && fs.existsSync(path.join(root, "fail-server"))) {
      console.log(role, "exited before ready");
      process.exit(1);
    }
    if (role === "runner" && ${JSON.stringify(options.runnerCleansUp === true)}) {
      fs.rmSync(path.join(root, ".mantra-update", "worktree"), { recursive: true, force: true });
      fs.rmSync(path.join(root, ".mantra-update", "new"), { recursive: true, force: true });
    }
    setTimeout(() => process.exit(99), 10000);
    process.on("message", (message) => {
      if (process.env.MANTRA_TEST_LOG_MESSAGES === "1" && message?.type)
        console.log(role, "message", message.type);
    });
    process.once("SIGTERM", () => {
      console.log(role, "new stopped");
      process.exit(0);
    });
    process.once("disconnect", () => process.kill(process.pid, "SIGTERM"));
    if (role === "server" && fs.existsSync(path.join(root, "after-update")))
      setTimeout(() => process.send({ type: "restore" }), 50);
    console.log(role, "new", process.env.NODE_ENV, process.env.PORT, process.pid);
    const readyDelay = Number(process.env.MANTRA_TEST_READY_DELAY_MS ?? 0);
    const sendReady = () => {
      if (process.connected) process.send({ type: "ready" }, () => {});
    };
    if (readyDelay > 0) setTimeout(sendReady, readyDelay);
    else sendReady();
  `;
  mkdirSync(join(root, ".mantra-update", "new", "dist", "server"), { recursive: true });
  mkdirSync(join(root, ".mantra-update", "new", "dist", "runner"), { recursive: true });
  writeFileSync(join(root, ".mantra-update", "new", "dist", "server", "main.js"), script("server"));
  writeFileSync(join(root, ".mantra-update", "new", "dist", "runner", "main.js"), script("runner"));
  mkdirSync(join(root, ".mantra-update", "new", "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(root, ".mantra-update", "new", "node_modules", "pkg", "index.js"), "new");
  mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(root, "node_modules", "pkg", "index.js"), "old");
}

it("ランナーから更新を依頼されると、2 つを止めて切り替えの処理を動かし、.mantra-prod/dist を入れ替えて起動し直し、両方が ready を返したら古いものを消す", async () => {
  const { root, realRoot, argsDir, child, closed, nextLine } = startProd(undefined, {
    env: { MANTRA_TEST_READY_DELAY_MS: "400", MANTRA_TEST_LOG_MESSAGES: "1" },
  });
  const current = [await nextLine(), await nextLine()];
  writeNewBuild(root);
  mkdirSync(join(root, "dist", "server"), { recursive: true });
  writeFileSync(join(root, "dist", "server", "main.js"), "main");
  mkdirSync(join(root, "state", "mantra"), { recursive: true });
  writeFileSync(join(root, "state", "mantra", "update-result.json"), "{}");
  process.kill(pidOf(current, "runner"), "SIGHUP");

  expect(await nextMatching(nextLine, "更新のために画面のサーバーとランナーを止めます。")).toBe(
    "更新のために画面のサーバーとランナーを止めます。",
  );
  expect(
    new Set([
      await nextMatching(nextLine, / (?:stopped|ignored)$/),
      await nextMatching(nextLine, / (?:stopped|ignored)$/),
    ]),
  ).toEqual(new Set(["runner stopped", "server stopped"]));
  expect(await nextMatching(nextLine, /^update /)).toBe(
    `update ${"1".repeat(40)} ${"2".repeat(40)}`,
  );
  expect(JSON.parse(readFileSync(join(argsDir, "update.json"), "utf8"))).toEqual([realRoot]);
  expect(await nextMatching(nextLine, /^runner new /)).toMatch(/^runner new production 5173 \d+$/);
  expect(await nextMatching(nextLine, /^server new /)).toMatch(/^server new production 5173 \d+$/);
  expect(
    readFileSync(join(root, ".mantra-update", "old", "dist", "server", "main.js"), "utf8"),
  ).toContain('const build = "old"');
  expect(readFileSync(join(root, ".mantra-prod", "dist", "server", "main.js"), "utf8")).toContain(
    'const build = "new"',
  );
  expect(readFileSync(join(root, "dist", "server", "main.js"), "utf8")).toBe("main");
  expect(readFileSync(join(root, "node_modules", "pkg", "index.js"), "utf8")).toBe("new");
  expect(await nextMatching(nextLine, "更新を終えました。")).toBe("更新を終えました。");
  expect(existsSync(join(root, ".mantra-update", "old"))).toBe(false);
  expect(existsSync(join(root, "state", "mantra", "update-result.json"))).toBe(false);

  process.kill(-child.pid!, "SIGTERM");
  expect(
    new Set([
      await nextMatching(nextLine, / new stopped$/),
      await nextMatching(nextLine, / new stopped$/),
    ]),
  ).toEqual(new Set(["runner new stopped", "server new stopped"]));
  expect(await closed).toEqual([0, null]);
});

it("切り替えの処理が失敗したら古い版で起動し直し、update-result.json を残す", async () => {
  const update = `
    const fs = process.getBuiltinModule("node:fs");
    const path = process.getBuiltinModule("node:path");
    const state = path.join(process.env.XDG_STATE_HOME, "mantra");
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(
      path.join(state, "update-result.json"),
      JSON.stringify({
        target: process.env.MANTRA_UPDATE_TARGET,
        from: process.env.MANTRA_UPDATE_FROM,
        at: 1,
        reason: "failed",
      }),
    );
    console.log("update failed");
    process.exitCode = 1;
  `;
  const { root, child, closed, nextLine } = startProd(undefined, { update });
  const current = [await nextLine(), await nextLine()];
  process.kill(pidOf(current, "runner"), "SIGHUP");

  expect(await nextMatching(nextLine, "update failed")).toBe("update failed");
  expect(await nextMatching(nextLine, /^runner production 5173 \d+$/)).toBeDefined();
  expect(await nextMatching(nextLine, /^server production 5173 \d+$/)).toBeDefined();
  expect(await nextMatching(nextLine, "更新を終えました。")).toBe("更新を終えました。");
  expect(existsSync(join(root, "state", "mantra", "update-result.json"))).toBe(true);

  process.kill(-child.pid!, "SIGTERM");
  expect(
    new Set([await nextMatching(nextLine, / stopped$/), await nextMatching(nextLine, / stopped$/)]),
  ).toEqual(new Set(["runner stopped", "server stopped"]));
  expect(await closed).toEqual([0, null]);
});

it("起動の知らせの前に子が終わったら古いものを残して失敗で終わる", async () => {
  const update = `
    const fs = process.getBuiltinModule("node:fs");
    const path = process.getBuiltinModule("node:path");
    const root = process.argv[2];
    const old = path.join(root, ".mantra-update", "old");
    fs.mkdirSync(path.join(old, "dist"), { recursive: true });
    fs.writeFileSync(path.join(old, "dist", "marker.txt"), "old");
    fs.writeFileSync(path.join(root, "fail-start"), "1");
    console.log("update prepared");
  `;
  const { root, realRoot, closed, nextLine } = startProd(undefined, { update });
  const current = [await nextLine(), await nextLine()];
  process.kill(pidOf(current, "runner"), "SIGHUP");

  expect(await nextMatching(nextLine, "update prepared")).toBe("update prepared");
  const oldLine = await nextMatching(
    nextLine,
    /古い版は .*\.mantra-update\/old\/dist と .*\.mantra-update\/old\/node_modules に残っています。/,
  );
  expect(oldLine).toContain(join(realRoot, ".mantra-update", "old", "dist"));
  expect(await closed).toEqual([1, null]);
  expect(existsSync(join(root, ".mantra-update", "old", "dist", "marker.txt"))).toBe(true);
});

it("新しい版のランナーが起動の後始末を済ませたあとに画面のサーバーが起動の知らせの前に終わったら、古いものを残して失敗で終わる", async () => {
  const update = `
    const fs = process.getBuiltinModule("node:fs");
    const path = process.getBuiltinModule("node:path");
    const root = process.argv[2];
    const base = path.join(root, ".mantra-update");
    const old = path.join(base, "old");
    const dist = path.join(root, ".mantra-prod", "dist");
    fs.mkdirSync(old, { recursive: true });
    if (fs.existsSync(dist)) fs.renameSync(dist, path.join(old, "dist"));
    fs.mkdirSync(path.dirname(dist), { recursive: true });
    fs.renameSync(path.join(base, "new", "dist"), dist);
    fs.mkdirSync(path.join(base, "worktree"), { recursive: true });
    fs.writeFileSync(path.join(base, "worktree", "marker.txt"), "leftover");
    console.log("update swapped");
  `;
  const { root, realRoot, closed, nextLine } = startProd(undefined, { update });
  const current = [await nextLine(), await nextLine()];
  writeNewBuild(root, { runnerCleansUp: true, serverFails: true });
  writeFileSync(join(root, "fail-server"), "1");
  process.kill(pidOf(current, "runner"), "SIGHUP");

  expect(await nextMatching(nextLine, "update swapped")).toBe("update swapped");
  expect(await nextMatching(nextLine, /^runner new production 5173 \d+$/)).toBeDefined();
  const failure = await nextMatching(
    nextLine,
    /古い版は .*\.mantra-update\/old\/dist と .*\.mantra-update\/old\/node_modules に残っています。/,
  );
  expect(failure).toContain(join(realRoot, ".mantra-update", "old", "dist"));
  expect(await closed).toEqual([1, null]);
  expect(existsSync(join(root, ".mantra-update", "old", "dist", "server", "main.js"))).toBe(true);
  expect(existsSync(join(root, ".mantra-update", "worktree"))).toBe(false);
  expect(existsSync(join(root, ".mantra-update", "new"))).toBe(false);
});

it("更新の途中に来た復元の依頼には restore-denied を返し、restore.json を残さない", async () => {
  const update = `
    const fs = process.getBuiltinModule("node:fs");
    const path = process.getBuiltinModule("node:path");
    const root = process.argv[2];
    const base = path.join(root, ".mantra-update");
    const old = path.join(base, "old");
    const dist = path.join(root, ".mantra-prod", "dist");
    fs.mkdirSync(old, { recursive: true });
    if (fs.existsSync(dist)) fs.renameSync(dist, path.join(old, "dist"));
    fs.mkdirSync(path.dirname(dist), { recursive: true });
    fs.renameSync(path.join(base, "new", "dist"), dist);
    fs.writeFileSync(path.join(root, "after-update"), "1");
    console.log("update swapped");
  `;
  const { root, child, closed, nextLine } = startProd(undefined, {
    update,
    env: { MANTRA_TEST_READY_DELAY_MS: "500", MANTRA_TEST_LOG_MESSAGES: "1" },
  });
  const current = [await nextLine(), await nextLine()];
  writeNewBuild(root);
  process.kill(pidOf(current, "runner"), "SIGHUP");

  expect(await nextMatching(nextLine, "server message restore-denied")).toBe(
    "server message restore-denied",
  );
  expect(await nextMatching(nextLine, "更新を終えました。")).toBe("更新を終えました。");
  expect(existsSync(join(root, "state", "mantra", "restore.json"))).toBe(false);
  expect(existsSync(join(root, ".mantra-update", "old"))).toBe(false);

  process.kill(-child.pid!, "SIGTERM");
  expect(
    new Set([
      await nextMatching(nextLine, / new stopped$/),
      await nextMatching(nextLine, / new stopped$/),
    ]),
  ).toEqual(new Set(["runner new stopped", "server new stopped"]));
  expect(await closed).toEqual([0, null]);
});

it("復元のために止めているあいだに来た更新の依頼は断り、復元を続ける", async () => {
  const { child, closed, nextLine } = startProd(undefined, {
    env: {
      MANTRA_RESTORE_DELAY_MS: "1000",
      MANTRA_TEST_LOG_MESSAGES: "1",
      MANTRA_TEST_RESTORE_AFTER_MS: "50",
      MANTRA_TEST_UPDATE_AFTER_MS: "200",
    },
  });
  const current = [await nextLine(), await nextLine()];

  expect(await nextMatching(nextLine, stopping)).toBe(stopping);
  expect(await nextMatching(nextLine, "runner message update-denied")).toBe(
    "runner message update-denied",
  );
  expect(
    new Set([await nextMatching(nextLine, / stopped$/), await nextMatching(nextLine, / stopped$/)]),
  ).toEqual(new Set(["runner stopped", "server stopped"]));
  expect(await nextMatching(nextLine, "restore production after both stopped")).toBe(
    "restore production after both stopped",
  );
  expect(await nextMatching(nextLine, /^runner production /)).toBeDefined();
  expect(await nextMatching(nextLine, /^server production /)).toBeDefined();
  expect(current).toHaveLength(2);
  process.kill(-child.pid!, "SIGTERM");
  expect(
    new Set([await nextMatching(nextLine, / stopped$/), await nextMatching(nextLine, / stopped$/)]),
  ).toEqual(new Set(["runner stopped", "server stopped"]));
  expect(await closed).toEqual([0, null]);
});

it("更新で 2 つを止めているあいだに停止の合図を受けると、入れ替えずに終わる", async () => {
  const { child, closed, nextLine } = startProd(undefined, {
    runnerIgnoresStop: true,
    env: { MANTRA_RESTORE_KILL_MS: "300" },
  });
  const current = [await nextLine(), await nextLine()];
  process.kill(pidOf(current, "runner"), "SIGHUP");

  expect(await nextMatching(nextLine, "更新のために画面のサーバーとランナーを止めます。")).toBe(
    "更新のために画面のサーバーとランナーを止めます。",
  );
  expect(await nextMatching(nextLine, "server stopped")).toBe("server stopped");
  process.kill(-child.pid!, "SIGTERM");
  expect(await nextMatching(nextLine, "runner ignored")).toBe("runner ignored");
  expect(await closed).toEqual([0, null]);
  await expect(nextLine()).rejects.toThrow("prod が終了しました");
});

it("切り替えているあいだに停止の合図を受けると、切り替えを済ませてから起動し直さずに終わる", async () => {
  const update = `
    const exit = setTimeout(() => process.exit(99), 10000);
    process.once("SIGHUP", () => {
      console.log("update done");
      clearTimeout(exit);
    });
    console.log("update", process.pid);
  `;
  const { child, closed, nextLine } = startProd(undefined, { update });
  const current = [await nextLine(), await nextLine()];
  process.kill(pidOf(current, "runner"), "SIGHUP");

  const updatePid = Number((await nextMatching(nextLine, /^update \d+$/)).split(" ").at(-1));
  process.kill(-child.pid!, "SIGTERM");
  expect(await nextMatching(nextLine, "切り替えが済むのを待ってから終わります。")).toBe(
    "切り替えが済むのを待ってから終わります。",
  );
  process.kill(updatePid, "SIGHUP");
  expect(await nextMatching(nextLine, "update done")).toBe("update done");
  expect(await closed).toEqual([0, null]);
  await expect(nextLine()).rejects.toThrow("prod が終了しました");
});

it("cwd をリポジトリのルート以外にして起動しても、子と更新の切り替えの処理には求めたリポジトリのルートが渡り、起動の知らせのあとに .mantra-update/old を消す", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "mantra-prod-cwd-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const { root, realRoot, argsDir, child, closed, nextLine } = startProd(undefined, {
    cwd,
    env: { MANTRA_TEST_READY_DELAY_MS: "400" },
  });
  const current = [await nextLine(), await nextLine()];
  expect(JSON.parse(readFileSync(join(argsDir, "server.json"), "utf8"))).toEqual([
    "server",
    realRoot,
  ]);
  expect(JSON.parse(readFileSync(join(argsDir, "runner.json"), "utf8"))).toEqual([
    "runner",
    realRoot,
  ]);
  writeNewBuild(root);
  process.kill(pidOf(current, "runner"), "SIGHUP");

  expect(await nextMatching(nextLine, "更新のために画面のサーバーとランナーを止めます。")).toBe(
    "更新のために画面のサーバーとランナーを止めます。",
  );
  expect(
    new Set([
      await nextMatching(nextLine, / (?:stopped|ignored)$/),
      await nextMatching(nextLine, / (?:stopped|ignored)$/),
    ]),
  ).toEqual(new Set(["runner stopped", "server stopped"]));
  expect(await nextMatching(nextLine, /^update /)).toBe(
    `update ${"1".repeat(40)} ${"2".repeat(40)}`,
  );
  expect(JSON.parse(readFileSync(join(argsDir, "update.json"), "utf8"))).toEqual([realRoot]);
  expect(await nextMatching(nextLine, /^runner new /)).toMatch(/^runner new production 5173 \d+$/);
  expect(await nextMatching(nextLine, /^server new /)).toMatch(/^server new production 5173 \d+$/);
  expect(readFileSync(join(root, ".mantra-prod", "dist", "server", "main.js"), "utf8")).toContain(
    'const build = "new"',
  );
  expect(await nextMatching(nextLine, "更新を終えました。")).toBe("更新を終えました。");
  expect(existsSync(join(root, ".mantra-update", "old"))).toBe(false);
  expect(existsSync(join(cwd, ".mantra-update", "old"))).toBe(false);

  process.kill(-child.pid!, "SIGTERM");
  expect(
    new Set([
      await nextMatching(nextLine, / new stopped$/),
      await nextMatching(nextLine, / new stopped$/),
    ]),
  ).toEqual(new Set(["runner new stopped", "server new stopped"]));
  expect(await closed).toEqual([0, null]);
});

it("cwd をリポジトリのルート以外にして起動し、新しい版の起動に失敗したときは求めたリポジトリのルートの古い版の場所を表示する", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "mantra-prod-cwd-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const update = `
    const fs = process.getBuiltinModule("node:fs");
    const path = process.getBuiltinModule("node:path");
    const root = process.argv[2];
    const old = path.join(root, ".mantra-update", "old");
    fs.mkdirSync(path.join(old, "dist"), { recursive: true });
    fs.writeFileSync(path.join(old, "dist", "marker.txt"), "old");
    fs.writeFileSync(path.join(root, "fail-start"), "1");
    console.log("update prepared");
  `;
  const { root, realRoot, closed, nextLine } = startProd(undefined, { cwd, update });
  const current = [await nextLine(), await nextLine()];
  process.kill(pidOf(current, "runner"), "SIGHUP");

  expect(await nextMatching(nextLine, "update prepared")).toBe("update prepared");
  const oldLine = await nextMatching(
    nextLine,
    /古い版は .*\.mantra-update\/old\/dist と .*\.mantra-update\/old\/node_modules に残っています。/,
  );
  expect(oldLine).toContain(join(realRoot, ".mantra-update", "old", "dist"));
  expect(await closed).toEqual([1, null]);
  expect(existsSync(join(root, ".mantra-update", "old", "dist", "marker.txt"))).toBe(true);
});

it("package.json の prod は MANTRA_BUILD_OUT_DIR=.mantra-prod/dist を付けて vp build を呼ぶ", () => {
  const packageJson = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as {
    scripts: { prod: string };
  };
  expect(packageJson.scripts.prod).toBe(
    "MANTRA_BUILD_OUT_DIR=.mantra-prod/dist vp build && node scripts/prod.mjs",
  );
});
