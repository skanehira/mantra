import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { err } from "neverthrow";
import { startRunnerApp } from "../../../app";
import { ScriptedAgent } from "./scripted-agent";
import { FakeGit } from "../../../../test/fake-git";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  toolResultContent,
} from "../../../../shared/db/test-helpers";
import { testEnvironment } from "../../../../test/directories";
import { fakeImplementationGit, type AddHook } from "../../../../test/fake-implementation-git";
import type { RunnerGitPorts } from "../../../git-ports";
import type { ConversationEvent } from "../../../../shared/events";
import type { AgentScript } from "../../../../shared/agent-script";
import { conversationCreationRequestHash } from "../domain/conversation-creation";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const defaultTitle = "#12 予約の重複を直す";
const defaultInstruction =
  "issue #12 を実装してください。\n予約の重複を防ぐテストも足してください。";
const undelivered = "届く前の指示があります。作成を保留して、この番を終えてください";

function counts(database: ReturnType<typeof openMigratedDatabase>) {
  return {
    creations: database.sqlite
      .prepare("SELECT COUNT(*) AS count FROM conversation_creations")
      .get() as { count: number },
    worktrees: database.sqlite
      .prepare("SELECT COUNT(*) AS count FROM worktrees WHERE removed_at IS NULL")
      .get() as { count: number },
    conversations: database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get() as {
      count: number;
    },
  };
}

async function setup(
  options: {
    remote?: boolean;
    onAdd?: AddHook;
    rules?: AgentScript["rules"];
    completions?: { purpose: string; match: string; text: string }[];
  } = {},
) {
  const home = createTempHome();
  const root = realpathSync(home);
  const projectPath = join(root, "project");
  mkdirSync(projectPath);
  const database = openMigratedDatabase(home);
  const fake = new FakeGit();
  const initialCommit = fake.init(projectPath, { files: { "README.md": "# shop\n" } });
  if (options.remote !== false) fake.addRemote(projectPath);
  database.sqlite
    .prepare("INSERT INTO workspaces (id,name,created_at) VALUES ('w','仕事',0)")
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','shop-api',?,'main','w')",
    )
    .run(projectPath);
  const agent = new ScriptedAgent({
    rules: options.rules ?? [],
    fallback: [{ hold: true }],
    completions: options.completions ?? [],
  });
  let addHook = options.onAdd;
  let failAdd = false;
  const implementationGit = fakeImplementationGit(fake, projectPath, (...args) =>
    addHook?.(...args),
  );
  const gitPorts: RunnerGitPorts = {
    workspace: fake.worktreePort(),
    implementation: {
      ...implementationGit,
      add: async (...args) => {
        if (failAdd) return err({ message: "テストで worktree を作れませんでした" });
        return implementationGit.add(...args);
      },
    },
  };
  const runner = await startRunnerApp({
    database,
    environment: testEnvironment(home),
    agent,
    log: () => {},
    git: () => gitPorts,
  });
  cleanups.push(async () => {
    await runner.shutdown();
    database.close();
    removeTempHome(home);
  });
  const tool = runner.runtime.tools
    .all("chat")
    .find((entry) => entry.name === "create_conversation")!;
  const sourceConversation = async (text = "issue #12 と #13 を別々の会話で進めて") => {
    const started = await runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "元の会話",
      cwd: projectPath,
    });
    const id = started._unsafeUnwrap().conversationId;
    const sent = await runner.runtime.send(id, { text, images: [], origin: "developer" });
    expect(sent.isOk()).toBe(true);
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("working");
    return id;
  };
  const input = (values: Record<string, unknown> = {}) => ({
    title: defaultTitle,
    instruction: defaultInstruction,
    ...values,
  });
  const create = (conversationId: string, values: Record<string, unknown> = {}) =>
    tool.handler(input(values), { conversationId, projectId: "p" });
  const appendEvent = (conversationId: string, event: ConversationEvent) => {
    const last = database.sqlite
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS seq FROM conversation_events WHERE conversation_id = ?",
      )
      .get(conversationId) as { seq: number };
    const seq = last.seq + 1;
    database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(conversationId, seq, event.type, JSON.stringify(event.payload), seq);
    database.sqlite
      .prepare("UPDATE conversations SET last_seq = ?, run_state = 'working' WHERE id = ?")
      .run(seq, conversationId);
    return seq;
  };
  return {
    home,
    root,
    projectPath,
    database,
    fake,
    agent,
    runner,
    initialCommit,
    tool,
    sourceConversation,
    create,
    appendEvent,
    setAddHook: (hook?: AddHook) => {
      addHook = hook;
    },
    setFailAdd: (value: boolean) => {
      failAdd = value;
    },
  };
}

