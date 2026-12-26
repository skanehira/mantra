import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import { createShellCandidatesDependencies } from "./shell-candidates";

let databaseHome: string;
let database: OpenedDatabase;
let root: string;
let home: string;
let project: string;
let conversation: string;
let worktree: string;
let bin: string;
let otherBin: string;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  databaseHome = createTempHome();
  database = openMigratedDatabase(databaseHome);
  root = realpathSync(createTempHome());
  home = join(root, "home");
  project = join(root, "project");
  conversation = join(root, "conversation");
  worktree = join(root, "worktree");
  bin = join(root, "bin");
  otherBin = join(root, "other-bin");
  for (const directory of [
    join(home, "docs"),
    project,
    conversation,
    worktree,
    bin,
    otherBin,
    join(bin, "dir-tool"),
  ])
    mkdirSync(directory, { recursive: true });
  writeFileSync(join(home, ".config"), "hidden\n");
  writeFileSync(join(home, "notes.txt"), "notes\n");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, ".hidden"), "hidden\n");
  writeFileSync(join(project, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(project, "ignored.txt"), "ignored\n");
  writeFileSync(join(project, "README.md"), "readme\n");
  writeFileSync(join(project, "my file.txt"), "space\n");
  writeFileSync(join(conversation, "only-conversation.txt"), "conversation\n");
  writeFileSync(join(worktree, "only-worktree.txt"), "worktree\n");
  writeFileSync(join(bin, "git"), "#!/bin/sh\n");
  chmodSync(join(bin, "git"), 0o755);
  writeFileSync(join(bin, "grep"), "#!/bin/sh\n");
  chmodSync(join(bin, "grep"), 0o644);
  writeFileSync(join(otherBin, "Git"), "#!/bin/sh\n");
  chmodSync(join(otherBin, "Git"), 0o755);
  writeFileSync(join(otherBin, "vp"), "#!/bin/sh\n");
  chmodSync(join(otherBin, "vp"), 0o755);
  symlinkSync(join(bin, "git"), join(otherBin, "link-tool"));
  database.sqlite
    .prepare(
      "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('p', 'test', ?, 'main', 'w')",
    )
    .run(project);
  database.sqlite
    .prepare("INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c', 'p', 'chat', ?)")
    .run(conversation);
  database.sqlite
    .prepare(
      "INSERT INTO worktrees (id, project_id, path, branch, origin) VALUES ('w', 'p', ?, 'try', 'user')",
    )
    .run(worktree);
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  database.close();
  removeTempHome(databaseHome);
  removeTempHome(root);
});

type ShellOptions = NonNullable<Parameters<typeof createShellCandidatesDependencies>[1]>;

function app(options: ShellOptions = {}) {
  return createApp({
    build: "test",
    shell: createShellCandidatesDependencies(() => database, {
      home,
      env: { PATH: [bin, otherBin, join(root, "missing"), join(root, "locked")].join(":") },
      ...options,
    }),
  });
}

async function request(
  path: string,
  options: Parameters<typeof app>[0] = {},
): Promise<{ status: number; body: unknown }> {
  const response = await app(options).request(path, undefined, incomingWith("127.0.0.1", 50000));
  return { status: response.status, body: await response.json() };
}

async function completeRequest(
  body: unknown,
  options: Parameters<typeof app>[0] = {},
): Promise<{ status: number; body: unknown }> {
  const response = await app(options).request(
    "/api/shell/complete",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    incomingWith("127.0.0.1", 50000),
  );
  return { status: response.status, body: await response.json() };
}

it("PATH の実行ファイルの名前を重複なく名前の順に返し、無いディレクトリと読めないディレクトリは飛ばす", async () => {
  const locked = join(root, "locked");
  mkdirSync(locked);
  writeFileSync(join(locked, "secret-tool"), "#!/bin/sh\n");
  chmodSync(join(locked, "secret-tool"), 0o755);
  chmodSync(locked, 0o000);
  cleanups.push(() => chmodSync(locked, 0o755));
  expect(await request("/api/shell/commands")).toEqual({
    status: 200,
    body: { names: ["Git", "git", "link-tool", "vp"], truncated: false },
  });
});

