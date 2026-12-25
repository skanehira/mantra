import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { runCommand } from "./command";

const spawnGrandchild = `
const { spawn } = require("node:child_process");
const grandchild = spawn(
  process.execPath,
  [
    "-e",
    'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);',
    process.argv[1],
  ],
  { stdio: "ignore" },
);
grandchild.on("exit", () => process.exit(0));
`;

it("中断すると、コマンドが起動した子プロセスも止める", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mantra-command-"));
  const pidFile = join(dir, "grandchild.pid");
  const controller = new AbortController();
  let pid: number | undefined;
  try {
    const running = runCommand(process.execPath, ["-e", spawnGrandchild, pidFile], {
      cwd: dir,
      signal: controller.signal,
    });
    await expect.poll(() => existsSync(pidFile)).toBe(true);
    pid = Number(readFileSync(pidFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    controller.abort();
    const result = await running;
    expect(result.exitCode).not.toBe(0);
    await expect
      .poll(
        () => {
          try {
            process.kill(pid!, 0);
            return false;
          } catch {
            return true;
          }
        },
        { timeout: 5_000 },
      )
      .toBe(true);
  } finally {
    if (pid !== undefined) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
