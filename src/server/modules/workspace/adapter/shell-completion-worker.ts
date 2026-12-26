import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { spawn as spawnPty, type IPty } from "node-pty";
import type { ShellCompletionCandidate } from "../../../../shared/api/command-shell";
import type { Logger } from "../../../../shared/log";
import { shellEnvironment } from "../domain/shell-command";
import type {
  ShellCompletionWorkerOutcome,
  ShellCompletionWorkerPort,
} from "../usecase/shell-completion";
import { stopTerminalJobs, waitForInputMode } from "./terminal-jobs";
import { prepareZshCompletion, type ZshCompletionStartup } from "./zsh-startup";

const TERM = "xterm-256color";
const TRIGGER_KEY = "\x18\x1f";

export type CompletionClock = {
  after(ms: number, run: () => void): () => void;
};

export type ShellCompletionWorkerOptions = {
  env?: NodeJS.ProcessEnv;
  home?: string;
  shell?: string;
  spawn?: typeof spawnPty;
  stopJobs?: (pty: Pick<IPty, "pid">, isRunning: () => boolean) => Promise<void>;
  waitForInputMode?: (pty: Pick<IPty, "pid">, active: () => boolean) => true | Promise<boolean>;
  clock?: CompletionClock;
  log?: Logger;
  requestTimeoutMs?: number;
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
};

export type ShellCompletionWorker = ShellCompletionWorkerPort & {
  close(): Promise<void>;
};