it("実行先のディレクトリの直下の名前を . で始まるものも .gitignore で除かずに名前の順に返す", async () => {
  expect(await request("/api/shell/directory?projectId=p&conversationId=c&path=")).toEqual({
    status: 200,
    body: {
      entries: [{ name: "only-conversation.txt", directory: false }],
      truncated: false,
      status: "listed",
    },
  });
  expect(await request("/api/shell/directory?projectId=p&path=")).toEqual({
    status: 200,
    body: {
      entries: [
        { name: ".gitignore", directory: false },
        { name: ".hidden", directory: false },
        { name: "ignored.txt", directory: false },
        { name: "my file.txt", directory: false },
        { name: "README.md", directory: false },
        { name: "src", directory: true },
      ],
      truncated: false,
      status: "listed",
    },
  });
  expect(await request("/api/shell/directory?projectId=p&worktreeId=w&path=")).toEqual({
    status: 200,
    body: {
      entries: [{ name: "only-worktree.txt", directory: false }],
      truncated: false,
      status: "listed",
    },
  });
});

it("ID がすべて無いときはホームのディレクトリを実行先にし、~/ と絶対パスを解く", async () => {
  expect(await request("/api/shell/directory?path=")).toEqual({
    status: 200,
    body: {
      entries: [
        { name: ".config", directory: false },
        { name: "docs", directory: true },
        { name: "notes.txt", directory: false },
      ],
      truncated: false,
      status: "listed",
    },
  });
  expect(await request("/api/shell/directory?path=~/docs/")).toEqual({
    status: 200,
    body: { entries: [], truncated: false, status: "listed" },
  });
  expect(
    await request(`/api/shell/directory?path=${encodeURIComponent(`${project}/src/`)}`),
  ).toEqual({ status: 200, body: { entries: [], truncated: false, status: "listed" } });
});

it("実行先からの相対パスと ./ と ../ を実行先のディレクトリから解く", async () => {
  expect(await request("/api/shell/directory?projectId=p&path=src/")).toEqual({
    status: 200,
    body: { entries: [], truncated: false, status: "listed" },
  });
  expect(await request("/api/shell/directory?projectId=p&path=./")).toEqual({
    status: 200,
    body: {
      entries: expect.arrayContaining([{ name: "src", directory: true }]),
      truncated: false,
      status: "listed",
    },
  });
  expect(await request("/api/shell/directory?projectId=p&path=../conversation/")).toEqual({
    status: 200,
    body: {
      entries: [{ name: "only-conversation.txt", directory: false }],
      truncated: false,
      status: "listed",
    },
  });
});

it.each([
  ["探すディレクトリが無い", "nothing/"],
  ["探すディレクトリがファイル", "README.md/"],
])("%sときは 200 で missing を返す", async (_case, path) => {
  expect(
    await request(`/api/shell/directory?projectId=p&path=${encodeURIComponent(path)}`),
  ).toEqual({
    status: 200,
    body: { entries: [], truncated: false, status: "missing" },
  });
});

it("読む権限の無いディレクトリは 200 で unreadable を返す", async () => {
  const locked = join(project, "locked");
  mkdirSync(locked);
  chmodSync(locked, 0o000);
  cleanups.push(() => chmodSync(locked, 0o755));
  expect(await request("/api/shell/directory?projectId=p&path=locked/")).toEqual({
    status: 200,
    body: { entries: [], truncated: false, status: "unreadable" },
  });
});

it("3 秒で読み切れないときは 200 で unreadable を返す", async () => {
  const links = join(project, "links");
  mkdirSync(links);
  symlinkSync(join(project, "README.md"), join(links, "link"));
  const waits: number[] = [];
  let started = () => {};
  const hanging = new Promise<void>((resolve) => {
    started = resolve;
  });
  const response = await request("/api/shell/directory?projectId=p&path=links/", {
    directories: {
      readdir: (path) => readdir(path, { withFileTypes: true }),
      stat: () => {
        started();
        return new Promise(() => {});
      },
    },
    wait: async (ms) => {
      waits.push(ms);
      await hanging;
    },
  });
  expect({ response, waits }).toEqual({
    response: { status: 200, body: { entries: [], truncated: false, status: "unreadable" } },
    waits: [3000],
  });
});

