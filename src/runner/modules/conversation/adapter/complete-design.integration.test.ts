import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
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
import { legacyRequestHash, parseCompleteDesignInput } from "../domain/implementation-request";
import type { RunnerGitPorts } from "../../../git-ports";
import type { ConversationEvent } from "../../../../shared/events";
import type { AgentScript } from "../../../../shared/agent-script";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(
  options: {
    onAdd?: AddHook;
    agent?: "claude" | "codex";
    harness?: { skills?: string[] };
    rules?: (baseCommit: string) => AgentScript["rules"];
  } = {},
) {
  const home = createTempHome();
  const root = realpathSync(home);
  const projectPath = join(root, "project");
  mkdirSync(projectPath);
  const database = openMigratedDatabase(home);
  const fake = new FakeGit();
  const initialCommit = fake.init(projectPath, {
    files: { "AGENTS.md": "実装スキルは api-build を使ってください。\n" },
  });
  const baseCommit = fake.commit(projectPath, "設計", {
    "docs/design/booking.md": "# 予約\n24 時間前まで取り消せる。\n",
  });
  database.sqlite
    .prepare("INSERT INTO workspaces (id,name,created_at) VALUES ('w','仕事',0)")
    .run();
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id,agent) VALUES ('p','shop-api',?,'main','w',?)",
    )
    .run(projectPath, options.agent ?? null);
  const agent = new ScriptedAgent({
    rules: options.rules?.(baseCommit) ?? [],
    fallback: [{ hold: true }],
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
  const appRepository = join(root, "app");
  mkdirSync(appRepository);
  if (options.harness) {
    for (const name of options.harness.skills ?? []) {
      const skill = join(appRepository, "harness", "skills", name);
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, "SKILL.md"), `# ${name}\n`);
    }
  }
  const runner = await startRunnerApp({
    database,
    environment: testEnvironment(home),
    agent,
    log: () => {},
    git: () => gitPorts,
    appRepository,
  });
  cleanups.push(async () => {
    await runner.shutdown();
    database.close();
    removeTempHome(home);
  });
  const tool = runner.runtime.tools.all("chat").find((entry) => entry.name === "complete_design")!;
  const designConversation = async (
    text = "設計を承認します。",
    cwd = projectPath,
    worktreeId: string | null = null,
    designSkill: "dev-feat-spec" | "dev-spec" | null = "dev-feat-spec",
  ) => {
    const started = await runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd,
      ...(worktreeId ? { worktreeId } : {}),
    });
    const id = started._unsafeUnwrap().conversationId;
    const sent = await runner.runtime.send(id, {
      text: designSkill === null ? text : `/harness:${designSkill} ${text}`,
      images: [],
      origin: "developer",
    });
    expect(sent.isOk()).toBe(true);
    await expect.poll(() => runner.runtime.store.get(id)?.runState).toBe("working");
    return id;
  };
  const input = (values: Record<string, unknown> = {}) => ({
    mode: "implement",
    approval_seq: 1,
    skill: "dev-feat-impl",
    subject: "予約の取消期限",
    base_commit: baseCommit,
    documents: ["docs/design/booking.md"],
    requirements: "24 時間前まで",
    instructions: "期限を過ぎた場合もテストする",
    ...values,
  });
  const complete = (conversationId: string, values: Record<string, unknown> = {}) =>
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
    baseCommit,
    initialCommit,
    designConversation,
    complete,
    appendEvent,
    setAddHook: (hook?: AddHook) => {
      addHook = hook;
    },
    setFailAdd: (value: boolean) => {
      failAdd = value;
    },
  };
}

const approvalText = "/harness:dev-feat-spec 設計を承認します。";

function sdkTurnRules(input: (baseCommit: string) => Record<string, unknown>) {
  return (baseCommit: string): AgentScript["rules"] => [
    {
      match: "^/harness:dev-feat-spec 設計を承認します",
      steps: [
        { text: "設計書をまとめ、別の作業の終わりを待ちます。" },
        { background: "t1" },
        { end: "success" },
      ],
      after_background: [
        { shell: "true" },
        { tool: "mcp__mantra__complete_design", input: input(baseCommit) },
        { text: "設計の完了を知らせました。" },
        { end: "success" },
      ],
    },
  ];
}

async function completeFromSdkTurn(
  f: Awaited<ReturnType<typeof setup>>,
  options: { cwd?: string; worktreeId?: string } = {},
): Promise<{ designId: string; content: string }> {
  const started = await f.runner.runtime.start({
    projectId: "p",
    kind: "chat",
    title: "設計",
    cwd: options.cwd ?? f.projectPath,
    ...(options.worktreeId ? { worktreeId: options.worktreeId } : {}),
  });
  const designId = started._unsafeUnwrap().conversationId;
  const sent = await f.runner.runtime.send(designId, {
    text: approvalText,
    images: [],
    origin: "developer",
  });
  expect(sent.isOk()).toBe(true);
  await expect
    .poll(
      () =>
        f.runner.runtime.store.get(designId)?.runState === "idle" &&
        f.runner.runtime.store.get(designId)?.backgroundTasks === 1,
    )
    .toBe(true);
  f.agent.finishBackground("t1");
  await expect
    .poll(
      () =>
        f.runner.runtime.store.events(designId).filter((event) => event.type === "turn_end").length,
    )
    .toBe(2);
  const events = f.runner.runtime.store.events(designId);
  const toolUse = events.find(
    (event) => event.type === "tool_use" && event.payload.name === "mcp__mantra__complete_design",
  );
  expect(toolUse).toBeDefined();
  const toolResult = events.find(
    (event) =>
      event.type === "tool_result" &&
      toolUse?.type === "tool_use" &&
      event.payload.tool_use_id === toolUse.payload.tool_use_id,
  );
  expect(toolResult?.type).toBe("tool_result");
  if (toolResult?.type !== "tool_result") throw new Error("complete_design の結果がありません");
  const content = toolResultContent(f.database.sqlite, designId, toolResult.seq) ?? "";
  expect(toolResult.payload.is_error, content).toBe(false);
  return { designId, content };
}

const implementInput = (baseCommit: string) => ({
  mode: "implement",
  approval_seq: 1,
  skill: "dev-feat-impl",
  subject: "予約の取消期限",
  base_commit: baseCommit,
  documents: ["docs/design/booking.md"],
  requirements: "24 時間前まで",
  instructions: "期限を過ぎた場合もテストする",
});

