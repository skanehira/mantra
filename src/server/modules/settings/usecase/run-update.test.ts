import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createUpdateFiles } from "../../../../test/self-update-fixture";
import { createUpdateResultFile } from "../../../../shared/settings/update-result-file";
import { runUpdate } from "./run-update";

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: gitEnv }).trim();
}

function gitResult(cwd: string, args: string[]) {
  try {
    return {
      ok: true,
      stdout: execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: gitEnv }),
      stderr: "",
    };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    return { ok: false, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

function commit(cwd: string, message: string, files: Record<string, string>): string {
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(cwd, name), contents);
  git(cwd, "add", ".");
  git(
    cwd,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    message,
  );
  return git(cwd, "rev-parse", "HEAD");
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "mantra-update-test-"));
  const repository = join(root, "repo");
  const state = join(root, "state");
  mkdirSync(repository);
  mkdirSync(state);
  git(repository, "init", "-q", "-b", "main");
  const base = commit(repository, "root", {
    ".gitignore": ".mantra-update/\n.mantra-prod/\ndist/\nnode_modules/\n",
    "README.md": "root\n",
  });
  const first = commit(repository, "base", { "README.md": "base\n" });
  const second = commit(repository, "next", { "README.md": "next\n" });
  git(repository, "reset", "-q", "--hard", first);
  return {
    root,
    repository,
    directories: { data: join(root, "data"), state, runtime: join(root, "runtime") },
    base,
    first,
    second,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function prepareNew(repository: string, files: Record<string, string>) {
  for (const [name, contents] of Object.entries(files)) {
    const path = join(repository, ".mantra-update", "new", name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, contents);
  }
}

it("対象のコミットを取り込み、.mantra-prod/dist と node_modules を入れ替え、元の版を old に残し、new を消し、main の dist は触らない", () => {
  const f = setup();
  try {
    mkdirSync(join(f.repository, ".mantra-prod", "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, ".mantra-prod", "dist", "server", "update.js"), "old");
    mkdirSync(join(f.repository, "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, "dist", "server", "update.js"), "main");
    mkdirSync(join(f.repository, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(f.repository, "node_modules", "pkg", "index.js"), "old");
    writeFileSync(join(f.repository, "untracked.txt"), "keep");
    prepareNew(f.repository, {
      "dist/server/update.js": "new",
      "node_modules/pkg/index.js": "new",
    });

    const result = runUpdate({
      files: createUpdateFiles(f.repository, f.directories),
      from: f.first,
      target: f.second,
      now: () => 1000,
    });

    expect(result).toEqual({ ok: true });
    expect(git(f.repository, "rev-parse", "HEAD")).toBe(f.second);
    expect(readFileSync(join(f.repository, "README.md"), "utf8")).toBe("next\n");
    expect(
      readFileSync(join(f.repository, ".mantra-prod", "dist", "server", "update.js"), "utf8"),
    ).toBe("new");
    expect(readFileSync(join(f.repository, "dist", "server", "update.js"), "utf8")).toBe("main");
    expect(readFileSync(join(f.repository, "node_modules", "pkg", "index.js"), "utf8")).toBe("new");
    expect(
      readFileSync(
        join(f.repository, ".mantra-update", "old", "dist", "server", "update.js"),
        "utf8",
      ),
    ).toBe("old");
    expect(
      readFileSync(
        join(f.repository, ".mantra-update", "old", "node_modules", "pkg", "index.js"),
        "utf8",
      ),
    ).toBe("old");
    expect(existsSync(join(f.repository, ".mantra-update", "new"))).toBe(false);
    expect(readFileSync(join(f.repository, "untracked.txt"), "utf8")).toBe("keep");
    expect(createUpdateResultFile(f.directories.state).read()).toBeUndefined();
  } finally {
    f.cleanup();
  }
});

it("元の .mantra-prod が無くても作り、main の dist は触らない", () => {
  const f = setup();
  try {
    mkdirSync(join(f.repository, "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, "dist", "server", "update.js"), "main");
    prepareNew(f.repository, { "dist/server/update.js": "new" });

    const result = runUpdate({
      files: createUpdateFiles(f.repository, f.directories),
      from: f.first,
      target: f.second,
      now: () => 1000,
    });

    expect(result).toEqual({ ok: true });
    expect(
      readFileSync(join(f.repository, ".mantra-prod", "dist", "server", "update.js"), "utf8"),
    ).toBe("new");
    expect(readFileSync(join(f.repository, "dist", "server", "update.js"), "utf8")).toBe("main");
  } finally {
    f.cleanup();
  }
});

it("元の .mantra-prod が無い状態で入れ替えの途中に失敗したら、置いた .mantra-prod/dist を消して戻す", () => {
  const f = setup();
  try {
    mkdirSync(join(f.repository, "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, "dist", "server", "update.js"), "main");
    mkdirSync(join(f.repository, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(f.repository, "node_modules", "pkg", "index.js"), "old");
    prepareNew(f.repository, {
      "dist/server/update.js": "new",
      "node_modules/pkg/index.js": "new",
    });
    const newModules = join(f.repository, ".mantra-update", "new", "node_modules");
    const files = createUpdateFiles(f.repository, f.directories, {
      move: (from, to) => {
        if (from === newModules) throw new Error("move failed");
        renameSync(from, to);
      },
    });

    const result = runUpdate({
      files,
      from: f.first,
      target: f.second,
      now: () => 5000,
    });

    expect(result).toEqual({
      ok: false,
      reason: "新しい版の node_modules を入れ替えられませんでした。",
    });
    expect(git(f.repository, "rev-parse", "HEAD")).toBe(f.first);
    expect(readFileSync(join(f.repository, "dist", "server", "update.js"), "utf8")).toBe("main");
    expect(readFileSync(join(f.repository, "node_modules", "pkg", "index.js"), "utf8")).toBe("old");
    expect(existsSync(join(f.repository, ".mantra-prod"))).toBe(false);
    expect(existsSync(join(f.repository, ".mantra-update", "old"))).toBe(false);
    expect(existsSync(join(f.repository, ".mantra-update", "new"))).toBe(false);
    expect(createUpdateResultFile(f.directories.state).read()).toEqual({
      target: f.second,
      from: f.first,
      at: 5000,
      reason: "新しい版の node_modules を入れ替えられませんでした。",
    });
  } finally {
    f.cleanup();
  }
});

it("元の .mantra-prod が無い状態で新しい dist を置く途中に失敗したら、作った .mantra-prod を残さない", () => {
  const f = setup();
  try {
    mkdirSync(join(f.repository, "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, "dist", "server", "update.js"), "main");
    prepareNew(f.repository, { "dist/server/update.js": "new" });
    const newDist = join(f.repository, ".mantra-update", "new", "dist");
    const files = createUpdateFiles(f.repository, f.directories, {
      move: (from, to) => {
        if (from === newDist) throw new Error("move failed");
        renameSync(from, to);
      },
    });

    const result = runUpdate({
      files,
      from: f.first,
      target: f.second,
      now: () => 6000,
    });

    expect(result).toEqual({
      ok: false,
      reason: "新しい版の dist を入れ替えられませんでした。",
    });
    expect(git(f.repository, "rev-parse", "HEAD")).toBe(f.first);
    expect(readFileSync(join(f.repository, "dist", "server", "update.js"), "utf8")).toBe("main");
    expect(existsSync(join(f.repository, ".mantra-prod"))).toBe(false);
    expect(existsSync(join(f.repository, ".mantra-update", "old"))).toBe(false);
    expect(existsSync(join(f.repository, ".mantra-update", "new"))).toBe(false);
    expect(createUpdateResultFile(f.directories.state).read()).toEqual({
      target: f.second,
      from: f.first,
      at: 6000,
      reason: "新しい版の dist を入れ替えられませんでした。",
    });
  } finally {
    f.cleanup();
  }
});

it("追跡しているファイルに変更があれば何も変えず、new を消して失敗を記録する", () => {
  const f = setup();
  try {
    writeFileSync(join(f.repository, "README.md"), "dirty\n");
    prepareNew(f.repository, { "dist/server/update.js": "new" });

    const result = runUpdate({
      files: createUpdateFiles(f.repository, f.directories),
      from: f.first,
      target: f.second,
      now: () => 1000,
    });

    expect(result).toEqual({
      ok: false,
      reason: "追跡しているファイルに変更があるので、更新しません。",
    });
    expect(git(f.repository, "rev-parse", "HEAD")).toBe(f.first);
    expect(readFileSync(join(f.repository, "README.md"), "utf8")).toBe("dirty\n");
    expect(existsSync(join(f.repository, ".mantra-update", "new"))).toBe(false);
    expect(existsSync(join(f.repository, ".mantra-update", "old"))).toBe(false);
    expect(createUpdateResultFile(f.directories.state).read()).toEqual({
      target: f.second,
      from: f.first,
      at: 1000,
      reason: "追跡しているファイルに変更があるので、更新しません。",
    });
  } finally {
    f.cleanup();
  }
});

it("HEAD が対象のコミットの祖先でなければ何も変えず、失敗を記録する", () => {
  const f = setup();
  try {
    git(f.repository, "checkout", "-q", "-b", "other", f.base);
    const other = commit(f.repository, "other", { "README.md": "other\n" });
    git(f.repository, "checkout", "-q", "main");
    git(f.repository, "reset", "-q", "--hard", f.first);
    prepareNew(f.repository, { "dist/server/update.js": "new" });

    const result = runUpdate({
      files: createUpdateFiles(f.repository, f.directories),
      from: f.first,
      target: other,
      now: () => 2000,
    });

    expect(result).toEqual({
      ok: false,
      reason: "HEAD が対象のコミットの祖先ではないので、更新しません。",
    });
    expect(git(f.repository, "rev-parse", "HEAD")).toBe(f.first);
    expect(existsSync(join(f.repository, ".mantra-update", "new"))).toBe(false);
    expect(createUpdateResultFile(f.directories.state).read()).toEqual({
      target: other,
      from: f.first,
      at: 2000,
      reason: "HEAD が対象のコミットの祖先ではないので、更新しません。",
    });
  } finally {
    f.cleanup();
  }
});

it("fast-forward で取り込めなければ何も変えず、old と new を消して失敗を記録する", () => {
  const f = setup();
  try {
    mkdirSync(join(f.repository, ".mantra-prod", "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, ".mantra-prod", "dist", "server", "update.js"), "old");
    mkdirSync(join(f.repository, "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, "dist", "server", "update.js"), "main");
    mkdirSync(join(f.repository, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(f.repository, "node_modules", "pkg", "index.js"), "old");
    prepareNew(f.repository, {
      "dist/server/update.js": "new",
      "node_modules/pkg/index.js": "new",
    });
    const files = createUpdateFiles(f.repository, f.directories, {
      git: (args) =>
        args[0] === "merge"
          ? { ok: false, stdout: "", stderr: "fatal: Not possible to fast-forward\n" }
          : gitResult(f.repository, args),
    });

    const result = runUpdate({
      files,
      from: f.first,
      target: f.second,
      now: () => 4000,
    });

    expect(result).toEqual({
      ok: false,
      reason: "対象のコミットを fast-forward で取り込めませんでした。",
    });
    expect(git(f.repository, "rev-parse", "HEAD")).toBe(f.first);
    expect(readFileSync(join(f.repository, "README.md"), "utf8")).toBe("base\n");
    expect(
      readFileSync(join(f.repository, ".mantra-prod", "dist", "server", "update.js"), "utf8"),
    ).toBe("old");
    expect(readFileSync(join(f.repository, "dist", "server", "update.js"), "utf8")).toBe("main");
    expect(readFileSync(join(f.repository, "node_modules", "pkg", "index.js"), "utf8")).toBe("old");
    expect(existsSync(join(f.repository, ".mantra-update", "old"))).toBe(false);
    expect(existsSync(join(f.repository, ".mantra-update", "new"))).toBe(false);
    expect(createUpdateResultFile(f.directories.state).read()).toEqual({
      target: f.second,
      from: f.first,
      at: 4000,
      reason: "対象のコミットを fast-forward で取り込めませんでした。",
    });
  } finally {
    f.cleanup();
  }
});

it("入れ替えの途中で失敗したら手順で変えたものだけを戻し、old と new を消して失敗を記録する", () => {
  const f = setup();
  try {
    mkdirSync(join(f.repository, ".mantra-prod", "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, ".mantra-prod", "dist", "server", "update.js"), "old");
    mkdirSync(join(f.repository, "dist", "server"), { recursive: true });
    writeFileSync(join(f.repository, "dist", "server", "update.js"), "main");
    mkdirSync(join(f.repository, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(f.repository, "node_modules", "pkg", "index.js"), "old");
    prepareNew(f.repository, {
      "dist/server/update.js": "new",
      "node_modules/pkg/index.js": "new",
    });
    const newModules = join(f.repository, ".mantra-update", "new", "node_modules");
    const files = createUpdateFiles(f.repository, f.directories, {
      move: (from, to) => {
        if (from === newModules) throw new Error("move failed");
        renameSync(from, to);
      },
    });

    const result = runUpdate({
      files,
      from: f.first,
      target: f.second,
      now: () => 3000,
    });

    expect(result).toEqual({
      ok: false,
      reason: "新しい版の node_modules を入れ替えられませんでした。",
    });
    expect(git(f.repository, "rev-parse", "HEAD")).toBe(f.first);
    expect(readFileSync(join(f.repository, "README.md"), "utf8")).toBe("base\n");
    expect(
      readFileSync(join(f.repository, ".mantra-prod", "dist", "server", "update.js"), "utf8"),
    ).toBe("old");
    expect(readFileSync(join(f.repository, "dist", "server", "update.js"), "utf8")).toBe("main");
    expect(readFileSync(join(f.repository, "node_modules", "pkg", "index.js"), "utf8")).toBe("old");
    expect(existsSync(join(f.repository, ".mantra-update", "old"))).toBe(false);
    expect(existsSync(join(f.repository, ".mantra-update", "new"))).toBe(false);
    expect(createUpdateResultFile(f.directories.state).read()).toEqual({
      target: f.second,
      from: f.first,
      at: 3000,
      reason: "新しい版の node_modules を入れ替えられませんでした。",
    });
  } finally {
    f.cleanup();
  }
});
