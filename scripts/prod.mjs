import { fork } from "node:child_process";

const role = process.argv[2];
if (role === "server" || role === "runner") {
  if (!process.connected) process.exit(1);
  process.once("disconnect", () => process.kill(process.pid, "SIGTERM"));
  await import(`../dist/${role}/main.js`);
} else {
  const env = { ...process.env, NODE_ENV: "production", PORT: process.env.PORT ?? "5173" };
  // ghost や端末からグループ全体に届く停止シグナルを子に二重に送らない。
  const children = ["runner", "server"].map((name) =>
    fork(new URL(import.meta.url), [name], { detached: true, env }),
  );

  function stop(code) {
    if (process.exitCode !== undefined) return;
    process.exitCode = code;
    for (const child of children) {
      if (child.connected) child.disconnect();
    }
  }

  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));
  for (const child of children) {
    child.once("exit", (code) => stop(code ?? 1));
    child.once("error", (error) => {
      console.error(error);
      stop(1);
    });
  }
}
