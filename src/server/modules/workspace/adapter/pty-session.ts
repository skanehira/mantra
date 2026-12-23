/// <reference types="vite/client" />

import { err, ok, type Result } from "neverthrow";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
import { spawn, type IPty } from "node-pty";
import { ulid } from "ulid";
import type { TerminalOutputFrame } from "../../../../shared/api/terminal";
import type { Logger } from "../../../../shared/log";
import { checkRunningTerminals } from "../domain/terminal-limit";
import { shellCommandArgs, shellEnvironment } from "../domain/shell-command";
import { preparePromptShell } from "./prompt-shell-init";
import type {
  TerminalLocation,
  SendPromptOutput,
  TerminalError,
  TerminalSessionsPort,
} from "../domain/terminal-ports";
import { stopTerminalJobs, terminalDirectoryKey, waitForInputMode } from "./terminal-jobs";
import supervisorCode from "./terminal-jobs.ts?raw";

const require = createRequire(import.meta.url);
const { Terminal } = require("@xterm/headless") as typeof import("@xterm/headless");
const { SerializeAddon } =
  require("@xterm/addon-serialize") as typeof import("@xterm/addon-serialize");

const TERM = "xterm-256color";
const SCROLLBACK = 10_000;
const PAUSE_OUTPUT_AT = 1024 * 1024;
const RESUME_OUTPUT_AT = 128 * 1024;

// Node.js が公開しないフラグは Darwin の sys/fcntl.h と Linux の asm-generic/fcntl.h に合わせる。
const DARWIN_O_SEARCH = 0x40000000 | constants.O_DIRECTORY;
const LINUX_O_PATH = 0o10000000;

type SendFrame = (frame: TerminalOutputFrame) => void;
export type TerminalConnection = {
  subscribe(send: SendFrame): () => void;
  input(data: string): void;
  resize(cols: number, rows: number): void;
};

export type PtySessions = TerminalSessionsPort & {
  find(id: string): TerminalConnection | undefined;
  close(): Promise<void>;
  prepareCleanup(
    worktreeId: string,
    path: string,
    directoryKey: string,
  ): (() => Promise<void>) | undefined;
};

export type StopTerminalJobs = typeof stopTerminalJobs;
type WaitForInputMode = (...args: Parameters<typeof waitForInputMode>) => true | Promise<boolean>;

function openSession(
  pty: IPty,
  cols: number,
  rows: number,
  directoryFd: number,
  stopJobs: StopTerminalJobs,
  exited: () => void,
  prompt?: SendPromptOutput,
  waitInput: WaitForInputMode = waitForInputMode,
) {
  const terminal = new Terminal({
    cols,
    rows,
    scrollback: SCROLLBACK,
    logLevel: "off",
    allowProposedApi: true,
  });
  const serializer = new SerializeAddon();
  terminal.loadAddon(serializer);
  const clients = new Set<SendFrame>();
  let markExited: () => void;
  const exit = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  let running = true;
  let exitFrame: Extract<TerminalOutputFrame, { type: "exit" }> | undefined;
  let queuedOutput = 0;
  let paused = false;
  let ending: Promise<void> | undefined;

  pty.onData((data) => {
    queuedOutput += data.length;
    if (!paused && queuedOutput >= PAUSE_OUTPUT_AT) {
      paused = true;
      pty.pause();
    }
    terminal.write(data, () => {
      queuedOutput -= data.length;
      prompt?.({ type: "output", data });
      for (const send of clients) send({ type: "output", data });
      if (paused && running && queuedOutput <= RESUME_OUTPUT_AT) {
        paused = false;
        pty.resume();
      }
    });
  });
  pty.onExit(({ exitCode, signal }) => {
    running = false;
    exited();
    closeSync(directoryFd);
    terminal.write("", () => {
      exitFrame = { type: "exit", code: exitCode, signal: signal || null };
      prompt?.(exitFrame);
      for (const send of clients) send(exitFrame);
      clients.clear();
      markExited();
    });
  });

  const active = () => running && !ending;
  const write = (data: string) => {
    if (active()) pty.write(data);
  };
  const connection: TerminalConnection = {
    subscribe(send) {
      let subscribed = true;
      terminal.write("", () => {
        if (!subscribed) return;
        send({
          type: "snapshot",
          data: serializer.serialize(),
          cols: terminal.cols,
          rows: terminal.rows,
        });
        if (exitFrame) send(exitFrame);
        else clients.add(send);
      });
      return () => {
        subscribed = false;
        clients.delete(send);
      };
    },
    input: write,
    resize(cols, rows) {
      if (!running || ending) return;
      pty.resize(cols, rows);
      terminal.write("", () => terminal.resize(cols, rows));
    },
  };

  return {
    connection,
    waitForInputMode: () => waitInput(pty, active),
    get running() {
      return running;
    },
    end() {
      ending ??= (async () => {
        if (running) await stopJobs(pty, () => running);
        const controller = new AbortController();
        try {
          await Promise.race([
            exit,
            sleep(2000, undefined, { signal: controller.signal }).then(() => {
              throw new Error("端末の終了を確認できませんでした。");
            }),
          ]);
        } finally {
          controller.abort();
        }
      })().catch((error: unknown) => {
        ending = undefined;
        throw error;
      });
      return ending;
    },
    async dispose() {
      await exit;
      terminal.write("", () => terminal.dispose());
    },
  };
}

