import { WebSocket } from "ws";
import {
  commandShellInputSchema,
  commandShellRunSchema,
  type CommandShellOutput,
} from "../../../../shared/api/command-shell";
import type {
  CommandSession,
  SendCommandOutput,
  TerminalDependencies,
} from "../domain/terminal-ports";
import { openCommandShell } from "../usecase/open-terminal";

const MAX_BUFFERED_OUTPUT = 32 * 1024 * 1024;
const INVALID_FRAME = "コマンドの実行を読み取れませんでした。";

export function connectCommandShell(client: WebSocket, deps: TerminalDependencies) {
  let session: CommandSession | undefined;
  let closed = false;
  let started = false;
  const pending: CommandShellOutput[] = [];
  const connected = () => !closed && client.readyState === WebSocket.OPEN;
  const close = () => {
    if (closed) return;
    closed = true;
    session?.end();
    client.close();
  };
  const send = (frame: CommandShellOutput) => {
    if (!connected()) return;
    if (client.bufferedAmount > MAX_BUFFERED_OUTPUT) {
      client.terminate();
      close();
      return;
    }
    client.send(JSON.stringify(frame));
    if (frame.type === "exit" || frame.type === "error") close();
  };
  const invalid = () => send({ type: "error", code: "invalid_input", message: INVALID_FRAME });
  client.once("close", close);
  client.on("error", close);
  client.on("message", (data, binary) => {
    if (!connected()) return;
    if (binary) return invalid();
    let frame: unknown;
    try {
      const source = Array.isArray(data)
        ? Buffer.concat(data)
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : data;
      frame = JSON.parse(source.toString());
    } catch {
      return invalid();
    }
    try {
      if (!session) {
        const start = commandShellRunSchema.safeParse(frame);
        if (!start.success) return invalid();
        const output: SendCommandOutput = (next) => {
          if (started) send(next);
          else if (!closed) pending.push(next);
        };
        const result = openCommandShell(start.data, deps, output);
        if (result.isErr()) return send({ type: "error", ...result.error });
        session = result.value;
        if (!connected()) {
          session.end();
          return;
        }
        const current = session;
        void current.spawned.then((spawned) => {
          if (closed) return;
          if (!spawned) {
            send({
              type: "error",
              code: "internal",
              message: "シェルを開けませんでした。設定を確かめてください。",
            });
            current.end();
            return;
          }
          started = true;
          send({ type: "started", shell: current.shell, cwd: current.cwd });
          for (const next of pending.splice(0)) send(next);
        });
        return;
      }
      if (!started) return invalid();
      const input = commandShellInputSchema.safeParse(frame);
      if (!input.success) return invalid();
      if (input.data.type === "resize") session.resize(input.data.cols, input.data.rows);
      else session.interrupt();
    } catch {
      send({ type: "error", code: "internal", message: "コマンドの実行に失敗しました。" });
    }
  });
}