it.each([
  ["/ で終わらない", "src", "パスは / で終わる形で指定してください。"],
  ["改行を含む", "src/\n", "パスに改行と NUL は書けません。"],
  ["NUL を含む", "src/\0", "パスに改行と NUL は書けません。"],
])("path が %s ときは 400 invalid_input を返す", async (_case, path, message) => {
  expect(
    await request(`/api/shell/directory?projectId=p&path=${encodeURIComponent(path)}`),
  ).toEqual({ status: 400, body: { error: { code: "invalid_input", message } } });
});

it("プロジェクト・会話・worktree が無いときは 404 not_found を返す", async () => {
  expect(await request("/api/shell/directory?projectId=missing&path=")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "プロジェクトがありません" } },
  });
  expect(await request("/api/shell/directory?projectId=p&conversationId=missing&path=")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "会話がありません" } },
  });
  expect(await request("/api/shell/directory?projectId=p&worktreeId=missing&path=")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "worktree がありません" } },
  });
});

it("プロジェクトを渡さずに会話か worktree を渡したときは 400 invalid_input を返す", async () => {
  expect(await request("/api/shell/directory?conversationId=c&path=")).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message: "プロジェクトを渡さないときは、worktree と会話も渡せません",
      },
    },
  });
});

it("作業場所が消えているときは 409 conflict を返す", async () => {
  database.sqlite.prepare("UPDATE conversations SET removed_worktree_id='w' WHERE id='c'").run();
  expect(await request("/api/shell/directory?projectId=p&conversationId=c&path=")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "worktree がありません。指示を送ると worktree を作り直します",
      },
    },
  });
  database.sqlite.prepare("UPDATE projects SET path=? WHERE id='p'").run(join(root, "gone"));
  expect(await request("/api/shell/directory?projectId=p&path=")).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "実行先の場所が見つかりません" } },
  });
});

const zshOptions = (
  completion: NonNullable<ShellOptions["completion"]>["complete"],
  id = () => "r1",
): ShellOptions => ({
  env: { PATH: "", SHELL: "/usr/bin/zsh" },
  completion: { complete: completion },
  id,
});

it("zsh でないときは補完のプロセスを起動せず not_zsh を返す", async () => {
  const completion = vi.fn();
  expect(
    await completeRequest(
      { projectId: "p", conversationId: "c", text: "git p" },
      { env: { PATH: "", SHELL: "/bin/sh" }, completion: { complete: completion } },
    ),
  ).toEqual({ status: 200, body: { status: "unavailable", reason: "not_zsh" } });
  expect(completion).not.toHaveBeenCalled();
});

it("zsh のときは実行先のディレクトリと文を渡し、候補を重複除去・末尾空白除去・ディレクトリの / 付けで返す", async () => {
  const completion = vi.fn(async () => ({
    status: "listed" as const,
    candidates: [
      { text: "pull", directory: false },
      { text: "pull", directory: false },
      { text: "push ", directory: false },
      { text: "src", directory: true },
    ],
  }));
  expect(
    await completeRequest(
      { projectId: "p", conversationId: "c", text: "git p" },
      zshOptions(completion),
    ),
  ).toEqual({
    status: 200,
    body: {
      status: "listed",
      candidates: [
        { text: "pull", directory: false },
        { text: "push", directory: false },
        { text: "src/", directory: true },
      ],
      truncated: false,
    },
  });
  expect(completion).toHaveBeenCalledWith(
    { id: "r1", cwd: conversation, text: "git p" },
    expect.anything(),
  );
});

