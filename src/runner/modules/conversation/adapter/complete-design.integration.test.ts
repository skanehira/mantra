import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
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
import { ManualClock } from "../../../../test/manual-clock";
import { fakeImplementationGit } from "../../../../test/fake-implementation-git";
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
  const implementationGit = fakeImplementationGit(fake, projectPath);
  let beforeFinalize: (() => void) | undefined;
  const gitPorts: RunnerGitPorts = {
    workspace: fake.worktreePort(),
    implementation: {
      ...implementationGit,
      regularFileAt: async (cwd, rev, path) => {
        beforeFinalize?.();
        return implementationGit.regularFileAt(cwd, rev, path);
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
  const clock = new ManualClock(1_000_000);
  const runner = await startRunnerApp({
    database,
    environment: testEnvironment(home),
    agent,
    log: () => {},
    git: () => gitPorts,
    appRepository,
    clock,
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
  const queuedRows = (conversationId: string) =>
    database.sqlite
      .prepare(
        "SELECT id, text, images, position, client_id AS clientId, origin FROM queued_instructions WHERE conversation_id = ? ORDER BY position, rowid",
      )
      .all(conversationId) as {
      id: string;
      text: string;
      images: string;
      position: number;
      clientId: string | null;
      origin: string | null;
    }[];
  const implementationEvents = (conversationId: string) =>
    runner.runtime.store
      .events(conversationId)
      .filter(
        (event) => event.type === "user_message" && event.payload.origin === "implementation",
      );
  const runDesignTurn = async (
    conversationId: string,
    text = "/harness:dev-feat-spec 設計を承認します。",
  ) => {
    const sent = await runner.runtime.send(conversationId, {
      text,
      images: [],
      origin: "developer",
    });
    expect(sent.isOk()).toBe(true);
  };
  return {
    home,
    root,
    projectPath,
    database,
    fake,
    agent,
    runner,
    clock,
    baseCommit,
    initialCommit,
    designConversation,
    complete,
    appendEvent,
    queuedRows,
    implementationEvents,
    runDesignTurn,
    setBeforeFinalize: (hook?: () => void) => {
      beforeFinalize = hook;
    },
  };
}

function implementInput(baseCommit: string, values: Record<string, unknown> = {}) {
  return {
    mode: "implement",
    approval_seq: 1,
    skill: "dev-feat-impl",
    subject: "予約の取消期限",
    base_commit: baseCommit,
    documents: ["docs/design/booking.md"],
    requirements: "24 時間前まで",
    instructions: "期限を過ぎた場合もテストする",
    ...values,
  };
}

const stageRow = (f: Awaited<ReturnType<typeof setup>>, id: string) =>
  f.database.sqlite
    .prepare(
      "SELECT stage, stage_changed_at AS stageChangedAt, stage_manual AS stageManual FROM conversations WHERE id = ?",
    )
    .get(id) as { stage: string | null; stageChangedAt: number | null; stageManual: number };

const completionRows = (f: Awaited<ReturnType<typeof setup>>) =>
  f.database.sqlite
    .prepare(
      "SELECT source_id AS sourceId, approval_seq AS approvalSeq, request_hash AS requestHash, mode, completed_at AS completedAt FROM design_completions ORDER BY source_id, approval_seq",
    )
    .all();

describe("設計の完了と実装の指示の預け入れ", () => {
  it("承認済みの設計を dev-feat-spec で実装に渡すと、同じ会話に実装の指示を預けて工程を実装にし、新しい会話も worktree も作らない", async () => {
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
    const completed: string[] = [];
    f.runner.runtime.subscribe((signal) => {
      if (signal.type === "conversationCompleted") completed.push(signal.conversationId);
    });

    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toEqual({
      result: "started",
      conversation_id: designId,
      run_state: "working",
    });
    expect(completionRows(f)).toEqual([
      {
        sourceId: designId,
        approvalSeq: 1,
        requestHash: expect.any(String),
        mode: "implement",
        completedAt: f.clock.now(),
      },
    ]);
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 1 });
    expect(stageRow(f, designId)).toEqual({
      stage: "implement",
      stageChangedAt: f.clock.now(),
      stageManual: 0,
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT stage, trigger FROM conversation_stage_events WHERE conversation_id = ? ORDER BY seq",
        )
        .all(designId),
    ).toEqual([{ stage: "implement", trigger: "report" }]);
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversation_done_work").get(),
    ).toEqual({ count: 0 });
    expect(completed).toEqual([]);

    const queued = f.queuedRows(designId);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      images: "[]",
      position: 1,
      clientId: null,
      origin: "implementation",
    });
    const instruction = queued[0]!.text;
    expect(instruction.split("\n").slice(0, 8)).toEqual([
      "/dev-feat-impl 予約の取消期限を実装してください。",
      "設計書　docs/design/booking.md",
      "要件　24 時間前まで",
      "実装スキル　dev-feat-impl",
      "追加の指示　期限を過ぎた場合もテストする",
      `作業場所　${f.projectPath}`,
      "この会話の作業場所で実装してください。別の worktree を作らないでください。",
      `指定された実装スキル「dev-feat-impl」が使えることを確かめ、対象「予約の取消期限」と作業場所「${f.projectPath}」を伝えてください。使えないときは作業を始めず、この会話で再指定を求めてください。再指定の返答があるまでプロジェクトのセットアップや変更を行わず、同じ会話で続けてください。`,
    ]);
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 0,
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
    const design = f.runner.runtime.store.get(designId)!;
    expect({ title: design.title, cwd: design.cwd, worktreeId: design.worktreeId }).toEqual({
      title: "設計",
      cwd: f.projectPath,
      worktreeId: null,
    });
    expect(f.runner.runtime.store.draft(designId)).toMatchObject({ text: "書きかけ" });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM timeline_entries WHERE conversation_id=?")
        .get(designId),
    ).toEqual({ count: 1 });

    const again = await f.complete(designId);
    expect(again.isError).toBe(false);
    expect(JSON.parse(again.text)).toEqual({
      result: "existing",
      conversation_id: designId,
      run_state: "working",
    });
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 1 });
    expect(f.queuedRows(designId)).toHaveLength(1);

    const different = await f.complete(designId, { subject: "別の設計" });
    expect(different.isError).toBe(true);
    expect(different.text).toContain("別の内容");
    expect(f.queuedRows(designId)).toHaveLength(1);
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-feat-impl 予約の取消期限を実装してください。",
    );
    expect(f.queuedRows(designId)[0]!.text).toContain("実装スキル　dev-feat-impl");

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
    expect(JSON.parse(chosen.text)).toMatchObject({
      result: "started",
      conversation_id: design2,
    });
    const instruction2 = second.queuedRows(design2)[0]!.text;
    expect(instruction2.split("\n")[0]).toBe("/dev-impl 予約の取消期限を実装してください。");
    expect(instruction2).toContain("実装スキル　dev-impl");
    expect(instruction2).toContain(
      "この会話の作業場所のまま、issue ごとに create_conversation で実装の会話を作って管理してください。実装は子の会話が worktree を作って行います。",
    );
    expect(instruction2).toContain(
      "設計書が既定ブランチに無ければ、子の会話を作らず、設計書を既定ブランチへ反映するよう開発者に頼んで止まってください。",
    );
    expect(instruction2).not.toContain("別の worktree を作らないでください");
    const conversation = second.runner.runtime.store.get(design2)!;
    expect({ cwd: conversation.cwd, worktreeId: conversation.worktreeId }).toEqual({
      cwd: second.projectPath,
      worktreeId: null,
    });
    expect(second.fake.worktreePaths(second.projectPath)).toEqual([second.projectPath]);
    expect(
      second.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get(),
    ).toEqual({ count: 1 });
  });

  it("dev-spec の設計が worktree で作業していても、同じ会話の作業場所のまま dev-impl の指示を預ける", async () => {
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
    const instruction = f.queuedRows(designId)[0]!.text;
    expect(instruction).toContain(`作業場所　${designTree}`);
    expect(instruction).toContain(
      "この会話の作業場所のまま、issue ごとに create_conversation で実装の会話を作って管理してください。",
    );
    expect(instruction).toContain(
      "設計書が既定ブランチに無ければ、子の会話を作らず、設計書を既定ブランチへ反映するよう開発者に頼んで止まってください。",
    );
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath, designTree]);
    expect(f.fake.calls.filter((call) => call.method === "add")).toEqual([]);
    const conversation = f.runner.runtime.store.get(designId)!;
    expect({ cwd: conversation.cwd, worktreeId: conversation.worktreeId }).toEqual({
      cwd: designTree,
      worktreeId: "wt-design",
    });
    expect(stageRow(f, designId).stage).toBe("implement");
  });

  it("設計スキルの起動記録が無い会話では、skill に渡した実装スキルで実装を始める", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    const result = await f.complete(designId, { skill: "dev-impl" });
    expect(result.isError).toBe(false);
    const instruction = f.queuedRows(designId)[0]!.text;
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
    expect(completionRows(f)).toEqual([]);
    expect(f.queuedRows(designId)).toEqual([]);
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
    expect(stageRow(f, designId).stage).toBeNull();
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
    expect(completionRows(f)).toEqual([]);
    expect(f.queuedRows(designId)).toEqual([]);
    expect(stageRow(f, designId).stage).toBeNull();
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-feat-impl 予約の取消期限を実装してください。",
    );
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-impl 予約の取消期限を実装してください。",
    );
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-impl 予約の取消期限を実装してください。",
    );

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
    expect(second.queuedRows(design2)[0]!.text.split("\n")[0]).toBe(
      "/dev-feat-impl 予約の取消期限を実装してください。",
    );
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-impl 予約の取消期限を実装してください。",
    );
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-impl 予約の取消期限を実装してください。",
    );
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-feat-impl 予約の取消期限を実装してください。",
    );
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-impl 予約の取消期限を実装してください。",
    );
  });

  it("ハーネスの原本にスキルがあれば、実装の指示の先頭をハーネスのプラグイン名を付けたスラッシュコマンドにする", async () => {
    const f = await setup({ harness: { skills: ["dev-feat-impl"] } });
    const designId = await f.designConversation("設計を承認します。");
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    const instruction = f.queuedRows(designId)[0]!.text;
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
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/harness:dev-feat-impl 予約の取消期限を実装してください。",
    );
  });

  it("ハーネスの原本に無いスキルは、接頭辞を付けずにスラッシュコマンドにする", async () => {
    const f = await setup({ harness: { skills: ["dev-impl"] } });
    const designId = await f.designConversation();
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    expect(f.queuedRows(designId)[0]!.text.split("\n")[0]).toBe(
      "/dev-feat-impl 予約の取消期限を実装してください。",
    );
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

  it("追加の指示に、実装スキルが設計スキルの起動記録で決まり、記録が無い会話では skill を渡すことを書く", async () => {
    const f = await setup();
    await f.designConversation("設計を承認します。");
    const prompt = f.agent.opened[0].appendSystemPrompt;
    expect(prompt).toContain(
      "設計は dev-spec か dev-feat-spec、実装は dev-impl か dev-feat-impl を使います",
    );
    expect(prompt).toContain("dev-feat-spec なら dev-feat-impl、dev-spec なら dev-impl");
    expect(prompt).toContain("設計スキルを起動した記録がある会話では記録に合うもの");
    expect(prompt).toContain("無い会話では設計の AI が決めた実装スキルを skill に渡してください");
    expect(prompt).toContain("skill は dev-feat-impl か dev-impl だけを受け付けます");
    expect(prompt).toContain("skill_source は指定しません");
    expect(prompt).toContain("この番では実装を始めず、結果を報告して番を終えてください");
    expect(prompt).toContain("実装の番では完了を知らせないでください");
    expect(prompt).not.toContain("全体の設定の実装スキル");
  });

  it("設計書や issue がなくても、会話で承認した要件と受け入れ条件で実装を始められる", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。");
    const result = await f.complete(designId, {
      documents: undefined,
      issues: undefined,
      requirements: "予約は開始の 24 時間前まで取り消せる。期限を過ぎたら取り消せない。",
    });
    expect(result.isError).toBe(false);
    const instruction = f.queuedRows(designId)[0]!.text;
    expect(instruction).toContain(
      "要件　予約は開始の 24 時間前まで取り消せる。期限を過ぎたら取り消せない。",
    );
    expect(instruction).not.toContain("設計書　");
  });

  it("手動で設定したステータスの設計の会話も、実装に進むと手動で設定した印を外し、マージ承認から離れるときに承認の行と列の行を消す", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。");
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage = 'merge_approval', stage_changed_at = 1, stage_manual = 1 WHERE id = ?",
      )
      .run(designId);
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_approvals (conversation_id, worktree_id, branch, \"commit\", issues, created_at) VALUES (?, 'w1', 'b', 'c', '[]', 1)",
      )
      .run(designId);
    f.database.sqlite
      .prepare("INSERT INTO conversation_merge_queue (conversation_id, queued_at) VALUES (?, 1)")
      .run(designId);
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    expect(stageRow(f, designId)).toEqual({
      stage: "implement",
      stageChangedAt: f.clock.now(),
      stageManual: 0,
    });
    expect(
      f.database.sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM conversation_merge_approvals WHERE conversation_id = ?",
        )
        .get(designId),
    ).toEqual({ count: 0 });
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id = ?")
        .get(designId),
    ).toEqual({ count: 0 });
  });

  it("マージが済んだ承認の行は、実装に進んでも残す", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。");
    f.database.sqlite
      .prepare(
        "INSERT INTO conversation_merge_approvals (conversation_id, worktree_id, branch, \"commit\", issues, created_at, merged_at, merge_commit) VALUES (?, 'w1', 'b2', 'c2', '[]', 1, 2, 'm')",
      )
      .run(designId);
    f.database.sqlite
      .prepare("INSERT INTO conversation_merge_queue (conversation_id, queued_at) VALUES (?, 1)")
      .run(designId);
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    expect(
      f.database.sqlite
        .prepare(
          "SELECT merged_at AS mergedAt FROM conversation_merge_approvals WHERE conversation_id = ?",
        )
        .all(designId),
    ).toEqual([{ mergedAt: 2 }]);
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversation_merge_queue WHERE conversation_id = ?")
        .get(designId),
    ).toEqual({ count: 0 });
  });

  it("設計だけの依頼なら設計を完了にし、worktree も新しい会話も作らず、再送しても design_only を返す", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計だけを頼みます。");
    const values = {
      mode: "design_only",
      skill: undefined,
      subject: undefined,
      base_commit: undefined,
      documents: undefined,
      requirements: undefined,
      instructions: undefined,
    };
    const result = await f.complete(designId, values);
    expect(result).toEqual({ isError: false, text: '{"result":"design_only"}' });
    expect(completionRows(f)).toEqual([
      {
        sourceId: designId,
        approvalSeq: 1,
        requestHash: expect.any(String),
        mode: "design_only",
        completedAt: f.clock.now(),
      },
    ]);
    expect(
      f.database.sqlite
        .prepare("SELECT stage, closed_at AS closedAt FROM conversations WHERE id=?")
        .get(designId),
    ).toEqual({ stage: "design_completed", closedAt: null });
    expect(f.queuedRows(designId)).toEqual([]);
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 0,
    });
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
    const again = await f.complete(designId, values);
    expect(again).toEqual({ isError: false, text: '{"result":"design_only"}' });
  });

  it("手動で設定したステータスの設計の会話も、設計だけの完了を確定すると手動で設定した印を外す", async () => {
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

  it("取り下げの会話では設計の完了を知らせられず、取り下げのまま残る", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.database.sqlite
      .prepare(
        "UPDATE conversations SET stage='withdrawn', stage_manual=1, stage_changed_at=1 WHERE id=?",
      )
      .run(designId);
    const result = await f.complete(designId);
    expect(result).toEqual({
      isError: true,
      text: "取り下げの会話では設計の完了を知らせられません。",
    });
    expect(
      f.database.sqlite
        .prepare("SELECT stage, stage_manual AS manual FROM conversations WHERE id=?")
        .get(designId),
    ).toEqual({ stage: "withdrawn", manual: 1 });
    expect(completionRows(f)).toEqual([]);
    expect(f.queuedRows(designId)).toEqual([]);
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

  it("設計の会話が worktree で作業しているときは、同じ worktree のまま実装の指示を預け、新しい worktree を作らない", async () => {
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
    expect(JSON.parse(result.text)).toEqual({
      result: "started",
      conversation_id: designId,
      run_state: "working",
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath, designTree]);
    expect(f.fake.calls.filter((call) => call.method === "add")).toEqual([]);
    const conversation = f.runner.runtime.store.get(designId)!;
    expect({ cwd: conversation.cwd, worktreeId: conversation.worktreeId }).toEqual({
      cwd: designTree,
      worktreeId: "wt-design",
    });
    expect(stageRow(f, designId).stage).toBe("implement");
    expect(f.queuedRows(designId)[0]!.text).toContain(`作業場所　${designTree}`);
  });

  it("設計の会話の worktree が消えているときは、実装の指示を預けない", async () => {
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
    f.database.sqlite.prepare("UPDATE worktrees SET removed_at = 1 WHERE id = 'wt-design'").run();
    const result = await f.complete(designId);
    expect(result).toEqual({
      isError: true,
      text: "設計の会話の worktree が消えているので、実装を始められません。設計の作業場所を確かめてください。",
    });
    expect(completionRows(f)).toEqual([]);
    expect(f.queuedRows(designId)).toEqual([]);
    expect(stageRow(f, designId).stage).toBeNull();
  });

  it("設計の会話が worktree で作業しているとき、base_commit が worktree の HEAD と違うか、未コミットの変更があるときは、実装の指示を預けない", async () => {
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
    expect(completionRows(f)).toEqual([]);
    expect(stageRow(f, designId).stage).toBeNull();

    f.fake.edit(designTree, "draft.txt", "書きかけ\n");
    const dirty = await f.complete(designId);
    expect(dirty.isError).toBe(true);
    expect(dirty.text).toBe(
      "作業場所に未コミットの変更が 1 件あるので、実装に引き渡せません。変更をコミットするか片付けてから、もう一度お知らせください。",
    );
    expect(completionRows(f)).toEqual([]);
    expect(f.queuedRows(designId)).toEqual([]);
    expect(stageRow(f, designId).stage).toBeNull();
  });

  it("設計の worktree に新しいディレクトリの複数ファイルが未コミットで残っているときは、ファイルごとに数えて実装の指示を預けない", async () => {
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

  it("会話がプロジェクトのディレクトリで作業しているときは、base_commit が会話の作業ディレクトリか既定ブランチの履歴にあれば実装の指示を預け、worktree を作らず、git fetch と origin/<既定ブランチ> は使わない", async () => {
    const f = await setup();
    f.fake.addRemote(f.projectPath);
    const remoteOnly = f.fake.commitOnRemote(f.projectPath, "main", "リモートだけの変更", {
      "remote.txt": "リモート\n",
    });
    expect(f.fake.remoteHeadOf(f.projectPath, "main")).toBe(remoteOnly);
    const designId = await f.designConversation();
    const result = await f.complete(designId);
    expect(result.isError).toBe(false);
    expect(f.fake.calls.filter((call) => call.method === "fetch")).toEqual([]);
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM worktrees").get()).toEqual({
      count: 0,
    });
    expect(stageRow(f, designId).stage).toBe("implement");
  });

  it("既定ブランチの履歴に無いコミットでも、会話の作業ディレクトリの HEAD の履歴にあれば起点にできる", async () => {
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
    expect(f.queuedRows(designId)[0]!.text).toContain(`作業場所　${designTree}`);
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath, designTree]);
  });

  it("バックグラウンドのタスクの終わりに SDK が始めた番から知らせても、同じ会話に実装の指示を預けて番の終わりに届ける", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { text: "設計書をまとめ、別の作業の終わりを待ちます。" },
            { background: "t1" },
            { end: "success" },
          ],
          after_background: [
            { shell: "true" },
            {
              tool: "mcp__mantra__complete_design",
              input: implementInput(baseCommit),
            },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect
      .poll(
        () =>
          f.runner.runtime.store.get(designId)?.runState === "idle" &&
          f.runner.runtime.store.get(designId)?.backgroundTasks === 1,
      )
      .toBe(true);
    f.agent.finishBackground("t1");
    await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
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
    expect(JSON.parse(content)).toMatchObject({
      result: "started",
      conversation_id: designId,
    });
    expect(stageRow(f, designId).stage).toBe("implement");
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
    const delivered = f.implementationEvents(designId)[0]!;
    expect(delivered.type).toBe("user_message");
    if (delivered.type !== "user_message") return;
    expect(delivered.payload.text.split("\n")[0]).toBe(
      "/dev-feat-impl 予約の取消期限を実装してください。",
    );
    expect(f.queuedRows(designId)).toEqual([]);
  });

  it("バックグラウンドのタスクの終わりに SDK が始めた番から design_only の完了を知らせても受け付ける", async () => {
    const f = await setup({
      rules: () => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [{ text: "設計書をまとめます。" }, { background: "t1" }, { end: "success" }],
          after_background: [
            { shell: "true" },
            {
              tool: "mcp__mantra__complete_design",
              input: { mode: "design_only", approval_seq: 1 },
            },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect
      .poll(
        () =>
          f.runner.runtime.store.get(designId)?.runState === "idle" &&
          f.runner.runtime.store.get(designId)?.backgroundTasks === 1,
      )
      .toBe(true);
    f.agent.finishBackground("t1");
    await expect
      .poll(() =>
        f.database.sqlite.prepare("SELECT stage FROM conversations WHERE id=?").get(designId),
      )
      .toEqual({ stage: "design_completed" });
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

  it("バックグラウンドのタスクの終わりに SDK が始めた番から worktree の会話で実装に進んでも受け付ける", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { text: "設計書をまとめ、別の作業の終わりを待ちます。" },
            { background: "t1" },
            { end: "success" },
          ],
          after_background: [
            { shell: "true" },
            {
              tool: "mcp__mantra__complete_design",
              input: implementInput(baseCommit),
            },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
      ],
    });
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
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: designTree,
      worktreeId: "wt-design",
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect
      .poll(
        () =>
          f.runner.runtime.store.get(designId)?.runState === "idle" &&
          f.runner.runtime.store.get(designId)?.backgroundTasks === 1,
      )
      .toBe(true);
    f.agent.finishBackground("t1");
    await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
    expect(f.fake.calls.filter((call) => call.method === "add")).toEqual([]);
    expect(stageRow(f, designId).stage).toBe("implement");
    expect(f.runner.runtime.store.get(designId)?.worktreeId).toBe("wt-design");
  });
});