describe("AI が新しい会話を作る", () => {
  it("作った会話は新しい worktree と新しいセッションで始まり、指定した題名と最初の指示だけを受け取る", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    f.appendEvent(sourceId, {
      type: "assistant_text",
      payload: { text: "issue ごとに分けます。", parent_tool_use_id: null },
    });
    f.fake.edit(f.projectPath, "source-only.txt");
    f.database.sqlite
      .prepare(
        "INSERT INTO drafts (conversation_id,text,images,updated_at,updated_by) VALUES (?,'書きかけ','[]',1,'t')",
      )
      .run(sourceId);
    f.database.sqlite
      .prepare(
        "INSERT INTO stock_items (id,conversation_id,kind,text,state) VALUES ('stock1',?,'instruction','ストックの指示','stocked')",
      )
      .run(sourceId);
    f.database.sqlite
      .prepare(
        "INSERT INTO pending_answers (conversation_id,question_seq,answers,updated_at,revision) VALUES (?,1,'{}',1,0)",
      )
      .run(sourceId);
    f.database.sqlite
      .prepare(
        "INSERT INTO timeline_entries (conversation_id,phase,seq,at,tool_use_id,ops) VALUES (?,0,0,1,'t','[]')",
      )
      .run(sourceId);
    const sourceBefore = f.runner.runtime.store.get(sourceId)!;
    const parts: { id: string; parts: string[] }[] = [];
    f.runner.runtime.subscribe((signal) => {
      if (signal.type === "parts") parts.push({ id: signal.conversationId, parts: signal.parts });
    });

    const result = await f.create(sourceId, {
      title: ` ${defaultTitle} `,
      instruction: ` ${defaultInstruction} `,
    });
    expect(result.isError).toBe(false);
    const answer = JSON.parse(result.text) as {
      result: string;
      conversation_id: string;
      title: string;
      worktree: string;
      run_state: string;
    };
    expect(answer).toEqual({
      result: "started",
      conversation_id: expect.any(String),
      title: defaultTitle,
      worktree: expect.stringMatching(/^chat-\d{8}-\d{4}$/),
      run_state: "working",
    });
    const targetId = answer.conversation_id;
    const target = f.runner.runtime.store.get(targetId)!;
    expect({
      kind: target.kind,
      parent: target.parentConversationId,
      sessionId: target.sessionId,
      title: target.title,
      cwd: target.cwd,
      worktreeId: target.worktreeId,
    }).toEqual({
      kind: "chat",
      parent: null,
      sessionId: expect.any(String),
      title: defaultTitle,
      cwd: join(f.projectPath, ".claude", "worktrees", answer.worktree),
      worktreeId: expect.any(String),
    });
    expect(target.sessionId).not.toBe(sourceBefore.sessionId);
    expect(f.fake.worktreePaths(f.projectPath)).toContain(target.cwd);
    expect(f.fake.currentBranch(target.cwd)).toBe(answer.worktree);
    expect(f.fake.head(target.cwd)).toBe(f.initialCommit);
    expect(existsSync(join(target.cwd, "source-only.txt"))).toBe(false);
    expect(existsSync(join(target.cwd, "README.md"))).toBe(true);
    expect(
      f.database.sqlite.prepare("SELECT * FROM worktrees WHERE id=?").get(target.worktreeId),
    ).toMatchObject({
      id: target.worktreeId,
      project_id: "p",
      path: target.cwd,
      branch: answer.worktree,
      branch_created: 1,
      origin: "user",
      keep_after_conversation: 0,
      removed_at: null,
    });
    const creation = f.database.sqlite
      .prepare(
        `SELECT source_id AS sourceId, title, request_hash AS requestHash,
                base_commit AS baseCommit, worktree_id AS worktreeId, creation,
                target_id AS targetId, source_seq AS sourceSeq, completed_at AS completedAt
         FROM conversation_creations`,
      )
      .get() as Record<string, unknown>;
    expect(creation).toMatchObject({
      sourceId,
      title: defaultTitle,
      requestHash: conversationCreationRequestHash({
        title: defaultTitle,
        instruction: defaultInstruction,
      }),
      baseCommit: f.initialCommit,
      worktreeId: target.worktreeId,
      targetId,
      sourceSeq: sourceBefore.lastSeq,
      completedAt: expect.any(Number),
    });
    expect(JSON.parse(creation.creation as string)).toMatchObject({
      directory: expect.any(String),
      startCommit: f.initialCommit,
      lockReason: expect.stringMatching(/^mantra-conversation-/),
      checkout: expect.any(String),
    });
    const sourceAfter = f.runner.runtime.store.get(sourceId)!;
    expect({
      runState: sourceAfter.runState,
      closedAt: sourceAfter.closedAt,
      lastSeq: sourceAfter.lastSeq,
      title: sourceAfter.title,
    }).toEqual({
      runState: "working",
      closedAt: null,
      lastSeq: sourceBefore.lastSeq,
      title: "元の会話",
    });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(sourceId),
    ).toEqual({ stage: null });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(targetId),
    ).toEqual({ stage: null });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_stage_events WHERE conversation_id IN (?,?)",
        )
        .get(sourceId, targetId),
    ).toEqual({ count: 0 });
    expect(parts).toContainEqual({ id: sourceId, parts: [] });
    const events = f.runner.runtime.store.events(targetId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "user_message",
      payload: { text: defaultInstruction, images: [], origin: "delegation" },
    });
    expect({
      draft: f.runner.runtime.store.draft(targetId),
      queue: f.runner.runtime.store.queue(targetId),
      timeline: f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM timeline_entries WHERE conversation_id=?")
        .get(targetId),
      stock: f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM stock_items WHERE conversation_id=?")
        .get(targetId),
      answers: f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM pending_answers WHERE conversation_id=?")
        .get(targetId),
      questions: f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM questions WHERE conversation_id=?")
        .get(targetId),
    }).toEqual({
      draft: null,
      queue: [],
      timeline: { count: 0 },
      stock: { count: 0 },
      answers: { count: 0 },
      questions: { count: 0 },
    });
    expect(f.runner.runtime.store.draft(sourceId)?.text).toBe("書きかけ");
    expect(f.agent.sent.map((entry) => entry.text)).toContain(defaultInstruction);
    const opened = f.agent.opened.find((entry) => entry.cwd === target.cwd)!;
    expect(opened.appTools.map((entry) => entry.name)).toContain("create_conversation");
  });

  it("作った会話の題名は指定した題名のままで、最初の指示から題名を作らない", async () => {
    const title = "issue #12 を実装してください。";
    const f = await setup({
      completions: [{ purpose: "title", match: "issue #12", text: "要約した題名" }],
    });
    const sourceId = await f.sourceConversation();
    const result = await f.create(sourceId, { title, instruction: defaultInstruction });
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.runner.runtime.store.get(targetId)?.title).toBe(title);
    expect(
      f.database.sqlite
        .prepare("SELECT title FROM conversation_creations WHERE source_id=?")
        .get(sourceId),
    ).toEqual({ title });
  });

  it("偽物の AI から create_conversation を呼ぶと、新しい会話の実行が開いて最初の指示を受け取る", async () => {
    const f = await setup({
      rules: [
        {
          match: "^issue を分けて$",
          steps: [
            {
              tool: "mcp__mantra__create_conversation",
              input: {
                title: "#12 予約の重複を直す",
                instruction: "issue #12 を実装してください。",
              },
            },
            { text: "分けました。" },
            { end: "success" },
          ],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "元の会話",
      cwd: f.projectPath,
    });
    const sourceId = started._unsafeUnwrap().conversationId;
    const sent = await f.runner.runtime.send(sourceId, {
      text: "issue を分けて",
      images: [],
      origin: "developer",
    });
    expect(sent.isOk()).toBe(true);
    await expect.poll(() => f.runner.runtime.store.get(sourceId)?.runState).toBe("idle");
    const target = f.database.sqlite
      .prepare("SELECT id FROM conversations WHERE id <> ?")
      .get(sourceId) as { id: string } | undefined;
    expect(target).toBeDefined();
    const targetEvents = f.runner.runtime.store.events(target!.id);
    expect(targetEvents).toHaveLength(1);
    expect(targetEvents[0]).toMatchObject({
      type: "user_message",
      payload: { text: "issue #12 を実装してください。", origin: "delegation", images: [] },
    });
    expect(f.agent.sent.map((entry) => entry.text)).toContain("issue #12 を実装してください。");
    const sourceEvents = f.runner.runtime.store.events(sourceId);
    expect(sourceEvents).toContainEqual(
      expect.objectContaining({
        type: "tool_use",
        payload: expect.objectContaining({
          name: "mcp__mantra__create_conversation",
        }),
      }),
    );
    const toolResult = sourceEvents.find((event) => event.type === "tool_result");
    expect(toolResult?.type).toBe("tool_result");
    if (toolResult?.type === "tool_result") {
      expect(toolResult.payload.is_error).toBe(false);
      expect(
        JSON.parse(toolResultContent(f.database.sqlite, sourceId, toolResult.seq) ?? ""),
      ).toMatchObject({
        result: "started",
        conversation_id: target!.id,
        title: "#12 予約の重複を直す",
        worktree: expect.any(String),
        run_state: "working",
      });
    }
  });

  it("作った会話は作成時点のプロジェクトの設定で動き、元の会話の個別設定を写さない", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    f.database.sqlite
      .prepare("UPDATE projects SET model='sonnet', permission_mode='acceptEdits' WHERE id='p'")
      .run();
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET agent='codex', api_provider=NULL, model_override='source-model' WHERE id=?",
      )
      .run(sourceId);
    const result = await f.create(sourceId);
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const target = f.runner.runtime.store.get(targetId)!;
    expect({
      agent: target.agent,
      apiProvider: target.apiProvider,
      modelOverride: target.modelOverride,
    }).toEqual({ agent: "claude", apiProvider: "default", modelOverride: null });
    const opened = f.agent.opened.find((entry) => entry.cwd === target.cwd)!;
    expect({
      agent: opened.agent,
      model: opened.model,
      permissionMode: opened.permissionMode,
    }).toEqual({ agent: "claude", model: "sonnet", permissionMode: "acceptEdits" });
    expect(f.runner.runtime.store.get(sourceId)).toMatchObject({
      agent: "codex",
      modelOverride: "source-model",
    });
  });

  it("同じ会話から同じ題名で同じ内容を頼み直すと作った会話を返し、同じ題名で違う内容なら作らない", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    const first = await f.create(sourceId);
    expect(first.isError).toBe(false);
    const started = JSON.parse(first.text) as {
      result: string;
      conversation_id: string;
      title: string;
      worktree: string;
      run_state: string;
    };
    const again = await f.create(sourceId);
    expect(again.isError).toBe(false);
    expect(JSON.parse(again.text)).toEqual({ ...started, result: "existing" });
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
    });

    await f.runner.runtime.renameTitle(started.conversation_id, "新しい題名");
    const renamed = await f.create(sourceId);
    expect(renamed.isError).toBe(false);
    expect(JSON.parse(renamed.text)).toEqual({
      ...started,
      result: "existing",
      title: "新しい題名",
    });
    expect(
      f.database.sqlite
        .prepare("SELECT title FROM conversation_creations WHERE source_id=?")
        .get(sourceId),
    ).toEqual({ title: defaultTitle });

    const different = await f.create(sourceId, { instruction: "別の指示" });
    expect(different).toEqual({
      isError: true,
      text: "同じ題名の会話が別の内容で作成済みです。題名を変えるか、前と同じ内容で送り直してください。",
    });
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
    });

    const other = await f.create(sourceId, {
      title: "#13 取消の期限を直す",
      instruction: "issue #13 を実装してください。",
    });
    expect(other.isError).toBe(false);
    const otherAnswer = JSON.parse(other.text) as {
      result: string;
      conversation_id: string;
      worktree: string;
    };
    expect(otherAnswer.result).toBe("started");
    expect(otherAnswer.conversation_id).not.toBe(started.conversation_id);
    expect(otherAnswer.worktree).not.toBe(started.worktree);
    expect(f.runner.runtime.store.get(otherAnswer.conversation_id)?.sessionId).not.toBe(
      f.runner.runtime.store.get(started.conversation_id)?.sessionId,
    );
    expect(counts(f.database)).toEqual({
      creations: { count: 2 },
      worktrees: { count: 2 },
      conversations: { count: 3 },
    });
  });

  it("作った会話を削除した後は、同じ依頼で作り直さず削除されていることを返す", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    const created = await f.create(sourceId);
    const targetId = JSON.parse(created.text).conversation_id as string;
    f.database.sqlite.prepare("DELETE FROM conversations WHERE id=?").run(targetId);
    const resent = await f.create(sourceId);
    expect(resent).toEqual({
      isError: true,
      text: "作った会話は削除されています。同じ依頼で作り直すことはできません。必要なら別の題名で頼んでください。",
    });
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 1 },
    });
    expect(f.fake.worktreePaths(f.projectPath)).toHaveLength(2);
  });

  it("題名や最初の指示が不正なら、新しい会話を作らずに理由を返す", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    const cases: [Record<string, unknown>, string][] = [
      [{ title: "あ".repeat(81) }, "80 文字以内"],
      [{ title: "題名\n二行目" }, "改行や制御文字を含めない"],
      [{ instruction: "あ".repeat(8_001) }, "8,000 文字以内"],
      [{ instruction: " \n " }, "空白だけでない"],
      [{ project_id: "p" }, "指定できない引数"],
    ];
    for (const [values, expected] of cases) {
      const result = await f.create(sourceId, values);
      expect(result.isError, JSON.stringify(values)).toBe(true);
      expect(result.text).toContain(expected);
      expect(counts(f.database)).toEqual({
        creations: { count: 0 },
        worktrees: { count: 0 },
        conversations: { count: 1 },
      });
      expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
      expect(f.fake.branches(f.projectPath)).toEqual(["main"]);
    }
  });

  it("元の会話が閉じている、作業中でない、またはプロジェクトの登録が解除されているときは作らない", async () => {
    const first = await setup();
    const closed = await first.sourceConversation();
    first.database.sqlite
      .prepare(
        "UPDATE conversations SET stage='done', stage_changed_at=700, stage_manual=1 WHERE id=?",
      )
      .run(closed);
    const fromClosed = await first.create(closed);
    expect(fromClosed).toEqual({
      isError: true,
      text: "終了した会話では新しい会話を作れません。",
    });

    const stoppedSource = await first.sourceConversation();
    expect((await first.runner.runtime.stop(stoppedSource)).isOk()).toBe(true);
    expect(first.runner.runtime.store.get(stoppedSource)?.runState).toBe("stopped");
    const fromStopped = await first.create(stoppedSource);
    expect(fromStopped).toEqual({
      isError: true,
      text: "終了した実行からは新しい会話を作れません。開いている会話の実行から呼んでください。",
    });

    const idleSource = await first.sourceConversation();
    first.database.sqlite
      .prepare("UPDATE conversations SET run_state='idle' WHERE id=?")
      .run(idleSource);
    const fromIdle = await first.create(idleSource);
    expect(fromIdle).toEqual({
      isError: true,
      text: "作業中の会話から新しい会話を作ってください。",
    });

    first.database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state) VALUES ('th','p','thread',?,'スレッド','working')",
      )
      .run(first.projectPath);
    const fromThread = await first.create("th");
    expect(fromThread).toEqual({
      isError: true,
      text: "新しい会話は、この開発者が始めた会話からだけ作れます。",
    });
    expect(counts(first.database)).toEqual({
      creations: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 4 },
    });

    const second = await setup();
    const source = await second.sourceConversation();
    second.database.sqlite.prepare("UPDATE projects SET removed_at=1 WHERE id='p'").run();
    const fromRemoved = await second.create(source);
    expect(fromRemoved).toEqual({
      isError: true,
      text: "プロジェクトの登録が解除されています。新しい会話を作れません。",
    });
    expect(counts(second.database)).toEqual({
      creations: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
    });
  });

  it("作成に失敗したら照合できた worktree と予約を片付け、送り直すと作り直す", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    f.setFailAdd(true);
    const failed = await f.create(sourceId);
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("テストで worktree を作れませんでした");
    expect(counts(f.database)).toEqual({
      creations: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
    expect(f.fake.branches(f.projectPath)).toEqual(["main"]);
    f.setFailAdd(false);
    const retried = await f.create(sourceId);
    expect(retried.isError).toBe(false);
    expect(JSON.parse(retried.text).result).toBe("started");
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
    });
  });

  it("片付けられなかった worktree は残して場所を知らせ、同じ内容で送り直すと予約どおりに再開する", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    let reservedPath = "";
    f.setAddHook((path) => {
      reservedPath = path;
      f.fake.edit(path, "src/a.ts");
      f.database.sqlite
        .prepare(
          "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at) VALUES ('q',?,'追加の指示','[]',1,1)",
        )
        .run(sourceId);
    });
    const interrupted = await f.create(sourceId);
    expect(interrupted).toEqual({
      isError: true,
      text: `${undelivered} 場所: ${reservedPath}`,
    });
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 1 },
    });
    expect(f.fake.worktreePaths(f.projectPath)).toHaveLength(2);

    f.setAddHook(undefined);
    const different = await f.create(sourceId, { instruction: "別の指示" });
    expect(different.isError).toBe(true);
    expect(different.text).toContain("別の内容");
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 1 },
    });

    f.database.sqlite.prepare("DELETE FROM queued_instructions WHERE id='q'").run();
    const resumed = await f.create(sourceId);
    expect(resumed.isError).toBe(false);
    const answer = JSON.parse(resumed.text) as {
      result: string;
      conversation_id: string;
      worktree: string;
    };
    expect(answer.result).toBe("started");
    expect(f.runner.runtime.store.get(answer.conversation_id)?.cwd).toBe(reservedPath);
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
    });
    expect(f.fake.worktreePaths(f.projectPath)).toHaveLength(2);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_events WHERE conversation_id=? AND type='user_message'",
        )
        .get(answer.conversation_id),
    ).toEqual({ count: 1 });
  });

  it("元の会話に child_merged か command_stopped か schedule の行だけが預けられていても作成を保留せず、開発者の届く前の指示があれば保留する", async () => {
    const f = await setup();
    const withChild = await f.sourceConversation("issue #12 を進めて");
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('child',?,'「別の会話」の実装がマージされて完了しました。','[]',1,1,'child_merged')",
      )
      .run(withChild);
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('stopped',?,'バックグラウンドのコマンドを止めました。','[]',2,1,'command_stopped')",
      )
      .run(withChild);
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('schedule',?,'定期タスク「確認」(id: task-1) から届いた指示です。次の指示を実行してください。','[]',3,1,'schedule')",
      )
      .run(withChild);
    expect((await f.create(withChild)).isError).toBe(false);

    const withDeveloper = await f.sourceConversation("issue #13 を進めて");
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at) VALUES ('dev',?,'開発者の指示','[]',1,1)",
      )
      .run(withDeveloper);
    expect(await f.create(withDeveloper)).toEqual({ isError: true, text: undelivered });
  });

  it("作成途中の予約の worktree もブランチも無ければ予約を取り下げて作り直す", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    const oldPath = join(f.projectPath, ".claude", "worktrees", "chat-20260101-0000");
    f.database.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('w1','p',?,'chat-20260101-0000','user')",
      )
      .run(oldPath);
    f.database.sqlite
      .prepare(
        `INSERT INTO conversation_creations
           (source_id,title,request_hash,base_commit,worktree_id,creation)
         VALUES (?,?,'${conversationCreationRequestHash({ title: defaultTitle, instruction: defaultInstruction })}',?,?,?)`,
      )
      .run(
        sourceId,
        defaultTitle,
        f.initialCommit,
        "w1",
        JSON.stringify({
          directory: "missing",
          startCommit: f.initialCommit,
          lockReason: "mantra-conversation-w1",
        }),
      );
    const result = await f.create(sourceId);
    expect(result.isError).toBe(false);
    const answer = JSON.parse(result.text) as {
      result: string;
      conversation_id: string;
      worktree: string;
    };
    expect(answer.result).toBe("started");
    expect(answer.worktree).not.toBe("chat-20260101-0000");
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT target_id AS targetId, worktree_id AS worktreeId FROM conversation_creations",
        )
        .get(),
    ).toEqual({ targetId: answer.conversation_id, worktreeId: expect.not.stringMatching(/^w1$/) });
    expect(
      f.database.sqlite
        .prepare("SELECT removed_at AS removedAt FROM worktrees WHERE id='w1'")
        .get(),
    ).toEqual({ removedAt: expect.any(Number) });
  });

  it("作成途中の予約の worktree の行が無ければ予約を取り下げて作り直す", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    f.database.sqlite
      .prepare(
        `INSERT INTO conversation_creations
           (source_id,title,request_hash,base_commit,worktree_id,creation)
         VALUES (?,?,'${conversationCreationRequestHash({ title: defaultTitle, instruction: defaultInstruction })}',?,?,?)`,
      )
      .run(
        sourceId,
        defaultTitle,
        f.initialCommit,
        "w-missing",
        JSON.stringify({
          directory: "missing",
          startCommit: f.initialCommit,
          lockReason: "mantra-conversation-w-missing",
        }),
      );
    const result = await f.create(sourceId);
    expect(result.isError).toBe(false);
    const answer = JSON.parse(result.text) as { result: string; conversation_id: string };
    expect(answer.result).toBe("started");
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT target_id AS targetId, worktree_id AS worktreeId FROM conversation_creations",
        )
        .get(),
    ).toEqual({
      targetId: answer.conversation_id,
      worktreeId: expect.not.stringMatching(/^w-missing$/),
    });
  });

  it("作成中に元の会話の番が変わったときと、開発者が次の指示を預けたときは確定せず片付ける", async () => {
    const changed = await setup();
    const changedSource = await changed.sourceConversation();
    changed.setAddHook(() => {
      changed.runner.runtime.record(changedSource, [
        {
          type: "user_message",
          payload: { text: "割り込みの指示", images: [], origin: "interrupt" },
        },
      ]);
    });
    const interrupted = await changed.create(changedSource);
    expect(interrupted).toEqual({
      isError: true,
      text: "元の会話の状態が変わりました。読み直してから、もう一度お願いします。",
    });
    expect(counts(changed.database)).toEqual({
      creations: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
    });
    expect(changed.fake.worktreePaths(changed.projectPath)).toEqual([changed.projectPath]);
    expect(changed.fake.branches(changed.projectPath)).toEqual(["main"]);

    const queued = await setup();
    const queuedSource = await queued.sourceConversation();
    queued.setAddHook(() => {
      queued.database.sqlite
        .prepare(
          "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at) VALUES ('late',?,'途中の指示','[]',1,1)",
        )
        .run(queuedSource);
    });
    const blocked = await queued.create(queuedSource);
    expect(blocked).toEqual({ isError: true, text: undelivered });
    expect(counts(queued.database)).toEqual({
      creations: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
    });
    expect(queued.fake.worktreePaths(queued.projectPath)).toEqual([queued.projectPath]);
    expect(queued.fake.branches(queued.projectPath)).toEqual(["main"]);
  });

  it("作った会話の最初の応答前に止まったときは、手動と利用枠の再開でも元の指示を添える", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    const created = await f.create(sourceId);
    const targetId = JSON.parse(created.text).conversation_id as string;
    const targetEvents = f.runner.runtime.store.events(targetId);
    const first = targetEvents.find((event) => event.type === "user_message");
    if (!first || first.type !== "user_message") throw new Error("最初の指示がありません");
    const instruction = first.payload.text;
    expect((await f.runner.runtime.stop(targetId)).isOk()).toBe(true);
    expect(f.runner.runtime.store.get(targetId)?.runState).toBe("stopped");
    const resumed = await f.runner.runtime.resume(targetId, "developer");
    expect(resumed.isOk()).toBe(true);
    expect(f.agent.sent.at(-1)?.text).toBe(
      `中断したところから続けてください。\n\n最初の依頼:\n${instruction}`,
    );
    expect(
      f.runner.runtime.store
        .events(targetId)
        .filter((event) => event.type === "user_message" && event.payload.origin === "delegation"),
    ).toHaveLength(1);
    expect(f.runner.runtime.store.events(targetId).some((event) => event.type === "resumed")).toBe(
      true,
    );

    const second = await setup();
    const source2 = await second.sourceConversation();
    const created2 = await second.create(source2, {
      title: "#13 取消の期限を直す",
      instruction: "issue #13 を実装してください。",
    });
    const target2 = JSON.parse(created2.text).conversation_id as string;
    second.runner.runtime.record(target2, [
      { type: "stopped", payload: { reason: "usage_limit", resets_at: 999_999 } },
    ]);
    expect(second.runner.runtime.store.get(target2)?.runState).toBe("usage_limited");
    const resumed2 = await second.runner.runtime.resume(target2, "usage_limit");
    expect(resumed2.isOk()).toBe(true);
    expect(second.agent.sent.at(-1)?.text).toBe(
      "中断したところから続けてください。\n\n最初の依頼:\nissue #13 を実装してください。",
    );
    expect(second.runner.runtime.store.get(target2)?.runState).toBe("working");
    expect(second.runner.runtime.store.get(target2)?.title).toBe("#13 取消の期限を直す");
  });

  it("改題は元の会話にだけ知らせ、元の会話を閉じたり削除したりしても作った会話の作業は続く", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    const created = await f.create(sourceId);
    const targetId = JSON.parse(created.text).conversation_id as string;
    const parts: { id: string; parts: string[] }[] = [];
    f.runner.runtime.subscribe((signal) => {
      if (signal.type === "parts") parts.push({ id: signal.conversationId, parts: signal.parts });
    });
    await f.runner.runtime.renameTitle(targetId, "新しい題名");
    expect(parts).toContainEqual({ id: sourceId, parts: [] });
    parts.length = 0;
    await f.runner.runtime.renameTitle(sourceId, "元の会話の新しい題名");
    expect(parts.filter((entry) => entry.id === targetId)).toEqual([]);

    expect((await f.runner.runtime.release(sourceId)).isOk()).toBe(true);
    f.database.sqlite.prepare("UPDATE conversations SET closed_at=700 WHERE id=?").run(sourceId);
    expect(f.runner.runtime.store.get(targetId)).toMatchObject({
      runState: "working",
      closedAt: null,
    });
    expect(f.runner.runtime.executions.has(targetId)).toBe(true);
    f.database.sqlite.prepare("DELETE FROM conversations WHERE id=?").run(sourceId);
    expect(f.runner.runtime.store.get(targetId)?.runState).toBe("working");
    expect(counts(f.database)).toEqual({
      creations: { count: 0 },
      worktrees: { count: 1 },
      conversations: { count: 1 },
    });
    expect((await f.runner.runtime.stop(targetId)).isOk()).toBe(true);
  });

  it("作った会話の worktree は手元の既定ブランチの先端から作り、git fetch と origin/<既定ブランチ> は使わない", async () => {
    const remote = await setup({ remote: true });
    remote.fake.commitOnRemote(remote.projectPath, "main", "リモートの更新", {
      "remote.txt": "リモートから",
    });
    const sourceId = await remote.sourceConversation();
    const created = await remote.create(sourceId);
    expect(created.isError).toBe(false);
    const answer = JSON.parse(created.text) as {
      conversation_id: string;
      notice?: string;
    };
    expect(answer.notice).toBeUndefined();
    const target = remote.runner.runtime.store.get(answer.conversation_id)!;
    expect(remote.fake.head(target.cwd)).toBe(remote.initialCommit);
    expect(
      remote.database.sqlite
        .prepare("SELECT base_commit AS baseCommit FROM conversation_creations WHERE source_id=?")
        .get(sourceId),
    ).toEqual({ baseCommit: remote.initialCommit });
    expect(remote.fake.calls.filter((call) => call.method === "fetch")).toEqual([]);

    const local = await setup({ remote: false });
    const source2 = await local.sourceConversation();
    const fallback = await local.create(source2);
    expect(fallback.isError).toBe(false);
    const fallbackAnswer = JSON.parse(fallback.text) as {
      conversation_id: string;
      notice?: string;
    };
    expect(fallbackAnswer.notice).toBeUndefined();
    expect(
      local.fake.head(local.runner.runtime.store.get(fallbackAnswer.conversation_id)!.cwd),
    ).toBe(local.initialCommit);
  });

  it("同じ会話から同じ題名の依頼が重なったときは、1 つだけ作って両方に同じ会話を返す", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    const [first, second] = await Promise.all([f.create(sourceId), f.create(sourceId)]);
    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    const a = JSON.parse(first.text) as { result: string; conversation_id: string };
    const b = JSON.parse(second.text) as { result: string; conversation_id: string };
    expect([a.result, b.result].sort()).toEqual(["existing", "started"]);
    expect(a.conversation_id).toBe(b.conversation_id);
    expect(counts(f.database)).toEqual({
      creations: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
    });
  });

  it("list_created_conversations は作った残っている会話の id・題名・工程・実行の状態・終了しているかを、作った順に返す", async () => {
    const f = await setup();
    const sourceId = await f.sourceConversation();
    const first = JSON.parse(
      (await f.create(sourceId, { title: "#12 予約", instruction: "予約を直す" })).text,
    ).conversation_id as string;
    const second = JSON.parse(
      (await f.create(sourceId, { title: "#13 取消", instruction: "取消を直す" })).text,
    ).conversation_id as string;
    f.database.sqlite
      .prepare("UPDATE conversations SET stage='done', stage_changed_at=200 WHERE id=?")
      .run(first);
    f.database.sqlite
      .prepare("UPDATE conversations SET stage='implement', stage_changed_at=300 WHERE id=?")
      .run(second);
    const listTool = f.runner.runtime.tools
      .all("chat")
      .find((entry) => entry.name === "list_created_conversations")!;
    expect({ alwaysLoad: listTool.alwaysLoad, autoAllow: listTool.autoAllow }).toEqual({
      alwaysLoad: true,
      autoAllow: true,
    });
    expect(
      f.runner.runtime.tools
        .all("thread")
        .some((entry) => entry.name === "list_created_conversations"),
    ).toBe(false);
    const listed = async () =>
      JSON.parse(
        (await listTool.handler({}, { conversationId: sourceId, projectId: "p" })).text,
      ) as { conversations: unknown[] };
    expect(await listed()).toEqual({
      conversations: [
        { id: first, title: "#12 予約", stage: "done", run_state: "working", ended: true },
        { id: second, title: "#13 取消", stage: "implement", run_state: "working", ended: false },
      ],
    });
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage='done', stage_changed_at=400, stage_manual=1 WHERE id=?",
      )
      .run(second);
    f.database.sqlite.prepare("DELETE FROM conversations WHERE id=?").run(first);
    expect(await listed()).toEqual({
      conversations: [
        { id: second, title: "#13 取消", stage: "done", run_state: "working", ended: true },
      ],
    });
  });

  it("create_conversation は chat の主の AI にだけ渡し、説明に決まりを書く", async () => {
    const f = await setup();
    expect(f.tool.alwaysLoad).toBe(true);
    expect(f.tool.autoAllow).toBe(true);
    expect(f.tool.description).toContain("複数の issue");
    expect(f.tool.description).toContain("サブエージェント");
    expect(f.tool.description).toContain("引き継ぎません");
    expect(
      f.runner.runtime.tools
        .all("thread")
        .map((entry) => entry.name)
        .includes("create_conversation"),
    ).toBe(false);
  });
});