it("ID がすべて無いときはホームのディレクトリで補完し、補完の候補は 5,000 件で切る", async () => {
  const candidates = Array.from({ length: 5001 }, (_, index) => ({
    text: `cmd${String(index).padStart(5, "0")}`,
    directory: false,
  }));
  const completion = vi.fn(async () => ({ status: "listed" as const, candidates }));
  const result = await completeRequest({ text: "cmd" }, zshOptions(completion));
  expect(completion).toHaveBeenCalledWith({ id: "r1", cwd: home, text: "cmd" }, expect.anything());
  expect(result).toEqual({
    status: 200,
    body: {
      status: "listed",
      candidates: candidates.slice(0, 5000),
      truncated: true,
    },
  });
});

it.each(["timeout", "exited", "startup_failed"] as const)(
  "zsh の補完が使えない (%s) ときは 200 で理由を返す",
  async (reason) => {
    const completion = vi.fn(async () => ({ status: "unavailable" as const, reason }));
    expect(
      await completeRequest(
        { projectId: "p", conversationId: "c", text: "git p" },
        zshOptions(completion),
      ),
    ).toEqual({ status: 200, body: { status: "unavailable", reason } });
  },
);

it("実行先へ移れないときは 409 conflict を返す", async () => {
  const completion = vi.fn(async () => ({ status: "gone" as const }));
  expect(
    await completeRequest(
      { projectId: "p", conversationId: "c", text: "git p" },
      zshOptions(completion),
    ),
  ).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "実行先の場所が見つかりません" } },
  });
});

it.each([
  ["空", "", "補完する文を入れてください"],
  ["空白だけ", "   ", "補完する文を入れてください"],
  ["改行を含む", "git\np", "補完する文に改行と NUL は書けません。"],
  ["CR を含む", "git\rp", "補完する文に改行と NUL は書けません。"],
  ["NUL を含む", "git\0p", "補完する文に改行と NUL は書けません。"],
  ["64 KiB 超", "a".repeat(64 * 1024 + 1), "補完する文が長すぎます。64 KiB までです"],
])("text が %s のときは 400 invalid_input を返す", async (_case, text, message) => {
  const completion = vi.fn();
  expect(
    await completeRequest({ projectId: "p", conversationId: "c", text }, zshOptions(completion)),
  ).toEqual({ status: 400, body: { error: { code: "invalid_input", message } } });
  expect(completion).not.toHaveBeenCalled();
});

it("本文が JSON として読めないときと実行先の指定が不正なときは 400 invalid_input を返す", async () => {
  expect(await completeRequest("{", zshOptions(vi.fn()))).toEqual({
    status: 400,
    body: { error: { code: "invalid_input", message: "補完の要求を読み取れませんでした。" } },
  });
  expect(
    await completeRequest(
      { projectId: null, conversationId: "c", text: "git p" },
      zshOptions(vi.fn()),
    ),
  ).toEqual({
    status: 400,
    body: {
      error: {
        code: "invalid_input",
        message: "プロジェクトを渡さないときは、worktree と会話も渡せません",
      },
    },
  });
});

it("プロジェクト・会話・worktree が無いときは 404 not_found、作業場所が消えているときは 409 conflict を返す", async () => {
  const completion = vi.fn();
  expect(
    await completeRequest(
      { projectId: "missing", conversationId: null, text: "git p" },
      zshOptions(completion),
    ),
  ).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "プロジェクトがありません" } },
  });
  expect(
    await completeRequest(
      { projectId: "p", conversationId: "missing", text: "git p" },
      zshOptions(completion),
    ),
  ).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "会話がありません" } },
  });
  database.sqlite.prepare("UPDATE conversations SET removed_worktree_id='w' WHERE id='c'").run();
  expect(
    await completeRequest(
      { projectId: "p", conversationId: "c", text: "git p" },
      zshOptions(completion),
    ),
  ).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "worktree がありません。指示を送ると worktree を作り直します",
      },
    },
  });
  database.sqlite.prepare("UPDATE projects SET path=? WHERE id='p'").run(join(root, "gone"));
  expect(
    await completeRequest(
      { projectId: "p", conversationId: null, text: "git p" },
      zshOptions(completion),
    ),
  ).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "実行先の場所が見つかりません" } },
  });
  expect(completion).not.toHaveBeenCalled();
});
