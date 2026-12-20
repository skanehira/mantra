import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import type { WorkspaceError } from "../domain/ports";
import { createWorkspaceDependencies } from "./dependencies";

describe("ファイルツリーの行をサーバーの Mac で開く API", () => {
  let home: string;
  let root: string;
  let repository: string;
  let database: OpenedDatabase;
  let opened: string[];

  beforeEach(() => {
    home = createTempHome();
    database = openMigratedDatabase(home);
    root = mkdtempSync(join(tmpdir(), "mantra-open-"));
    repository = join(root, "repo");
    mkdirSync(join(repository, "docs"), { recursive: true });
    writeFileSync(join(repository, "docs/DESIGN.md"), "# 設計\n");
    writeFileSync(join(root, "outside.txt"), "outside\n");
    symlinkSync(join(repository, "docs/DESIGN.md"), join(repository, "inside-link"));
    symlinkSync(join(root, "outside.txt"), join(repository, "outside-link"));
    database.sqlite
      .prepare(
        "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES ('p', 'shop-api', ?, 'main', 'w')",
      )
      .run(repository);
    database.sqlite
      .prepare("INSERT INTO conversations (id, project_id, kind, cwd) VALUES ('c', 'p', 'chat', ?)")
      .run(repository);
    opened = [];
  });

  afterEach(() => {
    database.close();
    removeTempHome(home);
    rmSync(root, { recursive: true, force: true });
  });

  function post(path: string, body: unknown, result: Result<void, WorkspaceError> = ok(undefined)) {
    const app = createApp({
      build: "test",
      workspace: {
        ...createWorkspaceDependencies(() => database.db),
        systemOpen: {
          open: async (absolutePath) => {
            opened.push(absolutePath);
            return result;
          },
        },
      },
    });
    return app.request(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      incomingWith("127.0.0.1", 50000),
    );
  }

  it.each([
    {
      name: "プロジェクトの中のフォルダも開く",
      url: "/api/projects/p/files/open",
      path: "docs",
      status: 200,
      body: { path: "docs" },
      opened: ["docs"],
    },
    {
      name: "中を指すシンボリックリンクは、リンク先の実体を開く",
      url: "/api/conversations/c/files/open",
      path: "inside-link",
      status: 200,
      body: { path: "inside-link" },
      opened: ["docs/DESIGN.md"],
    },
    {
      name: "プロジェクトのディレクトリの外を指すパスは開かない",
      url: "/api/projects/p/files/open",
      path: "../outside.txt",
      status: 400,
      body: {
        error: {
          code: "invalid_input",
          message: "プロジェクトのディレクトリの外のファイルは開けません",
        },
      },
      opened: [],
    },
    {
      name: "外を指すシンボリックリンクは開かない",
      url: "/api/conversations/c/files/open",
      path: "outside-link",
      status: 400,
      body: {
        error: { code: "invalid_input", message: "会話のディレクトリの外のファイルは開けません" },
      },
      opened: [],
    },
    {
      name: "無いパスは、ファイルが無いことを 404 で返す",
      url: "/api/projects/p/files/open",
      path: "no-such-file",
      status: 404,
      body: { error: { code: "not_found", message: "ファイルがありません: no-such-file" } },
      opened: [],
    },
  ])("（US-066）$name", async ({ url, path, status, body, opened: expected }) => {
    const response = await post(url, { path });

    expect({ status: response.status, body: await response.json(), opened }).toEqual({
      status,
      body,
      opened: expected.map((relative) => join(realpathSync(repository), relative)),
    });
  });

  it("要求にパスが無ければ、パスを指定するよう 400 で返して開かない", async () => {
    const response = await post("/api/conversations/c/files/open", { file: "docs" });

    expect({ status: response.status, body: await response.json(), opened }).toEqual({
      status: 400,
      body: { error: { code: "invalid_input", message: "開くパスを指定してください" } },
      opened: [],
    });
  });

  it("open コマンドが失敗すると、その文を 500 で返す", async () => {
    const failure = { code: "internal", message: "open コマンドで開けませんでした: boom" } as const;

    const response = await post("/api/conversations/c/files/open", { path: "docs" }, err(failure));

    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 500,
      body: { error: failure },
    });
  });
});
