import { statSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { createPtySessions } from "./pty-session";
import { once } from "node:events";
import { WebSocket } from "ws";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { fakePtySpawner } from "./fake-pty";
import { terminalFixture } from "./terminal-test-fixture";

describe("入力欄専用の擬似端末", () => {
  const pty = fakePtySpawner();
  const f = terminalFixture(pty);
  afterEach(() => {
    pty.autoStart = true;
  });
  function pendingMode() {
    let ready!: () => void;
    const wait = new Promise<boolean>((resolve) => {
      ready = () => resolve(true);
    });
    f.waitForInputMode = () => wait;
    return ready;
  }
  async function connect(origin = f.baseUrl) {
    const socket = new WebSocket(f.baseUrl + "/ws/prompt-shell", { origin });
    f.clients.push(socket);
    await once(socket, "open");
    return {
      socket,
      send: (frame: unknown) => socket.send(JSON.stringify(frame)),
      async next() {
        const [data] = await once(socket, "message");
        return JSON.parse(String(data)) as unknown;
      },
    };
  }
  async function open(overrides: Record<string, unknown> = {}) {
    const client = await connect();
    client.send({ type: "open", ...f.input, ...overrides });
    return { ...client, first: await client.next() };
  }
  it("通常の端末と同じ場所の別タブに混ぜず補完と履歴を渡し、台数だけ合算し、切断と削除で終了する", async () => {
    const id = await f.openId();
    const ordinary = pty.latest();
    const a = await open();
    const first = pty.latest();
    const b = await open();
    const second = pty.latest();
    expect(a.first).toEqual({ type: "opened", shell: "sh", cwd: f.worktree });
    expect(b.first).toEqual(a.first);
    a.send({ type: "input", data: "\t" });
    b.send({ type: "input", data: "\x1b[A" });
    b.send({ type: "resize", cols: 55, rows: 4 });
    const full = await open();
    expect(full.first).toEqual({
      type: "error",
      code: "conflict",
      message:
        "ターミナルが 3 個動いています。使わないターミナルを、左のツリーの dd か exit で終えてください",
    });
    expect([ordinary.written, first.written, second.written, second.resized]).toEqual([
      [],
      ["\t"],
      ["\x1b[A"],
      [{ cols: 55, rows: 4 }],
    ]);
    expect([f.sessions.running(), f.changedProjects]).toEqual([
      [{ id, projectId: "p", worktreeId: "w", name: "try-2" }],
      ["p"],
    ]);
    first.emit("one");
    second.emit("two");
    expect(await Promise.all([a.next(), b.next()])).toEqual([
      { type: "output", data: "one" },
      { type: "output", data: "two" },
    ]);
    const stopped = once(a.socket, "close");
    a.socket.close();
    await stopped;
    const home = await open({ projectId: null, worktreeId: null });
    expect(home.first).toEqual({ type: "opened", shell: "sh", cwd: f.root });
    const deleted = b.next();
    expect((await f.request("/api/worktrees/w", "DELETE")).status).toBe(200);
    expect(await deleted).toEqual({ type: "exit", code: 0, signal: 9 });
    const closing = home.next();
    await f.sessions.close();
    expect(await closing).toEqual({ type: "exit", code: 0, signal: 9 });
  });
  it("会話の worktree を開き、復元待ちならプロジェクト直下で代用しない", async () => {
    f.database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,worktree_id) VALUES ('c','p','chat',?,'w')",
      )
      .run(f.worktree);
    const target = { conversationId: "c", worktreeId: null };
    expect((await open(target)).first).toEqual({ type: "opened", cwd: f.worktree, shell: "sh" });
    f.database.sqlite
      .prepare("UPDATE conversations SET cwd=?, worktree_id=null, removed_worktree_id='w'")
      .run(f.project);
    expect((await open(target)).first).toEqual({
      type: "error",
      code: "conflict",
      message: "worktree がありません。作業場所を選び直してください",
    });
  });
  it.each([
    { path: "/tmp" },
    { conversationId: "other" },
    { projectId: null },
    { type: "input", data: "x" },
  ])("開始の形が不正なら接続を閉じる %j", async (frame) => {
    expect((await open(frame)).first).toEqual({
      type: "error",
      code: "invalid_input",
      message: "端末の操作を読み取れませんでした。",
    });
  });
  it("開始後のパス指定を拒否して専用の端末を閉じる", async () => {
    const client = await open();
    client.send({ type: "input", data: "x", path: "/tmp" });
    client.send({ type: "open", ...f.input });
    expect(await client.next()).toEqual({
      type: "error",
      code: "invalid_input",
      message: "端末の操作を読み取れませんでした。",
    });
    expect(pty.latest().written).toEqual([]);
  });
  it("一時端末の入力は UTF-8 で 64 KiB まで受け取り、超過で接続を閉じる", async () => {
    const client = await open();
    const data = "猫".repeat(21845) + "x";
    client.send({ type: "input", data });
    client.send({ type: "input", data: data + "a" });
    expect(await client.next()).toEqual({
      type: "error",
      code: "invalid_input",
      message: "入力は 64 KiB までです。分けて送ってください。",
    });
    expect(pty.latest().written).toEqual([data]);
  });
  it("起動直後に長いコマンドと続きのキーが届くと行単位の入力が解除されるまで待ち、一度だけ順に渡す", async () => {
    const ready = pendingMode();
    const client = await open();
    const child = pty.latest();
    const prefix = "x".repeat(1023);
    client.send({ type: "input", data: prefix });
    client.send({ type: "input", data: "猫" });
    client.send({ type: "input", data: "末尾" });
    client.send({ type: "input", data: "\r" });
    client.send({ type: "resize", cols: 50, rows: 6 });
    await vi.waitFor(() => expect(child.resized).toEqual([{ cols: 50, rows: 6 }]), { interval: 1 });
    expect(child.written).toEqual([prefix]);
    ready();
    await vi.waitFor(() => expect(child.written.join("")).toBe(prefix + "猫末尾\r"), {
      interval: 1,
    });
  });
  it.each([
    { key: "←", data: "\x1b[D" },
    { key: "Backspace", data: "echo AB\x7f" },
  ])(
    "起動時の短い返事はそのまま渡し、$key を含む入力から後は編集できるまで保留する",
    async ({ data }) => {
      const ready = pendingMode();
      const client = await open();
      const child = pty.latest();
      for (const input of ["ok", "\r", data, "end", "\r"])
        client.send({ type: "input", data: input });
      client.send({ type: "resize", cols: 55, rows: 4 });
      await vi.waitFor(() => expect(child.resized).toEqual([{ cols: 55, rows: 4 }]), {
        interval: 1,
      });
      expect(child.written).toEqual(["ok", "\r"]);
      ready();
      await vi.waitFor(() => expect(child.written.join("")).toBe("ok\r" + data + "end\r"), {
        interval: 1,
      });
    },
  );
  it("行の削除をシェルに渡せないときは、削除前のコマンドを実行せずに打ち切る", async () => {
    f.waitForInputMode = async () => false;
    const client = await open();
    for (const data of ["echo old", "\x15", "echo new", "\r"]) client.send({ type: "input", data });
    expect(await client.next()).toEqual({
      type: "error",
      code: "internal",
      message: "シェルが編集キーを受け取れません。起動設定を確かめてください。",
    });
    expect(pty.latest().written).toEqual(["echo old"]);
  });
  it("開いた後の最初の貼り付けが分割されて 128 KiB を超えても、全文と Enter を順に渡す", async () => {
    const ready = pendingMode();
    const client = await open();
    const child = pty.latest();
    const frames = ["a".repeat(1023), "b".repeat(65536), "c".repeat(65535)];
    for (const data of frames) client.send({ type: "input", data });
    client.send({ type: "resize", cols: 51, rows: 5 });
    await vi.waitFor(() => expect(child.resized).toEqual([{ cols: 51, rows: 5 }]), { interval: 1 });
    client.send({ type: "input", data: "d".repeat(65536) });
    client.send({ type: "input", data: "\r" });
    ready();
    await vi.waitFor(
      () => expect(child.written.join("")).toBe(frames.join("") + "d".repeat(65536) + "\r"),
      { interval: 1 },
    );
  });
  it("長い入力を安全に渡せないときは、コマンドも続く Enter も渡さずに失敗を返す", async () => {
    f.waitForInputMode = async () => false;
    const client = await open();
    client.send({ type: "input", data: "x".repeat(1024) });
    client.send({ type: "input", data: "\r" });
    expect(await client.next()).toEqual({
      type: "error",
      code: "internal",
      message: "シェルが長い入力を受け取れません。コマンドを短くしてください。",
    });
    expect(pty.latest().written).toEqual([]);
  });
  it("入力モードの確認中に切断したら保留したコマンドを渡さない", async () => {
    const ready = pendingMode();
    const client = await open();
    const child = pty.latest();
    client.send({ type: "input", data: "x".repeat(2000) });
    client.socket.close();
    await once(client.socket, "close");
    ready();
    await vi.waitFor(() => expect([child.written, child.running]).toEqual([[], false]), {
      interval: 1,
    });
  });
  it("シェルを起動できないときは失敗を通知し再試行しない", async () => {
    const previous = f.spawnPty;
    let attempts = 0;
    f.spawnPty = (...args) => {
      if (++attempts === 1) throw Error("failed");
      return previous(...args);
    };
    expect((await open()).first).toEqual({
      type: "error",
      code: "internal",
      message: "シェルを開けませんでした。設定を確かめてください。",
    });
    expect(attempts).toBe(1);
  });
  it("一時端末にはログイン用の環境だけを渡す", async () => {
    await open();
    expect(pty.latest().env).toEqual({
      HOME: f.root,
      PATH: "/usr/bin:/bin",
      SHELL: "/bin/sh",
      TERM: "xterm-256color",
    });
  });
  it("監視役だけ起動してシェルが開けなければ、最初に失敗を返す", async () => {
    pty.autoStart = false;
    f.spawnPty = (...args) => {
      const child = pty.spawn(...args);
      queueMicrotask(() => {
        pty.latest().emit("failure");
        pty.latest().exit({ exitCode: 127 });
      });
      return child;
    };
    expect((await open()).first).toEqual({
      type: "error",
      code: "internal",
      message: "シェルを開けませんでした。設定を確かめてください。",
    });
  });
  it("起動の通知より早く初期出力が届いても、開始、出力、終了コード 127 の順で返す", async () => {
    pty.autoStart = false;
    f.spawnPty = (...args) => {
      const child = pty.spawn(...args);
      queueMicrotask(() => {
        const current = pty.latest();
        current.emit("start");
        current.emit("prompt");
        current.startShell();
        current.exit({ exitCode: 127 });
      });
      return child;
    };
    const { socket, send } = await connect();
    const frames: unknown[] = [];
    socket.on("message", (data) =>
      frames.push(Buffer.isBuffer(data) ? JSON.parse(data.toString()) : data),
    );
    send({ type: "open", ...f.input });
    await once(socket, "close");
    expect(frames).toEqual([
      { type: "opened", shell: "sh", cwd: f.worktree },
      { type: "output", data: "start" },
      { type: "output", data: "prompt" },
      { type: "exit", code: 127, signal: null },
    ]);
  });
  it("起動待ちの入力を拒否し、起動中の端末も回収する", async () => {
    pty.autoStart = false;
    const client = await connect();
    client.send({ type: "open", ...f.input });
    client.send({ type: "input", data: "pwd" });
    expect(await client.next()).toEqual({
      type: "error",
      code: "invalid_input",
      message: "端末の操作を読み取れませんでした。",
    });
    expect([pty.latest().written, pty.latest().running]).toEqual([[], false]);
  });
  it("消えたディレクトリには起動しない", async () => {
    f.git.removeWorktree(f.worktree);
    expect((await open()).first).toEqual({
      type: "error",
      code: "not_found",
      message: "ターミナルの作業ディレクトリがありません。",
    });
  });
  it("別オリジンからは接続を許さない", async () => {
    await expect(connect("https://other.invalid")).rejects.toThrow(
      "Unexpected server response: 401",
    );
  });
});