describe("設計の完了と実装への引き継ぎ", () => {
  it("承認済みの設計を指定したスキルで実装に渡すと、新しい会話と worktree を作り、設計と実装を相互に結ぶ", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.database.sqlite
      .prepare(
        "INSERT INTO drafts (conversation_id,text,images,updated_at,updated_by) VALUES (?,'書きかけ','[]',1,'t')",
      )
      .run(designId);
    f.database.sqlite
      .prepare(
        "INSERT INTO timeline_entries (conversation_id,phase,seq,at,tool_use_id,ops) VALUES (?,0,0,1,'t','[]')",
      )
      .run(designId);

    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const answer = JSON.parse(result.text) as {
      result: string;
      conversation_id: string;
      title: string;
      worktree: string;
      run_state: string;
    };
    expect(answer.result).toBe("started");
    expect(answer.title).toBe("実装 · 予約の取消期限");
    expect(answer.worktree).toMatch(/^chat-\d{8}-\d{4}$/);
    expect(answer.run_state).toBe("working");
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
      title: "実装 · 予約の取消期限",
      cwd: join(f.projectPath, ".claude", "worktrees", answer.worktree),
      worktreeId: expect.any(String),
    });
    const worktree = f.fake
      .worktreePaths(f.projectPath)
      .map((path) => path)
      .sort();
    expect(worktree).toContain(target.cwd);
    expect(f.fake.currentBranch(target.cwd)).toBe(answer.worktree);
    expect(f.fake.head(target.cwd)).toBe(f.baseCommit);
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
    const design = f.runner.runtime.store.get(designId)!;
    expect(design.runState).toBe("working");
    expect(design.closedAt).toBeNull();
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(designId),
    ).toEqual({ stage: "design_completed" });
    const designChangedAt = (
      f.database.sqlite
        .prepare("SELECT stage_changed_at AS at FROM conversations WHERE id=?")
        .get(designId) as { at: number }
    ).at;
    expect(
      f.database.sqlite
        .prepare(
          "SELECT completed_at AS completedAt, work_duration_ms AS workDurationMs FROM conversation_done_work WHERE conversation_id=?",
        )
        .get(designId),
    ).toEqual({ completedAt: designChangedAt, workDurationMs: null });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(targetId),
    ).toEqual({ stage: "implement" });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT source_id AS sourceId, approval_seq AS approvalSeq, mode, target_id AS targetId, source_seq AS sourceSeq, completed_at AS completedAt FROM design_completions",
        )
        .all(),
    ).toEqual([
      {
        sourceId: designId,
        approvalSeq: 1,
        mode: "implement",
        targetId,
        sourceSeq: design.lastSeq,
        completedAt: expect.any(Number),
      },
    ]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT conversation_id AS id, stage, trigger FROM conversation_stage_events ORDER BY conversation_id, seq",
        )
        .all(),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: designId, stage: "design_completed", trigger: "report" }),
        expect.objectContaining({ id: targetId, stage: "implement", trigger: "report" }),
      ]),
    );
    const events = f.runner.runtime.store.events(targetId);
    expect(events[0]).toMatchObject({
      type: "user_message",
      payload: {
        origin: "implementation",
        images: [],
      },
    });
    const instruction = events[0]!.type === "user_message" ? events[0]!.payload.text : "";
    expect(instruction.split("\n").slice(0, 8)).toEqual([
      "/dev-feat-impl 予約の取消期限を実装してください。",
      "設計書　docs/design/booking.md",
      "要件　24 時間前まで",
      "実装スキル　dev-feat-impl",
      "追加の指示　期限を過ぎた場合もテストする",
      `作業場所　${target.cwd}`,
      "作成済みのこの worktree を使い、ここでプロジェクトのセットアップを行ってください。別の worktree を作らず、この worktree で実装してください。",
      `指定された実装スキル「dev-feat-impl」が使えることを確かめ、対象「予約の取消期限」と作業場所「${target.cwd}」を伝えてください。使えないときは作業を始めず、この会話で再指定を求めてください。再指定の返答があるまでプロジェクトのセットアップや変更を行わず、同じ会話で続けてください。`,
    ]);
    expect(target.sessionId).not.toBe(f.runner.runtime.store.get(designId)!.sessionId);
    const implOpened = f.agent.opened.find((opened) => opened.cwd === target.cwd)!;
    expect(implOpened.appendSystemPrompt).toContain("mcp__mantra__complete_design");
    expect(implOpened.appTools.map((entry) => entry.name)).toContain("complete_design");
    expect(f.agent.sent.map((entry) => entry.text)).toContain(instruction);
    expect(f.runner.runtime.store.draft(targetId)).toBeNull();
    expect(f.runner.runtime.store.queue(targetId)).toEqual([]);
    expect(events).toHaveLength(1);
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM timeline_entries WHERE conversation_id=?")
        .get(targetId),
    ).toEqual({ count: 0 });

    const again = await f.complete(designId);
    expect(again.isError).toBe(false);
    expect(JSON.parse(again.text)).toEqual({ ...answer, result: "existing" });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 2,
    });
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 1 });

    const different = await f.complete(designId, { subject: "別の設計" });
    expect(different.isError).toBe(true);
    expect(different.text).toContain("別の内容");
  });

  it("設計に使ったスキルで実装スキルを決める (dev-feat-spec は dev-feat-impl、dev-spec は dev-impl)", async () => {
    const f = await setup();
    const designId = await f.designConversation(
      "設計を承認します。",
      undefined,
      null,
      "dev-feat-spec",
    );
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-feat-impl 予約の取消期限を実装してください。");
    expect(instruction).toContain("実装スキル　dev-feat-impl");

    const second = await setup();
    const design2 = await second.designConversation(
      "設計を承認します。",
      undefined,
      null,
      "dev-spec",
    );
    const chosen = await second.complete(design2, {
      skill: "dev-impl",
      documents: undefined,
      requirements: "会話で決めた要件",
    });
    expect(chosen.isError).toBe(false);
    const target2 = JSON.parse(chosen.text).conversation_id as string;
    const targetConversation = second.runner.runtime.store.get(target2)!;
    expect({ cwd: targetConversation.cwd, worktreeId: targetConversation.worktreeId }).toEqual({
      cwd: second.projectPath,
      worktreeId: null,
    });
    const event2 = second.runner.runtime.store.events(target2)[0]!;
    const instruction2 = event2.type === "user_message" ? event2.payload.text : "";
    expect(instruction2.split("\n")[0]).toBe("/dev-impl 予約の取消期限を実装してください。");
    expect(instruction2).toContain("実装スキル　dev-impl");
    expect(instruction2).toContain(
      "このプロジェクトのルートで、issue ごとに実装の会話を作って管理してください。",
    );
    expect(instruction2).not.toContain("作成済みのこの worktree を使い");
    expect(second.fake.worktreePaths(second.projectPath)).toEqual([second.projectPath]);
  });

  it("dev-spec で設計したときは、設計の会話が worktree にあっても実装の会話をプロジェクトのルートで始める", async () => {
    const f = await setup();
    const designTree = join(f.projectPath, ".claude", "worktrees", "design-shared");
    f.fake.addWorktree(f.projectPath, designTree, {
      branch: "design-shared",
      start: f.baseCommit,
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('wt-design','p',?, 'design-shared','user')",
      )
      .run(designTree);
    const designId = await f.designConversation(undefined, designTree, "wt-design", "dev-spec");
    const result = await f.complete(designId, { skill: "dev-impl" });
    expect(result.isError).toBe(false);
    const answer = JSON.parse(result.text) as { conversation_id: string; result: string };
    expect(answer.result).toBe("started");
    const target = f.runner.runtime.store.get(answer.conversation_id)!;
    expect({ cwd: target.cwd, worktreeId: target.worktreeId }).toEqual({
      cwd: f.projectPath,
      worktreeId: null,
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath, designTree]);
    expect(f.fake.calls.filter((call) => call.method === "add")).toEqual([]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT worktree_id AS worktreeId, creation, base_commit AS baseCommit, target_id AS targetId FROM design_completions WHERE source_id=?",
        )
        .get(designId),
    ).toEqual({
      worktreeId: null,
      creation: null,
      baseCommit: f.baseCommit,
      targetId: answer.conversation_id,
    });
    const event = f.runner.runtime.store.events(answer.conversation_id)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction).toContain("作業場所　" + f.projectPath);
    expect(instruction).not.toContain("作成済みのこの worktree を使い");
  });

  it("設計スキルの起動記録が無い会話では、skill に渡した実装スキルで実装を始める", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    const result = await f.complete(designId, { skill: "dev-impl" });
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const target = f.runner.runtime.store.get(targetId)!;
    expect({ cwd: target.cwd, worktreeId: target.worktreeId }).toEqual({
      cwd: f.projectPath,
      worktreeId: null,
    });
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-impl 予約の取消期限を実装してください。");
    expect(instruction).toContain("実装スキル　dev-impl");
  });

  it("skill が無いとき、または dev-feat-impl でも dev-impl でもないときは実装を始めない", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    for (const skill of [undefined, "api-build", ""]) {
      const result = await f.complete(designId, { skill });
      expect(result.isError, String(skill)).toBe(true);
      expect(result.text).toContain("skill");
    }
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 0 });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 0,
    });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
  });

  it("設計スキルの起動記録と skill が合わなければ実装を始めない", async () => {
    const f = await setup();
    const designId = await f.designConversation(
      "設計を承認します。",
      undefined,
      null,
      "dev-feat-spec",
    );
    const result = await f.complete(designId, { skill: "dev-impl" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "設計に使ったスキル dev-feat-spec で決まる実装スキルは dev-feat-impl です",
    );
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 0 });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 0,
    });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
  });

  it("主の AI が Skill ツールで設計スキルを起動した記録を設計に使ったスキルとして読み、skill と合うことを確かめる", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    f.appendEvent(designId, {
      type: "tool_use",
      payload: {
        tool_use_id: "skill-1",
        name: "Skill",
        input: { skill: "harness:dev-feat-spec", args: "要望" },
        parent_tool_use_id: null,
      },
    });
    const mismatch = await f.complete(designId, { skill: "dev-impl" });
    expect(mismatch.isError).toBe(true);
    expect(mismatch.text).toContain("設計に使ったスキル dev-feat-spec");
    const matched = await f.complete(designId, { skill: "dev-feat-impl" });
    expect(matched.isError).toBe(false);
    const targetId = JSON.parse(matched.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-feat-impl 予約の取消期限を実装してください。");
  });

  it("サブエージェントが起動した Skill ツールは設計に使ったスキルとして数えない", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    f.appendEvent(designId, {
      type: "tool_use",
      payload: {
        tool_use_id: "skill-sub",
        name: "Skill",
        input: { skill: "dev-feat-spec" },
        parent_tool_use_id: "parent-1",
      },
    });
    const result = await f.complete(designId, { skill: "dev-impl" });
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-impl 予約の取消期限を実装してください。");
  });

  it("利用者の発言と Skill ツールの起動をイベントの順に並べ、最後の設計スキルを使う", async () => {
    const f = await setup();
    const designId = await f.designConversation(
      "/dev-feat-spec 設計します。",
      undefined,
      null,
      null,
    );
    f.appendEvent(designId, {
      type: "tool_use",
      payload: {
        tool_use_id: "skill-1",
        name: "Skill",
        input: { skill: "dev-spec" },
        parent_tool_use_id: null,
      },
    });
    const result = await f.complete(designId, { skill: "dev-impl" });
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-impl 予約の取消期限を実装してください。");

    const second = await setup();
    const design2 = await second.designConversation(
      "/dev-spec 設計します。",
      undefined,
      null,
      null,
    );
    second.appendEvent(design2, {
      type: "tool_use",
      payload: {
        tool_use_id: "skill-2",
        name: "Skill",
        input: { skill: "dev-feat-spec" },
        parent_tool_use_id: null,
      },
    });
    const chosen = await second.complete(design2, { skill: "dev-feat-impl" });
    expect(chosen.isError).toBe(false);
    const target2 = JSON.parse(chosen.text).conversation_id as string;
    const event2 = second.runner.runtime.store.events(target2)[0]!;
    const instruction2 = event2.type === "user_message" ? event2.payload.text : "";
    expect(instruction2.split("\n")[0]).toBe("/dev-feat-impl 予約の取消期限を実装してください。");
  });

  it("取り消した設計スキルの起動は設計に使ったスキルとして数えない", async () => {
    const f = await setup();
    const designId = await f.designConversation(
      "/dev-feat-spec 設計します。",
      undefined,
      null,
      null,
    );
    const approval = f.appendEvent(designId, {
      type: "user_message",
      payload: { text: "設計を承認します。", images: [], origin: "developer" },
    });
    f.appendEvent(designId, {
      type: "retracted",
      payload: { seq: 1, client_id: "c1" },
    });
    const result = await f.complete(designId, { approval_seq: approval, skill: "dev-impl" });
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-impl 予約の取消期限を実装してください。");
  });

  it("設計スキルを複数回起動したときは最後の起動を使う", async () => {
    const f = await setup();
    const designId = await f.designConversation(
      "/dev-feat-spec 設計します。",
      undefined,
      null,
      null,
    );
    const approval = f.appendEvent(designId, {
      type: "user_message",
      payload: { text: "/dev-spec 設計を承認します。", images: [], origin: "developer" },
    });
    const result = await f.complete(designId, { approval_seq: approval, skill: "dev-impl" });
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-impl 予約の取消期限を実装してください。");
  });

  it("Codex の $ 付きの設計スキルの起動も読む", async () => {
    const f = await setup();
    const designId = await f.designConversation(
      "$dev-feat-spec 設計を承認します。",
      undefined,
      null,
      null,
    );
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-feat-impl 予約の取消期限を実装してください。");
  });

  it("設計スキル以外の起動は設計に使ったスキルとして数えない", async () => {
    const f = await setup();
    const designId = await f.designConversation(
      "/dev-impl 設計を承認します。",
      undefined,
      null,
      null,
    );
    const result = await f.complete(designId, { skill: "dev-impl" });
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-impl 予約の取消期限を実装してください。");
  });

  it("ハーネスの原本にスキルがあれば、最初の指示の先頭をハーネスのプラグイン名を付けたスラッシュコマンドにする", async () => {
    const f = await setup({ harness: { skills: ["dev-feat-impl"] } });
    const designId = await f.designConversation("設計を承認します。");
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe(
      "/harness:dev-feat-impl 予約の取消期限を実装してください。",
    );
    expect(instruction).toContain("実装スキル　dev-feat-impl");
  });

  it("Codex の会話でもハーネスのスキルから接頭辞を付ける", async () => {
    const f = await setup({ agent: "codex", harness: { skills: ["dev-feat-impl"] } });
    const designId = await f.designConversation("設計を承認します。");
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    expect(f.runner.runtime.store.get(targetId)?.agent).toBe("codex");
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe(
      "/harness:dev-feat-impl 予約の取消期限を実装してください。",
    );
  });

  it("ハーネスの原本に無いスキルは、接頭辞を付けずにスラッシュコマンドにする", async () => {
    const f = await setup({ harness: { skills: ["dev-impl"] } });
    const designId = await f.designConversation();
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const event = f.runner.runtime.store.events(targetId)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction.split("\n")[0]).toBe("/dev-feat-impl 予約の取消期限を実装してください。");
  });

  it("ハーネスのディレクトリがあるときは、会話の実行にそのディレクトリを渡し、プラグインの読み方を追加の指示に書く", async () => {
    const f = await setup({ harness: { skills: ["dev-feat-impl"] } });
    await f.designConversation();
    const opened = f.agent.opened.at(-1)!;
    expect(opened.harness).toEqual({ path: join(f.root, "app", "harness") });
    expect(opened.appendSystemPrompt).toContain(
      "このセッションには、ハーネスのプラグイン harness を読み込んでいます。",
    );
  });

  it("ハーネスのディレクトリが無いときは、会話の実行にハーネスも追加の指示も渡さない", async () => {
    const f = await setup();
    await f.designConversation();
    const opened = f.agent.opened.at(-1)!;
    expect(opened.harness).toBeUndefined();
    expect(opened.appendSystemPrompt).not.toContain("ハーネスのプラグイン");
  });

  it("予約済みの依頼を再送したときは、設計スキルから決まる実装スキルで再開する", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。");
    f.setAddHook(() => {
      throw new Error("作成途中断定");
    });
    const interrupted = await f.complete(designId);
    expect(interrupted.isError).toBe(true);
    f.setAddHook(undefined);
    const resumed = await f.complete(designId);
    expect(resumed.isError).toBe(false);
    const answer = JSON.parse(resumed.text) as { result: string; conversation_id: string };
    expect(answer.result).toBe("started");
    const event = f.runner.runtime.store.events(answer.conversation_id)[0]!;
    const instruction = event.type === "user_message" ? event.payload.text : "";
    expect(instruction).toContain("実装スキル　dev-feat-impl");
  });

  it("追加の指示に、実装スキルが設計スキルの起動記録で決まり、記録が無い会話では skill を渡すことを書く", async () => {
    const f = await setup();
    await f.designConversation("設計を承認します。");
    const prompt = f.agent.opened[0].appendSystemPrompt;
    expect(prompt).toContain("dev-feat-spec なら dev-feat-impl、dev-spec なら dev-impl");
    expect(prompt).toContain("設計スキルを起動した記録がある会話では記録に合うもの");
    expect(prompt).toContain("skill は dev-feat-impl か dev-impl だけを受け付けます");
    expect(prompt).toContain("skill_source は指定しません");
    expect(prompt).not.toContain("skill と " + "skill_source は指定しません");
    expect(prompt).not.toContain("全体の設定の実装スキル");
  });

  it("手動で設定したステータスの設計の会話も、設計の完了を確定すると手動で設定した印を外す", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計だけを頼みます。");
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'pending', stage_changed_at = 1, stage_manual = 1 WHERE id = ?",
      )
      .run(designId);
    const result = await f.complete(designId, {
      mode: "design_only",
      skill: undefined,
      subject: undefined,
      base_commit: undefined,
      documents: undefined,
      requirements: undefined,
      instructions: undefined,
    });
    expect(result).toEqual({ isError: false, text: '{"result":"design_only"}' });
    expect(
      f.database.sqlite
        .prepare("SELECT stage, stage_manual AS manual FROM conversations WHERE id=?")
        .get(designId),
    ).toEqual({ stage: "design_completed", manual: 0 });
  });

  it("設計だけの依頼なら設計を完了にし、worktree も新しい会話も作らない", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計だけを頼みます。");
    const result = await f.complete(designId, {
      mode: "design_only",
      skill: undefined,
      subject: undefined,
      base_commit: undefined,
      documents: undefined,
      requirements: undefined,
      instructions: undefined,
    });
    expect(result).toEqual({ isError: false, text: '{"result":"design_only"}' });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT source_id AS sourceId, mode, base_commit AS baseCommit, worktree_id AS worktreeId, target_id AS targetId, completed_at AS completedAt FROM design_completions",
        )
        .all(),
    ).toEqual([
      {
        sourceId: designId,
        mode: "design_only",
        baseCommit: null,
        worktreeId: null,
        targetId: null,
        completedAt: expect.any(Number),
      },
    ]);
    expect(
      f.database.sqlite
        .prepare("SELECT stage, closed_at AS closedAt FROM conversations WHERE id=?")
        .get(designId),
    ).toEqual({ stage: "design_completed", closedAt: null });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 0,
    });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
    const again = await f.complete(designId, {
      mode: "design_only",
      skill: undefined,
      subject: undefined,
      base_commit: undefined,
      documents: undefined,
      requirements: undefined,
      instructions: undefined,
    });
    expect(again).toEqual({ isError: false, text: '{"result":"design_only"}' });
  });
  it("取り下げの会話では設計の完了を知らせられず、取り下げのまま残る", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage='withdrawn', stage_manual=1, stage_changed_at=1 WHERE id=?",
      )
      .run(designId);
    const result = await f.complete(designId, {
      mode: "design_only",
      skill: undefined,
      subject: undefined,
      base_commit: undefined,
      documents: undefined,
      requirements: undefined,
      instructions: undefined,
    });
    expect(result).toEqual({
      isError: true,
      text: "取り下げの会話では設計の完了を知らせられません。",
    });
    expect(
      f.database.sqlite
        .prepare("SELECT stage, stage_manual AS manual FROM conversations WHERE id=?")
        .get(designId),
    ).toEqual({ stage: "withdrawn", manual: 1 });
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 0 });
  });

  it("設計の完了で会話が設計完了になると、作業中のスレッドを止めて完了の合図を出す", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const thread = (
      await f.runner.runtime.start({
        projectId: "p",
        kind: "thread",
        parentConversationId: designId,
        cwd: f.projectPath,
        title: "スレッド",
      })
    )._unsafeUnwrap().conversationId;
    expect(
      (
        await f.runner.runtime.send(thread, {
          text: "作業中",
          images: [],
          origin: "developer",
        })
      ).isOk(),
    ).toBe(true);
    await expect.poll(() => f.runner.runtime.store.get(thread)?.runState).toBe("working");
    const completed: string[] = [];
    f.runner.runtime.subscribe((signal) => {
      if (signal.type === "conversationCompleted") completed.push(signal.conversationId);
    });
    const result = await f.complete(designId, {
      mode: "design_only",
      skill: undefined,
      subject: undefined,
      base_commit: undefined,
      documents: undefined,
      requirements: undefined,
      instructions: undefined,
    });
    expect(result).toEqual({ isError: false, text: '{"result":"design_only"}' });
    expect(completed).toEqual([designId]);
    await expect.poll(() => f.runner.runtime.store.get(thread)?.runState).toBe("stopped");
  });

  it("相手の会話を改題すると、相手の詳細の更新を知らせる", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const created = JSON.parse((await f.complete(designId)).text) as { conversation_id: string };
    const parts: { id: string; parts: string[] }[] = [];
    f.runner.runtime.subscribe((signal) => {
      if (signal.type === "parts") parts.push({ id: signal.conversationId, parts: signal.parts });
    });
    await f.runner.runtime.renameTitle(created.conversation_id, "新しい実装の題名");
    expect(parts).toContainEqual({ id: designId, parts: [] });
    parts.length = 0;
    await f.runner.runtime.renameTitle(designId, "新しい設計の題名");
    expect(parts).toContainEqual({ id: created.conversation_id, parts: [] });
  });

  it("設計の会話が worktree で作業しているときは、実装の会話がその worktree とブランチを引き継ぎ、新しい worktree とブランチを作らない", async () => {
    const f = await setup();
    const designTree = join(f.projectPath, ".claude", "worktrees", "design-shared");
    f.fake.addWorktree(f.projectPath, designTree, {
      branch: "design-shared",
      start: f.baseCommit,
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('wt-design','p',?, 'design-shared','user')",
      )
      .run(designTree);
    const designId = await f.designConversation(undefined, designTree, "wt-design");
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const answer = JSON.parse(result.text) as { conversation_id: string; result: string };
    expect(answer.result).toBe("started");
    const target = f.runner.runtime.store.get(answer.conversation_id)!;
    expect({ cwd: target.cwd, worktreeId: target.worktreeId }).toEqual({
      cwd: designTree,
      worktreeId: "wt-design",
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath, designTree]);
    expect(f.fake.calls.filter((call) => call.method === "add")).toEqual([]);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT worktree_id AS worktreeId, creation, base_commit AS baseCommit, target_id AS targetId FROM design_completions WHERE source_id=?",
        )
        .get(designId),
    ).toEqual({
      worktreeId: "wt-design",
      creation: null,
      baseCommit: f.baseCommit,
      targetId: answer.conversation_id,
    });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(designId),
    ).toEqual({ stage: "design_completed" });
    expect(
      f.database.sqlite
        .prepare("SELECT stage FROM conversations WHERE id=?")
        .get(answer.conversation_id),
    ).toEqual({ stage: "implement" });
    const events = f.runner.runtime.store.events(answer.conversation_id);
    const instruction = events[0]!.type === "user_message" ? events[0]!.payload.text : "";
    expect(instruction).toContain(`作業場所　${designTree}`);
  });

  it("バックグラウンドのタスクの終わりに SDK が始めた番から知らせても、作業中として受け付ける", async () => {
    const f = await setup({ rules: sdkTurnRules(implementInput) });
    const { designId, content } = await completeFromSdkTurn(f);
    expect(JSON.parse(content)).toMatchObject({
      result: "started",
      title: "実装 · 予約の取消期限",
    });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(designId),
    ).toEqual({ stage: "design_completed" });
    const target = f.database.sqlite
      .prepare("SELECT stage FROM conversations WHERE id <> ?")
      .get(designId) as { stage: string } | undefined;
    expect(target?.stage).toBe("implement");
  });

  it("バックグラウンドのタスクの終わりに SDK が始めた番から design_only の完了を知らせても受け付ける", async () => {
    const f = await setup({
      rules: sdkTurnRules(() => ({ mode: "design_only", approval_seq: 1 })),
    });
    const { designId, content } = await completeFromSdkTurn(f);
    expect(JSON.parse(content)).toEqual({ result: "design_only" });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(designId),
    ).toEqual({ stage: "design_completed" });
    expect(
      f.database.sqlite
        .prepare("SELECT mode FROM design_completions WHERE source_id=?")
        .get(designId),
    ).toEqual({ mode: "design_only" });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
  });

  it("バックグラウンドのタスクの終わりに SDK が始めた番から worktree を引き継ぐ実装を始めても受け付ける", async () => {
    const f = await setup({ rules: sdkTurnRules(implementInput) });
    const designTree = join(f.projectPath, ".claude", "worktrees", "design-shared");
    f.fake.addWorktree(f.projectPath, designTree, {
      branch: "design-shared",
      start: f.baseCommit,
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('wt-design','p',?, 'design-shared','user')",
      )
      .run(designTree);
    const { designId, content } = await completeFromSdkTurn(f, {
      cwd: designTree,
      worktreeId: "wt-design",
    });
    const answer = JSON.parse(content) as { result: string; conversation_id: string };
    expect(answer.result).toBe("started");
    const target = f.runner.runtime.store.get(answer.conversation_id)!;
    expect({ cwd: target.cwd, worktreeId: target.worktreeId }).toEqual({
      cwd: designTree,
      worktreeId: "wt-design",
    });
    expect(f.fake.calls.filter((call) => call.method === "add")).toEqual([]);
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(designId),
    ).toEqual({ stage: "design_completed" });
  });

  it("設計の会話が worktree で作業しているとき、base_commit が worktree の HEAD と違うか、未コミットの変更があるときは、実装を始めない", async () => {
    const f = await setup();
    const designTree = join(f.projectPath, ".claude", "worktrees", "design-shared");
    f.fake.addWorktree(f.projectPath, designTree, {
      branch: "design-shared",
      start: f.baseCommit,
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('wt-design','p',?, 'design-shared','user')",
      )
      .run(designTree);
    const designId = await f.designConversation(undefined, designTree, "wt-design");
    const mismatch = await f.complete(designId, { base_commit: f.initialCommit });
    expect(mismatch.isError).toBe(true);
    expect(mismatch.text).toContain("が設計の worktree の HEAD と一致しません");
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });

    f.fake.edit(designTree, "draft.txt", "書きかけ\n");
    const dirty = await f.complete(designId);
    expect(dirty.isError).toBe(true);
    expect(dirty.text).toBe(
      "作業場所に未コミットの変更が 1 件あるので、実装に引き渡せません。変更をコミットするか片付けてから、もう一度お知らせください。",
    );
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 0 });
  });

  it("設計の worktree に新しいディレクトリの複数ファイルが未コミットで残っているときは、ファイルごとに数えて実装に引き渡さない", async () => {
    const f = await setup();
    const designTree = join(f.projectPath, ".claude", "worktrees", "design-shared");
    f.fake.addWorktree(f.projectPath, designTree, {
      branch: "design-shared",
      start: f.baseCommit,
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO worktrees (id,project_id,path,branch,origin) VALUES ('wt-design','p',?,'design-shared','user')",
      )
      .run(designTree);
    const designId = await f.designConversation(undefined, designTree, "wt-design");
    f.fake.edit(designTree, "newdir/a.txt", "a\n");
    f.fake.edit(designTree, "newdir/b.txt", "b\n");
    const dirty = await f.complete(designId);
    expect(dirty).toEqual({
      isError: true,
      text: "作業場所に未コミットの変更が 2 件あるので、実装に引き渡せません。変更をコミットするか片付けてから、もう一度お知らせください。",
    });
  });

  it("設計の会話が worktree で作業していないときは、手元の既定ブランチから base_commit の新しい worktree とブランチを作って実装を始める。git fetch と origin/<既定ブランチ> は使わない", async () => {
    const f = await setup();
    f.fake.addRemote(f.projectPath);
    const remoteOnly = f.fake.commitOnRemote(f.projectPath, "main", "リモートだけの変更", {
      "remote.txt": "リモート\n",
    });
    expect(f.fake.remoteHeadOf(f.projectPath, "main")).toBe(remoteOnly);
    const designId = await f.designConversation();
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    const target = f.runner.runtime.store.get(targetId)!;
    expect(f.fake.head(target.cwd)).toBe(f.baseCommit);
    expect(f.fake.calls.filter((call) => call.method === "fetch")).toEqual([]);
  });

  it("既定ブランチの履歴に無いコミットでも、設計の作業場所の HEAD の履歴にあれば起点にできる", async () => {
    const f = await setup();
    const designTree = join(f.root, "design-tree");
    f.fake.addWorktree(f.projectPath, designTree, {
      branch: "design",
      start: f.initialCommit,
    });
    const designBase = f.fake.commit(designTree, "設計の版", {
      "docs/design/booking.md": "# 予約\n24 時間前まで取り消せる。\n",
    });
    expect(f.fake.ancestors(f.fake.branchHead(f.projectPath, "main")!).has(designBase)).toBe(false);
    const designId = await f.designConversation(undefined, designTree);
    const result = await f.complete(designId, { base_commit: designBase });
    expect(result.isError).toBe(false);
    const targetId = JSON.parse(result.text).conversation_id as string;
    expect(f.fake.head(f.runner.runtime.store.get(targetId)!.cwd)).toBe(designBase);
  });
});

