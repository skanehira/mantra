import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { startRunnerApp } from "../runner/app";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../shared/db/test-helpers";
import { serverMessageSchema, type ServerMessage } from "../shared/ws";
import { createApp } from "./app";
import { incomingWith } from "./modules/identity/test-support";
import { createWorkspaceAgent } from "./modules/workspace/adapter/worktree-conversation-test-support";
import {
  getDatabase,
  getLifecycleDependencies,
  getRunnerLink,
  getWsHub,
  initializeRuntime,
} from "./runtime";
import { directoriesIn, testEnvironment } from "../test/directories";

it("実装先の会話や AI が作った会話を削除すると、相手の会話へ詳細の更新を知らせる", async () => {
  const home = createTempHome();
  const dir = join(home, "project");
  mkdirSync(dir);
  const env = testEnvironment(home);
  const runnerDb = openMigratedDatabase(home);
  const sdk = createWorkspaceAgent("scripted");
  const runner = await startRunnerApp({
    database: runnerDb,
    environment: env,
    agent: sdk.agent,
    log: () => {},
  });
  const started = await initializeRuntime(
    { directories: directoriesIn(home) },
    { socket: env.socket, log: () => {} },
  );
  expect(started.isOk()).toBe(true);
  await expect.poll(async () => (await getRunnerLink().forward("GET", "/health")).status).toBe(200);
  const hub = getWsHub();
  const messages: ServerMessage[] = [];
  const client = {
    bufferedAmount: 0,
    close: () => {},
    send: (message: string) => messages.push(serverMessageSchema.parse(JSON.parse(message))),
  };
  try {
    const { sqlite } = getDatabase();
    sqlite
      .prepare(
        "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES ('p','Project',?,'main','w')",
      )
      .run(dir);
    const insert = sqlite.prepare(
      "INSERT INTO conversations(id,project_id,kind,title,cwd,stage,last_seq) VALUES (?,'p','chat',?,?,?,?)",
    );
    insert.run("design", "設計", dir, "design_completed", 3);
    insert.run("impl", "実装", dir, "implement", 1);
    sqlite
      .prepare(
        "INSERT INTO design_completions (source_id,approval_seq,request_hash,mode,target_id,source_seq,completed_at) VALUES ('design',1,'h','implement','impl',4,500)",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO conversations(id,project_id,kind,title,cwd,last_seq) VALUES ('source','p','chat',?,?,2), ('created','p','chat',?,?,1)",
      )
      .run("元の会話", dir, "#12 予約の重複を直す", dir);
    sqlite
      .prepare(
        "INSERT INTO conversation_creations (source_id,title,request_hash,target_id,source_seq,completed_at) VALUES ('source','#12 予約の重複を直す','h','created',2,500)",
      )
      .run();
    hub.add(client);
    hub.receive(client, { op: "subscribe", topic: "conversation:design" });
    hub.receive(client, { op: "subscribe", topic: "conversation:source" });
    hub.receive(client, { op: "subscribe", topic: "conversation:created" });
    const app = createApp({
      build: "test",
      lifecycle: getLifecycleDependencies(),
    });
    const response = await app.request(
      "/api/conversations/impl",
      { method: "DELETE" },
      incomingWith("127.0.0.1", 1),
    );
    expect(response.status).toBe(200);
    expect(messages).toContainEqual({
      topic: "conversation:design",
      seq: 3,
      type: "changed",
      payload: { parts: [] },
    });
    const removedCreated = await app.request(
      "/api/conversations/created",
      { method: "DELETE" },
      incomingWith("127.0.0.1", 1),
    );
    expect(removedCreated.status).toBe(200);
    expect(messages).toContainEqual(
      expect.objectContaining({
        topic: "conversation:source",
        type: "changed",
        payload: { parts: [] },
      }),
    );
    const removedSource = await app.request(
      "/api/conversations/source",
      { method: "DELETE" },
      incomingWith("127.0.0.1", 1),
    );
    expect(removedSource.status).toBe(200);
    expect(messages.filter((message) => message.topic === "conversation:created")).toEqual([]);
  } finally {
    hub.remove(client);
    getRunnerLink().stop();
    await runner.shutdown();
    await sdk.dispose();
    getDatabase().close();
    runnerDb.close();
    removeTempHome(home);
  }
});