describe("設計の完了を受け付けない場合", () => {
  const counts = (f: Awaited<ReturnType<typeof setup>>, designId: string) => ({
    completions: f.database.sqlite
      .prepare("SELECT COUNT(*) AS count FROM design_completions")
      .get() as { count: number },
    queued: f.queuedRows(designId).length,
    conversations: f.database.sqlite
      .prepare("SELECT COUNT(*) AS count FROM conversations")
      .get() as { count: number },
    stage: stageRow(f, designId).stage,
  });

  it("承認の発言、起点のコミット、設計書を照合できなければ、設計を完了にせず実装の指示も預けない", async () => {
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
        queued: 0,
        conversations: { count: 1 },
        stage: null,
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

  it("設計側に届く前の指示が残っていれば実装の指示を預けず、届いた後なら預けられる", async () => {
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
      queued: 1,
      conversations: { count: 1 },
      stage: null,
    });
    f.database.sqlite.prepare("DELETE FROM queued_instructions WHERE id='q'").run();
    expect((await f.complete(designId)).isError).toBe(false);
    expect(f.queuedRows(designId).map((row) => row.origin)).toEqual(["implementation"]);
  });

  it("設計側に child_merged か command_stopped か schedule の行だけが預けられていても、実装への引き渡しと設計だけの完了を保留しない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    for (const [id, origin, text] of [
      ["child", "child_merged", "「別の会話」の実装がマージされて完了しました。"],
      ["stopped", "command_stopped", "バックグラウンドのコマンドを止めました。"],
      ["schedule", "schedule", "定期タスク「確認」(id: task-1) から届いた指示です。"],
    ] as const) {
      f.database.sqlite
        .prepare(
          "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES (?,?,?, '[]',(SELECT COALESCE(MAX(position),0)+1 FROM queued_instructions WHERE conversation_id=?),1,?)",
        )
        .run(id, designId, text, designId, origin);
    }
    expect((await f.complete(designId)).isError).toBe(false);
    expect(f.queuedRows(designId).map((row) => row.origin)).toEqual([
      "child_merged",
      "command_stopped",
      "schedule",
      "implementation",
    ]);

    const designOnlyId = await f.designConversation();
    f.database.sqlite
      .prepare(
        "INSERT INTO queued_instructions (id,conversation_id,text,images,position,created_at,origin) VALUES ('child2',?, '子の実装が完了しました。','[]',1,1,'child_merged')",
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

  it("前に預けた実装の指示がまだ配達されていないあいだに別の承認で完了を知らせると、届く前の指示があるものとして断る", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    expect((await f.complete(designId)).isError).toBe(false);
    const secondApproval = f.appendEvent(designId, {
      type: "user_message",
      payload: { text: "別の設計を承認します。", images: [], origin: "developer" },
    });
    const second = await f.complete(designId, {
      approval_seq: secondApproval,
      subject: "別の設計",
    });
    expect(second).toEqual({
      isError: true,
      text: "届く前の指示があります。実装を保留して、この番を終えてください",
    });
    expect(f.queuedRows(designId)).toHaveLength(1);
    expect(
      f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM design_completions").get(),
    ).toEqual({ count: 1 });
  });

  it("処理を始めた後に開発者の指示が預けられていれば、実装の指示を預けず工程も変えない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.setBeforeFinalize(() => {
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
      queued: 1,
      conversations: { count: 1 },
      stage: null,
    });
  });

  it("処理を始めた後に番が替われば、実装の指示を預けず工程も変えない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    f.setBeforeFinalize(() => {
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
      queued: 0,
      conversations: { count: 1 },
      stage: null,
    });
  });

  it("同じ承認の完了の知らせが同時に 2 回来ても、design_completions の行と預ける実装の指示は 1 つだけになる", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const [first, second] = await Promise.all([f.complete(designId), f.complete(designId)]);
    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    const a = JSON.parse(first.text) as { result: string; conversation_id: string };
    const b = JSON.parse(second.text) as { result: string; conversation_id: string };
    expect([a.result, b.result].sort()).toEqual(["existing", "started"]);
    expect(a.conversation_id).toBe(designId);
    expect(b.conversation_id).toBe(designId);
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      queued: 1,
      conversations: { count: 1 },
      stage: "implement",
    });
    expect(f.queuedRows(designId)[0]!.origin).toBe("implementation");
  });

  it("確定後に呼び出しが中断しても記録と預けた指示は残り、同じ承認で再送すると existing を返す", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const original = f.runner.runtime.partsChanged.bind(f.runner.runtime);
    f.runner.runtime.partsChanged = () => {
      throw new Error("応答を返せませんでした");
    };
    const interrupted = await f.complete(designId);
    f.runner.runtime.partsChanged = original;
    expect(interrupted.isError).toBe(false);
    expect(JSON.parse(interrupted.text)).toMatchObject({ result: "started" });
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      queued: 1,
      conversations: { count: 1 },
      stage: "implement",
    });
    const resent = await f.complete(designId);
    expect(resent.isError).toBe(false);
    expect(JSON.parse(resent.text)).toEqual({
      result: "existing",
      conversation_id: designId,
      run_state: "working",
    });
    expect(counts(f, designId)).toEqual({
      completions: { count: 1 },
      queued: 1,
      conversations: { count: 1 },
      stage: "implement",
    });
  });

  it("同じ承認で違う skill を送ると断り、旧い形式の照合値で保存された確定済みの行は同じ依頼の再送として existing を返す", async () => {
    const f = await setup();
    const designId = await f.designConversation("設計を承認します。", undefined, null, null);
    const created = await f.complete(designId, { skill: "dev-feat-impl" });
    expect(created.isError).toBe(false);
    const differentSkill = await f.complete(designId, { skill: "dev-impl" });
    expect(differentSkill.isError).toBe(true);
    expect(differentSkill.text).toContain("別の内容");
    expect(f.queuedRows(designId)).toHaveLength(1);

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
    const resent = await f.complete(designId, { skill: "dev-feat-impl" });
    expect(resent.isError).toBe(false);
    expect(JSON.parse(resent.text)).toEqual({
      result: "existing",
      conversation_id: designId,
      run_state: "working",
    });
    expect(f.queuedRows(designId)).toHaveLength(1);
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
        payload: { text: "設計を承認します。", images: [], origin: "developer" },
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

  it("実装の指示が 8,000 文字を超えるときは切り捨てず、参照先を指定するよう返して何も預けない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const result = await f.complete(designId, { requirements: "あ".repeat(8_000) });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("8,000 文字を超えます");
    expect(result.text).toContain("参照先");
    expect(counts(f, designId)).toEqual({
      completions: { count: 0 },
      queued: 0,
      conversations: { count: 1 },
      stage: null,
    });
    expect(f.fake.worktreePaths(f.projectPath)).toEqual([f.projectPath]);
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
    expect(completionRows(f)).toEqual([]);
    expect(f.queuedRows(designId)).toEqual([]);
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
    expect(completionRows(f)).toEqual([]);
  });
});

