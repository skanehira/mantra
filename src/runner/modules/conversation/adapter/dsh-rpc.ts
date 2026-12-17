import type { ChildProcess, ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OpenParams } from "../domain/agent-port";
import type { Clock } from "../domain/clock";
import { readChildOutput } from "./child-output";
import { dshProtocol } from "./dsh-protocol";

type DshProcess = Pick<ChildProcess, "on" | "once" | "kill" | "signalCode" | "exitCode"> &
  Pick<ChildProcessWithoutNullStreams, "stdin" | "stdout" | "stderr">;

export type DshProcessOptions = {
  clock: Clock;
  node: string;
  env: NodeJS.ProcessEnv;
  stateDir: string;
  id(): string;
  dshPath(): string | null;
  spawn(options: {
    command: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
  }): DshProcess;
  warn(message: string, context?: OpenParams["context"]): void;
};
type Launch = {
  cwd: string;
  mode: string;
  patch: string;
  presets?: string;
  prompt?: string;
  env?: Record<string, string>;
};
type ProcessEvents = { line(line: string): void; closed(error?: Error): void };
const unreadableLine = "DeepSeek Harness の行を読めませんでした。";

function redact(text: string) {
  return text
    .replace(/\b(Bearer\s+)[\w.~/+=*-]+/gi, "$1[REDACTED]")
    .replace(
      /\b((?:x-api-key|(?:[\w-]+_)?api[_-]?key|access[_-]?token)"?\s*[:=]\s*"?)[^\s",&]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\bsk-[\w*-]+/g, "[REDACTED]");
}

function dshBinary(options: DshProcessOptions) {
  const dir = options.dshPath();
  if (!dir) throw new Error("DeepSeek Harness の置き場所が設定されていません。");
  return join(dir, "apps/cli/lib/bin.js");
}

export function startDsh(options: DshProcessOptions, launch: Launch, events: ProcessEvents) {
  const binary = dshBinary(options);
  const dir = join(options.stateDir, "dsh");
  mkdirSync(dir, { recursive: true });
  const patch = join(dir, `patch-${options.id()}.yml`);
  const args = launch.prompt === undefined ? ["--profile", "acp"] : ["--profile", "headless"];
  if (launch.presets) args.push("--patch", launch.presets);
  args.push("--patch", patch);
  if (launch.prompt !== undefined) args.push("--json", launch.prompt);
  let child: DshProcess;
  writeFileSync(patch, launch.patch, { mode: 0o600, flag: "wx" });
  try {
    child = options.spawn({
      command: options.node,
      args: [binary, ...args],
      cwd: launch.cwd,
      env: { ...options.env, DSH_PERMISSION_MODE: launch.mode, ...launch.env },
    });
  } catch (error) {
    rmSync(patch, { force: true });
    throw error;
  }
  let lastError = "";
  let stopped = false;
  let exited = false;
  let clear = () => {};
  const close = () => {
    if (stopped) return;
    stopped = true;
    rmSync(patch, { force: true });
    if (exited) return;
    child.stdin.end();
    clear = options.clock.setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 5000);
    child.kill("SIGTERM");
  };
  const failed = (error: Error) => {
    if (stopped) return;
    close();
    events.closed(error);
  };
  const stdout = readChildOutput(child.stdout, failed);
  const stderr = readChildOutput(child.stderr, failed);
  stdout.on("line", (line) => {
    if (stopped) return;
    try {
      events.line(line);
    } catch {
      options.warn(unreadableLine);
    }
  });
  stderr.on("line", (line) => {
    if (line.trim()) lastError = line;
  });
  child.on("error", failed);
  child.stdin.on("error", failed);
  child.once("close", (code, signal) => {
    exited = true;
    clear();
    if (stopped) return;
    close();
    if (code === 0 && launch.prompt !== undefined) events.closed();
    else {
      if (lastError) options.warn(redact(lastError));
      events.closed(new Error(`DeepSeek Harness が終了しました: ${code ?? signal}`));
    }
  });
  return {
    close,
    write: (message: object) =>
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"),
  };
}

export class DshResponseError extends Error {}

type RpcEvents = {
  notification(params: unknown): void;
  permission(params: unknown): Promise<unknown>;
  closed(error: Error): void;
};

export class DshRpc {
  private child: ReturnType<typeof startDsh>;
  private pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private seq = 0;
  private failure?: Error;
  constructor(options: DshProcessOptions, launch: Launch, events: RpcEvents) {
    this.child = startDsh(options, launch, {
      line: (line) => {
        const frame = dshProtocol.frame.parse(JSON.parse(line));
        const { id, method, params } = frame;
        if (method !== undefined) {
          if (id === undefined) {
            if (method === "session/update") events.notification(params);
          } else if (method === "session/request_permission") {
            void events.permission(params).then(
              (result) => {
                if (!this.failure) this.child.write({ id, result });
              },
              () => {
                if (!this.failure)
                  this.child.write({ id, result: { outcome: { outcome: "cancelled" } } });
              },
            );
          } else this.child.write({ id, error: { code: -32601, message: "Method not found" } });
          return;
        }
        if (typeof id !== "number") return;
        const request = this.pending.get(id);
        this.pending.delete(id);
        if (frame.error) request?.reject(new DshResponseError(redact(frame.error.message)));
        else request?.resolve(frame.result);
      },
      closed: (error) => {
        const reason = error ?? new Error("DeepSeek Harness の接続が閉じました。");
        this.close(reason);
        events.closed(reason);
      },
    });
  }
  request(method: string, params: unknown) {
    return new Promise<unknown>((resolve, reject) => {
      if (this.failure) {
        reject(this.failure);
        return;
      }
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.child.write({ id, method, params });
    });
  }
  initialize() {
    return this.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  }
  cancel(sessionId: string) {
    if (!this.failure) this.child.write({ method: "session/cancel", params: { sessionId } });
  }
  close(reason = new Error("DeepSeek Harness の実行を閉じました。")) {
    this.failure = reason;
    for (const request of this.pending.values()) request.reject(reason);
    this.pending.clear();
    this.child.close();
  }
}
