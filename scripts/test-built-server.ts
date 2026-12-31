import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import Database from "better-sqlite3";
import WebSocket from "ws";

const entry = new URL("../dist/server/main.js", import.meta.url);
const restoreEntry = new URL("../dist/server/restore.js", import.meta.url);
const client = new URL("../dist/client/", import.meta.url);
const index = new URL("index.html", client);
const host = "127.0.0.1";

async function unusedPort(): Promise<number> {
  const reservation = createServer().listen(0, host);
  await once(reservation, "listening");
  const address = reservation.address();
  reservation.close();
  await once(reservation, "close");
  assert.ok(address && typeof address !== "string");
  return address.port;
}

function builtEnvironment(home: string, port: number) {
  return {
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, "claude"),
    NODE_ENV: "production",
    PORT: String(port),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_RUNTIME_DIR: join(home, "runtime"),
    MANTRA_RUNNER_SOCKET: join(home, "runner.sock"),
  };
}

type BuiltServer = { port: number; home: string; child: ChildProcess };

async function startBuiltServer(
  t: TestContext,
  options: { ipc?: boolean; entry?: string } = {},
): Promise<BuiltServer> {
  const port = await unusedPort();
  const home = await mkdtemp(join(tmpdir(), "mantra-built-"));
  const child = spawn(process.execPath, [options.entry ?? fileURLToPath(entry)], {
    cwd: home,
    env: builtEnvironment(home, port),
    stdio: options.ipc ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  t.after(async () => {
    child.kill("SIGTERM");
    const forceExit = setTimeout(() => child.kill("SIGKILL"), 1_000);
    try {
      await closed;
    } finally {
      clearTimeout(forceExit);
      await rm(home, { recursive: true, force: true });
    }
  });

  const { stdout, stderr } = child;
  assert.ok(stdout && stderr);
  let output = "";
  child.on("error", (error) => {
    output += `${error}\n`;
  });
  stderr.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  const lines = createInterface({
    input: stdout,
    signal: AbortSignal.timeout(5_000),
  });
  for await (const line of lines) {
    output += line + "\n";
    if (line.includes(`"message":"listening on http://0.0.0.0:${port}"`))
      return { port, home, child };
  }
  throw new Error(
    `ビルド済みサーバーがポート ${port} で待ち受けを開始できませんでした。\n${output}`,
  );
}

await test("ビルド済みサーバーの入口", { timeout: 20_000 }, async (t) => {
  let indexHtml: string;
  try {
    await access(entry);
    indexHtml = await readFile(index, "utf8");
  } catch (error) {
    throw new Error("ビルド成果物を開けませんでした。vp build の結果を確認してください。", {
      cause: error,
    });
  }
  const { port } = await startBuiltServer(t);
  const base = `http://${host}:${port}`;
  const request = { redirect: "manual", signal: t.signal } as const;
  const modulePath = indexHtml.match(/<script\b[^>]*\bsrc="(\/[^/"][^"]*)"/)?.[1];
  assert.ok(modulePath, "HTML にクライアントの JavaScript がありません。");

  await t.test("会話を直接開くと SPA の HTML とクライアントの JavaScript が届く", async () => {
    const response = await fetch(`${base}/conversations/abc`, request);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/);
    const html = await response.text();
    assert.equal(html, indexHtml);

    const javascript = await fetch(`${base}${modulePath}`, request);
    assert.equal(javascript.status, 200);
    assert.match(javascript.headers.get("content-type") ?? "", /\bjavascript\b/);
    const received = Buffer.from(await javascript.arrayBuffer());
    const artifact = await readFile(new URL(`.${modulePath}`, client));
    assert.ok(received.equals(artifact), `${modulePath} の内容がビルド成果物と一致しません。`);
  });

  await t.test("index.html のアイコンとロゴを画像として返す", async () => {
    const iconPaths = [
      ...indexHtml.matchAll(/<link\b[^>]*\brel="(?:icon|apple-touch-icon)"[^>]*\bhref="([^"]+)"/g),
    ].map((match) => match[1]);
    assert.ok(iconPaths.length > 0, "HTML にアイコンの link がありません。");
    for (const path of [...iconPaths, "/logo.png"]) {
      const response = await fetch(`${base}${path}`, request);
      assert.equal(response.status, 200, `${path} が 200 で返りません。`);
      assert.match(
        response.headers.get("content-type") ?? "",
        /^image\//,
        `${path} が画像ではありません。`,
      );
      const received = Buffer.from(await response.arrayBuffer());
      const artifact = await readFile(new URL(`.${path}`, client));
      assert.ok(received.equals(artifact), `${path} の内容がビルド成果物と一致しません。`);
    }
  });

  await t.test("GET /api/health がヘルスチェックの JSON を返す", async () => {
    const response = await fetch(`${base}/api/health`, request);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/);
    assert.deepEqual(await response.json(), { status: "ok" });
  });

  await t.test(
    "フィンガープリント付きの JavaScript を圧縮・キャッシュし、範囲指定でも読める",
    async () => {
      const asset = base + modulePath;
      const path = new URL(`.${modulePath}`, client);
      const original = await readFile(path);
      const gzip = await fetch(asset, {
        ...request,
        headers: { "Accept-Encoding": "gzip" },
      });
      assert.equal(gzip.status, 200);
      assert.equal(gzip.headers.get("Content-Encoding"), "gzip");
      assert.match(gzip.headers.get("Vary") ?? "", /\bAccept-Encoding\b/i);
      assert.match(gzip.headers.get("Cache-Control") ?? "", /\bimmutable\b/);
      assert.deepEqual(Buffer.from(await gzip.arrayBuffer()), original);

      const head = await fetch(asset, {
        ...request,
        method: "HEAD",
        headers: { "Accept-Encoding": "gzip" },
      });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get("Content-Encoding"), "gzip");
      assert.equal(head.headers.get("Content-Length"), null);
      assert.match(head.headers.get("Vary") ?? "", /\bAccept-Encoding\b/i);
      assert.equal((await head.arrayBuffer()).byteLength, 0);

      const identityHead = await fetch(asset, {
        ...request,
        method: "HEAD",
        headers: { "Accept-Encoding": "gzip;q=0, identity" },
      });
      assert.equal(identityHead.headers.get("Content-Encoding"), null);
      assert.equal(identityHead.headers.get("Content-Length"), String(original.byteLength));
      assert.equal((await identityHead.arrayBuffer()).byteLength, 0);

      const range = await fetch(asset, {
        ...request,
        headers: { "Accept-Encoding": "gzip;q=0, identity", Range: "bytes=0-15" },
      });
      assert.equal(range.status, 206);
      assert.equal(range.headers.get("Content-Encoding"), null);
      assert.deepEqual(Buffer.from(await range.arrayBuffer()), original.subarray(0, 16));

      const indexResponse = await fetch(base + "/conversations/abc", request);
      assert.equal(indexResponse.headers.get("Cache-Control"), "no-cache");
      await indexResponse.body?.cancel();
    },
  );

  await t.test("ログイン設定なしでビルド情報を返す", async () => {
    const response = await fetch(base + "/api/me", request);
    assert.equal(response.status, 200);
    assert.equal(typeof (await response.json()).build, "string");
  });

  await t.test("起動すると通知の鍵を作り、設定にその公開鍵を返す", async () => {
    const response = await fetch(`${base}/api/settings`, request);
    assert.equal(response.status, 200);
    const settings = (await response.json()) as { push: { vapidPublicKey: unknown } };
    assert.match(String(settings.push.vapidPublicKey), /^[A-Za-z0-9_-]{87}$/);
  });

  await t.test("未登録の API は 404 を返す", async () => {
    const response = await fetch(`${base}/api/unknown`, request);
    await response.body?.cancel();
    assert.equal(response.status, 404);
  });

  await t.test("同じポートの /ws で WebSocket 接続が開く", async () => {
    const socket = new WebSocket(`ws://${host}:${port}/ws`, { handshakeTimeout: 3_000 });
    try {
      await once(socket, "open");
      assert.equal(socket.readyState, WebSocket.OPEN);
    } finally {
      socket.terminate();
    }
  });
});

