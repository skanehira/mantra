import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import WebSocket from "ws";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { eq } from "drizzle-orm";
import { conversations, projects, settings } from "../../../../shared/db/schema";
import type { ServerMessage } from "../../../../shared/ws";
import {
  initialRestoreGeneration,
  restoreGenerationCheckHeader,
  restoreGenerationHeader,
  restoreRequestHeader,
  type RestoreGeneration,
} from "../../../../shared/settings/restore-schema";
import type { RunnerLink } from "../../../runner-link";
import { createApp } from "../../../app";
import { attachUpgradeHandler } from "../../../runtime";
import { restrictNetworkAccess } from "../../../network-access";
import { WsHub } from "../../../ws-hub";
import { createSettingsDependencies } from "./dependencies";
import { directoriesIn } from "../../../../test/directories";

const keymap = {
  leader: "<Space>",
  version: 1,
  entries: [{ keys: "<Space>T", context: "normal", to: { action: "timeline.open" } }],
};
const active = ["working", "waiting_answer", "waiting_permission"] as const;
const initial = {
  keymap: { version: 1, leader: "<Space>", entries: [] },
  runningAiCount: 0,
  backup: { schedule: "03:00", lastAt: null, lastError: null, items: [] },
  lastRestore: null,
  push: { vapidPublicKey: null },
  defaultAgent: { agent: "claude", apiProvider: "default", model: null },
  implementationSkill: null,
  harness: { repository: null, status: "none", current: null, error: null },
  improvement: {
    enabled: true,
    personalRepository: "",
    personalPaths: "",
    state: {
      lastStartedAt: null,
      lastFinishedAt: null,
      lastKind: null,
      lastFullStartedAt: null,
      running: false,
      lastError: null,
      progress: null,
      criteriaCheckedAt: null,
    },
  },
};

