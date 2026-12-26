import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate, setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { WebSocket } from "ws";
import {
  commandShellOutputSchema,
  type CommandShellOutput,
} from "../../../../shared/api/command-shell";
import { fakePtySpawner } from "./fake-pty";
import { createPtySessions } from "./pty-session";
import {
  nextMatching,
  runningLimit,
  terminalFixture,
} from "../../../../test/terminal-test-fixture";

async function until(check: () => boolean, timeoutMs = 2000) {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("条件が成り立ちませんでした");
    await sleep(5);
  }
}

describe("コマンド行のシェルコマンドの接続", () => {
  const pty = fakePtySpawner();
  const f = terminalFixture(pty);
  afterEach(() => {
    pty.autoStart = true;
  });

  function connect(origin = f.baseUrl) {
    const socket = new WebSocket(`${f.baseUrl.replace("http:", "ws:")}/ws/command-shell`, {
      headers: { origin },
    });
    f.clients.push(socket);
    const history: CommandShellOutput[] = [];
    const listeners = new Set<(frame: CommandShellOutput) => void>();
    socket.on("message", (contents) => {
      const buffer = Array.isArray(contents)
        ? Buffer.concat(contents)
        : contents instanceof ArrayBuffer
          ? Buffer.from(contents)
          : contents;
      const frame = commandShellOutputSchema.parse(JSON.parse(buffer.toString()));
      history.push(frame);
      for (const listener of listeners) listener(frame);
    });
    const opened = once(socket, "open");
    void opened.catch(() => undefined);
    return {
      socket,
      history,
      opened,
      send: (frame: unknown) => socket.send(JSON.stringify(frame)),
      wait: (predicate: (frame: CommandShellOutput) => boolean) =>
        nextMatching(
          history,
          (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          predicate,
        ),
    };
  }

  async function run(overrides: Record<string, unknown> = {}, command = "git status") {
    const client = connect();
    await client.opened;
    client.send({ type: "run", ...f.input, command, ...overrides });
    return {
      ...client,
      first: await client.wait(({ type }) => type === "started" || type === "error"),
    };
  }

  it("シェルを -c で起動して started を最初の出力より先に返し、出力を分割して流し、大きさの変更と割り込みを渡して exit を返す", async () => {
    const client = await run();
    expect(client.first).toEqual({ type: "started", shell: "sh", cwd: f.worktree });
    const spawned = pty.latest();
    const after = spawned.args.slice(spawned.args.indexOf("--") + 1);
    expect({
      shell: after.slice(0, 2),
      args: after.slice(-2),
      env: spawned.env,
    }).toEqual({
      shell: ["/bin/sh", f.worktree],
      args: ["-c", "git status"],
      env: { HOME: f.root, PATH: "/usr/bin:/bin", SHELL: "/bin/sh", TERM: "xterm-256color" },
    });
    spawned.emit("one");
    spawned.emit("two");
    expect(await client.wait((frame) => frame.type === "output" && frame.data === "two")).toEqual({
      type: "output",
      data: "two",
    });
    expect(client.history.filter(({ type }) => type === "output")).toEqual([
      { type: "output", data: "one" },
      { type: "output", data: "two" },
    ]);
    client.send({ type: "resize", cols: 80, rows: 20 });
    client.send({ type: "interrupt" });
    await until(() => spawned.resized.length === 1 && spawned.written.length === 1);
    expect({ resized: spawned.resized, written: spawned.written }).toEqual({
      resized: [{ cols: 80, rows: 20 }],
      written: ["\x03"],
    });
    const closed = once(client.socket, "close");
    spawned.exit({ exitCode: 2 });
    expect(await client.wait((frame) => frame.type === "exit")).toEqual({
      type: "exit",
      code: 2,
      signal: null,
    });
    await closed;
    expect(f.sessions.running()).toEqual([]);
  });

  it("ID の組から実行先を決め、すべて null ならホーム、プロジェクトならプロジェクトのディレクトリ、会話なら会話の作業場所で動かす", async () => {
    expect((await run({ projectId: null, conversationId: null, worktreeId: null })).first).toEqual({
      type: "started",
      shell: "sh",
      cwd: f.root,
    });
    expect((await run({ conversationId: null, worktreeId: null })).first).toEqual({
      type: "started",
      shell: "sh",
      cwd: f.project,
    });
    const conversation = join(f.root, "conversation");
    mkdirSync(conversation);
    f.database.sqlite
      .prepare("INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c','p','chat',?)")
      .run(conversation);
    expect((await run({ conversationId: "c", worktreeId: null })).first).toEqual({
      type: "started",
      shell: "sh",
      cwd: conversation,
    });
  });

  it("所属先や場所が無ければ not_found、復元待ちの worktree なら conflict を返す", async () => {
    expect(
      (await run({ projectId: "missing", conversationId: null, worktreeId: null })).first,
    ).toEqual({
      type: "error",
      code: "not_found",
      message: "プロジェクトがありません",
    });
    const conversation = join(f.root, "conversation");
    mkdirSync(conversation);
    f.database.sqlite
      .prepare(
        "INSERT INTO conversations (id, project_id, kind, cwd, worktree_id, removed_worktree_id) VALUES ('c','p','chat',?,'w','w')",
      )
      .run(conversation);
    expect((await run({ conversationId: "c", worktreeId: null })).first).toEqual({
      type: "error",
      code: "conflict",
      message: "worktree がありません。指示を送ると worktree を作り直します",
    });
  });

  it("同時に起動できる数に数え、上限に当たると同じ理由の文を返す", async () => {
    const clients = [];
    for (let index = 0; index < runningLimit; index += 1) clients.push(await run());
    expect(clients.every(({ first }) => first.type === "started")).toBe(true);
    expect((await run()).first).toEqual({
      type: "error",
      code: "conflict",
      message: `ターミナルが ${runningLimit} 個動いています。使わないターミナルを、左のツリーの dd か exit で終えてください`,
    });
  });

  it.each([
    [
      "最初が run でない",
      { type: "resize", cols: 80, rows: 20 },
      "コマンドの実行を読み取れませんでした。",
    ],
    [
      "余分な項目がある",
      { type: "run", ...f.input, command: "git", path: "/tmp" },
      "コマンドの実行を読み取れませんでした。",
    ],
    [
      "コマンドが空",
      { type: "run", ...f.input, command: "   " },
      "実行するコマンドを入れてください",
    ],
    [
      "コマンドに改行",
      { type: "run", ...f.input, command: "a\nb" },
      "コマンドに改行と NUL は書けません。",
    ],
    [
      "コマンドに NUL",
      { type: "run", ...f.input, command: "a\0b" },
      "コマンドに改行と NUL は書けません。",
    ],
    [
      "コマンドが 64 KiB 超",
      { type: "run", ...f.input, command: "a".repeat(64 * 1024 + 1) },
      "コマンドが長すぎます。64 KiB までです",
    ],
    [
      "大きさが範囲外",
      { type: "run", ...f.input, command: "git", cols: 1, rows: 20 },
      "コマンドの実行を読み取れませんでした。",
    ],
  ])(
    "開始の形が不正なら invalid_input を返してシェルを起動しない (%s)",
    async (_case, frame, message) => {
      const client = connect();
      await client.opened;
      const before = pty.spawned.length;
      client.send(frame);
      expect(await client.wait(({ type }) => type === "error")).toEqual({
        type: "error",
        code: "invalid_input",
        message,
      });
      expect(pty.spawned.length).toBe(before);
    },
  );

  it("started より前の resize と interrupt や、started のあとの不正なフレームは invalid_input を返す", async () => {
    pty.autoStart = false;
    const before = pty.spawned.length;
    const client = connect();
    await client.opened;
    client.send({ type: "run", ...f.input, command: "git status" });
    await until(() => pty.spawned.length === before + 1);
    client.send({ type: "resize", cols: 80, rows: 20 });
    expect(await client.wait(({ type }) => type === "error")).toEqual({
      type: "error",
      code: "invalid_input",
      message: "コマンドの実行を読み取れませんでした。",
    });
    pty.autoStart = true;

    const second = await run();
    second.send({ type: "interrupt", extra: true });
    expect(await second.wait(({ type }) => type === "error")).toEqual({
      type: "error",
      code: "invalid_input",
      message: "コマンドの実行を読み取れませんでした。",
    });
  });

  it("シェルを開けなければ internal を返す", async () => {
    pty.autoStart = false;
    const before = pty.spawned.length;
    const client = connect();
    await client.opened;
    client.send({ type: "run", ...f.input, command: "git status" });
    await until(() => pty.spawned.length === before + 1);
    pty.latest().exit({ exitCode: 127 });
    expect(await client.wait(({ type }) => type === "error")).toEqual({
      type: "error",
      code: "internal",
      message: "シェルを開けませんでした。設定を確かめてください。",
    });
  });

  it("別オリジンからは接続を許さず、シェルを起動しない", async () => {
    const before = pty.spawned.length;
    const client = connect("https://other.invalid");
    await expect(client.opened).rejects.toThrow("Unexpected server response: 401");
    expect(pty.spawned.length).toBe(before);
  });

  it("接続が切れるとシェルと子のジョブを止める", async () => {
    const client = await run();
    const spawned = pty.latest();
    const closed = once(client.socket, "close");
    client.socket.close();
    await closed;
    await until(() => !spawned.running);
  });

  it("worktree の削除で実行先が消えましたと知らせて止め、サーバーの終了でも止める", async () => {
    const client = await run();
    const spawned = pty.latest();
    expect(await f.removeWorktree()).toEqual({
      name: "try-2",
      result: "removed",
      message: null,
      keptBranch: null,
    });
    expect(await client.wait(({ type }) => type === "error")).toEqual({
      type: "error",
      code: "conflict",
      message: "実行先が消えました",
    });
    await until(() => !spawned.running);

    const home = await run({ projectId: null, conversationId: null, worktreeId: null });
    const homeSpawned = pty.latest();
    const closed = once(home.socket, "close");
    await f.sessions.close();
    await closed;
    await until(() => !homeSpawned.running);
  });
});

describe("コマンド実行の寿命", () => {
  const pty = fakePtySpawner();
  const f = terminalFixture(pty);
  function location() {
    return { projectId: "p", worktreeId: "w", path: f.worktree, label: "try-2", name: "try-2" };
  }

  it("SHELL が zsh のコマンド実行でも一時端末の起動用ディレクトリを作らず、ZDOTDIR を差し替えない", async () => {
    const temp = mkdtempSync(join(tmpdir(), "mantra-command-test-"));
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = temp;
    const sessions = createPtySessions({
      spawn: pty.spawn,
      env: { SHELL: "/bin/zsh", HOME: f.root, PATH: "/usr/bin:/bin" },
      stopJobs: pty.stopJobs,
    });
    try {
      const opened = sessions.openCommand(location(), f.input, "echo hi", () => {});
      if (opened.isErr()) throw Error(opened.error.message);
      expect(pty.latest().env).toEqual({
        SHELL: "/bin/zsh",
        HOME: f.root,
        PATH: "/usr/bin:/bin",
        TERM: "xterm-256color",
      });
      await sessions.close();
      expect(readdirSync(temp).filter((name) => name.startsWith("mantra-prompt-"))).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it("中止や切断でコマンドの停止に失敗したら通知して再試行し、台数に残したまま解放する", async () => {
    const messages: unknown[] = [];
    let resume!: () => void;
    const retry = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let attempts = 0;
    const sessions = createPtySessions({
      spawn: pty.spawn,
      env: { SHELL: "/bin/sh" },
      maxRunning: 1,
      stopJobs: async (target) => {
        if (++attempts === 1) throw Error("private-output");
        await pty.stopJobs(target);
      },
      log: (entry) => messages.push(entry),
      retryDelay: () => retry,
    });
    const open = () => sessions.openCommand(location(), f.input, "echo hi", () => {});
    try {
      const started = open();
      if (started.isErr()) throw Error(started.error.message);
      started.value.end();
      await setImmediate();
      expect([messages, attempts, open().isErr()]).toEqual([
        [
          {
            level: "warn",
            component: "server.terminal",
            message: "コマンドの終了を確認できません。再試行します。",
          },
        ],
        1,
        true,
      ]);
      resume();
      await setImmediate();
      expect([attempts, open().isOk()]).toEqual([2, true]);
    } finally {
      resume();
      await sessions.close();
    }
  });
});
