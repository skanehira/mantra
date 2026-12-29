import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vite-plus/test";

const startScript = fileURLToPath(
  new URL("../.agents/skills/verify-app/start.sh", import.meta.url),
);

function setup() {
  const base = mkdtempSync(join(tmpdir(), "mantra-verify-app-test-"));
  onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const worktree = join(base, "worktree");
  const home = join(base, "home");
  const verifyHome = join(base, "verify");
  const codexHome = join(home, ".codex");
  const claudeProjects = join(home, ".claude", "projects");
  const project = join(verifyHome, "mantra-verify", "worktree", "project");
  mkdirSync(worktree, { recursive: true });
  mkdirSync(claudeProjects, { recursive: true });
  mkdirSync(join(codexHome, "sessions"), { recursive: true });
  mkdirSync(project, { recursive: true });

  const rollout = (name: string, firstLine: string): string => {
    const file = join(codexHome, "sessions", name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${firstLine}\n`);
    return file;
  };
  const writeIndex = (lines: string[]): string => {
    const file = join(codexHome, "session_index.jsonl");
    writeFileSync(file, lines.map((line) => `${line}\n`).join(""));
    return file;
  };
  const stop = (env: Record<string, string> = {}) =>
    spawnSync("bash", [startScript, "stop", worktree], {
      env: {
        ...process.env,
        HOME: home,
        MANTRA_VERIFY_HOME: verifyHome,
        CODEX_HOME: codexHome,
        ...env,
      },
      encoding: "utf8",
    });
  return { base, codexHome, claudeProjects, project, rollout, verifyHome, writeIndex, stop };
}

it("検証の作業ディレクトリとその下の cwd の rollout だけを消し、名前が前方一致する別のディレクトリや読めない 1 行目の記録は残す", () => {
  const { project, rollout, stop } = setup();
  const link = join(dirname(project), "project-link");
  symlinkSync(project, link);
  mkdirSync(join(project, "sub"));
  const exact = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-00-11111111-1111-1111-1111-111111111111.jsonl",
    JSON.stringify({ payload: { cwd: project, id: "11111111-1111-1111-1111-111111111111" } }),
  );
  const nested = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-01-22222222-2222-2222-2222-222222222222.jsonl",
    JSON.stringify({
      payload: { cwd: join(project, "sub"), id: "22222222-2222-2222-2222-222222222222" },
    }),
  );
  const viaLink = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-02-33333333-3333-3333-3333-333333333333.jsonl",
    JSON.stringify({ payload: { cwd: link, id: "33333333-3333-3333-3333-333333333333" } }),
  );
  const topLevel = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-03-44444444-4444-4444-4444-444444444444.jsonl",
    JSON.stringify({ cwd: project, id: "44444444-4444-4444-4444-444444444444" }),
  );
  const sibling = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-04-55555555-5555-5555-5555-555555555555.jsonl",
    JSON.stringify({
      payload: { cwd: `${project}-other`, id: "55555555-5555-5555-5555-555555555555" },
    }),
  );
  const broken = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-05-66666666-6666-6666-6666-666666666666.jsonl",
    "{not json",
  );

  const result = stop();

  expect(result.status).toBe(0);
  expect([
    existsSync(exact),
    existsSync(nested),
    existsSync(viaLink),
    existsSync(topLevel),
  ]).toEqual([false, false, false, false]);
  expect([existsSync(sibling), existsSync(broken)]).toEqual([true, true]);
});

it("消した rollout の会話の ID を payload・トップレベル・ファイル名の UUID のどれで読んでも session_index.jsonl から除き、ほかの行は残す", () => {
  const { codexHome, project, rollout, writeIndex, stop } = setup();
  const payloadId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const topId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const fileNameId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  const otherId = "dddddddd-dddd-dddd-dddd-dddddddddddd";
  rollout(
    "2026/12/29/rollout-2026-12-29T00-00-00-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl",
    JSON.stringify({ payload: { cwd: project, id: payloadId } }),
  );
  rollout(
    "2026/12/29/rollout-2026-12-29T00-00-01-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.jsonl",
    JSON.stringify({ payload: { cwd: project }, id: topId }),
  );
  rollout(
    `2026/12/29/rollout-2026-12-29T00-00-02-${fileNameId}.jsonl`,
    JSON.stringify({ payload: { cwd: project } }),
  );
  rollout(
    `2026/12/29/rollout-2026-12-29T00-00-03-${otherId}.jsonl`,
    JSON.stringify({ payload: { cwd: "/elsewhere", id: otherId } }),
  );
  const lines = [
    JSON.stringify({ id: payloadId, thread_name: "payload" }),
    JSON.stringify({ id: topId, thread_name: "top" }),
    JSON.stringify({ id: fileNameId, thread_name: "file" }),
    JSON.stringify({ id: otherId, thread_name: "other" }),
    "not json",
  ];
  const index = writeIndex(lines);

  const result = stop();

  expect(result.status).toBe(0);
  expect(readFileSync(index, "utf8")).toBe(`${lines[3]}\n${lines[4]}\n`);
  expect(readdirSync(codexHome).sort()).toEqual(["session_index.jsonl", "sessions"]);
});

it("消した rollout の ID が session_index.jsonl に無ければ、session_index.jsonl を置き換えない", () => {
  const { project, rollout, writeIndex, stop } = setup();
  rollout(
    "2026/12/29/rollout-2026-12-29T00-00-00-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl",
    JSON.stringify({
      payload: { cwd: project, id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" },
    }),
  );
  const index = writeIndex([
    JSON.stringify({ id: "dddddddd-dddd-dddd-dddd-dddddddddddd", thread_name: "other" }),
  ]);
  chmodSync(index, 0o644);
  const before = { ino: statSync(index).ino, text: readFileSync(index, "utf8") };

  const result = stop();

  expect(result.status).toBe(0);
  expect(statSync(index).ino).toBe(before.ino);
  expect(readFileSync(index, "utf8")).toBe(before.text);
});

it("検証の作業ディレクトリの Claude の記録も消し、ほかの作業ディレクトリの記録は残す", () => {
  const { claudeProjects, project, stop } = setup();
  const ownDir = join(claudeProjects, "own");
  const otherDir = join(claudeProjects, "other");
  mkdirSync(ownDir, { recursive: true });
  mkdirSync(otherDir, { recursive: true });
  const own = join(ownDir, "session.jsonl");
  const other = join(otherDir, "session.jsonl");
  writeFileSync(own, `${JSON.stringify({ cwd: realpathSync(project) })}\n`);
  writeFileSync(other, `${JSON.stringify({ cwd: "/elsewhere" })}\n`);

  const result = stop();

  expect(result.status).toBe(0);
  expect([existsSync(own), existsSync(other)]).toEqual([false, true]);
});

it("検証の作業ディレクトリが存在しなくても、ほかの作業ディレクトリの Codex の記録は残す", () => {
  const { project, rollout, stop } = setup();
  rmSync(project, { recursive: true, force: true });
  const other = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-00-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl",
    JSON.stringify({ payload: { cwd: "/elsewhere", id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" } }),
  );

  const result = stop();

  expect(result.status).toBe(0);
  expect(existsSync(other)).toBe(true);
});

it("状態ファイルの検証の作業ディレクトリが空でも、ほかの作業ディレクトリの Codex の記録は残す", () => {
  const { base, rollout, stop, verifyHome } = setup();
  const other = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-00-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl",
    JSON.stringify({ payload: { cwd: "/elsewhere", id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" } }),
  );
  const stateFile = join(verifyHome, "mantra-verify", "worktree", "state");
  writeFileSync(stateFile, `pid=\ncheck_port=\ncheck_project=''\n`);
  const binDir = join(base, "bin");
  mkdirSync(binDir);
  const pgrep = join(binDir, "pgrep");
  writeFileSync(pgrep, "#!/bin/sh\nexit 1\n");
  chmodSync(pgrep, 0o755);

  const result = stop({ PATH: `${binDir}:${process.env.PATH ?? ""}` });

  expect(result.status).toBe(0);
  expect(existsSync(other)).toBe(true);
});

it("起動した状態の stop でも検証の作業ディレクトリの Codex の記録を消す", () => {
  const { base, project, rollout, stop, verifyHome } = setup();
  const rolloutFile = rollout(
    "2026/12/29/rollout-2026-12-29T00-00-00-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl",
    JSON.stringify({ payload: { cwd: project, id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" } }),
  );
  const stateFile = join(verifyHome, "mantra-verify", "worktree", "state");
  writeFileSync(stateFile, `pid=\ncheck_port=\ncheck_project='${project}'\n`);
  const binDir = join(base, "bin");
  mkdirSync(binDir);
  const pgrep = join(binDir, "pgrep");
  writeFileSync(pgrep, "#!/bin/sh\nexit 1\n");
  chmodSync(pgrep, 0o755);

  const result = stop({ PATH: `${binDir}:${process.env.PATH ?? ""}` });

  expect(result.status).toBe(0);
  expect(existsSync(rolloutFile)).toBe(false);
  expect(existsSync(stateFile)).toBe(false);
});
