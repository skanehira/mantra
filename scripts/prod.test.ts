import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it, onTestFinished } from "vite-plus/test";

type ProdOptions = {
  restore?: string;
  runnerIgnoresStop?: boolean;
  stopDelayMs?: number;
  env?: Record<string, string>;
};

const restoreThatFinishes = `
  const { readFileSync } = process.getBuiltinModule("node:fs");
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
const stopping = "復元のために画面のサーバーとランナーを止めます。";
const waiting = "復元の処理が終わるのを待ってから終わります。";
const shortRestoreKillMs = "1500";

function startProd(port?: string, options: ProdOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "mantra-prod-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("./prod.mjs", import.meta.url), join(root, "scripts/prod.mjs"));
  for (const role of ["server", "runner"]) {
    const dir = join(root, "dist", role);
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
        setTimeout(() => process.exit(99), 10000);
        const fs = process.getBuiltinModule("node:fs");
        let requestedAt;
        process.once("SIGTERM", () => {
          ${stopWait}
          if (requestedAt !== undefined) fs.writeFileSync(role + ".waited", String(Date.now() - requestedAt));
          console.log(role, ${ignoresStop ? '"ignored"' : '"stopped"'});
          ${ignoresStop ? "" : "process.exit(0);"}
        });
        process.once("SIGUSR2", () => process.exit(17));
        process.once("SIGHUP", () => {
          requestedAt = Date.now();
          process.send({ type: "restore" });
          process.send({ type: "restore" });
        });
        fs.writeFileSync(role + ".pid", String(process.pid));
        console.log(role, process.env.NODE_ENV, process.env.PORT, process.pid);
      `,
    );
  }
  writeFileSync(join(root, "dist", "server", "restore.js"), options.restore ?? restoreThatFinishes);
  const child = spawn(process.execPath, ["scripts/prod.mjs"], {
    cwd: root,
    env: {
      NODE_ENV: "development",
      PORT: port,
      MANTRA_RESTORE_DELAY_MS: "50",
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
  return { root, child, closed, nextLine };
}

it.each(["SIGTERM", "SIGINT", "SIGKILL"] as const)(
  "prod は本番設定で両方を起動し、グループに %s が届くと両方の終了処理が完了する",
  async (signal) => {
    const { child, closed, nextLine } = startProd();
    expect([await nextLine(), await nextLine()]).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^runner production 5173 \d+$/),
        expect.stringMatching(/^server production 5173 \d+$/),
      ]),
    );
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
  const { root, child, closed, nextLine } = startProd(undefined, {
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
