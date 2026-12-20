import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createSystemOpen } from "./system-open";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mantra-system-open-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function script(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

it("空白と $ を含むパスを、シェルを通さずに 1 つの引数としてコマンドに渡す", async () => {
  const recorded = join(dir, "args.txt");
  const command = script("record", `printf '%s\\n' "$#" "$1" > '${recorded}'`);
  const target = "/tmp/my docs/$HOME report.md";

  const result = await createSystemOpen({ command, platform: "darwin" }).open(target);

  expect({ ok: result.isOk(), args: readFileSync(recorded, "utf8") }).toEqual({
    ok: true,
    args: `1\n${target}\n`,
  });
});

it("コマンドが 0 でない終了コードで終わると、標準エラーの 1 行目を文に入れて 500 の失敗にする", async () => {
  const command = script(
    "fail",
    "echo 'The file does not exist.' >&2\necho 'second line' >&2\nexit 1",
  );

  const result = await createSystemOpen({ command, platform: "darwin" }).open("/tmp/a.md");

  expect(result._unsafeUnwrapErr()).toEqual({
    code: "internal",
    message: "open コマンドで開けませんでした: The file does not exist.",
  });
});

it("コマンドが無いと、open コマンドが見つからない文の失敗にする", async () => {
  const result = await createSystemOpen({
    command: join(dir, "missing-open"),
    platform: "darwin",
  }).open("/tmp/a.md");

  expect(result._unsafeUnwrapErr()).toEqual({
    code: "internal",
    message: "open コマンドが見つかりません。画面のサーバーを macOS で動かしてください",
  });
});

function fakeProcess() {
  const lifecycle: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stderr: new PassThrough(),
    kill() {
      lifecycle.push("kill");
    },
  });
  return { child, lifecycle };
}

it("画面のサーバーが macOS でなければ、コマンドを起動せずに見つからない文の失敗にする", async () => {
  const started: string[] = [];

  const result = await createSystemOpen({
    platform: "linux",
    start: (command, path) => {
      started.push(command, path);
      return fakeProcess().child;
    },
  }).open("/tmp/a.md");

  expect({ error: result._unsafeUnwrapErr(), started }).toEqual({
    error: {
      code: "internal",
      message: "open コマンドが見つかりません。画面のサーバーを macOS で動かしてください",
    },
    started: [],
  });
});

it("コマンドが 10 秒で終わらなければ止めて、時間切れの文の失敗にする", async () => {
  const { child, lifecycle } = fakeProcess();
  let deadline = 0;
  let expire = () => {};
  const started: string[] = [];

  const pending = createSystemOpen({
    platform: "darwin",
    clock: {
      schedule(callback, milliseconds) {
        deadline = milliseconds;
        expire = callback;
        return () => lifecycle.push("cancel");
      },
    },
    start: (command, path) => {
      started.push(command, path);
      return child;
    },
  }).open("/tmp/a.md");
  expire();
  child.emit("close", null);

  expect({ error: (await pending)._unsafeUnwrapErr(), deadline, lifecycle, started }).toEqual({
    error: { code: "internal", message: "open コマンドが 10 秒で終わりませんでした" },
    deadline: 10_000,
    lifecycle: ["kill", "cancel"],
    started: ["/usr/bin/open", "/tmp/a.md"],
  });
});