describe("設計の完了を受け付けない場合", () => {
  const counts = (f: Awaited<ReturnType<typeof setup>>, designId: string) => ({
    completions: f.database.sqlite
      .prepare("SELECT COUNT(*) AS count FROM design_completions")
      .get() as { count: number },
    worktrees: f.database.sqlite
      .prepare("SELECT COUNT(*) AS count FROM worktrees WHERE removed_at IS NULL")
      .get() as { count: number },
    conversations: f.database.sqlite
      .prepare("SELECT COUNT(*) AS count FROM conversations")
      .get() as { count: number },
    stage: f.database.sqlite
      .prepare("SELECT stage FROM conversations WHERE id=?")
      .get(designId) as { stage: string | null },
  });

  it("承認の発言、起点のコミット、設計書を照合できなければ、設計を完了にせず実装を始めない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const commit = "f".repeat(40);
    const missingAncestor = f.fake.commitObject(f.baseCommit, "別の履歴");
    const failures = [
      { values: { approval_seq: 99 }, expected: "承認した発言を確認できませんでした" },
      { values: { base_commit: commit }, expected: "指定したコミット" },
      { values: { base_commit: missingAncestor }, expected: "履歴にありません" },
      {
        values: { base_commit: f.initialCommit },
        expected:
          "指定したコミットに docs/design/booking.md がありません。反映先を確認してください",
      },
      { values: { documents: ["../secret.md"] }, expected: "相対パス" },
    ];
    for (const { values, expected } of failures) {
      const result = await f.complete(designId, values);
      expect(result.isError, JSON.stringify(values)).toBe(true);
      expect(result.text).toContain(expected);
      expect(counts(f, designId)).toEqual({
        completions: { count: 0 },
        worktrees: { count: 0 },
        conversations: { count: 1 },
        stage: { stage: null },
      });
    }
    expect(await f.complete(designId)).toMatchObject({ isError: false });
  });

  it("取り消した発言は承認に使わない", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。");
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES (?,2,'retracted',?,2)",
      )
      .run(designId, JSON.stringify({ seq: 1, client_id: "c1" }));
    const result = await f.complete(designId);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("承認した発言を確認できませんでした");
    expect(counts(f, designId).completions).toEqual({ count: 0 });
  });

  it("設計側に届く前の指示が残っていれば実装を保留し、届いた後なら始められる", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at) VALUES ('q',?, '追加の指示','[]',1,1)",
      )
      .run(designId);
    const blocked = await f.complete(designId);
    expect(blocked).toEqual({
      isError: true,
      text: "届く前の指示があります。実装を保留して、この番を終えてください",
    });
    expect(counts(f, designId)).toEqual({
      completions: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
      stage: { stage: null },
    });
    f.database.sqlite.prepare("DELETE FROM queued_instructions WHERE id='q'").run();
    expect((await f.complete(designId)).isError).toBe(false);
  });

  it("設計側に child_merged か command_stopped か schedule の行だけが預けられていても、実装への引き渡しと設計だけの完了を保留しない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('child',?,'「別の会話」の実装がマージされて完了しました。','[]',1,1,'child_merged')",
      )
      .run(designId);
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('stopped',?,'バックグラウンドのコマンドを止めました。','[]',2,1,'command_stopped')",
      )
      .run(designId);
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('schedule',?,'定期タスク「確認」(id: task-1) から届いた指示です。次の指示を実行してください。','[]',3,1,'schedule')",
      )
      .run(designId);
    expect((await f.complete(designId)).isError).toBe(false);

    const designOnlyId = await f.designConversation();
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('child2',?,'「別の会話」の実装がマージされて完了しました。','[]',1,1,'child_merged')",
      )
      .run(designOnlyId);
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('stopped2',?,'バックグラウンドのコマンドを止めました。','[]',2,1,'command_stopped')",
      )
      .run(designOnlyId);
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('schedule2',?,'定期タスク「確認」(id: task-2) から届いた指示です。次の指示を実行してください。','[]',3,1,'schedule')",
      )
      .run(designOnlyId);
    expect(
      await f.complete(designOnlyId, {
        mode: "design_only",
        skill: undefined,
        subject: undefined,
        base_commit: undefined,
        documents: undefined,
        requirements: undefined,
        instructions: undefined,
      }),
    ).toEqual({ isError: false, text: '{"result":"design_only"}' });
  });

  it("処理を始めた後に届いた指示があれば実装を確定せず、作成途中の予約と実体を片付ける", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.setAddHook((_path, _branch, _start) => {
      f.database.sqlite
        .prepare(
          "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at) VALUES ('late',?, '途中の指示','[]',1,1)",
        )
        .run(designId);
    });
    const result = await f.complete(designId);
    expect(result).toEqual({
      isError: true,
      text: "届く前の指示があります。実装を保留して、この番を終えてください",
    });
    expect(counts(f, designId)).toEqual({
      completions: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
      stage: { stage: null },
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
    expect(f.fake.branches(f.projectPath)).toEqual(["main"]);
  });

  it("worktree の作成中に設計側の番が替われば実装を確定せず、作成途中の予約と実体を片付ける", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.setAddHook(() => {
      f.runner.runtime.record(designId, [
        {
          type: "user_message",
          payload: { text: "割り込みの指示", images: [], origin: "interrupt" },
        },
      ]);
    });
    const result = await f.complete(designId);
    expect(result).toEqual({
      isError: true,
      text: "設計の会話の状態が変わりました。読み直してから、もう一度お知らせください。",
    });
    expect(counts(f, designId)).toEqual({
      completions: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
      stage: { stage: null },
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
    expect(f.fake.branches(f.projectPath)).toEqual(["main"]);
  });

  it("作成した worktree のブランチが予約と違えば、実装を始めず場所を知らせる", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.setAddHook((path) => {
      f.fake.checkout(path, { branch: "different" });
    });
    const result = await f.complete(designId);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("を予約と照合できませんでした");
    expect(result.text).toContain("場所: ");
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
    expect(
      f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(designId),
    ).toEqual({ stage: null });
  });

  it("作成途中の予約のブランチが worktree の実体と違えば、再開せず実体の不一致を知らせる", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    let reservedPath: string | undefined;
    f.setAddHook((path) => {
      reservedPath = path;
      f.fake.checkout(path, { branch: "different" });
      throw new Error("作成途中断定");
    });
    const interrupted = await f.complete(designId);
    expect(interrupted).toEqual({ isError: true, text: "作成途中断定" });
    f.setAddHook(undefined);
    const resumed = await f.complete(designId);
    expect(resumed).toEqual({
      isError: true,
      text: `予約した worktree ${reservedPath} と実体が一致しません。手で確かめてから、もう一度お知らせください。`,
    });
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 1 },
      stage: { stage: null },
    });
  });

  it("同じ承認の依頼が重なっても、実装の会話と worktree と最初の指示は 1 組だけ作られる", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const [first, second] = await Promise.all([f.complete(designId), f.complete(designId)]);
    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    const a = JSON.parse(first.text) as { result: string; conversation_id: string };
    const b = JSON.parse(second.text) as { result: string; conversation_id: string };
    expect([a.result, b.result].sort()).toEqual(["existing", "started"]);
    expect(a.conversation_id).toBe(b.conversation_id);
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
      stage: { stage: "design_completed" },
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_events WHERE type='user_message' AND json_extract(payload,'$.origin')='implementation'",
        )
        .get(),
    ).toEqual({ count: 1 });
  });

  it("作成に失敗したら予約を取り下げ、同じ承認で再試行すると新しく作り直す", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.setFailAdd(true);
    const failed = await f.complete(designId);
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("テストで worktree を作れませんでした");
    expect(counts(f, designId)).toEqual({
      completions: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
      stage: { stage: null },
    });
    f.setFailAdd(false);
    const retried = await f.complete(designId);
    expect(retried.isError).toBe(false);
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
      stage: { stage: "design_completed" },
    });
  });

  it("作成途中の予約は同じ内容で再試行したときだけ再開し、別の内容では作り直さない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.setAddHook(() => {
      throw new Error("作成途中断定");
    });
    const interrupted = await f.complete(designId);
    expect(interrupted.isError).toBe(true);
    expect(counts(f, designId).completions).toEqual({ count: 1 });
    expect(f.fake.worktreePaths(f.projectPath)).toHaveLength(2);
    f.setAddHook(undefined);
    const different = await f.complete(designId, { subject: "別の設計" });
    expect(different.isError).toBe(true);
    expect(different.text).toContain("別の内容");
    expect(counts(f, designId).completions).toEqual({ count: 1 });
    const resumed = await f.complete(designId);
    expect(resumed.isError).toBe(false);
    const answer = JSON.parse(resumed.text) as { result: string; conversation_id: string };
    expect(answer.result).toBe("started");
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
      stage: { stage: "design_completed" },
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

  it("予約済みの依頼の再送でも同じ規則で実装スキルを決め、skill が異なる依頼は別の内容として断る", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    f.setAddHook(() => {
      throw new Error("作成途中断定");
    });
    const interrupted = await f.complete(designId, { skill: "dev-feat-impl" });
    expect(interrupted.isError).toBe(true);
    expect(counts(f, designId).completions).toEqual({ count: 1 });
    f.setAddHook(undefined);
    const differentSkill = await f.complete(designId, { skill: "dev-impl" });
    expect(differentSkill.isError).toBe(true);
    expect(differentSkill.text).toContain("別の内容");
    expect(counts(f, designId).completions).toEqual({ count: 1 });
    const resumed = await f.complete(designId, { skill: "dev-feat-impl" });
    expect(resumed.isError).toBe(false);
    expect(JSON.parse(resumed.text)).toMatchObject({ result: "started" });
  });

  it("旧い形式の照合値で保存された確定済みの行は、同じ依頼の再送として既存の実装先を返す", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    const created = JSON.parse((await f.complete(designId)).text) as { conversation_id: string };
    const parsed = parseCompleteDesignInput({
      mode: "implement",
      approval_seq: 1,
      skill: "dev-feat-impl",
      subject: "予約の取消期限",
      base_commit: f.baseCommit,
      documents: ["docs/design/booking.md"],
      requirements: "24 時間前まで",
      instructions: "期限を過ぎた場合もテストする",
    });
    if (!parsed.ok) throw new Error(parsed.message);
    f.database.sqlite
      .prepare(
        "UPDATE design_completions SET request_hash = ? WHERE source_id = ? AND approval_seq = 1",
      )
      .run(legacyRequestHash(parsed.request), designId);
    const resent = await f.complete(designId);
    expect(resent.isError).toBe(false);
    expect(JSON.parse(resent.text)).toMatchObject({
      result: "existing",
      conversation_id: created.conversation_id,
    });
  });

  it("旧い形式の照合値で保存された予約は、同じ依頼の再送で予約を再開する", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    f.setAddHook(() => {
      throw new Error("作成途中断定");
    });
    const interrupted = await f.complete(designId);
    expect(interrupted.isError).toBe(true);
    const parsed = parseCompleteDesignInput({
      mode: "implement",
      approval_seq: 1,
      skill: "dev-feat-impl",
      subject: "予約の取消期限",
      base_commit: f.baseCommit,
      documents: ["docs/design/booking.md"],
      requirements: "24 時間前まで",
      instructions: "期限を過ぎた場合もテストする",
    });
    if (!parsed.ok) throw new Error(parsed.message);
    f.database.sqlite
      .prepare(
        "UPDATE design_completions SET request_hash = ? WHERE source_id = ? AND approval_seq = 1",
      )
      .run(legacyRequestHash(parsed.request), designId);
    f.setAddHook(undefined);
    const resumed = await f.complete(designId);
    expect(resumed.isError).toBe(false);
    expect(JSON.parse(resumed.text)).toMatchObject({ result: "started" });
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 2 },
      stage: { stage: "design_completed" },
    });
  });

  it("実装先の会話を削除した後は、同じ承認で再送しても作り直さず削除済みと返す", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const created = JSON.parse((await f.complete(designId)).text) as { conversation_id: string };
    f.database.sqlite.prepare("DELETE FROM conversations WHERE id=?").run(created.conversation_id);
    const resent = await f.complete(designId);
    expect(resent.isError).toBe(true);
    expect(resent.text).toBe(
      "実装先の会話は削除されています。同じ承認で作り直すことはできません。必要なら設計を確認して新しい承認を受けてください。",
    );
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      worktrees: { count: 1 },
      conversations: { count: 1 },
      stage: { stage: "design_completed" },
    });
  });
  it("終了した実行やスレッドからは設計の完了を知らせられない", async () => {
    const f = await setup();
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const id = started._unsafeUnwrap().conversationId;
    f.runner.runtime.record(id, [
      {
        type: "user_message",
        payload: {
          text: "設計を承認します。",
          images: [],
          origin: "developer",
        },
      },
    ]);
    expect(f.runner.runtime.store.get(id)?.runState).toBe("working");
    const ended = await f.complete(id);
    expect(ended.isError).toBe(true);
    expect(ended.text).toContain("終了した実行からは設計の完了を知らせられません");
    f.database.sqlite
      .prepare(
        "INSERT INTO conversations (id,project_id,kind,cwd,title,run_state) VALUES ('th','p','thread',?,'スレッド','working')",
      )
      .run(f.projectPath);
    const thread = await f.complete("th");
    expect(thread.isError).toBe(true);
    expect(thread.text).toContain("この開発者が始めた会話からだけ");
  });

  it("最初の指示が 8,000 文字を超えるときは切り捨てず、参照先を指定するよう返して予約を片付ける", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const result = await f.complete(designId, { requirements: "あ".repeat(8_000) });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("8,000 文字を超えます");
    expect(result.text).toContain("参照先");
    expect(counts(f, designId)).toEqual({
      completions: { count: 0 },
      worktrees: { count: 0 },
      conversations: { count: 1 },
      stage: { stage: null },
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
    expect(f.fake.branches(f.projectPath)).toEqual(["main"]);
  });

  it("工程や計画の記録を足すだけでは実装を始めず、設計だけの完了は届く前の指示があれば保留する", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.runner.runtime.record(designId, [
      {
        type: "tool_use",
        payload: {
          tool_use_id: "plan-1",
          name: "mcp__mantra__timeline_tasks",
          input: { ops: [] },
          parent_tool_use_id: null,
        },
      },
      {
        type: "tool_result",
        payload: {
          tool_use_id: "plan-1",
          is_error: false,
          content: "{}",
          truncated: false,
          bytes: 0,
        },
      },
      {
        type: "tool_use",
        payload: {
          tool_use_id: "stage-1",
          name: "mcp__mantra__report_conversation_stage",
          input: { stage: "design" },
          parent_tool_use_id: null,
        },
      },
      {
        type: "tool_result",
        payload: {
          tool_use_id: "stage-1",
          is_error: false,
          content: "記録しました",
          truncated: false,
          bytes: 0,
        },
      },
    ]);
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 0 });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 0,
    });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });

    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at) VALUES ('q',?, '取りやめる','[]',1,1)",
      )
      .run(designId);
    const designOnly = await f.complete(designId, {
      mode: "design_only",
      skill: undefined,
      subject: undefined,
      base_commit: undefined,
      documents: undefined,
      requirements: undefined,
      instructions: undefined,
    });
    expect(designOnly).toEqual({
      isError: true,
      text: "届く前の指示があります。実装を保留して、この番を終えてください",
    });
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 0 });
  });

  it("実装の会話の設定は設計の会話ではなく、作成時点のプロジェクトの設定から決める", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.database.sqlite
      .prepare("UPDATE projects SET model='sonnet', permission_mode='acceptEdits' WHERE id='p'")
      .run();
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET agent='codex', api_provider=NULL, model_override='design-model' WHERE id=?",
      )
      .run(designId);
    const result = await f.complete(designId);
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
  });
  it("設計の会話を閉じても、実装の会話の作業は続く", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const created = JSON.parse((await f.complete(designId)).text) as { conversation_id: string };
    const targetId = created.conversation_id;
    const released = await f.runner.runtime.release(designId);
    expect(released.isOk()).toBe(true);
    f.database.sqlite.prepare("UPDATE conversations SET closed_at=700 WHERE id=?").run(designId);
    const target = f.runner.runtime.store.get(targetId)!;
    expect({ runState: target.runState, closedAt: target.closedAt }).toEqual({
      runState: "working",
      closedAt: null,
    });
    expect(f.runner.runtime.executions.has(targetId)).toBe(true);
    expect((await f.runner.runtime.stop(targetId)).isOk()).toBe(true);
  });
});