await test(
  "親と IPC でつながった画面のサーバーは復元を受け付けて親に依頼し、ビルド済みの復元の処理がその依頼を処理する",
  { timeout: 20_000 },
  async (t) => {
    const { port, home, child } = await startBuiltServer(t, { ipc: true });
    let resolveRestore: ((message: unknown) => void) | undefined;
    const requested = new Promise<unknown>((resolve) => {
      resolveRestore = resolve;
    });
    child.on("message", (message: unknown) => {
      if ((message as { type?: string } | null)?.type !== "restore") return;
      child.send({ type: "restore-accepted" });
      resolveRestore?.(message);
    });
    const data = join(home, "data", "mantra");
    const state = join(home, "state", "mantra");
    const database = new Database(join(data, "mantra.db"), { readonly: true });
    try {
      await database.backup(join(data, "backups", "mantra-2026-11-25.db"));
    } finally {
      database.close();
    }

    const response = await fetch(`http://${host}:${port}/api/backup/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backupId: "2026-11-25" }),
      signal: t.signal,
    });

    assert.equal(response.status, 202);
    const accepted = (await response.json()) as { restarting: boolean; requestId: string };
    assert.match(
      accepted.requestId,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    assert.deepEqual(accepted, { restarting: true, requestId: accepted.requestId });
    assert.deepEqual(await requested, { type: "restore" });

    const stopped = once(child, "close");
    child.kill("SIGTERM");
    await stopped;
    const restore = spawn(process.execPath, [fileURLToPath(restoreEntry)], {
      cwd: home,
      env: builtEnvironment(home, port),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    restore.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    restore.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
    });
    const [code] = await once(restore, "close");

    assert.equal(code, 0, output);
    const receipt = JSON.parse(await readFile(join(state, "restore-result.json"), "utf8")) as {
      at: unknown;
    };
    assert.deepEqual(receipt, {
      requestId: accepted.requestId,
      backupId: "2026-11-25",
      at: receipt.at,
      status: "done",
      message: null,
    });
    assert.equal(typeof receipt.at, "number");
    await assert.rejects(access(join(state, "restore.json")), { code: "ENOENT" });
  },
);

// AC-UC-019-101
await test(
  "毎週の曜日の移動と選択がキーを押してから 100ms 以内に反映される",
  { timeout: 20_000 },
  async (t) => {
    const { port, home } = await startBuiltServer(t);
    const origin = `http://${host}:${port}`;
    const browser = await chromium.launch({
      args: ["--host-resolver-rules=MAP cdn.jsdelivr.net ~NOTFOUND"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ baseURL: origin, viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(5_000);
    const headers = { origin, "If-Mantra-Restore-Generation": "initial" };
    const workspace = await page.request.post("/api/workspaces", {
      headers,
      data: { name: "検証用" },
    });
    assert.ok(workspace.ok(), await workspace.text());
    const path = join(home, "shop-api");
    await mkdir(path);
    const project = await page.request.post("/api/projects", {
      headers,
      data: { workspaceId: (await workspace.json()).id, path, name: "shop-api" },
    });
    assert.ok(project.ok(), await project.text());

    await page.goto("/schedule/new");
    await page.getByRole("textbox", { name: "定期タスクの名前" }).fill("進捗の確認");
    await page
      .getByRole("textbox", { name: "指示", exact: true })
      .fill("今週の変更点をまとめてください。");
    await page.getByRole("combobox", { name: "プロジェクト" }).selectOption({ label: "shop-api" });
    await page.getByRole("combobox", { name: "実行時刻の種類" }).selectOption({ label: "毎週" });
    const group = page.getByRole("group", { name: "曜日" });
    for (const name of ["火曜日", "木曜日"]) await group.getByRole("checkbox", { name }).uncheck();
    await page.evaluate(() => document.fonts.ready);
    const events = await group.evaluateHandle((days) => {
      const samples: {
        ms: number;
        focus: string | null | undefined;
        checked: (string | null)[];
      }[] = [];
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key !== "Tab" && event.key !== " ") return;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              samples.push({
                ms: performance.now() - event.timeStamp,
                focus: days.querySelector(":focus")?.getAttribute("aria-label"),
                checked: Array.from(days.querySelectorAll(":checked"), (day) =>
                  day.getAttribute("aria-label"),
                ),
              });
            }),
          );
        },
        { capture: true },
      );
      return samples;
    });

    const weekdays = ["月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日", "日曜日"];
    const destinations = weekdays.concat(weekdays.slice(0, -1).reverse());
    let index = 0;
    const roundTrip = async () => {
      const measured: number[] = [];
      const selected = new Set(["月曜日", "水曜日", "金曜日"]);
      await page.getByRole("textbox", { name: "時刻", exact: true }).focus();
      for (const [step, day] of destinations.entries()) {
        const move = step < weekdays.length ? "Tab" : "Shift+Tab";
        for (const key of [move, "Space", "Space"]) {
          await page.keyboard.press(key);
          const sample = await page.waitForFunction(({ events, index }) => events[index], {
            events,
            index: index++,
          });
          const { ms, focus, checked } = await sample.jsonValue();
          if (key === "Space" && !selected.delete(day)) selected.add(day);
          assert.equal(focus, day);
          assert.deepEqual(
            checked,
            weekdays.filter((name) => selected.has(name)),
          );
          measured.push(ms);
        }
      }
      return measured;
    };
    await roundTrip();
    const weekdayKeyToPaintMs = await roundTrip();
    assert.equal(weekdayKeyToPaintMs.length, 39);
    const sorted = weekdayKeyToPaintMs.toSorted((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)];
    const p95Ms = sorted[Math.ceil(sorted.length * 0.95) - 1];
    const maxMs = Math.max(...sorted);
    t.diagnostic(JSON.stringify({ weekdayKeyToPaintMs, medianMs, p95Ms, maxMs }));
    assert.ok(maxMs <= 100, `曜日のキー応答の最大値が ${maxMs}ms です。`);
  },
);

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const distClient = join(repositoryRoot, "dist", "client");