describe("一時端末の回収", () => {
  const pty = fakePtySpawner();
  const f = terminalFixture(pty);
  function location() {
    return { projectId: "p", worktreeId: "w", path: f.worktree, label: "try-2", name: "try-2" };
  }
  it("切断時に停止できなければ通知し、台数に残したまま、再試行して解放する", async () => {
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
    const open = () => sessions.openPrompt(location(), f.input, () => {});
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
            message: "一時端末の終了を確認できません。再試行します。",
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
  it.each(["endAt", "prepareCleanup", "close"])(
    "%s で停止に失敗しても最後の端末の回収後に失敗を返す",
    async (path) => {
      let resume!: () => void;
      const wait = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let attempts = 0;
      const sessions = createPtySessions({
        spawn: pty.spawn,
        env: { SHELL: "/bin/sh" },
        stopJobs: async (target) => {
          if (++attempts === 1) throw Error("failed");
          await wait;
          await pty.stopJobs(target);
        },
      });
      const { dev, ino } = statSync(f.worktree, { bigint: true });
      sessions.openPrompt(location(), f.input, () => {});
      sessions.open(location(), f.input);
      let state = "pending";
      const stopping = (
        path === "close"
          ? sessions.close()
          : path === "endAt"
            ? sessions.endAt(f.worktree)
            : sessions.prepareCleanup("w", f.worktree, `${dev}:${ino}`)!()
      ).then(
        () => (state = "ok"),
        () => (state = "failed"),
      );
      try {
        await setImmediate();
        expect([attempts, state]).toEqual([2, "pending"]);
        resume();
        await stopping;
        expect(state).toBe("failed");
      } finally {
        resume();
        await sessions.close();
      }
    },
  );
});
