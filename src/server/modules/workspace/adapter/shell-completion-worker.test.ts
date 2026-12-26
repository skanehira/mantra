import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IPty, spawn as spawnPty } from "node-pty";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { ShellCompletionCandidate } from "../../../../shared/api/command-shell";
import {
  createShellCompletionWorker,
  type CompletionClock,
  type ShellCompletionWorker,
} from "./shell-completion-worker";

const TRIGGER = "\x18\x1f";

function fakeClock() {
  let now = 0;
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  const clock: CompletionClock = {
    after(ms, run) {
      const timer = { at: now + ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  return {
    clock,
    advance(ms: number) {
      now += ms;
      for (;;) {
        const due = timers
          .filter((timer) => !timer.cancelled && timer.at <= now)
          .sort((a, b) => a.at - b.at);
        if (!due.length) break;
        const timer = due[0]!;
        timer.cancelled = true;
        timer.run();
      }
    },
  };
}

async function flush() {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

class FakeCompletionPty {
  readonly written: string[] = [];
  readonly dir: string;
  readonly pid: number;
  autoStart = true;
  onTrigger?: (pty: FakeCompletionPty) => void;
  private exited = false;
  private readonly exits = new Set<(event: { exitCode: number; signal?: number }) => void>();
  constructor(pid: number, options: { env?: Record<string, string | undefined> }) {
    this.pid = pid;
    this.dir = options.env?.ZDOTDIR ?? "";
  }
  onData() {
    return { dispose: () => {} };
  }
  onExit(listener: (event: { exitCode: number; signal?: number }) => void) {
    this.exits.add(listener);
    return { dispose: () => this.exits.delete(listener) };
  }
  pause() {}
  resume() {}
  resize() {}
  write(data: string) {
    this.written.push(data);
    if (data.startsWith(". ")) {
      if (this.autoStart) writeFileSync(join(this.dir, "started"), "1");
      return;
    }
    if (data === TRIGGER) this.onTrigger?.(this);
  }
  kill() {
    this.exit({ exitCode: 0, signal: 9 });
  }
  exit(event: { exitCode: number; signal?: number }) {
    if (this.exited) return;
    this.exited = true;
    for (const listener of this.exits) listener(event);
  }
  request(): { id: string; cwd: string; text: string } {
    const [id = "", cwd = "", text = ""] = readFileSync(join(this.dir, "request"), "utf8").split(
      "\n",
    );
    return { id, cwd, text };
  }
  respond(
    result: { status: "listed"; candidates: ShellCompletionCandidate[] } | { status: "gone" },
  ) {
    const { id } = this.request();
    const lines = [id];
    if (result.status === "gone") lines.push("gone");
    else
      for (const candidate of result.candidates)
        lines.push(`${candidate.directory ? "d" : "f"}\t${candidate.text}`);
    lines.push("done");
    const path = join(this.dir, `result-${id}`);
    writeFileSync(`${path}.tmp`, `${lines.join("\n")}\n`);
    renameSync(`${path}.tmp`, path);
  }
}

function fixture(options: { waitMode?: () => true | Promise<boolean> } = {}) {
  const clock = fakeClock();
  const spawned: FakeCompletionPty[] = [];
  const stopped: number[] = [];
  let pid = 1000;
  const spawner = {
    spawned,
    stopped,
    clock,
    failSpawn: false,
    autoStart: true,
    spawn: ((_file: string, _args: unknown, opts: { env?: Record<string, string | undefined> }) => {
      if (spawner.failSpawn) throw new Error("spawn failed");
      const pty = new FakeCompletionPty(++pid, opts);
      pty.autoStart = spawner.autoStart;
      spawned.push(pty);
      return pty as unknown as IPty;
    }) as typeof spawnPty,
    stopJobs: async (pty: { pid: number }) => {
      spawner.stopped.push(pty.pid);
      spawned.find((candidate) => candidate.pid === pty.pid)?.exit({ exitCode: 0, signal: 9 });
    },
    latest: () => spawned.at(-1)!,
  };
  const worker = createShellCompletionWorker({
    env: { HOME: "/home", PATH: "/bin", SHELL: "/bin/zsh" },
    home: "/home",
    shell: "/bin/zsh",
    spawn: spawner.spawn,
    stopJobs: spawner.stopJobs,
    waitForInputMode: options.waitMode ?? (() => true),
    clock: clock.clock,
    requestTimeoutMs: 2000,
    startupTimeoutMs: 5000,
    pollIntervalMs: 15,
  });
  return { worker, spawner, clock };
}

describe("zsh の補完のプロセス", () => {
  let worker: ShellCompletionWorker | undefined;
  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  it("問い合わせを 1 件ずつ順に扱い、候補を zsh が返した順に返す", async () => {
    const f = fixture();
    worker = f.worker;
    const first = worker.complete({ id: "r1", cwd: "/project", text: "git p" });
    await flush();
    const pty = f.spawner.latest();
    expect(pty.written[0]).toMatch(/^\. /);
    expect(pty.written.at(-1)).toBe(TRIGGER);
    expect(pty.request()).toEqual({ id: "r1", cwd: "/project", text: "git p" });
    const second = worker.complete({ id: "r2", cwd: "/project", text: "git push --" });
    await flush();
    expect(pty.written.filter((data) => data === TRIGGER)).toHaveLength(1);
    expect(pty.request().id).toBe("r1");
    pty.respond({
      status: "listed",
      candidates: [
        { text: "pull", directory: false },
        { text: "push", directory: false },
      ],
    });
    f.clock.advance(15);
    await flush();
    expect(await first).toEqual({
      status: "listed",
      candidates: [
        { text: "pull", directory: false },
        { text: "push", directory: false },
      ],
    });
    await flush();
    expect(pty.request().id).toBe("r2");
    expect(pty.written.filter((data) => data === TRIGGER)).toHaveLength(2);
    pty.respond({
      status: "listed",
      candidates: [{ text: "--force", directory: false }],
    });
    f.clock.advance(15);
    await flush();
    expect(await second).toEqual({
      status: "listed",
      candidates: [{ text: "--force", directory: false }],
    });
    expect(f.spawner.spawned).toHaveLength(1);
  });

  it("Ubuntu のシステム zshrc が compinit を呼ばないよう、起動の .zshenv で skip_global_compinit を立てる", async () => {
    const f = fixture();
    worker = f.worker;
    const result = worker.complete({ id: "r1", cwd: "/project", text: "git p" });
    await flush();
    const pty = f.spawner.latest();
    expect(readFileSync(join(pty.dir, ".zshenv"), "utf8")).toContain("skip_global_compinit=1");
    pty.respond({ status: "listed", candidates: [] });
    f.clock.advance(15);
    await flush();
    expect(await result).toEqual({ status: "listed", candidates: [] });
  });

  it("起動してから icanon が解除されるのを待ってから補完のキーを送る", async () => {
    let release!: (value: boolean) => void;
    const mode = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    const f = fixture({ waitMode: () => mode });
    worker = f.worker;
    const result = worker.complete({ id: "r1", cwd: "/project", text: "git p" });
    await flush();
    const pty = f.spawner.latest();
    expect(pty.written).toHaveLength(1);
    release(true);
    await flush();
    expect(pty.written.at(-1)).toBe(TRIGGER);
    pty.respond({ status: "listed", candidates: [] });
    f.clock.advance(15);
    await flush();
    expect(await result).toEqual({ status: "listed", candidates: [] });
  });

  it("入力待ちの確認が失敗しても問い合わせを止めず、timeout を返す", async () => {
    const f = fixture({ waitMode: () => Promise.reject(new Error("stty failed")) });
    worker = f.worker;
    const result = worker.complete({ id: "r1", cwd: "/project", text: "git p" });
    await flush();
    expect(await result).toEqual({ status: "unavailable", reason: "timeout" });
    expect(f.spawner.stopped).toEqual([f.spawner.latest().pid]);
  });

  it("補完が 2 秒を超えると処理中と待ち行列の問い合わせに timeout を返して止め、次の問い合わせで起動し直す", async () => {
    const f = fixture();
    worker = f.worker;
    const first = worker.complete({ id: "r1", cwd: "/project", text: "git p" });
    const queued = worker.complete({ id: "r2", cwd: "/project", text: "git pu" });
    await flush();
    const pty = f.spawner.latest();
    f.clock.advance(2000);
    await flush();
    expect(await first).toEqual({ status: "unavailable", reason: "timeout" });
    expect(await queued).toEqual({ status: "unavailable", reason: "timeout" });
    expect(f.spawner.stopped).toEqual([pty.pid]);
    const next = worker.complete({ id: "r3", cwd: "/project", text: "git push" });
    await flush();
    expect(f.spawner.spawned).toHaveLength(2);
    const restarted = f.spawner.latest();
    restarted.respond({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
    });
    f.clock.advance(15);
    await flush();
    expect(await next).toEqual({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
    });
  });

  it("zsh のプロセスが自分で終わると処理中と待ち行列に exited を返し、次の問い合わせで起動し直す", async () => {
    const f = fixture();
    worker = f.worker;
    const first = worker.complete({ id: "r1", cwd: "/project", text: "git p" });
    const queued = worker.complete({ id: "r2", cwd: "/project", text: "git pu" });
    await flush();
    const pty = f.spawner.latest();
    pty.exit({ exitCode: 1 });
    await flush();
    expect(await first).toEqual({ status: "unavailable", reason: "exited" });
    expect(await queued).toEqual({ status: "unavailable", reason: "exited" });
    const next = worker.complete({ id: "r3", cwd: "/project", text: "git push" });
    await flush();
    expect(f.spawner.spawned).toHaveLength(2);
    f.spawner.latest().respond({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
    });
    f.clock.advance(15);
    await flush();
    expect((await next).status).toBe("listed");
  });

  it("起動が 5 秒を超えると timeout を返して止め、起動できないときは startup_failed を返す", async () => {
    const f = fixture();
    worker = f.worker;
    f.spawner.autoStart = false;
    const slow = worker.complete({ id: "r1", cwd: "/project", text: "git p" });
    await flush();
    const pty = f.spawner.latest();
    f.clock.advance(5000);
    await flush();
    expect(await slow).toEqual({ status: "unavailable", reason: "timeout" });
    expect(f.spawner.stopped).toEqual([pty.pid]);
    f.spawner.autoStart = true;
    f.spawner.failSpawn = true;
    expect(await worker.complete({ id: "r2", cwd: "/project", text: "git p" })).toEqual({
      status: "unavailable",
      reason: "startup_failed",
    });
    f.spawner.failSpawn = false;
    const next = worker.complete({ id: "r3", cwd: "/project", text: "git p" });
    await flush();
    expect(f.spawner.spawned).toHaveLength(2);
    f.spawner.latest().respond({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
    });
    f.clock.advance(15);
    await flush();
    expect((await next).status).toBe("listed");
  });

  it("実行先へ移れないときは gone を返す", async () => {
    const f = fixture();
    worker = f.worker;
    const result = worker.complete({ id: "r1", cwd: "/gone", text: "git p" });
    await flush();
    f.spawner.latest().respond({ status: "gone" });
    f.clock.advance(15);
    await flush();
    expect(await result).toEqual({ status: "gone" });
  });

  it("待ち行列の問い合わせは取り消して外し、処理中の問い合わせを取り消すと結果を捨てて次を順に扱う", async () => {
    const f = fixture();
    worker = f.worker;
    const firstAbort = new AbortController();
    const first = worker.complete({ id: "r1", cwd: "/project", text: "git p" }, firstAbort.signal);
    const queuedAbort = new AbortController();
    const queued = worker.complete(
      { id: "r2", cwd: "/project", text: "git pu" },
      queuedAbort.signal,
    );
    await flush();
    const pty = f.spawner.latest();
    queuedAbort.abort();
    expect(await queued).toEqual({ status: "canceled" });
    firstAbort.abort();
    expect(await first).toEqual({ status: "canceled" });
    const third = worker.complete({ id: "r3", cwd: "/project", text: "git push" });
    await flush();
    expect(pty.request().id).toBe("r1");
    pty.respond({
      status: "listed",
      candidates: [{ text: "pull", directory: false }],
    });
    f.clock.advance(15);
    await flush();
    expect(pty.request().id).toBe("r3");
    expect(pty.written.filter((data) => data === TRIGGER)).toHaveLength(2);
    pty.respond({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
    });
    f.clock.advance(15);
    await flush();
    expect(await third).toEqual({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
    });
  });

  it("終了するときは待っている問い合わせに理由を返し、シェルと子のジョブを止める", async () => {
    const f = fixture();
    worker = f.worker;
    const pending = worker.complete({ id: "r1", cwd: "/project", text: "git p" });
    await flush();
    const pty = f.spawner.latest();
    await worker.close();
    expect(await pending).toEqual({ status: "unavailable", reason: "exited" });
    expect(f.spawner.stopped).toEqual([pty.pid]);
  });
});
