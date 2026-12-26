import { fork, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { rmSync } from "node:fs";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = dirname(dirname(scriptPath));
const role = process.argv[2];
if (role === "server" || role === "runner") {
  if (!process.connected) process.exit(1);
  process.once("disconnect", () => process.kill(process.pid, "SIGTERM"));
  const root = process.argv[3] ?? repositoryRoot;
  await import(pathToFileURL(join(root, ".mantra-prod", "dist", role, "main.js")).href);
} else {
  const env = { ...process.env, NODE_ENV: "production", PORT: process.env.PORT ?? "5173" };
  const restoreDelayMs = Number(process.env.MANTRA_RESTORE_DELAY_MS ?? 2_000);
  const restoreKillMs = Number(process.env.MANTRA_RESTORE_KILL_MS ?? 20_000);
  let phase = "running";
  let children = [];
  let delayTimer;
  let killTimer;
  let update;
  const readyChildren = new Set();

  const ended = (child) => child.exitCode !== null || child.signalCode !== null;
  const stateDirectory = () => {
    const base = process.env.XDG_STATE_HOME;
    const parent = base && isAbsolute(base) ? base : join(homedir(), ".local", "state");
    return join(parent, "mantra");
  };
  const reply = (child, message) => {
    if (child.connected) child.send(message);
  };

  function start() {
    readyChildren.clear();
    children = ["runner", "server"].map((name) => {
      // ghost や端末からグループ全体に届く停止シグナルを子に二重に送らない。
      const child = fork(new URL(import.meta.url), [name, repositoryRoot], {
        detached: true,
        env,
      });
      child.once("exit", (code) => exited(code));
      child.once("error", (error) => {
        console.error(error);
        stop(1);
      });
      child.on("message", (message) => {
        if (message?.type === "restore") beginRestore(child);
        else if (message?.type === "update") beginUpdate(child, message);
        else if (message?.type === "ready") childReady(child);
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
    if (previous === "update-switching") console.log("切り替えが済むのを待ってから終わります。");
    if (previous === "restore-stopping") {
      clearTimeout(delayTimer);
      terminate(true);
    } else if (previous === "running") {
      terminate(false);
    } else if (previous === "update-stopping" || previous === "update-starting") {
      terminate(true);
    }
  }

  function beginRestore(child) {
    if (phase !== "running") {
      reply(child, { type: "restore-denied" });
      return;
    }
    reply(child, { type: "restore-accepted" });
    phase = "restore-stopping";
    console.log("復元のために画面のサーバーとランナーを止めます。");
    delayTimer = setTimeout(() => terminate(true), restoreDelayMs);
  }

  function beginUpdate(child, message) {
    if (phase !== "running") {
      reply(child, { type: "update-denied" });
      return;
    }
    update = { from: message.from, target: message.target, succeeded: false };
    phase = "update-stopping";
    reply(child, { type: "update-accepted" });
    console.log("更新のために画面のサーバーとランナーを止めます。");
    terminate(true);
  }

  function childReady(child) {
    if (phase !== "update-starting") return;
    readyChildren.add(child);
    if (!children.every((current) => readyChildren.has(current))) return;
    rmSync(join(repositoryRoot, ".mantra-update", "old"), { recursive: true, force: true });
    if (update?.succeeded) rmSync(join(stateDirectory(), "update-result.json"), { force: true });
    update = undefined;
    phase = "running";
    readyChildren.clear();
    console.log("更新を終えました。");
  }

  function exited(code) {
    if (phase === "running") stop(code ?? 1);
    else if (phase === "restore-stopping" && children.every(ended)) runRestore();
    else if (phase === "update-stopping" && children.every(ended)) runUpdateWorker();
    else if (phase === "update-starting") {
      console.log(
        `新しい版を起動できませんでした。古い版は ${join(repositoryRoot, ".mantra-update", "old", "dist")} と ${join(repositoryRoot, ".mantra-update", "old", "node_modules")} に残っています。`,
      );
      stop(1);
    }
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
      [join(repositoryRoot, ".mantra-prod", "dist", "server", "restore.js")],
      { detached: true, env, stdio: "inherit" },
    );
    worker.once("exit", finish);
    worker.once("error", (error) => {
      console.error(error);
      finish();
    });
  }

  function runUpdateWorker() {
    clearTimeout(delayTimer);
    clearTimeout(killTimer);
    killTimer = undefined;
    phase = "update-switching";
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      if (phase !== "update-switching") return;
      if (update) update.succeeded = code === 0;
      phase = "update-starting";
      readyChildren.clear();
      start();
    };
    const worker = spawn(
      process.execPath,
      [join(repositoryRoot, ".mantra-prod", "dist", "server", "update.js"), repositoryRoot],
      {
        detached: true,
        env: {
          ...env,
          MANTRA_UPDATE_FROM: update?.from ?? "",
          MANTRA_UPDATE_TARGET: update?.target ?? "",
        },
        stdio: "inherit",
      },
    );
    worker.once("exit", (code) => finish(code));
    worker.once("error", (error) => {
      console.error(error);
      finish(1);
    });
  }

  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));
  start();
}