const defaultClock: CompletionClock = {
  after(ms, run) {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

function quoted(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

type Job = {
  id: string;
  cwd: string;
  text: string;
  resolve(outcome: ShellCompletionWorkerOutcome): void;
  settled: boolean;
  canceled: boolean;
  abort?: () => void;
};

type Running = {
  pty: IPty;
  startup: ZshCompletionStartup;
  exited: boolean;
  discarded: boolean;
  exitPromise: Promise<void>;
  markExited: () => void;
};

type ResultValue = { kind: "gone" } | { kind: "listed"; candidates: ShellCompletionCandidate[] };

type WaitOutcome<T> =
  | { kind: "value"; value: T }
  | { kind: "timeout" }
  | { kind: "exited" }
  | { kind: "stopped" };

function waitFor<T>(
  check: () => T | null,
  options: {
    clock: CompletionClock;
    intervalMs: number;
    timeoutMs?: number;
    timeout?: Promise<"timeout">;
    exited: Promise<void>;
  },
): { promise: Promise<WaitOutcome<T>>; cancel(): void } {
  let settled = false;
  let cancelPoll: (() => void) | undefined;
  let cancelTimeout: (() => void) | undefined;
  let finish!: (outcome: WaitOutcome<T>) => void;
  const promise = new Promise<WaitOutcome<T>>((resolve) => {
    finish = (outcome) => {
      if (settled) return;
      settled = true;
      cancelPoll?.();
      cancelTimeout?.();
      resolve(outcome);
    };
    if (options.timeout) void options.timeout.then(() => finish({ kind: "timeout" }));
    else if (options.timeoutMs !== undefined)
      cancelTimeout = options.clock.after(options.timeoutMs, () => finish({ kind: "timeout" }));
    void options.exited.then(() => finish({ kind: "exited" }));
    const tick = () => {
      if (settled) return;
      const value = check();
      if (value !== null) {
        finish({ kind: "value", value });
        return;
      }
      cancelPoll = options.clock.after(options.intervalMs, tick);
    };
    tick();
  });
  return { promise, cancel: () => finish({ kind: "stopped" }) };
}

function makeDeadline(clock: CompletionClock, ms: number) {
  let resolve!: (value: "timeout") => void;
  const promise = new Promise<"timeout">((res) => {
    resolve = res;
  });
  const cancel = clock.after(ms, () => resolve("timeout"));
  return { promise, cancel };
}

function readResultFile(path: string, id: string): ResultValue | null {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] !== id) return null;
  if (lines.at(-1) !== "done") return null;
  const middle = lines.slice(1, -1);
  if (middle.length === 1 && middle[0] === "gone") return { kind: "gone" };
  const candidates: ShellCompletionCandidate[] = [];
  for (const line of middle) {
    const tab = line.indexOf("\t");
    if (tab < 0) return null;
    const kind = line.slice(0, tab);
    const text = line.slice(tab + 1);
    if (kind !== "d" && kind !== "f") return null;
    candidates.push({ text, directory: kind === "d" });
  }
  return { kind: "listed", candidates };
}

export function createShellCompletionWorker(
  options: ShellCompletionWorkerOptions = {},
): ShellCompletionWorker {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const shell = options.shell ?? (env.SHELL || "/bin/zsh");
  const clock = options.clock ?? defaultClock;
  const spawn = options.spawn ?? spawnPty;
  const stopJobs = options.stopJobs ?? stopTerminalJobs;
  const waitInput = options.waitForInputMode ?? waitForInputMode;
  const requestTimeoutMs = options.requestTimeoutMs ?? 2000;
  const startupTimeoutMs = options.startupTimeoutMs ?? 5000;
  const pollIntervalMs = options.pollIntervalMs ?? 15;

  let closed = false;
  let running: Running | null = null;
  let startingProc: Running | null = null;
  let starting: Promise<"ready" | "timeout" | "exited" | "startup_failed" | "closed"> | null = null;
  let startCancel: (() => void) | null = null;
  let current: Job | null = null;
  let pumping = false;
  const queue: Job[] = [];

  const logWarn = (message: string) =>
    options.log?.({ level: "warn", component: "server.shell-completion", message });

  function makeRunning(pty: IPty, startup: ZshCompletionStartup): Running {
    let markExited!: () => void;
    const exitPromise = new Promise<void>((resolve) => {
      markExited = resolve;
    });
    return { pty, startup, exited: false, discarded: false, exitPromise, markExited };
  }

  function onExit(proc: Running) {
    if (proc.exited) return;
    const active = running === proc || startingProc === proc;
    proc.exited = true;
    proc.markExited();
    if (running === proc) running = null;
    if (startingProc === proc) startingProc = null;
    proc.startup.cleanup();
    if (closed || proc.discarded || !active) return;
    failAll("exited");
  }

  async function discardProcess(proc: Running, stop: boolean) {
    proc.discarded = true;
    if (running === proc) running = null;
    if (startingProc === proc) startingProc = null;
    if (stop && !proc.exited) {
      try {
        await stopJobs(proc.pty, () => !proc.exited);
      } catch {
        logWarn("補完のシェルを止められませんでした。");
        try {
          proc.pty.kill("SIGKILL");
        } catch (error) {
          logWarn(error instanceof Error ? error.message : "補完のシェルを止められませんでした。");
        }
      }
    }
    proc.startup.cleanup();
  }

  function failAll(reason: "timeout" | "exited" | "startup_failed") {
    const jobs = current ? [current, ...queue] : [...queue];
    current = null;
    queue.length = 0;
    for (const job of jobs) job.resolve({ status: "unavailable", reason });
    const proc = running ?? startingProc;
    if (proc) void discardProcess(proc, !proc.exited);
  }

  async function startProcess(): Promise<
    "ready" | "timeout" | "exited" | "startup_failed" | "closed"
  > {
    let startup: ZshCompletionStartup | undefined;
    let pty: IPty;
    try {
      startup = prepareZshCompletion(env);
      pty = spawn(shell, ["-i"], {
        cwd: home,
        cols: 80,
        rows: 24,
        env: { ...shellEnvironment(env), TERM, ZDOTDIR: startup.dir },
        name: TERM,
      });
    } catch {
      startup?.cleanup();
      return "startup_failed";
    }
    const startedAt = performance.now();
    let debugOutput = "";
    const proc = makeRunning(pty, startup);
    startingProc = proc;
    pty.onData((data) => {
      debugOutput = (debugOutput + data).slice(-2000);
    });
    pty.onExit(() => onExit(proc));
    pty.write(`. ${quoted(startup.initPath)}\n`);
    const wait = waitFor(() => (existsSync(startup.startedPath) ? true : null), {
      clock,
      intervalMs: pollIntervalMs,
      timeoutMs: startupTimeoutMs,
      exited: proc.exitPromise,
    });
    startCancel = () => wait.cancel();
    const outcome = await wait.promise;
    startCancel = null;
    if (startingProc === proc) startingProc = null;
    if (outcome.kind === "value" && !closed) {
      console.error(`[completion] startup ready ${Math.round(performance.now() - startedAt)}ms`);
      running = proc;
      return "ready";
    }
    if (outcome.kind === "stopped" || closed) {
      await discardProcess(proc, true);
      return "closed";
    }
    if (outcome.kind === "timeout") {
      console.error(
        `[completion] startup timeout ${Math.round(performance.now() - startedAt)}ms output=${JSON.stringify(debugOutput)}`,
      );
      await discardProcess(proc, true);
      return "timeout";
    }
    if (outcome.kind === "exited") return "exited";
    await discardProcess(proc, true);
    return "startup_failed";
  }

  async function ensureStarted(): Promise<
    "ready" | "timeout" | "exited" | "startup_failed" | "closed"
  > {
    if (running && !running.exited) return "ready";
    if (starting) return starting;
    starting = startProcess();
    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  function writeRequest(proc: Running, job: Job) {
    const tmp = `${proc.startup.requestPath}.tmp`;
    writeFileSync(tmp, `${job.id}\n${job.cwd}\n${job.text}\n`, { mode: 0o600 });
    renameSync(tmp, proc.startup.requestPath);
  }

  async function runJob(proc: Running, job: Job) {
    writeRequest(proc, job);
    const deadline = makeDeadline(clock, requestTimeoutMs);
    const mode = await Promise.race([
      Promise.resolve()
        .then(() => waitInput(proc.pty, () => !proc.exited))
        .then(
          (ok) => (ok ? ("ok" as const) : ("failed" as const)),
          () => "failed" as const,
        ),
      proc.exitPromise.then(() => "exited" as const),
      deadline.promise.then(() => "timeout" as const),
    ]);
    if (mode !== "ok") {
      console.error(`[completion] waitInput mode=${mode}`);
      deadline.cancel();
      if (mode === "exited") return;
      failAll("timeout");
      return;
    }
    if (job.canceled) {
      deadline.cancel();
      return;
    }
    proc.pty.write(TRIGGER_KEY);
    const resultPath = proc.startup.resultPath(job.id);
    const wait = waitFor(() => readResultFile(resultPath, job.id), {
      clock,
      intervalMs: pollIntervalMs,
      timeout: deadline.promise,
      exited: proc.exitPromise,
    });
    const outcome = await wait.promise;
    deadline.cancel();
    if (outcome.kind === "value") {
      rmSync(resultPath, { force: true });
      if (outcome.value.kind === "gone") job.resolve({ status: "gone" });
      else job.resolve({ status: "listed", candidates: outcome.value.candidates });
      return;
    }
    if (outcome.kind === "timeout") {
      console.error("[completion] request timeout");
      failAll("timeout");
    }
  }

  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      while (!closed && queue.length > 0) {
        if (!running || running.exited) {
          const started = await ensureStarted();
          if (started !== "ready") {
            if (started !== "closed") failAll(started);
            return;
          }
        }
        const job = queue.shift();
        if (!job) break;
        if (job.settled) continue;
        current = job;
        try {
          await runJob(running!, job);
        } catch {
          failAll("timeout");
        }
        current = null;
      }
    } finally {
      pumping = false;
      if (!closed && queue.length > 0 && !current) void pump();
    }
  }

  const complete: ShellCompletionWorkerPort["complete"] = (input, signal) =>
    new Promise<ShellCompletionWorkerOutcome>((resolve) => {
      const job: Job = {
        id: input.id,
        cwd: input.cwd,
        text: input.text,
        resolve,
        settled: false,
        canceled: false,
      };
      const settle = (outcome: ShellCompletionWorkerOutcome) => {
        if (job.settled) return;
        job.settled = true;
        job.abort?.();
        job.abort = undefined;
        resolve(outcome);
      };
      job.resolve = settle;
      if (closed) {
        settle({ status: "unavailable", reason: "exited" });
        return;
      }
      if (signal?.aborted) {
        job.canceled = true;
        settle({ status: "canceled" });
        return;
      }
      const onAbort = () => {
        job.canceled = true;
        const index = queue.indexOf(job);
        if (index >= 0) queue.splice(index, 1);
        settle({ status: "canceled" });
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      job.abort = () => signal?.removeEventListener("abort", onAbort);
      queue.push(job);
      void pump();
    });

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    const jobs = current ? [current, ...queue] : [...queue];
    current = null;
    queue.length = 0;
    for (const job of jobs) job.resolve({ status: "unavailable", reason: "exited" });
    startCancel?.();
    if (running) await discardProcess(running, true);
    if (starting) await starting;
  }

  return { complete, close };
}