describe("預けた実装の指示の配達と再開", () => {
  it("番が正常に終わると、実装の指示は同じ会話に別の「mantra」の発言として 1 回だけ届き、題名を変えず要約もしない", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
        {
          match: "^/dev-feat-impl 予約の取消期限を実装してください",
          steps: [{ text: "実装を始めます。" }, { end: "success" }],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
    const events = f.runner.runtime.store.events(designId);
    const delivered = events.filter(
      (event) => event.type === "user_message" && event.payload.origin === "implementation",
    );
    expect(delivered).toHaveLength(1);
    if (delivered[0]!.type !== "user_message") return;
    expect(delivered[0]!.payload.images).toEqual([]);
    expect(delivered[0]!.payload.queued_ids).toEqual([expect.any(String)]);
    expect(delivered[0]!.payload.text.split("\n")[0]).toBe(
      "/dev-feat-impl 予約の取消期限を実装してください。",
    );
    expect(f.queuedRows(designId)).toEqual([]);
    expect(f.agent.sent.map((entry) => entry.text)).toContain(delivered[0]!.payload.text);
    expect(f.runner.runtime.store.get(designId)?.title).toBe("設計");
    expect(stageRow(f, designId).stage).toBe("implement");
    expect(
      f.database.sqlite
        .prepare("SELECT COUNT(*) AS count FROM conversations WHERE id <> ?")
        .get(designId),
    ).toEqual({ count: 0 });
    await expect
      .poll(
        () => f.runner.runtime.store.events(designId).filter((e) => e.type === "turn_end").length,
      )
      .toBe(2);
    await expect.poll(() => f.runner.runtime.store.get(designId)?.runState).toBe("idle");
    expect(f.implementationEvents(designId)).toHaveLength(1);
  });

  it("同じ承認の完了の知らせが重なって再送されても、確定後に番が終わると実装の指示は 1 回だけ届き、工程が実装になる", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            {
              ask: [
                {
                  question: "続けますか",
                  header: "確認",
                  options: [],
                  multi_select: false,
                },
              ],
            },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect
      .poll(() =>
        f.runner.runtime.store.events(designId).find((event) => event.type === "question"),
      )
      .toBeDefined();
    const [first, second] = await Promise.all([f.complete(designId), f.complete(designId)]);
    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    expect(JSON.parse(first.text)).toMatchObject({ result: "existing", conversation_id: designId });
    expect(JSON.parse(second.text)).toMatchObject({
      result: "existing",
      conversation_id: designId,
    });
    expect(completionRows(f)).toHaveLength(1);
    expect(f.queuedRows(designId)).toHaveLength(1);
    const question = f.runner.runtime.store
      .events(designId)
      .find((event) => event.type === "question");
    if (!question || question.type !== "question") throw new Error("質問がありません");
    expect((await f.runner.runtime.answer(designId, question.payload.request_id, {})).isOk()).toBe(
      true,
    );
    await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
    await expect.poll(() => f.runner.runtime.store.get(designId)?.runState).toBe("working");
    expect(f.implementationEvents(designId)).toHaveLength(1);
    expect(f.queuedRows(designId)).toEqual([]);
    expect(stageRow(f, designId).stage).toBe("implement");
    expect(completionRows(f)).toHaveLength(1);
    expect(f.database.sqlite.prepare("SELECT COUNT(*) AS count FROM conversations").get()).toEqual({
      count: 1,
    });
  });

  it("開発者の届く前の指示と実装の指示が並ぶときは、実装の指示だけを別の発言として届け、AI には開発者の指示の後ろに続ける", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            {
              ask: [
                {
                  question: "続けますか",
                  header: "確認",
                  options: [],
                  multi_select: false,
                },
              ],
            },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect.poll(() => f.queuedRows(designId).length).toBe(1);
    await expect
      .poll(() =>
        f.runner.runtime.store.events(designId).find((event) => event.type === "question"),
      )
      .toBeDefined();
    const sent = await f.runner.runtime.send(designId, {
      text: "開発者の追加の指示",
      images: [],
      origin: "developer",
    });
    expect(sent.isOk()).toBe(true);
    expect(sent._unsafeUnwrap()).toMatchObject({ result: "queued" });
    expect(f.queuedRows(designId).map((row) => row.origin)).toEqual(["implementation", null]);
    const question = f.runner.runtime.store
      .events(designId)
      .find((event) => event.type === "question");
    if (!question || question.type !== "question") throw new Error("質問がありません");
    const answered = await f.runner.runtime.answer(designId, question.payload.request_id, {});
    expect(answered.isOk()).toBe(true);
    await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
    const events = f.runner.runtime.store.events(designId);
    const userMessages = events.filter(
      (event) =>
        event.type === "user_message" &&
        (event.payload.origin === "queued" || event.payload.origin === "implementation"),
    );
    expect(
      userMessages.map((event) =>
        event.type === "user_message"
          ? { origin: event.payload.origin, text: event.payload.text }
          : null,
      ),
    ).toEqual([
      { origin: "queued", text: "開発者の追加の指示" },
      {
        origin: "implementation",
        text: expect.stringContaining("/dev-feat-impl 予約の取消期限を実装してください。"),
      },
    ]);
    const implementation = userMessages.find(
      (event) => event.type === "user_message" && event.payload.origin === "implementation",
    );
    expect(f.agent.sent.at(-1)?.text).toBe(
      `開発者の追加の指示\n\n${implementation?.type === "user_message" ? implementation.payload.text : ""}`,
    );
    expect(f.queuedRows(designId)).toEqual([]);
  });

  it("番が停止で終わったときは預けた実装の指示を配達せずに残し、開発者が指示を送ったときに 1 回だけ届ける", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            { hold: true },
          ],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect.poll(() => f.queuedRows(designId).length).toBe(1);
    expect((await f.runner.runtime.stop(designId)).isOk()).toBe(true);
    expect(f.runner.runtime.store.get(designId)?.runState).toBe("stopped");
    expect(f.queuedRows(designId)).toHaveLength(1);
    expect(f.implementationEvents(designId)).toEqual([]);
    const sent = await f.runner.runtime.send(designId, {
      text: "続けてください",
      images: [],
      origin: "developer",
    });
    expect(sent.isOk()).toBe(true);
    await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
    expect(f.queuedRows(designId)).toEqual([]);
    await f.runner.runtime.stop(designId);
    expect(f.implementationEvents(designId)).toHaveLength(1);
  });

  it.each(["error", "usage_limit"] as const)(
    "番が %s で終わったときは預けた実装の指示を配達せずに残し、再開した番が正常に終わると 1 回だけ届ける",
    async (ending) => {
      const f = await setup({
        rules: (baseCommit) => [
          {
            match: "^/harness:dev-feat-spec 設計を承認します",
            steps: [
              { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
              ...(ending === "usage_limit"
                ? [{ rate_limit: { status: "rejected" as const, resetsAt: 999_999 } }]
                : []),
              { end: "error_during_execution" },
            ],
          },
          {
            match: "^中断したところから続けてください",
            steps: [{ text: "再開しました。" }, { end: "success" }],
          },
        ],
      });
      const started = await f.runner.runtime.start({
        projectId: "p",
        kind: "chat",
        title: "設計",
        cwd: f.projectPath,
      });
      const designId = started._unsafeUnwrap().conversationId;
      await f.runDesignTurn(designId);
      await expect
        .poll(() => f.runner.runtime.store.get(designId)?.runState)
        .toBe(ending === "usage_limit" ? "usage_limited" : "failed");
      expect(f.queuedRows(designId)).toHaveLength(1);
      expect(f.implementationEvents(designId)).toEqual([]);
      const resumed = await f.runner.runtime.resume(
        designId,
        ending === "usage_limit" ? "usage_limit" : "developer",
      );
      expect(resumed.isOk()).toBe(true);
      await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
      expect(f.queuedRows(designId)).toEqual([]);
      expect(stageRow(f, designId).stage).toBe("implement");
    },
  );

  it("実装の指示への応答前に止まったら、手動の再開でも利用枠が戻ったときの再開でも、同じ会話で元の実装の指示を再開の文に添える", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
    const event = f.implementationEvents(designId)[0]!;
    if (event.type !== "user_message") return;
    const instruction = event.payload.text;
    await expect.poll(() => f.runner.runtime.store.get(designId)?.runState).toBe("working");
    expect(f.runner.runtime.store.get(designId)?.sessionId).not.toBeNull();
    expect((await f.runner.runtime.stop(designId)).isOk()).toBe(true);
    expect(f.runner.runtime.store.get(designId)?.runState).toBe("stopped");
    const resumed = await f.runner.runtime.resume(designId, "developer");
    expect(resumed.isOk()).toBe(true);
    expect(f.agent.sent.at(-1)?.text).toBe(
      `中断したところから続けてください。\n\n最初の依頼:\n${instruction}`,
    );
    expect(f.implementationEvents(designId)).toHaveLength(1);

    const second = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
        {
          match: "^/dev-feat-impl 予約の取消期限を実装してください",
          steps: [
            { rate_limit: { status: "rejected", resetsAt: 999_999 } },
            { end: "error_during_execution" },
          ],
        },
        {
          match: "^中断したところから続けてください",
          steps: [{ text: "再開しました。" }, { end: "success" }],
        },
      ],
    });
    const started2 = await second.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: second.projectPath,
    });
    const design2 = started2._unsafeUnwrap().conversationId;
    await second.runDesignTurn(design2);
    await expect
      .poll(() => second.runner.runtime.store.get(design2)?.runState)
      .toBe("usage_limited");
    const event2 = second.implementationEvents(design2)[0]!;
    if (event2.type !== "user_message") return;
    const resumed2 = await second.runner.runtime.resume(design2, "usage_limit");
    expect(resumed2.isOk()).toBe(true);
    expect(second.agent.sent.at(-1)?.text).toBe(
      `中断したところから続けてください。\n\n最初の依頼:\n${event2.payload.text}`,
    );
    expect(second.implementationEvents(design2)).toHaveLength(1);
  });

  it("実装の指示の後に開発者の指示が届いていれば、再開の文に元の実装の指示を添えない", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
        {
          match: "^/dev-feat-impl 予約の取消期限を実装してください",
          steps: [
            { rate_limit: { status: "rejected", resetsAt: 999_999 } },
            { end: "error_during_execution" },
          ],
        },
        {
          match: "^中断したところから続けてください",
          steps: [{ text: "再開しました。" }, { end: "success" }],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect.poll(() => f.runner.runtime.store.get(designId)?.runState).toBe("usage_limited");
    f.runner.runtime.record(designId, [
      {
        type: "user_message",
        payload: { text: "期限は 12 時間前にしてください", images: [], origin: "developer" },
      },
      { type: "stopped", payload: { reason: "usage_limit", resets_at: 999_999 } },
    ]);
    const resumed = await f.runner.runtime.resume(designId, "usage_limit");
    expect(resumed.isOk()).toBe(true);
    expect(f.agent.sent.at(-1)?.text).toBe("中断したところから続けてください。");
  });

  it("同じ会話で別の承認から実装に進んだときは、最後に保存した実装の指示を再開の文に添える", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            { text: "設計の完了を知らせました。" },
            { end: "success" },
          ],
        },
        {
          match: "^/dev-feat-impl 予約の取消期限を実装してください",
          steps: [{ text: "1 回目の実装を始めます。" }, { end: "success" }],
        },
        {
          match: "^待ってください",
          steps: [{ hold: true }],
        },
        {
          match: "^中断したところから続けてください",
          steps: [{ text: "再開しました。" }, { end: "success" }],
        },
        {
          match: "^/dev-feat-impl 別の対象を実装してください",
          steps: [{ hold: true }],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect.poll(() => f.implementationEvents(designId).length).toBe(1);
    await expect
      .poll(
        () => f.runner.runtime.store.events(designId).filter((e) => e.type === "turn_end").length,
      )
      .toBe(2);
    await expect.poll(() => f.runner.runtime.store.get(designId)?.runState).toBe("idle");
    await f.runner.runtime.send(designId, {
      text: "待ってください",
      images: [],
      origin: "developer",
    });
    await expect.poll(() => f.runner.runtime.store.get(designId)?.runState).toBe("working");
    const approvalSeq = f.appendEvent(designId, {
      type: "user_message",
      payload: { text: "別の設計を承認します。", images: [], origin: "developer" },
    });
    const second = await f.complete(designId, {
      approval_seq: approvalSeq,
      subject: "別の対象",
    });
    expect(second.isError).toBe(false);
    expect(f.queuedRows(designId)).toHaveLength(1);
    expect((await f.runner.runtime.stop(designId)).isOk()).toBe(true);
    const firstResume = await f.runner.runtime.resume(designId, "developer");
    expect(firstResume.isOk()).toBe(true);
    expect(f.agent.sent.at(-1)?.text).toBe("中断したところから続けてください。");
    await expect.poll(() => f.implementationEvents(designId).length).toBe(2);
    const lastInstruction = f.implementationEvents(designId)[1]!;
    if (lastInstruction.type !== "user_message") return;
    expect(lastInstruction.payload.text.split("\n")[0]).toBe(
      "/dev-feat-impl 別の対象を実装してください。",
    );
    await expect.poll(() => f.runner.runtime.store.get(designId)?.runState).toBe("working");
    expect((await f.runner.runtime.stop(designId)).isOk()).toBe(true);
    const resumed = await f.runner.runtime.resume(designId, "developer");
    expect(resumed.isOk()).toBe(true);
    expect(f.agent.sent.at(-1)?.text).toBe(
      `中断したところから続けてください。\n\n最初の依頼:\n${lastInstruction.payload.text}`,
    );
  });

  it("実装の指示がまだ配達されていないときは、再開の文にも実装の指示を添えず、再開では届けない", async () => {
    const f = await setup({
      rules: (baseCommit) => [
        {
          match: "^/harness:dev-feat-spec 設計を承認します",
          steps: [
            { tool: "mcp__mantra__complete_design", input: implementInput(baseCommit) },
            { end: "error_during_execution" },
          ],
        },
        {
          match: "^中断したところから続けてください",
          steps: [{ text: "再開しました。" }, { hold: true }],
        },
      ],
    });
    const started = await f.runner.runtime.start({
      projectId: "p",
      kind: "chat",
      title: "設計",
      cwd: f.projectPath,
    });
    const designId = started._unsafeUnwrap().conversationId;
    await f.runDesignTurn(designId);
    await expect.poll(() => f.runner.runtime.store.get(designId)?.runState).toBe("failed");
    expect(f.queuedRows(designId)).toHaveLength(1);
    const resumed = await f.runner.runtime.resume(designId, "developer");
    expect(resumed.isOk()).toBe(true);
    expect(f.agent.sent.at(-1)?.text).toBe("中断したところから続けてください。");
    expect(f.queuedRows(designId)).toHaveLength(1);
    expect(f.implementationEvents(designId)).toEqual([]);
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

  it.each(sources)("承認の根拠が%sなら実装の指示を預ける", async (_name, events) => {
    const f = await setup();
    const designId = await f.designConversation();
    let approvalSeq = 1;
    for (const event of events) approvalSeq = f.appendEvent(designId, event);
    const result = await f.complete(designId, { approval_seq: approvalSeq });
    expect(result.isError).toBe(false);
    expect(f.queuedRows(designId)).toHaveLength(1);
  });

  it("ストックから送った引用付きの発言は承認の根拠にする", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const seq = f.appendEvent(designId, {
      type: "user_message",
      payload: {
        text: "> この設計で実装に進んでよいですか?\n\nOK",
        images: [],
        origin: "stock",
      },
    });
    f.database.sqlite
      .prepare(
        "INSERT INTO stock_items (id, conversation_id, kind, text, state, sent_seq) VALUES ('s', ?, 'instruction', 'OK', 'sent', ?)",
      )
      .run(designId, seq);
    const result = await f.complete(designId, { approval_seq: seq });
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
    const result = await f.complete(designId, { approval_seq: seq });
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
    const result = await f.complete(designId, { approval_seq: seq });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("承認した発言を確認できませんでした");
  });

  it("AI が作った会話の最初の指示は承認の根拠にしない", async () => {
    const f = await setup();
    const designId = await f.designConversation();
    const seq = f.appendEvent(designId, {
      type: "user_message",
      payload: { text: "設計を承認します。", images: [], origin: "delegation" },
    });
    const result = await f.complete(designId, { approval_seq: seq });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("承認した発言を確認できませんでした");
    expect(completionRows(f)).toEqual([]);
  });
});
