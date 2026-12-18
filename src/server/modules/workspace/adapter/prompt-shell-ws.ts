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
  let opened = false;
  const close = () => {
    if (closed) return;
    closed = true;
    session?.end();
    client.close();
  };
  const send = (frame: PromptShellOutput) => {
    if (closed || client.readyState !== WebSocket.OPEN) return;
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
    if (closed || client.readyState !== WebSocket.OPEN) return;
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
          if (opened) send(output);
          else if (!closed) pending.push(output);
        });
        if (result.isErr()) return send({ type: "error", ...result.error });
        session = result.value;
        if (closed || client.readyState !== WebSocket.OPEN) {
          session.end();
          return;
        }
        const current = session;
        void current.ready.then((started) => {
          if (closed) return;
          if (!started)
            return send({
              type: "error",
              code: "internal",
              message: "シェルを開けませんでした。設定を確かめてください。",
            });
          opened = true;
          send({ type: "opened", shell: current.shell, cwd: current.cwd });
          for (const output of pending) send(output);
          pending.length = 0;
        });
        return;
      }
      if (!opened) return invalid();
      const input = promptShellInputSchema.safeParse(frame);
      if (!input.success) return invalid();
      if (input.data.type === "resize") session.resize(input.data.cols, input.data.rows);
      else if (Buffer.byteLength(input.data.data) > TERMINAL_INPUT_BYTES)
        send({
          type: "error",
          code: "invalid_input",
          message: "入力は 64 KiB までです。分けて送ってください。",
        });
      else session.input(input.data.data);
    } catch {
      send({ type: "error", code: "internal", message: "端末の操作に失敗しました。" });
    }
  });
}