type Session = ReturnType<typeof openSession> & {
  key: string;
  shell: string;
  spawned: Promise<boolean>;
  id: string;
  projectId: string | null;
  worktreeId: string | null;
  name: string;
  paths: Set<string>;
  destinations: Map<string | null, string>;
  notifyRemoved?: () => void;
};

function prepareStartMarker() {
  const dir = mkdtempSync(join(tmpdir(), "mantra-command-"));
  const marker = join(dir, "started");
  let exited: boolean | undefined;
  return {
    marker,
    async spawned() {
      while (exited === undefined && !existsSync(marker)) await sleep(15);
      return exited ?? true;
    },
    cleanup() {
      exited = existsSync(marker);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function directoryAt(path: string): Result<{ cwd: string; key: string }, TerminalError> {
  const missing = {
    code: "not_found",
    message: "ターミナルの作業ディレクトリがありません。",
  } as const;
  try {
    const cwd = realpathSync(path);
    const stat = statSync(cwd, { bigint: true });
    return stat.isDirectory() ? ok({ cwd, key: terminalDirectoryKey(stat) }) : err(missing);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    )
      return err(missing);
    return err({ code: "internal", message: "ターミナルの作業ディレクトリを開けませんでした。" });
  }
}

function openSearchableDirectory(cwd: string): number {
  if (process.platform === "darwin") return openSync(cwd, DARWIN_O_SEARCH);
  if (process.platform === "linux") {
    accessSync(cwd, constants.X_OK);
    return openSync(cwd, LINUX_O_PATH | constants.O_DIRECTORY);
  }
  return openSync(cwd, constants.O_RDONLY | constants.O_DIRECTORY);
}

async function endAll(sessions: Session[]) {
  const outcomes = await Promise.allSettled(sessions.map((session) => session.end()));
  const failed = outcomes.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

export function createPtySessions(
  options: {
    env?: NodeJS.ProcessEnv;
    spawn?: typeof spawn;
    stopJobs?: StopTerminalJobs;
    waitForInputMode?: WaitForInputMode;
    maxRunning?: number;
    log?: Logger;
    retryDelay?: () => Promise<void>;
    changed?: (projectId: string | null) => void;
  } = {},
): PtySessions {
  const paths = new Map<string, Session>();
  const directories = new Map<string, Session>();
  const ids = new Map<string, Session>();
  const prompts = new Set<Session>();
  const commands = new Set<Session>();
  let closed = false;

  function byPath(path: string, includeMissing = false): Session | undefined {
    const current = directoryAt(path);
    if (current.isOk()) return directories.get(current.value.key);
    if (includeMissing && current.error.code === "not_found") return paths.get(path);
    return undefined;
  }

  function start(
    location: TerminalLocation,
    size: { cols: number; rows: number },
    cwd: string,
    key: string,
    session?: Session,
    prompt?: SendPromptOutput,
    command?: { text: string; marker: ReturnType<typeof prepareStartMarker> },
  ): Result<Session, TerminalError> {
    const limited = checkRunningTerminals(
      [...ids.values(), ...prompts, ...commands].filter((old) => old.running).length,
      options.maxRunning,
    );
    if (limited.isErr()) return err(limited.error);

    const env = options.env ?? process.env;
    const shellEnv = shellEnvironment(env);
    const id = ulid();
    const shell = env.SHELL || "/bin/zsh";
    let startup: ReturnType<typeof preparePromptShell> | undefined;
    let pty: IPty | undefined;
    let directoryFd: number | undefined;
    try {
      directoryFd = openSearchableDirectory(cwd);
      if (terminalDirectoryKey(fstatSync(directoryFd, { bigint: true })) !== key)
        return err({
          code: "conflict",
          message: "ターミナルの作業ディレクトリが変わりました。開き直してください。",
        });
      if (prompt && !command) startup = preparePromptShell(shellEnv, shell);
      const marker = command?.marker ?? startup;
      pty = (options.spawn ?? spawn)(
        process.execPath,
        [
          "--input-type=module-typescript",
          "--eval",
          `${supervisorCode}\nawait superviseTerminal(...process.argv.slice(1));`,
          "--",
          shell,
          cwd,
          key,
          ...(marker ? [marker.marker] : []),
          ...(command ? shellCommandArgs(command.text) : []),
        ],
        {
          cwd: "/",
          cols: size.cols,
          rows: size.rows,
          env: { ...shellEnv, TERM },
          name: TERM,
        },
      );
      const opened = openSession(
        pty,
        size.cols,
        size.rows,
        directoryFd,
        options.stopJobs ?? stopTerminalJobs,
        () => {
          if (command) {
            commands.delete(next);
            command.marker.cleanup();
            void next.dispose();
          } else if (prompt) {
            prompts.delete(next);
            startup?.cleanup();
            void next.dispose();
          } else if (!closed) options.changed?.(location.projectId);
        },
        prompt,
        options.waitForInputMode,
      );
      directoryFd = undefined;
      const next = Object.assign(opened, {
        id,
        key,
        shell: basename(shell),
        spawned: command ? command.marker.spawned() : (startup?.spawned() ?? Promise.resolve(true)),
        projectId: location.projectId,
        worktreeId: location.worktreeId,
        name: location.name,
        paths: new Set([cwd, location.path]),
        destinations: session?.destinations ?? new Map<string | null, string>(),
      });
      return ok(next);
    } catch {
      startup?.cleanup();
      command?.marker.cleanup();
      pty?.kill("SIGKILL");
      return err({
        code: "internal",
        message: "シェルを開けませんでした。設定を確かめてください。",
      });
    } finally {
      if (directoryFd !== undefined) closeSync(directoryFd);
    }
  }

  async function releasePrompt(session: Session) {
    while (prompts.has(session) && session.running) {
      try {
        await session.end();
        return;
      } catch {
        options.log?.({
          level: "warn",
          component: "server.terminal",
          message: "一時端末の終了を確認できません。再試行します。",
        });
        await (options.retryDelay?.() ?? sleep(1000, undefined, { ref: false }));
      }
    }
  }

  async function releaseCommand(session: Session) {
    while (commands.has(session) && session.running) {
      try {
        await session.end();
        return;
      } catch {
        options.log?.({
          level: "warn",
          component: "server.terminal",
          message: "コマンドの終了を確認できません。再試行します。",
        });
        await (options.retryDelay?.() ?? sleep(1000, undefined, { ref: false }));
      }
    }
  }

  return {
    openPrompt(location, size, send) {
      if (closed) return err({ code: "conflict", message: "端末を終了しています。" });
      const found = directoryAt(location.path);
      if (found.isErr()) return err(found.error);
      const { cwd, key } = found.value;
      const opened = start(location, size, cwd, key, undefined, send);
      if (opened.isErr()) return err(opened.error);
      const session = opened.value;
      prompts.add(session);
      return ok({
        cwd,
        shell: session.shell,
        spawned: session.spawned,
        waitForInputMode: session.waitForInputMode,
        input: (data) => session.connection.input(data),
        resize: (cols, rows) => session.connection.resize(cols, rows),
        end: () => {
          void releasePrompt(session);
        },
      });
    },
    openCommand(location, size, command, send) {
      if (closed) return err({ code: "conflict", message: "端末を終了しています。" });
      const found = directoryAt(location.path);
      if (found.isErr()) return err(found.error);
      const { cwd, key } = found.value;
      const marker = prepareStartMarker();
      const opened = start(location, size, cwd, key, undefined, send, {
        text: command,
        marker,
      });
      if (opened.isErr()) {
        marker.cleanup();
        return err(opened.error);
      }
      const session = opened.value;
      commands.add(session);
      session.notifyRemoved = () =>
        send({ type: "error", code: "conflict", message: "実行先が消えました" });
      return ok({
        shell: session.shell,
        cwd,
        spawned: session.spawned,
        interrupt: () => session.connection.input("\x03"),
        resize: (cols, rows) => session.connection.resize(cols, rows),
        end: () => {
          void releaseCommand(session);
        },
      });
    },
    open(location, size) {
      if (closed) return err({ code: "conflict", message: "端末を終了しています。" });
      const found = directoryAt(location.path);
      if (found.isErr()) return err(found.error);
      const { cwd, key } = found.value;
      let session = directories.get(key);
      const reused = session?.running ?? false;
      if (!session || !session.running) {
        const result = start(location, size, cwd, key, session);
        if (result.isErr()) return err(result.error);
        const next = result.value;
        if (session) {
          ids.delete(session.id);
          for (const alias of session.paths) if (paths.get(alias) === session) paths.delete(alias);
          void session.dispose();
        }
        directories.set(key, next);
        ids.set(next.id, next);
        session = next;
        options.changed?.(location.projectId);
      }

      session.paths.add(location.path);
      session.paths.add(cwd);
      paths.set(location.path, session);
      paths.set(cwd, session);
      if (size.conversationId !== null)
        session.destinations.set(location.projectId, size.conversationId);
      return ok({
        id: session.id,
        cwd,
        label: location.label,
        conversationId: session.destinations.get(location.projectId) ?? null,
        reused,
      });
    },
    has(id) {
      return ids.has(id);
    },
    projectId(id) {
      return ids.get(id)?.projectId;
    },
    runningId(path) {
      const session = byPath(path);
      return session?.running ? session.id : null;
    },
    prepareCleanup(worktreeId, path, directoryKey) {
      const current = directoryAt(path);
      if (current.isErr() || current.value.cwd !== path || current.value.key !== directoryKey)
        return;
      const session = directories.get(directoryKey);
      const all = [...prompts, ...commands].filter((item) => item.key === directoryKey);
      if (session) all.push(session);
      if (all.some((item) => item.running && item.worktreeId !== worktreeId)) return;
      return () => {
        for (const item of all) if (commands.has(item)) item.notifyRemoved?.();
        return endAll(all);
      };
    },
    async endAt(path) {
      const current = directoryAt(path);
      const matching = [...prompts, ...commands].filter((item) =>
        current.isOk() ? item.key === current.value.key : item.paths.has(path),
      );
      for (const item of matching) if (commands.has(item)) item.notifyRemoved?.();
      const ordinary = byPath(path, true);
      if (ordinary) matching.push(ordinary);
      await endAll(matching);
    },
    async end(id) {
      const session = ids.get(id);
      if (!session) return err({ code: "not_found", message: "ターミナルがありません" });
      try {
        await session.end();
        return ok(undefined);
      } catch {
        return err({ code: "internal", message: "端末の終了を確認できませんでした。" });
      }
    },
    running() {
      return [...ids.values()]
        .filter((session) => session.running)
        .map(({ id, projectId, worktreeId, name }) => ({ id, projectId, worktreeId, name }));
    },
    find(id) {
      return ids.get(id)?.connection;
    },
    async close() {
      closed = true;
      const sessions = [...ids.values()];
      try {
        await endAll([...prompts, ...commands, ...sessions]);
      } finally {
        for (const session of sessions) {
          if (session.running) continue;
          ids.delete(session.id);
          directories.delete(session.key);
          for (const path of session.paths) if (paths.get(path) === session) paths.delete(path);
          await session.dispose();
        }
      }
    },
  };
}