describe("実装の最初の依頼の再開", () => {
  const initialInstruction = (f: Awaited<ReturnType<typeof setup>>, targetId: string) => {
    const event = f.runner.runtime.store
      .events(targetId)
      .find((entry) => entry.type === "user_message");
    if (!event || event.type !== "user_message") throw new Error("最初の指示がありません");
    return event.payload.text;
  };

  it("最初の応答前に止まった実装の会話は、手動の再開でも利用枠が戻ったときの再開でも元の依頼を添える", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const created = JSON.parse((await f.complete(designId)).text) as { conversation_id: string };
    const targetId = created.conversation_id;
    const instruction = initialInstruction(f, targetId);
    const opened = f.runner.runtime.store.get(targetId)!;
    const before = f.agent.sent.length;
    await f.runner.runtime.stop(targetId);
    expect(f.runner.runtime.store.get(targetId)?.runState).toBe("stopped");
    const resumed = await f.runner.runtime.resume(targetId, "developer");
    expect(resumed.isOk()).toBe(true);
    expect(f.agent.sent.length).toBeGreaterThan(before);
    expect(f.agent.sent.at(-1)?.text).toBe(
      `中断したところから続けてください。\n\n最初の依頼:\n${instruction}`,
    );
    const events = f.runner.runtime.store.events(targetId);
    expect(
      events.filter(
        (event) => event.type === "user_message" && event.payload.origin === "implementation",
      ),
    ).toHaveLength(1);
    expect(events.some((event) => event.type === "resumed")).toBe(true);

    const second = await setup();
    const design2 = await second.designConversation();
    const made2 = JSON.parse((await second.complete(design2)).text) as { conversation_id: string };
    const target2 = made2.conversation_id;
    const instruction2 = initialInstruction(second, target2);
    second.runner.runtime.record(target2, [
      { type: "stopped", payload: { reason: "usage_limit", resets_at: 999_999 } },
    ]);
    expect(second.runner.runtime.store.get(target2)?.runState).toBe("usage_limited");
    const resumed2 = await second.runner.runtime.resume(target2, "usage_limit");
    expect(resumed2.isOk()).toBe(true);
    expect(second.agent.sent.at(-1)?.text).toBe(
      `中断したところから続けてください。\n\n最初の依頼:\n${instruction2}`,
    );
    expect(second.runner.runtime.store.get(target2)?.runState).toBe("working");
    expect(second.runner.runtime.store.get(target2)?.sessionId).not.toBeNull();
    expect(opened.title).toBe("実装 · 予約の取消期限");
  });

  it("最初の依頼の後に開発者の指示が届いていれば、再開の文に元の依頼を添えない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const created = JSON.parse((await f.complete(designId)).text) as { conversation_id: string };
    const targetId = created.conversation_id;
    f.runner.runtime.record(targetId, [
      {
        type: "user_message",
        payload: { text: "期限は 12 時間前にしてください", images: [], origin: "developer" },
      },
      { type: "stopped", payload: { reason: "usage_limit", resets_at: 999_999 } },
    ]);
    const resumed = await f.runner.runtime.resume(targetId, "usage_limit");
    expect(resumed.isOk()).toBe(true);
    expect(f.agent.sent.at(-1)?.text).toBe("中断したところから続けてください。");
  });
});

