import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it, onTestFinished } from "vite-plus/test";

function startProd(port?: string) {
  const root = mkdtempSync(join(tmpdir(), "sukuna-prod-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("./prod.mjs", import.meta.url), join(root, "scripts/prod.mjs"));
  for (const role of ["server", "runner"]) {
    const dir = join(root, "dist", role);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "main.js"),
      `
        const role = "${role}";
        setTimeout(() => process.exit(99), 10000);
        process.once("SIGTERM", () => {
          console.log(role, "stopped");
          process.exit(0);
        });
        process.once("SIGUSR2", () => process.exit(17));
        console.log(role, process.env.NODE_ENV, process.env.PORT, process.pid);
      `,
    );
  }
  const child = spawn(process.execPath, ["scripts/prod.mjs"], {
    cwd: root,
    env: { NODE_ENV: "development", PORT: port },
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
  return { child, closed, nextLine };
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
