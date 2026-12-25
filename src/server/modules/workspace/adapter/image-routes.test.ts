import { mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import { createWorkspaceDependencies } from "./dependencies";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBM = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 1, 2]);
const MP4 = Uint8Array.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 1, 2, 3]);
const APP = "http://localhost/conversations/c";

describe("Markdown の画像の API", () => {
  let dataHome: string;
  let root: string;
  let home: string;
  let cwd: string;
  let database: OpenedDatabase;

  beforeEach(() => {
    dataHome = createTempHome();
    database = openMigratedDatabase(dataHome);
    root = mkdtempSync(join(tmpdir(), "mantra-images-"));
    home = join(root, "home");
    cwd = join(root, "repo");
    mkdirSync(join(home, ".cache"), { recursive: true });
    mkdirSync(join(cwd, "docs"), { recursive: true });
    writeFileSync(join(root, "shot.png"), PNG);
    writeFileSync(join(root, "spin.webm"), WEBM);
    writeFileSync(join(root, "spin.mp4"), MP4);
    writeFileSync(join(root, "text.png"), "これは画像ではない");
    writeFileSync(join(root, "text.webm"), "これは動画ではない");
    writeFileSync(join(home, ".cache/shot.png"), PNG);
    writeFileSync(join(cwd, "docs/flow.png"), PNG);
    writeFileSync(join(cwd, "docs/clip.mp4"), MP4);
    database.sqlite
      .prepare(
        "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('p', 'test', ?, 'main', 'w')",
      )
      .run(cwd);
    database.sqlite
      .prepare("INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c', 'p', 'chat', ?)")
      .run(cwd);
  });

  afterEach(() => {
    database.close();
    removeTempHome(dataHome);
    rmSync(root, { recursive: true, force: true });
  });

  function request(path: string, headers: Record<string, string> = { referer: APP }) {
    const app = createApp({
      build: "test",
      workspace: createWorkspaceDependencies(() => database.db, undefined, { home }),
    });
    return app.request(path, { headers }, incomingWith("127.0.0.1", 50000));
  }

  const local = (path: string) => `/api/local-images?path=${encodeURIComponent(path)}`;

  it("ローカルの PNG は、先頭のバイト列に合う種類と、確かめ直しを求める見出しで返る", async () => {
    const path = join(root, "shot.png");
    const response = await request(local(path));

    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": "no-cache",
      "content-type": "image/png",
      "last-modified": new Date(Math.floor(statSync(path).mtimeMs / 1000) * 1000).toUTCString(),
      "x-content-type-options": "nosniff",
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
  });

  it.each([
    { name: "WebM", file: "spin.webm", type: "video/webm", body: WEBM },
    { name: "MP4", file: "spin.mp4", type: "video/mp4", body: MP4 },
  ])("ローカルの $name は、先頭のバイト列に合う動画の種類で返る", async ({ file, type, body }) => {
    const response = await request(local(join(root, file)));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(type);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(body);
  });

  it("~/ で始まるパスは、ホームディレクトリから読む", async () => {
    const response = await request(local("~/.cache/shot.png"));

    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
  });

  it.each([
    {
      name: "拡張子だけが .png の文字のファイル",
      path: () => join(root, "text.png"),
      status: 400,
      code: "invalid_input",
      message: (path: string) => `画像のファイルではありません: ${path}`,
    },
    {
      name: "拡張子だけが .webm の文字のファイル",
      path: () => join(root, "text.webm"),
      status: 400,
      code: "invalid_input",
      message: (path: string) => `画像のファイルではありません: ${path}`,
    },
    {
      name: "無いファイル",
      path: () => join(root, "missing.png"),
      status: 404,
      code: "not_found",
      message: (path: string) => `画像が見つかりません: ${path}`,
    },
    {
      name: "絶対パスでない場所",
      path: () => "shot.png",
      status: 400,
      code: "invalid_input",
      message: (path: string) => `画像の場所は絶対パスで書いてください: ${path}`,
    },
  ])("$name は返さない", async ({ path, status, code, message }) => {
    const target = path();
    const response = await request(local(target));

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: message(target) } });
  });

  it("20 MB を 1 バイト超える画像は返さない", async () => {
    const path = join(root, "large.png");
    writeFileSync(path, PNG);
    truncateSync(path, 20_971_521);
    const response = await request(local(path));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_input", message: `画像が大きすぎます (上限 20 MB): ${path}` },
    });
  });

  it.each([
    { name: "Referer が無い", headers: {} as Record<string, string> },
    { name: "ほかのオリジンの Referer", headers: { referer: "http://evil.example/page" } },
  ])("$name 要求は 401 になる", async ({ headers }) => {
    const response = await request(local(join(root, "shot.png")), headers);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: { code: "unauthorized", message: "この画像はアプリの画面からだけ読めます" },
    });
  });

  it("If-Modified-Since が更新時刻と同じなら、中身を返さず 304 にする", async () => {
    const path = join(root, "shot.png");
    const modified = new Date(Math.floor(statSync(path).mtimeMs / 1000) * 1000).toUTCString();
    const response = await request(local(path), { referer: APP, "if-modified-since": modified });

    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");
  });

  it("If-Modified-Since が更新時刻より前なら、中身を返す", async () => {
    const path = join(root, "shot.png");
    const before = new Date(Math.floor(statSync(path).mtimeMs / 1000) * 1000 - 1000).toUTCString();
    const response = await request(local(path), { referer: APP, "if-modified-since": before });

    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
  });

  it("作業ディレクトリの中の画像は、相対パスで読む", async () => {
    const response = await request("/api/conversations/c/files/image?path=docs/flow.png");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
  });

  it("作業ディレクトリの中の動画も、先頭のバイト列に合う動画の種類で返る", async () => {
    const response = await request("/api/conversations/c/files/image?path=docs/clip.mp4");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(MP4);
  });

  it("作業ディレクトリの外を指す相対パスの画像は返さない", async () => {
    const response = await request("/api/conversations/c/files/image?path=../shot.png");

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_input", message: "会話のディレクトリの外のファイルは開けません" },
    });
  });

  it("作業ディレクトリの中の画像も、ほかのオリジンからの要求には返さない", async () => {
    const response = await request("/api/conversations/c/files/image?path=docs/flow.png", {});

    expect(response.status).toBe(401);
  });
});