describe("設定と配信", () => {
  const cleanup: (() => void | Promise<void>)[] = [];
  afterEach(async () => {
    for (const dispose of cleanup.splice(0).reverse()) await dispose();
  });

  async function fixture(
    restoreGeneration?: RestoreGeneration,
    runner: RunnerLink["forward"] = () => Promise.resolve(new Response(null, { status: 204 })),
  ) {
    const home = createTempHome();
    const database = openMigratedDatabase(home);
    cleanup.push(
      () => removeTempHome(home),
      () => database.close(),
    );
    const hub = new WsHub(database.sqlite);
    const app = createApp({
      build: "settings-test",
      restoreGeneration,
      settings: createSettingsDependencies(
        () => database.db,
        directoriesIn(home),
        () => hub.settingsChanged(),
        undefined,
        {
          runner: () => ({ forward: runner }),
          inboxChanged: (projectIds) => hub.inbox([], projectIds ?? [], false),
        },
      ),
    });
    const serve = async (address: string) => {
      const server = createServer(getRequestListener(app.fetch));
      server.on("connection", (socket) => {
        Object.defineProperty(socket, "remoteAddress", { value: address });
      });
      restrictNetworkAccess(server);
      attachUpgradeHandler(server, { hub: () => hub });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      cleanup.push(() => close(server));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    const owner = await serve("100.64.0.2");
    const peer = await serve("100.64.0.3");
    const lan = await serve("192.168.0.3");
    const connect = (url: string) => {
      const ws = new WebSocket(url.replace(/^http/, "ws") + "/ws");
      cleanup.push(() => ws.terminate());
      return ws;
    };
    const read = async () => {
      const response = await fetch(owner + "/api/settings");
      expect(response.status).toBe(200);
      return response.json();
    };
    const save = (body: unknown, revision?: string, generation?: string) =>
      fetch(owner + "/api/settings/keymap", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          ...(revision ? { "if-match": revision } : {}),
          ...(generation ? { [restoreGenerationCheckHeader]: generation } : {}),
        },
        body: JSON.stringify(body),
      });
    const saveHarness = (body: unknown) =>
      fetch(owner + "/api/settings/harness", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const refreshHarness = (repository: unknown) =>
      fetch(peer + "/api/settings/harness/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repository }),
      });
    return {
      home,
      database,
      hub,
      owner,
      peer,
      lan,
      connect,
      read,
      save,
      saveHarness,
      refreshHarness,
    };
  }

  it("初期値と、保存済み設定・稼働中の件数・新しい順のバックアップ・公開鍵を返す", async () => {
    const f = await fixture();
    expect(await f.read()).toEqual(initial);
    const lastRestore = { backupId: "2026-11-25", at: 100, status: "done", message: null };
    f.database.db
      .insert(settings)
      .values([
        { key: "backup_status", value: { lastAt: 200, lastError: "空き容量がありません" } },
        { key: "last_restore", value: lastRestore },
      ])
      .run();
    f.database.db
      .insert(projects)
      .values([
        { workspaceId: "w", id: "active", path: "/active", name: "active", defaultBranch: "main" },
        {
          workspaceId: "w",
          id: "removed",
          path: "/removed",
          name: "removed",
          defaultBranch: "main",
          removedAt: 1,
        },
      ])
      .run();
    f.database.db
      .insert(conversations)
      .values([
        ...active.map((runState) => ({
          id: runState,
          projectId: "active",
          kind: "chat" as const,
          cwd: "/active",
          runState,
        })),
        { id: "idle", projectId: "active", kind: "chat", cwd: "/active", runState: "idle" },
        {
          id: "removed-working",
          projectId: "removed",
          kind: "chat",
          cwd: "/removed",
          runState: "working",
        },
      ])
      .run();
    mkdirSync(join(f.home, "backups"));
    for (const [name, at, size] of [
      ["mantra-2026-11-26.db", 3000, 3],
      ["before-restore-20261125-101500.db", 2000, 2],
      ["unfinished.tmp", 4000, 9],
    ] as const) {
      const path = join(f.home, "backups", name);
      writeFileSync(path, "x".repeat(size));
      utimesSync(path, at / 1000, at / 1000);
    }
    f.database.db
      .insert(settings)
      .values({
        key: "vapid_key",
        value: { publicKey: "public-only", privateKey: "test-private" },
      })
      .run();
    expect(await f.read()).toEqual({
      ...initial,
      runningAiCount: 3,
      lastRestore,
      backup: {
        schedule: "03:00",
        lastAt: 200,
        lastError: "空き容量がありません",
        items: [
          { id: "2026-11-26", kind: "daily", createdAt: 3000, sizeBytes: 3 },
          {
            id: "before-restore-20261125-101500",
            kind: "before_restore",
            createdAt: 2000,
            sizeBytes: 2,
          },
        ],
      },
      push: { vapidPublicKey: "public-only" },
    });
  });

  it("カラムの並びを保存すると settings に書き、登録中の全プロジェクトの変更を配信し、形の正しくない並びは保存しない", async () => {
    const f = await fixture();
    f.database.db
      .insert(projects)
      .values([
        { workspaceId: "w", id: "a", name: "a", path: "/a", defaultBranch: "main" },
        {
          workspaceId: "w",
          id: "b",
          name: "b",
          path: "/b",
          defaultBranch: "main",
          removedAt: 1,
        },
      ])
      .run();
    const ws = f.connect(f.owner);
    await once(ws, "open");
    const received: ServerMessage[] = [];
    ws.on("message", (raw: Buffer) => received.push(JSON.parse(raw.toString()) as ServerMessage));
    ws.send(JSON.stringify({ op: "subscribe", topic: "inbox", ack: true }));
    await waitForEvents(received, 1);
    received.length = 0;
    const put = (body: unknown) =>
      fetch(f.owner + "/api/settings/board-columns", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const columns = ["done", "urgent", "pending", "pr", "merge", "implement", "design", "reply"];
    const response = await put({ columns });
    expect([response.status, await response.json()]).toEqual([200, { columns }]);
    expect(
      f.database.db.select().from(settings).where(eq(settings.key, "board_column_order")).get(),
    ).toEqual({ key: "board_column_order", value: columns });
    await waitForEvents(received, 1);
    expect(received.map(({ topic, type, payload }) => ({ topic, type, payload }))).toEqual([
      {
        topic: "inbox",
        type: "changed",
        payload: { conversation_ids: [], project_ids: ["a"], membership_changed: false },
      },
    ]);
    received.length = 0;
    for (const body of [
      { columns: columns.slice(0, 7) },
      { columns: [...columns.slice(0, 7), "urgent"] },
      { columns: [...columns.slice(0, 7), "unknown"] },
      { columns: [...columns.slice(0, 7), 1] },
      { columns, extra: true },
      null,
    ]) {
      const rejected = await put(body);
      expect([rejected.status, await rejected.json()]).toEqual([
        400,
        {
          error: {
            code: "invalid_input",
            message: "カラムの並び順が正しくありません。読み直してください。",
          },
        },
      ]);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toEqual([]);
    f.database.sqlite.exec("DROP TABLE settings");
    const failed = await put({ columns });
    expect([failed.status, await failed.json()]).toEqual([
      500,
      {
        error: {
          code: "internal",
          message: "カラムの並び順を保存できませんでした。もう一度お試しください。",
        },
      },
    ]);
  });

  it("PUT の後、別の本人物理接続へ設定変更が届き、GET で最後に保存した割り当てを読める", async () => {
    const f = await fixture();
    expect(await f.read()).toEqual(initial);
    const ws = f.connect(f.owner);
    await once(ws, "open");
    const event = nextMessage(ws);
    const response = await f.save({ entries: keymap.entries });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(keymap);
    await expect(event).resolves.toMatchObject({ topic: "app", type: "settings_changed" });
    expect(await f.read()).toEqual({ ...initial, keymap });
    const reset = await f.save({ entries: [] });
    expect(await reset.json()).toEqual(initial.keymap);
    expect(await f.read()).toEqual(initial);
  });

  it("ハーネスのリポジトリを保存すると、空白を除いて書き、ランナーに取得を頼み、設定の変更を配信して取得中を返す", async () => {
    const requests: string[] = [];
    const f = await fixture(undefined, (method, path) => {
      requests.push(`${method} ${path}`);
      if (path === "/agents/codex/models")
        return Promise.resolve(
          Response.json({
            models: [{ id: "gpt-6.2", displayName: "GPT", isDefault: true, apiProvider: null }],
            apiProviders: [],
          }),
        );
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    const ws = f.connect(f.owner);
    await once(ws, "open");
    const event = nextMessage(ws);

    const response = await f.saveHarness({ repository: "  skanehira/harness " });

    const preparing = {
      repository: "skanehira/harness",
      status: "preparing",
      current: null,
      error: null,
    };
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ harness: preparing });
    expect(requests).toEqual(["POST /harness/refresh"]);
    await expect(event).resolves.toMatchObject({ topic: "app", type: "settings_changed" });
    const current = { name: "harness", version: "0.1.0", commit: "c".repeat(40), preparedAt: 10 };
    f.database.db
      .insert(settings)
      .values({
        key: "harness_state",
        value: {
          repository: "skanehira/harness",
          status: "ready",
          current: { ...current, path: "/state/harness/versions/c" },
          error: null,
        },
      })
      .run();
    expect(await f.read()).toEqual({
      ...initial,
      harness: { repository: "skanehira/harness", status: "ready", current, error: null },
    });

    expect((await f.saveHarness({ repository: " " })).status).toBe(200);
    expect(await f.read()).toEqual(initial);
    expect(requests).toEqual(["POST /harness/refresh", "POST /harness/refresh"]);
  });

  it("実装スキルを保存すると、前後の空白を除いて settings に書き、設定の変更を配信する。空か null ならキーを消して未設定に戻す", async () => {
    const f = await fixture();
    const ws = f.connect(f.owner);
    await once(ws, "open");
    const put = (body: unknown) =>
      fetch(f.owner + "/api/settings/implementation-skill", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const event = nextMessage(ws);
    const saved = await put({ skill: "  dev-impl  " });
    expect([saved.status, await saved.json()]).toEqual([200, { implementationSkill: "dev-impl" }]);
    await expect(event).resolves.toMatchObject({ topic: "app", type: "settings_changed" });
    expect(await f.read()).toEqual({ ...initial, implementationSkill: "dev-impl" });
    expect(f.database.db.select().from(settings).all()).toContainEqual({
      key: "implementation_skill",
      value: "dev-impl",
    });
    for (const body of [{ skill: "" }, { skill: "   " }, { skill: null }]) {
      const cleared = nextMessage(ws);
      const response = await put(body);
      expect([response.status, await response.json()]).toEqual([
        200,
        { implementationSkill: null },
      ]);
      await expect(cleared).resolves.toMatchObject({ topic: "app", type: "settings_changed" });
      expect(await f.read()).toEqual(initial);
      expect(
        f.database.db
          .select()
          .from(settings)
          .all()
          .some((row) => row.key === "implementation_skill"),
      ).toBe(false);
    }
  });

  it("実装スキルの保存は、空白を含む・200 文字を超える・形の合わない入力を保存せず 400 を返し、配信もしない", async () => {
    const f = await fixture();
    const ws = f.connect(f.owner);
    await once(ws, "open");
    let received = 0;
    ws.on("message", () => {
      received += 1;
    });
    const put = (body: unknown) =>
      fetch(f.owner + "/api/settings/implementation-skill", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const message = "実装スキルには空白を含まない 1〜200 文字で指定してください。";
    for (const body of [
      { skill: "dev impl" },
      { skill: "dev　impl" },
      { skill: "a".repeat(201) },
      { skill: "dev-impl", extra: true },
      {},
      { skill: 1 },
      null,
    ]) {
      const response = await put(body);
      expect([response.status, await response.json()]).toEqual([
        400,
        { error: { code: "invalid_input", message } },
      ]);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toBe(0);
    expect(await f.read()).toEqual(initial);
    expect(
      f.database.db
        .select()
        .from(settings)
        .all()
        .some((row) => row.key === "implementation_skill"),
    ).toBe(false);
  });

  it("保存済みの実装スキルが文字列でないか形に合わないときは、未設定として読む", async () => {
    const f = await fixture();
    for (const value of ["with space", "a".repeat(201), 123, true, { skill: "dev-impl" }]) {
      f.database.db
        .insert(settings)
        .values({ key: "implementation_skill", value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
      expect((await f.read()).implementationSkill).toBeNull();
    }
    f.database.db
      .insert(settings)
      .values({ key: "implementation_skill", value: "dev-impl" })
      .onConflictDoUpdate({ target: settings.key, set: { value: "dev-impl" } })
      .run();
    expect((await f.read()).implementationSkill).toBe("dev-impl");
  });

  it("改善の設定を保存すると、空白を除いて書き、設定の変更を配信する", async () => {
    const f = await fixture();
    f.database.db
      .insert(projects)
      .values([
        {
          workspaceId: "w",
          id: "a",
          name: "a",
          path: "/a",
          defaultBranch: "main",
          agent: "codex",
        },
        {
          workspaceId: "w",
          id: "c",
          name: "c",
          path: "/c",
          defaultBranch: "main",
          agent: "claude",
        },
        {
          workspaceId: "w",
          id: "d",
          name: "d",
          path: "/d",
          defaultBranch: "main",
          agent: "claude",
          removedAt: 1,
        },
      ])
      .run();
    const ws = f.connect(f.owner);
    await once(ws, "open");
    const event = nextMessage(ws);
    const put = (body: unknown) =>
      fetch(f.owner + "/api/settings/improvement", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const body = {
      enabled: false,
      personalRepository: " ~/dotfiles ",
      personalPaths: " agents/ ",
    };
    const saved = await put(body);
    const improvement = {
      ...initial.improvement,
      enabled: false,
      personalRepository: "~/dotfiles",
      personalPaths: "agents/",
    };
    expect([saved.status, await saved.json()]).toEqual([200, { improvement }]);
    await expect(event).resolves.toMatchObject({ topic: "app", type: "settings_changed" });
    expect((await put(body)).status).toBe(200);
    expect((await f.read()).improvement).toEqual(improvement);
  });

  it("改善の設定の本文に agent を入れても受け付けず、保存しない", async () => {
    const f = await fixture();
    const response = await fetch(f.owner + "/api/settings/improvement", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: false,
        agent: "codex",
        personalRepository: "",
        personalPaths: "",
      }),
    });
    expect([response.status, (await f.read()).improvement]).toEqual([400, initial.improvement]);
  });

  it.each([
    ["リポジトリの形", { personalRepository: "dotfiles" }],
    ["親を指すパス", { personalPaths: "agents/,../secret" }],
    ["絶対パス", { personalPaths: "/etc" }],
  ])("改善の設定の%sが誤っていれば 400 にして保存しない", async (_name, change) => {
    const f = await fixture();
    f.database.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "d",
        name: "d",
        path: "/d",
        defaultBranch: "main",
        agent: "claude",
        removedAt: 1,
      })
      .run();
    const response = await fetch(f.owner + "/api/settings/improvement", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        personalRepository: "",
        personalPaths: "",
        ...change,
      }),
    });
    expect([response.status, (await f.read()).improvement]).toEqual([400, initial.improvement]);
  });

  it("ランナーに取得を頼めなくても、ハーネスのリポジトリを保存して 200 を返す", async () => {
    const f = await fixture(undefined, () => Promise.reject(new Error("つながりません")));

    const response = await f.saveHarness({ repository: "/Users/me/harness" });

    expect(response.status).toBe(200);
    expect((await f.read()).harness).toEqual({
      repository: "/Users/me/harness",
      status: "preparing",
      current: null,
      error: null,
    });
  });

  it.each([[{ repository: "./harness" }], [{ repository: 1 }], [{}]])(
    "ハーネスのリポジトリに書けない値 (%j) は 400 で、保存した値を残す",
    async (body) => {
      const f = await fixture();
      expect((await f.saveHarness({ repository: "me/harness" })).status).toBe(200);

      const response = await f.saveHarness(body);

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: {
          code: "invalid_input",
          message:
            "ハーネスのリポジトリは、owner/repo、git の URL、/ か ~/ で始まる絶対パスのどれかで書いてください。",
        },
      });
      expect((await f.read()).harness.repository).toBe("me/harness");
    },
  );

  const repository = "me/harness";
  const result = {
    harness: {
      repository,
      status: "ready",
      current: { name: "harness", version: null, commit: "a".repeat(40), preparedAt: 1 },
      error: null,
    },
  };
  const conflict = {
    error: {
      code: "conflict",
      message: "ハーネスの設定が変わりました。取得元を確認してください。",
    },
  };
  const unavailable =
    "AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。";
  const unsupported = "ランナーを更新してから、ハーネスを更新してください。";
  const unreadable = "ハーネスの更新結果を確認できませんでした。設定を開き直してください。";

  it.each([null, "  ", "./local"])("手動更新の取得元が %j なら 400 で拒否する", async (input) => {
    const f = await fixture();
    const response = await f.refreshHarness(input);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_input", message: "更新するハーネスの設定を確認してください。" },
    });
  });

  it("別の端末からの古い要求はランナーに送らず 409 とし、保存済みの設定を残す", async () => {
    const requests: string[] = [];
    const f = await fixture(undefined, async (_method, path) => {
      requests.push(path);
      return Response.json(result);
    });
    await f.saveHarness({ repository: "/other" });
    const response = await f.refreshHarness(repository);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(conflict);
    expect(requests).toEqual(["/harness/refresh"]);
    expect((await f.read()).harness.repository).toBe("/other");
  });

  it("手動更新には 120 秒の期限を渡し、ランナーから返るまでに設定が変われば 409 にする", async () => {
    const calls: unknown[] = [];
    const f = await fixture(undefined, async (...args) => {
      calls.push(args);
      f.database.sqlite.prepare("DELETE FROM settings WHERE key = 'harness_repository'").run();
      return Response.json(result);
    });
    f.database.db.insert(settings).values({ key: "harness_repository", value: repository }).run();
    const response = await f.refreshHarness(repository);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(conflict);
    expect(calls).toEqual([
      [
        "POST",
        "/harness/refresh-and-wait",
        { repository },
        { timeoutMs: 120_000, missingRouteMessage: unsupported },
      ],
    ]);
    expect(await f.read()).toEqual(initial);
  });

  it.each([
    ["未対応", 404, null, 503, "runner_unavailable", unsupported],
    [
      "旧版の案内",
      503,
      { error: { code: "runner_unavailable", message: unsupported } },
      503,
      "runner_unavailable",
      unsupported,
    ],
    ["切断", 503, null, 503, "runner_unavailable", unavailable],
    ["取得元の不一致", 409, null, 409, "conflict", conflict.error.message],
    [
      "版なしの成功",
      200,
      { harness: { ...result.harness, current: null } },
      500,
      "internal",
      unreadable,
    ],
    [
      "別の取得元",
      200,
      { harness: { ...result.harness, repository: "/other" } },
      500,
      "internal",
      unreadable,
    ],
    ["応答の読み取り失敗", 500, null, 500, "internal", unreadable],
  ] as const)(
    "ランナーの %s を手動更新の失敗として返す",
    async (_name, status, body, expected, code, message) => {
      const f = await fixture(undefined, async () => Response.json(body, { status }));
      f.database.db.insert(settings).values({ key: "harness_repository", value: repository }).run();
      const response = await f.refreshHarness(repository);
      expect(response.status).toBe(expected);
      expect(await response.json()).toEqual({ error: { code, message } });
    },
  );

  it("（US-027）旧設定を Space で補い、プレフィックスだけの変更でも版を更新し、省略した PUT では現在値を保つ", async () => {
    const f = await fixture();
    f.database.db
      .insert(settings)
      .values({
        key: "keymap",
        value: { version: 1, entries: keymap.entries },
      })
      .run();
    const previous = await fetch(f.owner + "/api/settings");
    expect(await previous.json()).toEqual({ ...initial, keymap });
    const revision = previous.headers.get("X-Keymap-Revision")!;
    const changed = await f.save({ leader: ",", entries: keymap.entries }, revision);
    expect(await changed.json()).toEqual({ ...keymap, leader: "," });
    expect((await f.save({ entries: [] }, revision)).status).toBe(412);
    const entries = [
      { keys: "<Esc>", context: "normal", to: { action: "back" } },
      { keys: "<M-x>", context: "terminal", to: { action: "terminal.normal" } },
      { keys: "<Leader>x", context: "visual", to: null },
    ];
    const saved = { version: 1, leader: ",", entries };
    expect(await (await f.save({ entries })).json()).toEqual(saved);
    expect(await f.read()).toEqual({ ...initial, keymap: saved });
  });

  it("別表記のプレフィックスは同じキーで保存し、同じ版を返す", async () => {
    const f = await fixture();
    const saveAndReadRevision = async (leader: string) => {
      const saved = await f.save({ leader, entries: keymap.entries });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({ ...keymap, leader: "Q" });
      const current = await fetch(f.owner + "/api/settings");
      expect(current.status).toBe(200);
      const revision = current.headers.get("X-Keymap-Revision");
      expect(revision).toBeTruthy();
      return revision;
    };
    const alternate = await saveAndReadRevision("<S-q>");
    const standard = await saveAndReadRevision("Q");
    expect(alternate).toBe(standard);
  });
  it.each(["<S-1>", "<C-<>", "<C- >", "", "ab", "<Leader>", "<C-[>", "1", "<C-w>", "<Shift>"])(
    "プレフィックスに %s は保存できない",
    async (leader) => {
      const f = await fixture();
      const response = await f.save({ leader, entries: [] });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: { code: "invalid_input", message: "キーの割り当ての形が正しくありません。" },
      });
    },
  );

  it("取得後に別の保存があれば古い版の置き換えを拒み、最新の版では保存する", async () => {
    const f = await fixture();
    const readRevision = async () =>
      (await fetch(f.owner + "/api/settings")).headers.get("x-keymap-revision");
    const revision = await readRevision();
    const other = await f.save({ entries: keymap.entries });
    expect(other.status).toBe(200);

    const stale = await f.save({ entries: [] }, revision ?? undefined);
    expect(stale.status).toBe(412);
    expect(await stale.json()).toEqual({
      error: { code: "keymap_changed", message: "キーの割り当てが変更されました。" },
    });
    expect(await f.read()).toEqual({ ...initial, keymap });
    const latest = await readRevision();
    expect(latest).not.toBe(revision);
    const matched = await f.save({ entries: [] }, latest ?? undefined);
    expect(matched.status).toBe(200);
    expect(await matched.json()).toEqual(initial.keymap);
    expect(await f.read()).toEqual(initial);
  });

  it("復元前の画面の設定変更を拒み、復元を読み直した画面と従来のAPIからは保存できる", async () => {
    const generation = { id: "new-generation", requestId: "restore-request" };
    const f = await fixture(generation);

    const blocked = await f.save({ entries: keymap.entries }, undefined, initialRestoreGeneration);
    expect(blocked.status).toBe(409);
    expect(blocked.headers.get(restoreGenerationHeader)).toBe(generation.id);
    expect(blocked.headers.get(restoreRequestHeader)).toBe(generation.requestId);
    expect(await f.read()).toEqual(initial);

    const current = await f.save({ entries: keymap.entries }, undefined, generation.id);
    expect(current.status).toBe(200);
    expect(await f.read()).toEqual({ ...initial, keymap });

    expect((await f.save({ entries: [] })).status).toBe(200);
    expect(await f.read()).toEqual(initial);
  });

  it.each([
    { keys: "<Leader>", context: "normal", to: null },
    { keys: "<Leader><Leader>x", context: "visual", to: null },
    { keys: "g<Leader>x", context: "normal", to: null },
    { keys: "<Leader>x", context: "terminal", to: null },
    { keys: "x", context: "normal", to: { keys: "<Leader>x" } },
    { keys: "", context: "normal", to: null },
    { keys: " ", context: "normal", to: null },
    { keys: "g", context: "other", to: null },
    { keys: "g", context: "normal", to: { action: "open", keys: "j" } },
  ])("無効な entry は 400 で、保存した割り当てを保持する ($keys, $context)", async (entry) => {
    const f = await fixture();
    expect((await f.save({ entries: keymap.entries })).status).toBe(200);
    const response = await f.save({ entries: [entry] });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_input" } });
    expect(await f.read()).toEqual({ ...initial, keymap });
  });

  it("全体の AI の設定の初期値は、default_agent のキーが無ければ保存したプロジェクトのエージェントの多い値にする", async () => {
    const f = await fixture();
    f.database.sqlite.exec(
      "DELETE FROM settings WHERE key IN ('default_agent','default_api_provider','default_model')",
    );
    expect((await f.read()).defaultAgent).toEqual({
      agent: "claude",
      apiProvider: "default",
      model: null,
    });
    f.database.db
      .insert(projects)
      .values([
        { workspaceId: "w", id: "a", name: "a", path: "/a", defaultBranch: "main", agent: "codex" },
        { workspaceId: "w", id: "b", name: "b", path: "/b", defaultBranch: "main", agent: "codex" },
        {
          workspaceId: "w",
          id: "c",
          name: "c",
          path: "/c",
          defaultBranch: "main",
          agent: "claude",
        },
        {
          workspaceId: "w",
          id: "d",
          name: "d",
          path: "/d",
          defaultBranch: "main",
          agent: "claude",
          removedAt: 1,
        },
      ])
      .run();
    expect((await f.read()).defaultAgent).toEqual({
      agent: "codex",
      apiProvider: null,
      model: null,
    });
    f.database.db.insert(settings).values({ key: "default_agent", value: "claude" }).run();
    expect((await f.read()).defaultAgent).toEqual({
      agent: "claude",
      apiProvider: "default",
      model: null,
    });
  });

  it("全体の AI の設定を保存すると、設定に書き、ランナーに知らせ、設定の変更とすべての登録中のプロジェクトの変更を配信する", async () => {
    const requests: string[] = [];
    const f = await fixture(undefined, (method, path) => {
      requests.push(`${method} ${path}`);
      if (path === "/agents/codex/models")
        return Promise.resolve(
          Response.json({
            models: [{ id: "gpt-6.2", displayName: "GPT", isDefault: true, apiProvider: null }],
            apiProviders: [],
          }),
        );
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    f.database.db
      .insert(projects)
      .values([
        {
          workspaceId: "w",
          id: "a",
          name: "a",
          path: "/a",
          defaultBranch: "main",
          agent: "claude",
        },
        {
          workspaceId: "w",
          id: "b",
          name: "b",
          path: "/b",
          defaultBranch: "main",
          removedAt: 1,
        },
      ])
      .run();
    const ws = f.connect(f.owner);
    await once(ws, "open");
    const received: ServerMessage[] = [];
    ws.on("message", (raw: Buffer) => received.push(JSON.parse(raw.toString()) as ServerMessage));
    ws.send(JSON.stringify({ op: "subscribe", topic: "inbox", ack: true }));
    await waitForEvents(received, 1);
    received.length = 0;
    const put = await fetch(f.owner + "/api/settings/agent", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "codex", apiProvider: null, model: "gpt-6.2" }),
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ agent: "codex", apiProvider: null, model: "gpt-6.2" });
    expect((await f.read()).defaultAgent).toEqual({
      agent: "codex",
      apiProvider: null,
      model: "gpt-6.2",
    });
    expect(requests).toEqual(["GET /agents/codex/models"]);
    await waitForEvents(received, 2);
    expect(received.map(({ topic, type, payload }) => ({ topic, type, payload }))).toEqual([
      { topic: "app", type: "settings_changed", payload: {} },
      {
        topic: "inbox",
        type: "changed",
        payload: {
          conversation_ids: [],
          project_ids: ["a"],
          membership_changed: false,
        },
      },
    ]);
  });

  it("全体の AI の設定は、エージェントと API プロバイダーの組やモデルの形が合わないと保存せず 400 を返す", async () => {
    const f = await fixture();
    const put = (body: unknown) =>
      fetch(f.owner + "/api/settings/agent", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const invalid = { error: { code: "invalid_input" } };
    const cases: [unknown, string][] = [
      [{ agent: "claude" }, "エージェント・API プロバイダー・モデルの値を確認してください。"],
      [
        { agent: "codex", apiProvider: "default", model: null },
        "エージェントと API プロバイダーの組み合わせを確認してください。",
      ],
      [
        { agent: "claude", apiProvider: "default", model: "gpt-6.2" },
        "モデルは opus、sonnet、haiku、または未指定を表す null から選んでください。",
      ],
      [
        { agent: "codex", apiProvider: null, model: "日本語" },
        "Codex のモデルの ID は英数字、ピリオド、アンダースコア、コロン、ハイフンで 1〜100 字にしてください。",
      ],
      [
        { agent: "claude", apiProvider: "ollama-cloud", model: null },
        "Ollama Cloud のモデルを指定してください。",
      ],
    ];
    for (const [body, message] of cases) {
      const response = await put(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ...invalid, error: { ...invalid.error, message } });
    }
    expect((await f.read()).defaultAgent).toEqual(initial.defaultAgent);
  });

  it("Tailscale の接続へ記録を再送し、LAN からの HTTP と WebSocket は切断する", async () => {
    const f = await fixture();
    f.database.db
      .insert(conversations)
      .values({ id: "c", projectId: "p", cwd: "/", kind: "chat", lastSeq: 1 })
      .run();
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('c',1,'assistant_text',?,100)",
      )
      .run(JSON.stringify({ text: "saved reply" }));

    for (const url of [f.owner, f.peer]) {
      const allowed = f.connect(url);
      await once(allowed, "open");
      const replay = nextMessage(allowed);
      allowed.send(JSON.stringify({ op: "subscribe", topic: "conversation:c", after: 0 }));
      await expect(replay).resolves.toMatchObject({
        topic: "conversation:c",
        type: "event",
        payload: { payload: { text: "saved reply" } },
      });
    }

    await expect(fetch(f.lan + "/api/settings")).rejects.toThrow();
    const rejected = f.connect(f.lan);
    await expect(once(rejected, "open")).rejects.toThrow();
  });
});

async function waitForEvents(messages: ServerMessage[], count: number) {
  for (let attempt = 0; attempt < 100 && messages.length < count; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(messages.length).toBeGreaterThanOrEqual(count);
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function nextMessage(socket: WebSocket): Promise<ServerMessage> {
  const [message] = await once(socket, "message");
  return JSON.parse(String(message)) as ServerMessage;
}
