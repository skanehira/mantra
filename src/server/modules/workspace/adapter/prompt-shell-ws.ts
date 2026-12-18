import { WebSocket } from "ws";
import {
  promptShellOpenSchema,
  promptShellInputSchema,
  TERMINAL_INPUT_BYTES,
  type PromptShellOutput,
} from "../../../../shared/api/terminal";
import type { TerminalDependencies, PromptSession } from "../domain/terminal-ports";
import { openPromptShell } from "../usecase/open-terminal";

export function connectPromptShell(client: WebSocket, deps: TerminalDependencies) {
  let session: PromptSession | undefined;
  let closed = false;
  let write: ((data: string) => void) | undefined;
  const connected = () => !closed && client.readyState === WebSocket.OPEN;
  const close = () => {
    if (closed) return;
    closed = true;
    session?.end();
    client.close();
  };
  const send = (frame: PromptShellOutput) => {
    if (!connected()) return;
    if (client.bufferedAmount > 32 * 1024 * 1024) {
      client.terminate();
      close();
      return;
    }
    client.send(JSON.stringify(frame));
    if (frame.type === "exit" || frame.type === "error") close();
  };
  const invalid = () =>
    send({ type: "error", code: "invalid_input", message: "端末の操作を読み取れませんでした。" });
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
        const start = promptShellOpenSchema.safeParse(frame);
        if (!start.success) return invalid();
        const pending: PromptShellOutput[] = [];
        const result = openPromptShell(start.data, deps, (output) => {
          if (write) send(output);
          else if (!closed) pending.push(output);
        });
        if (result.isErr()) return send({ type: "error", ...result.error });
        session = result.value;
        if (!connected()) {
          session.end();
          return;
        }
        const current = session;
        void current.spawned.then((started) => {
          if (closed) return;
          if (!started)
            return send({
              type: "error",
              code: "internal",
              message: "シェルを開けませんでした。設定を確かめてください。",
            });
          write = promptShellInput(current, client, send, connected);
          send({ type: "opened", shell: current.shell, cwd: current.cwd });
          for (const output of pending) send(output);
          pending.length = 0;
        });
        return;
      }
      if (!write) return invalid();
      const input = promptShellInputSchema.safeParse(frame);
      if (!input.success) return invalid();
      if (input.data.type === "resize") session.resize(input.data.cols, input.data.rows);
      else if (Buffer.byteLength(input.data.data) > TERMINAL_INPUT_BYTES)
        send({
          type: "error",
          code: "invalid_input",
          message: "入力は 64 KiB までです。分けて送ってください。",
        });
      else write(input.data.data);
    } catch {
      send({ type: "error", code: "internal", message: "端末の操作に失敗しました。" });
    }
  });
}

const CANONICAL_BUFFER_BYTES = 1024;
const PAUSE_INPUT_AT = 2 * TERMINAL_INPUT_BYTES;

function promptShellInput(
  session: PromptSession,
  client: WebSocket,
  send: (frame: PromptShellOutput) => void,
  connected: () => boolean,
) {
  let bytes = 0;
  let pending = "";
  let pendingBytes = 0;
  let ready = false;
  return (data: string) => {
    if (ready) return session.input(data);
    const size = Buffer.byteLength(data);
    if (pending) {
      pending += data;
      pendingBytes += size;
      if (pendingBytes >= PAUSE_INPUT_AT) client.pause();
      return;
    }
    bytes += size;
    const editing = /(?![\r\n])\p{Cc}/u.test(data);
    if (bytes < CANONICAL_BUFFER_BYTES && !editing) return session.input(data);
    const mode = session.waitForInputMode();
    if (mode === true) {
      ready = true;
      return session.input(data);
    }
    const failed = () =>
      send({
        type: "error",
        code: "internal",
        message: editing
          ? "シェルが編集キーを受け取れません。起動設定を確かめてください。"
          : "シェルが長い入力を受け取れません。コマンドを短くしてください。",
      });
    pending = data;
    pendingBytes = size;
    void mode
      .then((allowed) => {
        if (!connected()) return;
        if (!allowed) return failed();
        ready = true;
        session.input(pending);
        pending = "";
      })
      .catch(failed)
      .finally(() => {
        if (pendingBytes >= PAUSE_INPUT_AT) client.resume();
      });
  };
}
