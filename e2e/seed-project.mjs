import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import Database from "better-sqlite3";

const [home, socketPath] = process.argv.slice(2);

function runnerReady() {
  return new Promise((resolve) => {
    const req = request({ socketPath, path: "/changes", timeout: 500 }, (response) => {
      resolve(response.statusCode === 200);
      response.destroy();
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
    req.end();
  });
}

const deadline = Date.now() + 30_000;
while (!(await runnerReady())) {
  if (Date.now() >= deadline) throw new Error("E2E のランナーが起動しませんでした。");
  await setTimeout(50);
}

const project = join(home, "shop-api");
mkdirSync(project);
execFileSync("git", ["init", "-b", "main"], { cwd: project });
execFileSync("git", ["config", "user.email", "e2e@example.com"], { cwd: project });
execFileSync("git", ["config", "user.name", "E2E"], { cwd: project });
writeFileSync(join(project, "README.md"), "# shop-api\n");
execFileSync("git", ["add", "README.md"], { cwd: project });
execFileSync("git", ["commit", "-m", "initial"], { cwd: project });
const db = new Database(join(home, "data", "mantra", "mantra.db"), { fileMustExist: true });
try {
  db.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)").run(
    "01J0000000000000000000000W",
    "仕事",
    0,
  );
  db.prepare(
    "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, ?, ?)",
  ).run("e2e-shop-api", "shop-api", project, "main", "01J0000000000000000000000W");
} finally {
  db.close();
}
