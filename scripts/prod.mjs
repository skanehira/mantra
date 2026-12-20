import { fork, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const role = process.argv[2];
if (role === "server" || role === "runner") {
  if (!process.connected) process.exit(1);
  process.once("disconnect", () => process.kill(process.pid, "SIGTERM"));
  await import(`../dist/${role}/main.js`);
} else {
  const env = { ...process.env, NODE_ENV: "production", PORT: process.env.PORT ?? "5173" };
  const restoreDelayMs = Number(process.env.MANTRA_RESTORE_DELAY_MS ?? 2_000);
  const restoreKillMs = Number(process.env.MANTRA_RESTORE_KILL_MS ?? 20_000);
  let phase = "running";
  let children = [];
  let delayTimer;
  let killTimer;

  const ended = (child) => child.exitCode !== null || child.signalCode !== null;

  function start() {
    children = ["runner", "server"].map((name) => {
      // ghost や端末からグループ全体に届く停止シグナルを子に二重に送らない。
      const child = fork(new URL(import.meta.url), [name], { detached: true, env });
      child.once("exit", (code) => exited(code));
      child.once("error", (error) => {
        console.error(error);
        stop(1);
      });
      if (name === "server")
        child.on("message", (message) => {
          if (message?.type === "restore") beginRestore();
        });
      return child;
    });
  }

  function terminate(withLimit) {
    for (const child of children) {
      if (child.connected) child.disconnect();
    }
    if (!withLimit || killTimer) return;
    killTimer = setTimeout(() => {
      for (const child of children) {
        if (!ended(child)) child.kill("SIGKILL");
      }
    }, restoreKillMs);
    killTimer.unref();
  }

  function stop(code) {
    if (process.exitCode !== undefined) return;
    process.exitCode = code;
    const previous = phase;
    phase = "stopped";
    if (previous === "restoring") console.log("復元の処理が終わるのを待ってから終わります。");
    if (previous === "stopping") clearTimeout(delayTimer);
    terminate(previous === "stopping");
  }

  function beginRestore() {
    if (phase !== "running") return;
    phase = "stopping";
    console.log("復元のために画面のサーバーとランナーを止めます。");
    delayTimer = setTimeout(() => terminate(true), restoreDelayMs);
  }

  function exited(code) {
    if (phase === "running") stop(code ?? 1);
    else if (phase === "stopping" && children.every(ended)) runRestore();
  }

  function runRestore() {
    clearTimeout(delayTimer);
    clearTimeout(killTimer);
    killTimer = undefined;
    phase = "restoring";
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (phase !== "restoring") return;
      phase = "running";
      start();
    };
    const worker = spawn(
      process.execPath,
      [fileURLToPath(new URL("../dist/server/restore.js", import.meta.url))],
      { detached: true, env, stdio: "inherit" },
    );
    worker.once("exit", finish);
    worker.once("error", (error) => {
      console.error(error);
      finish();
    });
  }

  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));
  start();
}
