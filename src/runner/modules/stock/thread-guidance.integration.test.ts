import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../shared/db/test-helpers";
import { testEnvironment } from "../../../test/directories";
import { startRunnerApp } from "../../app";
import { ScriptedAgent } from "../conversation/adapter/scripted-agent";
import { implementationInstructions } from "../conversation/domain/implementation-request";
import { stageInstructions } from "../conversation/domain/stage-instructions";
import { questionGuidance } from "../recap/domain/question-guidance";
import { threadGuidance } from "./domain/thread-guidance";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture() {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const root = join(home, "project");
  mkdirSync(root);
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','test',?,'main','w')",
    )
    .run(root);
  const agent = new ScriptedAgent({
    rules: [],
    fallback: [{ text: "対応しました。" }, { end: "success" }],
  });
  const runner = await startRunnerApp({
    database,
    agent,
    environment: testEnvironment(home),
    log: () => {},
  });
  cleanups.push(async () => {
    await runner.shutdown();
    database.close();
    removeTempHome(home);
  });
  const idle = (id: string) =>
    vi.waitFor(() =>
      expect(
        database.sqlite
          .prepare("SELECT run_state FROM conversations WHERE id = ? AND last_seq > 1")
          .get(id),
      ).toEqual({ run_state: "idle" }),
    );
  return { agent, runner, root, idle };
}

it("（US-021）スレッドの AI には、スレッド用の判断の求め方とファイルを直さない指示が届き、元の会話の工程と実装の指示は届かない", async () => {
  const t = await fixture();
  const chat = (
    await t.runner.runtime.start({
      projectId: "p",
      cwd: t.root,
      kind: "chat",
      title: "会話",
      message: "相談",
    })
  )._unsafeUnwrap().conversationId;
  await t.idle(chat);
  const thread = (
    await t.runner.runtime.fork(chat, { title: "スレッド", kind: "thread" })
  )._unsafeUnwrap().conversationId;
  (
    await t.runner.runtime.send(thread, { text: "質問", images: [], origin: "developer" })
  )._unsafeUnwrap();
  await t.idle(thread);

  const opened = t.agent.opened.find((params) => params.context.conversationId === thread)!;
  expect(opened.appendSystemPrompt).toContain(questionGuidance({ kind: "thread" }));
  expect(opened.appendSystemPrompt).toContain(threadGuidance({ kind: "thread" }));
  expect(opened.appendSystemPrompt).not.toContain(questionGuidance({ kind: "chat" }));
  expect(opened.appendSystemPrompt).not.toContain(stageInstructions({ kind: "chat" }));
  expect(opened.appendSystemPrompt).not.toContain(implementationInstructions({ kind: "chat" }));
  expect(opened.systemPromptSnapshot).toBe(false);

  const chatOpened = t.agent.opened.find((params) => params.context.conversationId === chat)!;
  expect(chatOpened.appendSystemPrompt).toContain(stageInstructions({ kind: "chat" }));
  expect(chatOpened.appendSystemPrompt).toContain(implementationInstructions({ kind: "chat" }));
  expect(chatOpened.appendSystemPrompt).not.toContain(threadGuidance({ kind: "thread" }));
  expect(chatOpened.systemPromptSnapshot).toBeUndefined();
});