async function listFiles(root: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...(await listFiles(root, relative)));
    else files.push(relative);
  }
  return files.sort();
}

await test(
  "実行用の成果物は main の dist から分かれ、main の dist を変えても配信するファイルと遅延チャンクは変わらない",
  { timeout: 30_000 },
  async (t) => {
    const distDirectory = join(repositoryRoot, "dist");
    try {
      await access(join(distDirectory, "server", "main.js"));
      await access(join(distDirectory, "client", "index.html"));
    } catch (error) {
      throw new Error("ビルド成果物を開けませんでした。vp build の結果を確認してください。", {
        cause: error,
      });
    }
    const testDirectory = join(repositoryRoot, ".mantra-prod", `test-${process.pid}`);
    await mkdir(join(repositoryRoot, ".mantra-prod"), { recursive: true });
    await cp(distDirectory, testDirectory, { recursive: true });
    t.after(async () => {
      await rm(testDirectory, { recursive: true, force: true });
    });
    const clientDirectory = join(testDirectory, "client");
    const { port } = await startBuiltServer(t, {
      entry: join(testDirectory, "server", "main.js"),
    });
    const base = `http://${host}:${port}`;
    const request = { redirect: "manual", signal: t.signal } as const;
    const assetFiles = await listFiles(join(clientDirectory, "assets"));
    const lazyChunk = assetFiles.find((file) =>
      /^mermaid\.core-.*\.js$/.test(file.split("/").at(-1) ?? ""),
    );
    assert.ok(lazyChunk, "遅延チャンク mermaid.core-*.js がありません。");

    async function fetchServed() {
      const indexResponse = await fetch(`${base}/conversations/abc`, request);
      assert.equal(indexResponse.status, 200);
      const html = await indexResponse.text();
      const assets = new Map<string, Buffer>();
      for (const file of assetFiles) {
        const response = await fetch(`${base}/assets/${file}`, request);
        assert.equal(response.status, 200, `/assets/${file} が 200 で返りません。`);
        assets.set(file, Buffer.from(await response.arrayBuffer()));
      }
      return { html, assets };
    }

    const before = await fetchServed();
    assert.equal(before.html, await readFile(join(clientDirectory, "index.html"), "utf8"));
    for (const file of assetFiles) {
      const artifact = await readFile(join(clientDirectory, "assets", file));
      assert.ok(
        before.assets.get(file)!.equals(artifact),
        `/assets/${file} の内容が .mantra-prod の成果物と一致しません。`,
      );
    }
    const lazyBefore = await fetch(`${base}/assets/${lazyChunk}`, request);
    assert.equal(lazyBefore.status, 200);
    await lazyBefore.body?.cancel();

    const mainIndex = join(distClient, "index.html");
    const original = await readFile(mainIndex);
    try {
      await writeFile(mainIndex, "<!doctype html><title>main の dist を書き換えた</title>");
      const after = await fetchServed();
      assert.equal(after.html, before.html);
      assert.deepEqual([...after.assets.keys()], [...before.assets.keys()]);
      for (const file of assetFiles) {
        assert.ok(
          after.assets.get(file)!.equals(before.assets.get(file)!),
          `/assets/${file} の内容が main の dist を書き換えた後に変わりました。`,
        );
      }
      const lazyAfter = await fetch(`${base}/assets/${lazyChunk}`, request);
      assert.equal(lazyAfter.status, 200);
      await lazyAfter.body?.cancel();
    } finally {
      await writeFile(mainIndex, original);
    }
  },
);
