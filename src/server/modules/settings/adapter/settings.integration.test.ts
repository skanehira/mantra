import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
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
import { createBackupStore } from "../../../../shared/settings/backup-store";
import { parseBackupIndex } from "../../../../shared/settings/backup-chunks";

const keymap = {
  leader: "<Space>",
  version: 1,
  entries: [{ keys: "<Space>T", context: "normal", to: { action: "timeline.open" } }],
};
const active = ["working", "waiting_answer", "waiting_permission"] as const;
const initial = {
  keymap: { version: 1, leader: "<Space>", entries: [] },
  runningAiCount: 0,
  backup: { schedule: "03:00", retentionDays: 3, lastAt: null, lastError: null, items: [] },
  lastRestore: null,
  push: { vapidPublicKey: null },
  defaultAgent: { agent: "claude", apiProvider: "default", model: null },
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
      retry: null,
    },
  },
  autoUpdate: { intervalMinutes: 30 },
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
      hostnames: new Set(["macstudio", "macstudio.local"]),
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
    const lan10 = await serve("10.0.0.2");
    const lan172 = await serve("172.16.0.2");
    const outside = await serve("8.8.8.8");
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
    return {
      home,
      database,
      hub,
      owner,
      peer,
      lan,
      lan10,
      lan172,
      outside,
      connect,
      read,
      save,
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
        retentionDays: 3,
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

  it("保存する日数を保存すると古い写しと参照されないチャンクをすぐに片付け、変更を配信する", async () => {
    const f = await fixture();
    const store = createBackupStore(directoriesIn(f.home));
    const rawDir = join(f.home, "raw");
    mkdirSync(rawDir);
    const days = ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23"];
    const shared = Buffer.alloc(256 * 1024, 7);
    for (const day of days) {
      const raw = join(rawDir, day);
      writeFileSync(raw, Buffer.concat([shared, Buffer.from(`unique-${day}`)]));
      await store.writeSnapshot(raw, day);
    }
    expect(
      readdirSync(join(f.home, "backups", "chunks")).filter((name) => name.endsWith(".zst")),
    ).toHaveLength(5);
    const ws = f.connect(f.owner);
    await once(ws, "open");
    const event = nextMessage(ws);
    const response = await fetch(f.owner + "/api/settings/backup", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ retentionDays: 2 }),
    });
    expect([response.status, await response.json()]).toEqual([200, { retentionDays: 2 }]);
    await expect(event).resolves.toMatchObject({ topic: "app", type: "settings_changed" });
    expect(await f.read()).toMatchObject({ backup: { retentionDays: 2 } });
    expect(
      f.database.sqlite
        .prepare("SELECT value FROM settings WHERE key = 'backup_retention_days'")
        .get(),
    ).toEqual({ value: "2" });
    expect(
      readdirSync(join(f.home, "backups"))
        .filter((name) => name.endsWith(".idx"))
        .sort(),
    ).toEqual(["mantra-2026-11-22.db.idx", "mantra-2026-11-23.db.idx"]);
    const referenced = new Set(
      ["2026-11-22", "2026-11-23"].flatMap(
        (day) =>
          parseBackupIndex(readFileSync(join(f.home, "backups", `mantra-${day}.db.idx`), "utf8"))
            .chunks,
      ),
    );
    expect(
      readdirSync(join(f.home, "backups", "chunks"))
        .filter((name) => name.endsWith(".zst"))
        .sort(),
    ).toEqual([...referenced].sort().map((hash) => `${hash}.zst`));
  });

  it("保存する日数が 1〜365 の整数でなければ 400 を返して保存せず、保存に失敗したら 500 を返す", async () => {
    const f = await fixture();
    const put = (body: unknown) =>
      fetch(f.owner + "/api/settings/backup", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    for (const body of [
      { retentionDays: 0 },
      { retentionDays: 366 },
      { retentionDays: 1.5 },
      { retentionDays: "3" },
      { retentionDays: 3, extra: true },
      null,
    ]) {
      const response = await put(body);
      expect([response.status, await response.json()]).toEqual([
        400,
        {
          error: {
            code: "invalid_input",
            message: "保存する日数は 1〜365 の整数で指定してください。",
          },
        },
      ]);
    }
    expect(
      f.database.sqlite.prepare("SELECT 1 FROM settings WHERE key = 'backup_retention_days'").get(),
    ).toBeUndefined();
    expect((await f.read()).backup.retentionDays).toBe(3);
    f.database.sqlite.exec("DROP TABLE settings");
    const failed = await put({ retentionDays: 7 });
    expect([failed.status, await failed.json()]).toEqual([
      500,
      { error: { code: "internal", message: "保存する日数を保存できませんでした。" } },
    ]);
  });

  it("旧い形式のバックアップも一覧に出し、同じIDでは索引・圧縮・旧いファイルの順に大きさを返す", async () => {
    const f = await fixture();
    mkdirSync(join(f.home, "backups"), { recursive: true });
    const write = (name: string, size: number, at: number) => {
      const path = join(f.home, "backups", name);
      writeFileSync(path, "x".repeat(size));
      utimesSync(path, at / 1000, at / 1000);
    };
    write("mantra-2026-11-18.db", 5, 1000);
    write("mantra-2026-11-19.db", 7, 2000);
    write("mantra-2026-11-19.db.zst", 3, 2000);
    write("mantra-2026-11-20.db.zst", 4, 3000);
    const raw = join(f.home, "raw.db");
    writeFileSync(raw, Buffer.concat([Buffer.alloc(256 * 1024, 1), Buffer.from("tail")]));
    const store = createBackupStore(directoriesIn(f.home));
    const index = await store.writeSnapshot(raw, "2026-11-21");
    const indexTime = 4000;
    utimesSync(
      join(f.home, "backups", "mantra-2026-11-21.db.idx"),
      indexTime / 1000,
      indexTime / 1000,
    );
    expect((await f.read()).backup.items).toEqual([
      { id: "2026-11-21", kind: "daily", createdAt: indexTime, sizeBytes: index.sizeBytes },
      { id: "2026-11-20", kind: "daily", createdAt: 3000, sizeBytes: 4 },
      { id: "2026-11-19", kind: "daily", createdAt: 2000, sizeBytes: 3 },
      { id: "2026-11-18", kind: "daily", createdAt: 1000, sizeBytes: 5 },
    ]);
  });

  it("自動の更新の間隔を保存すると settings に書き、設定の変更を配信し、GET で読み直せる", async () => {
    const f = await fixture();
    expect((await f.read()).autoUpdate).toEqual({ intervalMinutes: 30 });
    const ws = f.connect(f.owner);
    await once(ws, "open");
    const event = nextMessage(ws);
    const put = (body: unknown) =>
      fetch(f.owner + "/api/settings/auto-update", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const saved = await put({ intervalMinutes: 45 });
    expect([saved.status, await saved.json()]).toEqual([
      200,
      { autoUpdate: { intervalMinutes: 45 } },
    ]);
    await expect(event).resolves.toMatchObject({ topic: "app", type: "settings_changed" });
    expect(
      f.database.db
        .select()
        .from(settings)
        .where(eq(settings.key, "auto_update_interval_minutes"))
        .get(),
    ).toEqual({ key: "auto_update_interval_minutes", value: 45 });
    expect((await f.read()).autoUpdate).toEqual({ intervalMinutes: 45 });

    for (const body of [
      {},
      { intervalMinutes: 0 },
      { intervalMinutes: 1441 },
      { intervalMinutes: 1.5 },
      { intervalMinutes: "30" },
      { intervalMinutes: null },
      null,
    ]) {
      const rejected = await put(body);
      expect([rejected.status, await rejected.json()]).toEqual([
        400,
        {
          error: {
            code: "invalid_input",
            message: "確認の間隔は 1〜1440 の整数で指定してください。",
          },
        },
      ]);
    }
    expect((await f.read()).autoUpdate).toEqual({ intervalMinutes: 45 });

    f.database.db
      .insert(settings)
      .values({ key: "auto_update_interval_minutes", value: "broken" })
      .onConflictDoUpdate({ target: settings.key, set: { value: "broken" } })
      .run();
    expect((await f.read()).autoUpdate).toEqual({ intervalMinutes: 30 });
  });

  it("Tailscale とローカルネットワークの接続へ記録を再送し、接続範囲外からの HTTP と WebSocket は切断する", async () => {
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

    for (const url of [f.owner, f.peer, f.lan, f.lan10, f.lan172]) {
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

    for (const url of [f.owner, f.lan, f.lan10, f.lan172])
      expect(await statusWithHost(url + "/api/me", "macstudio.local:5173")).toBe(200);

    await expect(fetch(f.outside + "/api/settings")).rejects.toThrow();
    const rejected = f.connect(f.outside);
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

function statusWithHost(url: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

async function nextMessage(socket: WebSocket): Promise<ServerMessage> {
  const [message] = await once(socket, "message");
  return JSON.parse(String(message)) as ServerMessage;
}
