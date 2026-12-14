import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { err, ok } from "neverthrow";
import type { SearchClockPort, SystemOpenPort, WorkspaceError } from "../domain/ports";
import { searchClock } from "./rg";

const missing: WorkspaceError = {
  code: "internal",
  message: "open コマンドが見つかりません。画面のサーバーを macOS で動かしてください",
};
const timedOut: WorkspaceError = {
  code: "internal",
  message: "open コマンドが 10 秒で終わりませんでした",
};

type OpenProcess = {
  stderr: Readable;
  kill(): void;
  on(event: "error", callback: () => void): void;
  on(event: "close", callback: (code: number | null) => void): void;
};
type StartOpen = (command: string, path: string) => OpenProcess;
const startOpen: StartOpen = (command, path) =>
  spawn(command, [path], { stdio: ["ignore", "ignore", "pipe"] });

export function createSystemOpen({
  command = "/usr/bin/open",
  platform = process.platform,
  clock = searchClock,
  start = startOpen,
}: {
  command?: string;
  platform?: NodeJS.Platform;
  clock?: SearchClockPort;
  start?: StartOpen;
} = {}): SystemOpenPort {
  return {
    open: (absolutePath) => {
      if (platform !== "darwin") return Promise.resolve(err(missing));
      return new Promise((resolve) => {
        const child = start(command, absolutePath);
        let stderr = "";
        let expired = false;
        const cancel = clock.schedule(() => {
          expired = true;
          child.kill();
        }, 10_000);
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", () => {
          cancel();
          resolve(err(missing));
        });
        child.on("close", (code) => {
          cancel();
          if (expired) resolve(err(timedOut));
          else if (code === 0) resolve(ok(undefined));
          else
            resolve(
              err({
                code: "internal",
                message: `open コマンドで開けませんでした: ${stderr.split(/\r?\n/)[0]}`,
              }),
            );
        });
      });
    },
  };
}