describe("設計の完了の承認の根拠", () => {
  const question = {
    type: "question" as const,
    payload: {
      request_id: "q",
      questions: [
        {
          question: "設計を承認しますか",
          header: "承認",
          options: [],
          multi_select: false,
        },
      ],
    },
  };
  const sources: [string, ConversationEvent[]][] = [
    [
      "queued の発言",
      [
        {
          type: "user_message",
          payload: { text: "承認します", images: [], origin: "queued" },
        },
      ],
    ],
    [
      "interrupt の発言",
      [
        {
          type: "user_message",
          payload: { text: "承認します", images: [], origin: "interrupt" },
        },
      ],
    ],
    [
      "answer_text の発言",
      [
        {
          type: "user_message",
          payload: { text: "承認します", images: [], origin: "answer_text" },
        },
      ],
    ],
    [
      "メッセージとして扱わない回答",
      [
        question,
        {
          type: "answer",
          payload: {
            request_id: "q",
            answers: { "0": { choices: ["承認"], text: null } },
            as_message: false,
          },
        },
      ],
    ],
  ];

  it.each(sources)("承認の根拠が%sなら実装を始める", async (_name, events) => {
    const f = await setup();
    const designId = await f.designConversation();
    let approvalSeq = 1;
    for (const event of events) approvalSeq = f.appendEvent(designId, event);
    const result = await f.complete(designId, {
      approval_seq: approvalSeq,
    });
    expect(result.isError).toBe(false);
  });

  it("ストックから送った引用付きの発言は承認の根拠にする", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const seq = f.appendEvent(designId, {
      type: "user_message",
      payload: {
        text: "> この設計で実装の会話を始めてよいですか?\n\nOK",
        images: [],
        origin: "stock",
      },
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO stock_items (id, conversation_id, kind, text, state, sent_seq) VALUES ('s', ?, 'instruction', 'OK', 'sent', ?)",
      )
      .run(designId, seq);
    const result = await f.complete(designId, {
      approval_seq: seq,
    });
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toMatchObject({ result: "started" });
  });

  it("ストックと入力欄をまとめて送った発言も承認の根拠にする", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const seq = f.appendEvent(designId, {
      type: "user_message",
      payload: { text: "> 承認しますか\n\nOK", images: [], origin: "developer" },
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO stock_items (id, conversation_id, kind, text, state, sent_seq) VALUES ('s', ?, 'instruction', 'OK', 'sent', ?)",
      )
      .run(designId, seq);
    const result = await f.complete(designId, {
      approval_seq: seq,
    });
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toMatchObject({ result: "started" });
  });

  it("メッセージとして扱う回答は承認の根拠にしない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.appendEvent(designId, question);
    const seq = f.appendEvent(designId, {
      type: "answer",
      payload: {
        request_id: "q",
        answers: { "0": { choices: ["承認"], text: null } },
        as_message: true,
      },
    });
    const result = await f.complete(designId, {
      approval_seq: seq,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("承認した発言を確認できませんでした");
  });

  it("AI が作った会話の最初の指示は承認の根拠にしない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const seq = f.appendEvent(designId, {
      type: "user_message",
      payload: {
        text: "設計を承認します。",
        images: [],
        origin: "delegation",
      },
    });
    const result = await f.complete(designId, {
      approval_seq: seq,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("承認した発言を確認できませんでした");
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 0 });
  });
});
