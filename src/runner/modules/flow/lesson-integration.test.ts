import { completion } from "../../../test/completion";
import { eq } from "drizzle-orm";
import { err, ok } from "neverthrow";
import { expect, it, vi } from "vite-plus/test";
import { flowFixture } from "../../../test/fixture/flow-fixture";
import {
  conversationEvents,
  completionUsage,
  conversations,
  lessonCandidates,
  lessons,
  lessonScans,
  settings,
  projects,
} from "../../../shared/db/schema";
import type { CompleteParams, AgentPort } from "../conversation/domain/agent-port";
import { ScriptedAgent } from "../conversation/adapter/scripted-agent";
import { readHarnessIndex } from "./adapter/lesson-repository";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fields = {
  kind: "missing_viewpoint",
  statement: "設計で索引を確認する",
  appliesWhen: "検索を追加する",
  target: "project",
  direction: "short",
  ruleStatus: "absent",
  firstFailedStage: "design",
} as const;
const candidate = {
  ...fields,
  flagged: false,
  urgency: "normal",
  seqFrom: 1,
  seqTo: 2,
  note: "索引がなかった",
} as const;
const flagged = { ...candidate, flagged: true };
const agent = { agent: "codex", model: "model-a", effort: "high" };
const harness = { name: "harness", version: "1", commit: "a".repeat(40) };
const f = flowFixture({
  rules: [],
  fallback: [{ text: "完了" }, { end: "success" }],
  completions: [
    { purpose: "lesson_extract", match: "user_message 記録", text: JSON.stringify([flagged]) },
    {
      purpose: "lesson_extract",
      match: "追加分",
      text: JSON.stringify([{ ...candidate, seqFrom: 4, seqTo: 6 }]),
    },
    { purpose: "lesson_extract", match: ".", text: JSON.stringify([candidate]) },
    { purpose: "lesson_consolidate", match: ".", text: "[]" },
  ],
});

const groupFromPrompt = (p: { prompt: string }) => {
  const ids = [...p.prompt.matchAll(/"id":"([^"]+)"/g)].map((match) => match[1]!);
  return [...new Set(ids)].map((id) => ({ op: "create", lessons: [id] }));
};

function seed(id: string, options: Partial<typeof conversations.$inferInsert> = {}, text = id) {
  f.db
    .insert(conversations)
    .values({ id, kind: "chat", projectId: "p", cwd: f.home, title: id, lastSeq: 3, ...options })
    .run();
  append(id, 0, text);
}
function append(id: string, after: number, text: string) {
  f.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: id,
        seq: after + 1,
        type: "user_message",
        payload: { text, images: [], origin: "developer" },
        createdAt: after + 11,
      },
      {
        conversationId: id,
        seq: after + 2,
        type: "assistant_text",
        payload: { text: "確認", parent_tool_use_id: null },
        createdAt: after + 12,
      },
      {
        conversationId: id,
        seq: after + 3,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          cost_usd: 0,
          duration_ms: 0,
          permission_denials: 0,
          agent,
          harness: { ...harness, loaded: true },
        },
        createdAt: after + 13,
      },
    ])
    .run();
}
function setting(key: string, value: unknown) {
  f.db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}
const state = () =>
  f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()?.value;
const scanned = () => f.db.select().from(lessonScans).orderBy(lessonScans.conversationId).all();
const candidates = () => f.db.select().from(lessonCandidates).all();
const reply = (data: unknown) => ok(completion(JSON.stringify(data)));
const groupSize = 2;
const fullGroup = <T>(item: T) => Array.from({ length: groupSize }, () => item);
const proposal = {
  title: "設計の規約に索引を足す",
  body: "索引の確認を足す",
  loosensVerification: false,
  justification: null,
  edits: [{ path: "docs/rule.md", op: "create", content: "索引を確かめる\n" }],
};

async function close(id: string) {
  const base = "/conversations/" + id + "/release/";
  const reserved = await f.link.forward("POST", base + "reserve");
  expect(reserved.status).toBe(200);
  f.db.update(conversations).set({ closedAt: 1000 }).where(eq(conversations.id, id)).run();
  expect((await f.link.forward("POST", base + "complete", await reserved.json())).status).toBe(200);
  await f.runner.lessons.idle();
}

it("（US-089）閉じるたびに続きだけを読み、範囲内か直後の番の情報と会話の写しを保存する", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  seed("a", {}, "最初の発言");
  await close("a");
  f.db.update(conversations).set({ closedAt: null, lastSeq: 6, title: "新しい題名" }).run();
  append("a", 3, "追加分");
  await close("a");
  const sample = {
    ...candidate,
    id: expect.any(String),
    conversationId: "a",
    projectId: "p",
    conversationTitle: "a",
    conversationStartedAt: 11,
    occurredAt: 12,
    createdAt: 1000000,
    agent,
    harness,
    lessonId: null,
    discardReason: null,
  };
  expect(candidates()).toEqual([
    sample,
    { ...sample, conversationTitle: "新しい題名", seqFrom: 4, seqTo: 6, occurredAt: 16 },
  ]);
  expect(complete.mock.calls.map(([p]) => p.prompt.split("会話の本文\n").at(-1))).toEqual([
    "1 user_message 最初の発言\n2 assistant_text 確認",
    "4 user_message 追加分\n5 assistant_text 確認",
  ]);
  expect(scanned()).toEqual([{ conversationId: "a", throughSeq: 6, scannedAt: 1000000 }]);
});

it("（US-089）会話を閉じるとき、サブエージェントの報告と失敗したツールの実行結果も教訓を拾う AI に渡る", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  f.db
    .insert(conversations)
    .values({
      id: "g",
      kind: "chat",
      projectId: "p",
      cwd: f.home,
      title: "g",
      lastSeq: 9,
    })
    .run();
  f.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: "g",
        seq: 1,
        type: "user_message",
        payload: { text: "レビューして", images: [], origin: "developer" },
        createdAt: 11,
      },
      {
        conversationId: "g",
        seq: 2,
        type: "tool_use",
        payload: {
          tool_use_id: "t1",
          name: "Bash",
          input: {},
          parent_tool_use_id: null,
        },
        createdAt: 12,
      },
      {
        conversationId: "g",
        seq: 3,
        type: "tool_result",
        payload: {
          tool_use_id: "t1",
          is_error: true,
          content: "テストが落ちた",
          truncated: false,
          bytes: 0,
        },
        createdAt: 13,
      },
      {
        conversationId: "g",
        seq: 4,
        type: "tool_use",
        payload: { tool_use_id: "t2", name: "Read", input: {}, parent_tool_use_id: null },
        createdAt: 14,
      },
      {
        conversationId: "g",
        seq: 5,
        type: "tool_result",
        payload: {
          tool_use_id: "t2",
          is_error: false,
          content: "読めた",
          truncated: false,
          bytes: 0,
        },
        createdAt: 15,
      },
      {
        conversationId: "g",
        seq: 6,
        type: "subagent_started",
        payload: {
          task_id: "s1",
          run_id: null,
          agent_tool_use_id: null,
          tool_use_id: null,
          background: false,
          description: "レビュー役",
          subagent_type: null,
          prompt: null,
          prompt_truncated: false,
        },
        createdAt: 16,
      },
      {
        conversationId: "g",
        seq: 7,
        type: "subagent_ended",
        payload: {
          task_id: "s1",
          run_id: null,
          agent_tool_use_id: null,
          status: "completed",
          summary: "指摘が 2 件ある",
          truncated: false,
          tokens: null,
          usage: null,
        },
        createdAt: 17,
      },
      {
        conversationId: "g",
        seq: 8,
        type: "assistant_text",
        payload: { text: "確認", parent_tool_use_id: null },
        createdAt: 18,
      },
      {
        conversationId: "g",
        seq: 9,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          cost_usd: 0,
          duration_ms: 0,
          permission_denials: 0,
          agent,
          harness: { ...harness, loaded: true },
        },
        createdAt: 19,
      },
    ])
    .run();
  await close("g");
  expect(complete.mock.calls.map(([p]) => p.prompt.split("会話の本文\n").at(-1))).toEqual([
    [
      "1 user_message レビューして",
      "3 tool_error Bash: テストが落ちた",
      "7 subagent_report レビュー役: 指摘が 2 件ある",
      "8 assistant_text 確認",
    ].join("\n"),
  ]);
});

it("（US-089）sukuna が会話に足した指示と、sukuna が会話に送った発言が、教訓を拾う AI に渡る", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  seed("s");
  f.db
    .insert(conversationEvents)
    .values({
      conversationId: "s",
      seq: 4,
      type: "user_message",
      payload: { text: "worktree を作り直しました", images: [], origin: "flow" },
      createdAt: 14,
    })
    .run();
  f.db.update(conversations).set({ lastSeq: 4 }).where(eq(conversations.id, "s")).run();
  await close("s");
  const prompt = complete.mock.calls[0]![0].prompt;
  const added = f.runner.runtime.runOptions.instructions(f.runner.runtime.store.get("s")!, null);
  expect(added).toContain("mcp__sukuna__");
  expect(prompt.split("sukuna が足した指示\n").at(-1)).toBe(
    `${added}\n会話の本文\n1 user_message s\n2 assistant_text 確認\n4 sukuna_message worktree を作り直しました`,
  );
});

it("（US-089）スレッドの終了と親の終了で、読んでいないスレッドだけを拾う", async () => {
  seed("a");
  seed("t", { kind: "thread", parentConversationId: "a" });
  seed("u", { kind: "thread", parentConversationId: "a" });
  await close("t");
  expect(candidates().map((row) => row.conversationId)).toEqual(["t"]);
  await close("a");
  expect(candidates().map((row) => row.conversationId)).toEqual(["t", "a", "u"]);
});

it("閉じた親から始めたスレッドは、回が途中に来ても番が終わってから質問と回答をまとめて拾う", async () => {
  const { runtime, lessons } = f.runner;
  f.db
    .insert(conversations)
    .values({
      id: "parent",
      kind: "chat",
      projectId: "p",
      cwd: f.home,
      closedAt: 1,
    })
    .run();
  runtime.options.agent = new ScriptedAgent({
    rules: [],
    fallback: [
      { permission: { tool_name: "Read", input: {} } },
      { text: "確認しました" },
      { end: "success" },
    ],
  });
  const complete = vi.spyOn(f.agent, "complete");
  const { conversationId: id } = (
    await runtime.start({
      kind: "thread",
      parentConversationId: "parent",
      projectId: "p",
      cwd: f.home,
      title: "質問",
    })
  )._unsafeUnwrap();
  (
    await runtime.send(id, { origin: "stock", text: "手順を確認して記録して", images: [] })
  )._unsafeUnwrap();
  await f.until(() => runtime.store.get(id)?.runState === "waiting_permission");
  lessons.manual();
  await lessons.idle();
  const before = scanned();
  const request = runtime.store.events(id).find((event) => event.type === "permission_request")!;
  (await runtime.permission(id, request.payload.request_id, { behavior: "allow" }))._unsafeUnwrap();
  await f.until(() => runtime.store.get(id)?.runState === "idle");
  await lessons.idle();
  expect({
    before,
    prompts: complete.mock.calls.map(([p]) => p.prompt.split("会話の本文\n").at(-1)),
    after: scanned(),
  }).toEqual({
    before: [],
    prompts: ["1 user_message 手順を確認して記録して\n4 assistant_text 確認しました"],
    after: [{ conversationId: id, throughSeq: 5, scannedAt: 1000000 }],
  });
});

it("（US-089）改善を止めた間の会話は再開後の 04:00 に拾い、番の終わりがない会話も位置を進める", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  setting("improvement_enabled", false);
  seed("stop");
  await close("stop");
  f.runner.lessons.start();
  expect(f.runner.lessons.manual()).toBe(false);
  expect({ scans: scanned(), state: state() }).toEqual({ scans: [], state: undefined });
  seed("without", { closedAt: 1, lastSeq: 2 });
  f.opened.sqlite.exec("DELETE FROM conversation_events WHERE conversation_id='without' AND seq=3");
  setting("improvement_enabled", true);
  setting("default_agent", "codex");
  const four = new Date(1000000);
  four.setHours(4, 0, 0, 0);
  if (four.getTime() <= 1000000) four.setDate(four.getDate() + 1);
  await f.advanceTo(four.getTime() - 1);
  expect(complete.mock.calls).toEqual([]);
  await f.advanceTo(four.getTime());
  await f.runner.lessons.idle();
  expect(scanned()).toEqual([
    { conversationId: "stop", throughSeq: 3, scannedAt: four.getTime() },
    { conversationId: "without", throughSeq: 2, scannedAt: four.getTime() },
  ]);
  expect(complete.mock.calls.map(([p]) => [p.purpose, p.agent])).toEqual([
    ["lesson_extract", "codex"],
    ["lesson_consolidate", "codex"],
    ["lesson_consolidate", "codex"],
  ]);
});

it("（US-089）記録依頼の 5 分後に急ぎの候補をまとめ、途中で増えた high で時計を延ばさない", async () => {
  setting("default_agent", "codex");
  f.git.init(f.home);
  const original = f.agent.complete.bind(f.agent);
  const calls: CompleteParams[] = [];
  f.agent.complete = async (p) => {
    calls.push(p);
    if (p.purpose === "lesson_extract") return original(p);
    if (p.purpose === "improvement_group") return reply(groupFromPrompt(p));
    if (p.purpose === "improvement_files") return reply([]);
    if (p.purpose === "improvement_edits") return reply(proposal);
    return reply([{ op: "create", ...fields, candidates: candidates().map((item) => item.id) }]);
  };
  seed("one", {}, "記録依頼");
  await close("one");
  await f.advanceTo(1100000);
  seed("two", {}, "記録依頼2");
  await close("two");
  await f.advanceTo(1299999);
  expect(f.db.select().from(lessons).all()).toEqual([]);
  await f.advanceTo(1300000);
  await f.runner.lessons.idle();
  const [first] = candidates();
  expect(calls.map((p) => [p.purpose, p.agent])).toEqual([
    ["lesson_extract", "codex"],
    ["lesson_extract", "codex"],
    ["lesson_consolidate", "codex"],
    ["improvement_group", "codex"],
    ["improvement_files", "codex"],
    ["improvement_edits", "codex"],
  ]);
  expect(f.db.select().from(lessons).all()).toEqual([
    {
      ...fields,
      id: first.lessonId,
      projectId: "p",
      strength: "none",
      appliedAt: null,
      dismissedAt: null,
      mergedInto: null,
      createdAt: 1300000,
      updatedAt: 1300000,
    },
  ]);
  expect(candidates().map((item) => [item.urgency, item.lessonId])).toEqual([
    ["high", first.lessonId],
    ["high", first.lessonId],
  ]);
  expect(state()).toEqual({
    lastStartedAt: 1300000,
    criteriaCheckedAt: null,
    lastFinishedAt: 1300000,
    lastFullStartedAt: null,
    running: false,
    lastKind: "urgent",
    lastError: null,
    progress: null,
  });
});

it("（US-089）回が手順を進めると、回の状態の進み具合がその手順の全件数と終えた件数で書き替わり、回を終えると消える", async () => {
  await f.restart({ lessonGroupSize: groupSize });
  f.git.init(f.home);
  const scope = { ...candidate, kind: "scope", flagged: true } as const;
  let proposalIndex = 0;
  const answers: Record<string, (p: CompleteParams) => unknown> = {
    lesson_extract: (p) =>
      p.prompt.includes("会話の本文\n1 user_message c")
        ? []
        : p.prompt.includes("会話の本文\n1 user_message a")
          ? fullGroup(candidate).slice(1)
          : [candidate, scope],
    lesson_consolidate: (p) => {
      const group = candidates().filter((item) => p.prompt.includes(item.id));
      return [
        { op: "create", ...fields, kind: group[0]!.kind, candidates: group.map((i) => i.id) },
      ];
    },
    improvement_group: (p) => groupFromPrompt(p),
    improvement_files: () => [],
    improvement_edits: () => ({
      ...proposal,
      edits: [
        {
          path: `docs/new-${proposalIndex++}.md`,
          op: "create",
          content: "索引を確かめる\n",
        },
      ],
    }),
  };
  const calls: { purpose: string; release: () => void }[] = [];
  f.agent.complete = (p) =>
    new Promise((resolve) => {
      if (p.prompt.includes("会話の本文\n1 user_message d")) resolve(reply([]));
      else
        calls.push({ purpose: p.purpose, release: () => resolve(reply(answers[p.purpose]!(p))) });
    });
  const reach = async (count: number, purpose: string) => {
    await vi.waitFor(() => expect(calls.map((call) => call.purpose)[count - 1]).toBe(purpose), {
      interval: 1,
    });
  };
  const progress = () => {
    const value = state() as { running: boolean; progress: unknown };
    return [value.running, value.progress];
  };
  seed("a", { closedAt: 1 });
  seed("b", { closedAt: 2 });
  f.runner.lessons.start();
  await reach(1, "lesson_extract");
  expect(progress()).toEqual([true, { step: "pick", done: 0, total: 2 }]);
  seed("c", { closedAt: 3 });
  f.runner.lessons.conversationClosed("c");
  calls[0]!.release();
  await reach(2, "lesson_extract");
  expect(progress()).toEqual([true, { step: "pick", done: 0, total: 2 }]);
  await f.advanceTo(1005000);
  expect(progress()).toEqual([true, { step: "pick", done: 1, total: 3 }]);
  calls[1]!.release();
  await reach(3, "lesson_extract");
  calls[2]!.release();
  await reach(4, "lesson_consolidate");
  expect(progress()).toEqual([true, { step: "summarize", done: 0, total: 2 }]);
  seed("d", { closedAt: 4 });
  f.runner.lessons.conversationClosed("d");
  await vi.waitFor(() => expect(scanned().map((row) => row.conversationId)).toContain("d"), {
    interval: 1,
  });
  calls[3]!.release();
  await reach(5, "lesson_consolidate");
  await f.advanceTo(1010000);
  expect(progress()).toEqual([true, { step: "summarize", done: 1, total: 2 }]);
  calls[4]!.release();
  await reach(6, "improvement_group");
  expect(progress()).toEqual([true, { step: "propose", done: 0, total: 2 }]);
  calls[5]!.release();
  await reach(7, "improvement_files");
  calls[6]!.release();
  await reach(8, "improvement_edits");
  calls[7]!.release();
  await reach(9, "improvement_files");
  await f.advanceTo(1015000);
  expect(progress()).toEqual([true, { step: "propose", done: 1, total: 2 }]);
  calls[8]!.release();
  await reach(10, "improvement_edits");
  calls[9]!.release();
  await f.runner.lessons.idle();
  expect(progress()).toEqual([false, null]);
  await f.advanceTo(1020000);
  expect(progress()).toEqual([false, null]);
});

it("ランナーの起動時に回が動いたまま残っていれば、動いていないに直し、進み具合も消す", () => {
  const saved = {
    lastStartedAt: 1,
    criteriaCheckedAt: null,
    lastFinishedAt: null,
    lastKind: "daily",
    lastFullStartedAt: 1000000,
    running: true,
    lastError: null,
    progress: { step: "summarize", done: 1, total: 3 },
  };
  setting("improvement_state", saved);
  f.runner.lessons.start();
  expect(state()).toEqual({ ...saved, running: false, progress: null });
});

it("まとめて書く回の進み具合を保存できなくても、回を止めずに最後まで進める", async () => {
  seed("a", { closedAt: 1 });
  seed("b", { closedAt: 2 });
  const second = deferred();
  const calls: string[] = [];
  f.agent.complete = async (p) => {
    calls.push(p.purpose);
    if (calls.length === 2) await second.promise;
    return reply([]);
  };
  f.runner.lessons.start();
  await vi.waitFor(() => expect(calls).toHaveLength(2), { interval: 1 });
  f.opened.sqlite.exec(
    "CREATE TRIGGER fail_progress BEFORE UPDATE ON settings WHEN NEW.key = 'improvement_state' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  await f.advanceTo(1005000);
  f.opened.sqlite.exec("DROP TRIGGER fail_progress");
  second.resolve();
  await f.runner.lessons.idle();
  expect(state()).toEqual({
    lastStartedAt: 1000000,
    criteriaCheckedAt: null,
    lastFinishedAt: 1005000,
    lastFullStartedAt: 1000000,
    running: false,
    lastKind: "daily",
    lastError: null,
    progress: null,
  });
});

it("回が拾う手順の途中で利用枠切れで終わった後は、会話を閉じても回の状態に進み具合を書かない", async () => {
  seed("a", { closedAt: 1 });
  seed("b", { closedAt: 2 });
  const complete = vi
    .spyOn(f.runner.runtime.options.agent, "complete")
    .mockResolvedValueOnce(reply([]))
    .mockResolvedValueOnce(err({ message: "利用枠がありません。", kind: "usage_limit" }));
  const progress = () => {
    const value = state() as { running: boolean; progress: unknown };
    return [value.running, value.progress];
  };
  f.runner.lessons.start();
  await f.runner.lessons.idle();
  await f.advanceTo(1005000);
  const ended = progress();
  complete.mockResolvedValue(reply([]));
  seed("c", { closedAt: 3 });
  await close("c");
  await f.advanceTo(1010000);
  expect([ended, progress()]).toEqual([
    [false, null],
    [false, null],
  ]);
});

it("スキルに観点を足す候補は急ぎの回で失敗したら 1 回だけ再試行し、次の手動の回まで待つ", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  complete.mockResolvedValueOnce(reply([{ ...candidate, urgency: "high" }]));
  seed("skill");
  await close("skill");
  for (const at of [1300000, 1600000, 1900000]) {
    await f.advanceTo(at);
    await f.runner.lessons.idle();
  }
  expect(complete.mock.calls.map(([p]) => p.purpose)).toEqual([
    "lesson_extract",
    ...Array(4).fill("lesson_consolidate"),
  ]);
  expect(f.runner.lessons.manual()).toBe(true);
  expect(f.runner.lessons.manual()).toBe(false);
  await f.runner.lessons.idle();
  expect(complete.mock.calls.length).toBe(7);
});

it("抽出の失敗は位置を進めず、利用枠が尽きたら残りの呼び出しを飛ばして次の回で読み直す", async () => {
  for (const id of ["a", "b", "c"]) seed(id, { closedAt: id.charCodeAt(0) });
  const complete: AgentPort["complete"] = async () =>
    err({ message: "利用枠がありません。\n詳細", kind: "usage_limit" });
  const original = f.agent.complete.bind(f.agent);
  const limited = vi.fn(complete).mockResolvedValueOnce(reply([]));
  f.runner.runtime.options.agent.complete = limited;
  f.runner.lessons.start();
  await f.runner.lessons.idle();
  expect(scanned()).toEqual([{ conversationId: "a", throughSeq: 3, scannedAt: 1000000 }]);
  expect(limited.mock.calls.length).toBe(2);
  f.runner.runtime.options.agent.complete = original;
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(candidates().map((row) => row.conversationId)).toEqual(["b", "c"]);
});

it("ハーネスの目次はスキルとサブエージェントの説明、規約のパスだけを読む", () => {
  for (const dir of ["skills/check", "agents", "guidelines/core"])
    mkdirSync(join(f.home, dir), { recursive: true });
  writeFileSync(
    join(f.home, "skills/check/SKILL.md"),
    "---\nname: 'check'\ndescription: >-\n  設計時に\n  確認する\nargument-hint: 対象\n---\n本文",
  );
  writeFileSync(
    join(f.home, "agents/watch.md"),
    "---\nname: watch\ndescription: '見張る'\n---\n本文",
  );
  writeFileSync(
    join(f.home, "agents/legacy.md"),
    "---\nname: legacy\ndescription: 以前の形式 (mode: fix)\n---\n本文",
  );
  writeFileSync(join(f.home, "guidelines/core/testing.md"), "本文");
  expect(readHarnessIndex(f.home)).toBe(
    "check 設計時に 確認する\nlegacy 以前の形式 (mode: fix)\nwatch 見張る\nguidelines/core/testing.md",
  );
});

it("却下済みの教訓でも同じプロジェクトの候補を寄せ、文の変更と重複候補の破棄を一緒に保存する", async () => {
  const saved = {
    id: "l",
    ...fields,
    projectId: "p",
    createdAt: 0,
    updatedAt: 0,
    dismissedAt: 1,
    strength: "none",
    appliedAt: null,
  } as const;
  f.db.insert(lessons).values(saved).run();
  seed("a", { closedAt: 11 });
  seed("b", { closedAt: 12 });
  const original = f.agent.complete.bind(f.agent);
  const seen: unknown[] = [];
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") return original(params);
    seen.push(JSON.parse(params.prompt.split("既存の教訓\n")[1].split("\n")[0]));
    const [a, b] = candidates();
    return reply([
      { op: "attach", candidate: a.id, lesson: "l" },
      { op: "revise", lesson: "l", statement: "更新後" },
      { op: "discard", candidate: b.id, reason: "重複" },
    ]);
  };
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(f.db.select().from(lessons).all()).toEqual([
    { ...saved, statement: "更新後", updatedAt: 1000000, mergedInto: null },
  ]);
  expect(candidates().map((row) => [row.lessonId, row.discardReason])).toEqual([
    ["l", null],
    [null, "重複"],
  ]);
  expect(seen).toEqual([
    [{ id: "l", statement: fields.statement, appliesWhen: fields.appliesWhen, project: "確認" }],
  ]);
});

it("根拠を別の教訓へ移した merged の教訓は、まとめる AI に既存の教訓として渡さない", async () => {
  const saved = { ...fields, projectId: "p", createdAt: 0, updatedAt: 0 } as const;
  f.db
    .insert(lessons)
    .values([
      { ...saved, id: "l" },
      { ...saved, id: "m", statement: "移した教訓", mergedInto: "l" },
    ])
    .run();
  seed("a", { closedAt: 11 });
  const original = f.agent.complete.bind(f.agent);
  const seen: unknown[] = [];
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") return original(params);
    seen.push(JSON.parse(params.prompt.split("既存の教訓\n")[1].split("\n")[0]));
    return reply([{ op: "attach", candidate: candidates()[0]!.id, lesson: "l" }]);
  };
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(seen).toEqual([
    [{ id: "l", statement: fields.statement, appliesWhen: fields.appliesWhen, project: "確認" }],
  ]);
});

it("進行中の抽出を回で二重に登録せず、形が合わなければ理由を付けて 1 回だけ呼び直す", async () => {
  seed("a", { closedAt: 10 });
  const first = deferred();
  const release = deferred();
  const prompts: string[] = [];
  f.agent.complete = async (params) => {
    prompts.push(params.prompt);
    first.resolve();
    await release.promise;
    return reply({ kind: "bad" });
  };
  f.runner.lessons.conversationClosed("a");
  await first.promise;
  f.runner.lessons.manual();
  release.resolve();
  await f.runner.lessons.idle();
  expect({
    prompts: prompts.map((p) => p.split("前の回答の修正点\n")[1] ?? null),
    scans: scanned(),
  }).toEqual({ prompts: [null, "出力の形式を確認してください。 invalid_type"], scans: [] });
});

it.each([
  ["connection", "エージェントに接続できませんでした。"],
  ["execution", "エージェントでの実行に失敗しました。"],
  ["request_rejected", "エージェントが要求を拒否しました。"],
  [undefined, "エージェントの呼び出しに失敗しました。"],
] as const)(
  "集約の失敗（%s）はエージェントが返した文を保存せず、種別に応じて伝える",
  async (kind, reason) => {
    seed("a", { closedAt: 1 });
    vi.spyOn(f.runner.runtime.options.agent, "complete")
      .mockResolvedValueOnce(reply([candidate]))
      .mockResolvedValueOnce(err({ kind, message: "help@example.com で失敗しました。\n詳細" }));
    f.runner.lessons.manual();
    await f.runner.lessons.idle();
    expect(state()).toEqual({
      lastStartedAt: 1000000,
      criteriaCheckedAt: null,
      lastFinishedAt: 1000000,
      lastFullStartedAt: 1000000,
      running: false,
      lastKind: "manual",
      lastError: reason,
      progress: null,
    });
  },
);

it("利用枠切れでない組の失敗はその組だけを戻し、次の組のまとめを続ける", async () => {
  await f.restart({ lessonGroupSize: groupSize });
  seed("a", { closedAt: 10 });
  f.opened.sqlite.exec(
    "CREATE TRIGGER stop_attach BEFORE UPDATE OF lesson_id ON lesson_candidates WHEN NEW.kind='missing_viewpoint' BEGIN SELECT RAISE(ABORT, 'stop'); END",
  );
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract")
      return reply([...fullGroup(candidate), { ...candidate, kind: "scope" }]);
    const rows: { id: string; kind: string }[] = JSON.parse(
      params.prompt.split("\n候補\n")[1].split("\n")[0],
    );
    return reply([
      { op: "create", ...fields, kind: rows[0]!.kind, candidates: rows.map((row) => row.id) },
    ]);
  };
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(f.db.select({ kind: lessons.kind }).from(lessons).all()).toEqual([{ kind: "scope" }]);
  expect(candidates().map((row) => [row.kind, row.lessonId !== null])).toEqual([
    ...fullGroup(["missing_viewpoint", false]),
    ["scope", true],
  ]);
});

it("2 回失敗した候補は別の高優先の候補が来ても毎日か手動の回まで保留する", async () => {
  const original = f.agent.complete.bind(f.agent);
  const groups: string[][] = [];
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") return original(params);
    const rows = JSON.parse(params.prompt.split("\n候補\n")[1].split("\n")[0]);
    groups.push(rows.map((row: { conversationId: string }) => row.conversationId));
    if (rows.length === 1 && rows[0].conversationId === "new")
      return reply([{ op: "discard", candidate: rows[0].id, reason: "重複" }]);
    return reply([]);
  };
  seed("old", {}, "記録して");
  await close("old");
  for (const at of [1300000, 1600000]) {
    await f.advanceTo(at);
    await f.runner.lessons.idle();
  }
  seed("new", {}, "記録して");
  await close("new");
  await f.advanceTo(1900000);
  await f.runner.lessons.idle();
  expect(groups).toEqual([["old"], ["old"], ["old"], ["old"], ["new"]]);
});

it("抽出は 5 分、集約は 10 分で中断し、失敗した会話と候補を次回に残す", async () => {
  seed("a", { closedAt: 1 });
  seed("b", { closedAt: 2 });
  const first = deferred();
  const second = deferred();
  const times: number[] = [];
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract" && params.prompt.endsWith("b\n2 assistant_text 確認"))
      return reply([candidate]);
    if (params.purpose === "lesson_extract") first.resolve();
    else second.resolve();
    return new Promise((resolve) =>
      params.signal!.addEventListener("abort", () => {
        times.push(f.runner.runtime.options.clock.now());
        resolve(reply([]));
      }),
    );
  };
  f.runner.lessons.manual();
  await first.promise;
  await f.advanceTo(1299999);
  await f.advanceTo(1300000);
  await second.promise;
  await f.advanceTo(1899999);
  await f.advanceTo(1900000);
  await f.runner.lessons.idle();
  expect({ times, scans: scanned(), pending: candidates().map((row) => row.lessonId) }).toEqual({
    times: [1300000, 1900000],
    scans: [{ conversationId: "b", throughSeq: 3, scannedAt: 1300000 }],
    pending: [null],
  });
  expect(state()).toEqual({
    lastStartedAt: 1000000,
    criteriaCheckedAt: null,
    lastFinishedAt: 1900000,
    lastFullStartedAt: 1000000,
    running: false,
    lastKind: "manual",
    lastError: "教訓の処理が 10 分以内に終わりませんでした。",
    progress: null,
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("読み取り中に開き直して発言し、再び閉じたら、最初の処理の後で続きだけを拾う", async () => {
  seed("again", { closedAt: 1 });
  const started = deferred();
  const resume = deferred();
  const original = f.agent.complete.bind(f.agent);
  const active: string[] = [];
  f.agent.complete = async (params) => {
    active.push(params.prompt.split("会話の本文\n")[1]);
    started.resolve();
    await resume.promise;
    return original(params);
  };
  f.runner.lessons.conversationClosed("again");
  await started.promise;
  f.db.update(conversations).set({ closedAt: null, lastSeq: 6 }).run();
  append("again", 3, "追加分");
  f.db.update(conversations).set({ closedAt: 10 }).run();
  f.runner.lessons.conversationClosed("again");
  resume.resolve();
  await f.runner.lessons.idle();
  expect({ active, through: scanned().map((row) => row.throughSeq) }).toEqual({
    active: [
      "1 user_message again\n2 assistant_text 確認",
      "4 user_message 追加分\n5 assistant_text 確認",
    ],
    through: [6],
  });
});

it.each(["削除", "期限切れ"] as const)(
  "終了予約の解除を再試行し、%s で解放できたときだけ閉鎖を通知する",
  async (mode) => {
    seed("busy");
    const signals: string[] = [];
    f.runner.runtime.subscribe((event) => {
      if (event.type === "conversationClosed") signals.push(event.conversationId);
    });
    const base = "/conversations/busy/release/";
    const reserved = await f.link.forward("POST", base + "reserve");
    const token = await reserved.json();
    f.db.update(conversations).set({ closedAt: 1000 }).run();
    f.opened.sqlite.exec(
      "CREATE TRIGGER block_delete BEFORE DELETE ON settings WHEN OLD.key='runner-release:busy' BEGIN SELECT RAISE(ABORT, 'busy'); END",
    );
    expect((await f.link.forward("POST", base + "complete", token)).status).toBe(500);
    expect(signals).toEqual([]);
    if (mode === "削除") f.opened.sqlite.exec("DROP TRIGGER block_delete");
    else
      f.opened.sqlite.exec(
        "UPDATE settings SET value=json_set(value,'$.expiresAt',0) WHERE key='runner-release:busy'",
      );
    await f.advanceTo(1000250);
    await f.runner.lessons.idle();
    await f.advanceTo(1010000);
    expect({ signals, scans: scanned() }).toEqual({
      signals: ["busy"],
      scans: [{ conversationId: "busy", throughSeq: 3, scannedAt: 1000250 }],
    });
  },
);

it("閉鎖済みでも異なるトークンのまま終了予約が満了したら通知しない", async () => {
  seed("unused");
  const base = "/conversations/unused/release/";
  expect((await f.link.forward("POST", base + "reserve")).status).toBe(200);
  f.db.update(conversations).set({ closedAt: 1000 }).run();
  expect((await f.link.forward("POST", base + "complete", { token: "other" })).status).toBe(409);
  await f.advanceTo(1010000);
  await f.runner.lessons.idle();
  expect({ held: f.runner.runtime.releases.has("unused"), scans: scanned() }).toEqual({
    held: false,
    scans: [],
  });
});

it("取り消した発言は会話の始まりにも根拠の端点にも数えず、後続の番号と番の情報を保つ", async () => {
  seed("a", { lastSeq: 5 }, "記録して");
  const { sqlite } = f.opened;
  sqlite.exec("DELETE FROM conversation_events WHERE conversation_id='a' AND seq>1");
  f.db
    .insert(conversationEvents)
    .values({
      conversationId: "a",
      seq: 2,
      type: "retracted",
      payload: { seq: 1, client_id: "x" },
      createdAt: 12,
    })
    .run();
  append("a", 2, "設計確認");
  const complete = vi
    .spyOn(f.agent, "complete")
    .mockResolvedValueOnce(reply([flagged, { ...candidate, seqFrom: 3, seqTo: 4 }]));
  await close("a");
  expect(complete.mock.calls.map(([p]) => p.prompt.split("会話の本文\n").at(-1))).toEqual([
    "3 user_message 設計確認\n4 assistant_text 確認",
  ]);
  expect(
    candidates().map((row) => [
      row.seqFrom,
      row.seqTo,
      row.conversationStartedAt,
      row.occurredAt,
      row.agent,
      row.harness,
    ]),
  ).toEqual([[3, 4, 12, 14, agent, harness]]);
  expect(scanned()).toEqual([{ conversationId: "a", throughSeq: 5, scannedAt: 1000000 }]);
});

const limitReached = err({
  kind: "usage_limit",
  message: "help@example.com の利用枠切れ",
} as const);

it("毎日の回で急ぎの候補を拾った後に抽出の枠が切れたら、5 分後に未読分を拾ってまとめる", async () => {
  f.git.init(f.home);
  seed("a", { closedAt: 1 });
  seed("b", { closedAt: 2 });
  const complete = vi
    .spyOn(f.runner.runtime.options.agent, "complete")
    .mockResolvedValueOnce(reply([flagged]))
    .mockResolvedValueOnce(limitReached)
    .mockResolvedValueOnce(reply([]))
    .mockImplementationOnce(async () =>
      reply([{ op: "create", ...fields, candidates: [candidates()[0].id] }]),
    )
    .mockImplementationOnce(async (p) => reply(groupFromPrompt(p)))
    .mockResolvedValueOnce(reply([]))
    .mockResolvedValueOnce(reply(proposal));
  f.runner.lessons.start();
  await f.runner.lessons.idle();
  await f.advanceTo(1300000);
  await f.runner.lessons.idle();
  expect(complete.mock.calls.map(([p]) => p.purpose)).toEqual([
    "lesson_extract",
    "lesson_extract",
    "lesson_extract",
    "lesson_consolidate",
    "improvement_group",
    "improvement_files",
    "improvement_edits",
  ]);
  expect(state()).toEqual({
    lastKind: "urgent",
    lastFullStartedAt: 1000000,
    lastStartedAt: 1300000,
    criteriaCheckedAt: null,
    lastFinishedAt: 1300000,
    lastError: null,
    progress: null,
    running: false,
  });
});

it("集約で利用枠が切れ続けても、毎日の回のあとに急ぎの回と再試行を 1 回ずつだけ行う", async () => {
  seed("a", { closedAt: 1 });
  const times: number[] = [];
  f.runner.runtime.options.agent.complete = async (p) => {
    if (p.purpose === "lesson_extract") return reply([flagged]);
    times.push(f.runner.runtime.options.clock.now());
    return limitReached;
  };
  f.runner.lessons.start();
  await f.runner.lessons.idle();
  for (const at of [1300000, 1600000, 1900000]) {
    await f.advanceTo(at);
    await f.runner.lessons.idle();
  }
  expect(times).toEqual([1000000, 1300000, 1600000]);
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(times).toEqual([1000000, 1300000, 1600000, 1900000]);
});

it.each(["成功", "形式不備"])(
  "集約中に並行した抽出が利用枠切れになったら、その組の%s後に呼び出しを止める",
  async (result) => {
    await f.restart({ lessonGroupSize: groupSize });
    seed("a", { closedAt: 1 });
    const merging = deferred();
    const resume = deferred();
    const exhausted = deferred();
    const complete = vi
      .spyOn(f.runner.runtime.options.agent, "complete")
      .mockResolvedValueOnce(reply([...fullGroup(candidate), { ...candidate, kind: "scope" }]))
      .mockImplementationOnce(async () => {
        merging.resolve();
        await resume.promise;
        return reply(
          result === "成功"
            ? [
                {
                  op: "create",
                  ...fields,
                  candidates: candidates()
                    .filter((row) => row.kind === fields.kind)
                    .map((row) => row.id),
                },
              ]
            : [],
        );
      })
      .mockImplementationOnce(async () => {
        exhausted.resolve();
        return limitReached;
      });
    f.runner.lessons.manual();
    await merging.promise;
    seed("late", { closedAt: 2 });
    f.runner.lessons.conversationClosed("late");
    await exhausted.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    resume.resolve();
    await f.runner.lessons.idle();
    expect({
      calls: complete.mock.calls.map(([p]) => p.purpose),
      applied: f.db.select({ kind: lessons.kind }).from(lessons).all(),
      state: state(),
    }).toEqual({
      calls: ["lesson_extract", "lesson_consolidate", "lesson_extract"],
      applied: result === "成功" ? [{ kind: fields.kind }] : [],
      state: {
        lastKind: "manual",
        lastFullStartedAt: 1000000,
        lastStartedAt: 1000000,
        criteriaCheckedAt: null,
        lastFinishedAt: 1000000,
        lastError: "利用枠切れ",
        progress: null,
        running: false,
      },
    });
  },
);

it.each(["会話を削除", "プロジェクトの登録を解除"])(
  "抽出中に%sしたら候補も位置も保存せず、急ぎの回を始めない",
  async (change) => {
    seed("a", { closedAt: 1 });
    const started = deferred();
    const resume = deferred();
    const complete = vi.spyOn(f.agent, "complete").mockImplementationOnce(async () => {
      started.resolve();
      await resume.promise;
      return reply([flagged]);
    });
    f.runner.lessons.conversationClosed("a");
    await started.promise;
    if (change === "会話を削除") f.db.delete(conversations).where(eq(conversations.id, "a")).run();
    else f.db.update(projects).set({ removedAt: 2 }).where(eq(projects.id, "p")).run();
    resume.resolve();
    await f.runner.lessons.idle();
    await f.advanceTo(1300000);
    await f.runner.lessons.idle();
    expect({
      calls: complete.mock.calls.map(([p]) => p.purpose),
      scans: scanned(),
      items: candidates(),
      state: state(),
      usage: f.db
        .select({ purpose: completionUsage.purpose, id: completionUsage.conversationId })
        .from(completionUsage)
        .all(),
    }).toEqual({
      calls: ["lesson_extract"],
      scans: [],
      items: [],
      state: undefined,
      usage: [{ purpose: "lesson_extract", id: change === "会話を削除" ? null : "a" }],
    });
  },
);

it.each(["appliesWhen", "note"])(
  "候補の %s が空白だけなら再試行し、再び空なら未読のままにする",
  async (field) => {
    seed("a");
    const complete = vi
      .spyOn(f.agent, "complete")
      .mockResolvedValueOnce(reply([{ ...candidate, [field]: "  \n　" }]))
      .mockResolvedValueOnce(reply([{ ...candidate, [field]: "" }]));
    await close("a");
    expect({
      calls: complete.mock.calls.map(([p]) => p.purpose),
      scans: scanned(),
      items: candidates(),
    }).toEqual({
      calls: ["lesson_extract", "lesson_extract"],
      scans: [],
      items: [],
    });
  },
);

it("候補に余分な項目があれば、項目名や値を転記せずに修正を求め、修正後の候補だけを保存する", async () => {
  seed("retry");
  const complete = vi
    .spyOn(f.agent, "complete")
    .mockResolvedValueOnce(reply([{ ...candidate, 返してはいけない項目: "本文" }]))
    .mockResolvedValueOnce(reply([flagged]));
  await close("retry");
  expect({
    corrections: complete.mock.calls.map(([p]) => p.prompt.split("前の回答の修正点\n")[1] ?? null),
    scanned: scanned(),
    flags: candidates().map((row) => row.flagged),
  }).toEqual({
    corrections: [null, "出力の形式を確認してください。0 unrecognized_keys"],
    scanned: [{ conversationId: "retry", throughSeq: 3, scannedAt: 1000000 }],
    flags: [true],
  });
});

it("破棄理由の形式が違えば本文を転記せず再試行し、同じ組の作成と破棄を次の回まで待つ", async () => {
  const corrections: (string | null)[] = [];
  let reason: unknown = { 意図しない項目: "本文" };
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") return reply([candidate, candidate]);
    corrections.push(params.prompt.split("前の回答の修正点\n")[1] ?? null);
    const [a, b] = candidates();
    return reply([
      { op: "create", ...fields, candidates: [a.id] },
      { op: "discard", candidate: b.id, reason },
    ]);
  };
  seed("retry", { closedAt: 10 });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const correction = "出力の形式を確認してください。1.reason invalid_type";
  expect({
    corrections,
    state: state(),
    lessons: f.db.select().from(lessons).all(),
    assignments: candidates().map((row) => [row.lessonId, row.discardReason]),
  }).toEqual({
    corrections: [null, correction],
    state: {
      lastStartedAt: 1000000,
      criteriaCheckedAt: null,
      lastFinishedAt: 1000000,
      lastFullStartedAt: 1000000,
      running: false,
      lastKind: "manual",
      lastError: "教訓の出力を 2 回とも反映できませんでした。" + correction,
      progress: null,
    },
    lessons: [],
    assignments: [
      [null, null],
      [null, null],
    ],
  });
  reason = "重複";
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(candidates().map((row) => [row.lessonId, row.discardReason])).toEqual([
    [expect.any(String), null],
    [null, "重複"],
  ]);
});

it("空の仮題は元の会話に残し、候補に写す題名は null にする", async () => {
  seed("empty", { title: "" });
  await close("empty");
  expect({
    saved: candidates().map((row) => row.conversationTitle),
    source: f.db.select({ title: conversations.title }).from(conversations).all(),
  }).toEqual({ saved: [null], source: [{ title: "" }] });
});

it("認証情報の規約や計測結果は題名から集約まで文章のまま残し、既知の値だけ伏せる", async () => {
  const title = "API キーをログに出さない（連絡先 help@example.com）";
  const row = {
    ...candidate,
    statement: "パスワードは 12 文字以上にし、API キーをログに出さない",
    appliesWhen: "アクセストークンの発行時",
    note: "テストが PASS した後のトークン使用量を調べた",
  };
  seed("rule", { title, closedAt: 10 });
  const calls: string[] = [];
  f.agent.complete = async ({ purpose }) => {
    calls.push(purpose);
    if (purpose === "lesson_extract") return reply([row]);
    return reply([
      {
        ...fields,
        op: "create",
        candidates: [candidates()[0].id],
        statement: row.statement,
        appliesWhen: row.appliesWhen,
      },
    ]);
  };
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const { statement, appliesWhen } = row;
  expect({
    calls,
    saved: candidates().map(({ conversationTitle, statement, appliesWhen, note }) => ({
      conversationTitle,
      statement,
      appliesWhen,
      note,
    })),
    source: f.db.select({ title: conversations.title }).from(conversations).all(),
    grouped: f.db
      .select({ statement: lessons.statement, appliesWhen: lessons.appliesWhen })
      .from(lessons)
      .all(),
  }).toEqual({
    calls: ["lesson_extract", "lesson_consolidate"],
    saved: [
      {
        conversationTitle: "API キーをログに出さない（連絡先 [非公開]）",
        statement,
        appliesWhen,
        note: row.note,
      },
    ],
    source: [{ title }],
    grouped: [{ statement, appliesWhen }],
  });
});

it("渡す教訓の文と場面が多すぎると、まとめる AI を呼ばずに候補を残し、回の失敗の理由で知らせる", async () => {
  f.db
    .insert(lessons)
    .values({ id: "big", ...fields, statement: "あ".repeat(400000), createdAt: 0, updatedAt: 0 })
    .run();
  seed("a", { closedAt: 10 });
  const complete = vi.spyOn(f.agent, "complete");
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect([
    complete.mock.calls.map(([p]) => p.purpose),
    candidates().map((row) => row.lessonId),
    (state() as { lastError: string }).lastError,
  ]).toEqual([["lesson_extract"], [null], "教訓が多すぎて、まとめる AI に渡せません"]);
});

it("改善の AI は呼び出すたびに全体の接続先と Ollama Cloud のモデルを使う", async () => {
  f.db
    .insert(settings)
    .values([
      { key: "default_agent", value: "claude" },
      { key: "default_api_provider", value: "ollama-cloud" },
      { key: "default_model", value: "deepseek-v4.1-flash:1214" },
    ])
    .onConflictDoNothing()
    .run();
  f.opened.sqlite.exec(
    "UPDATE settings SET value='\"claude\"' WHERE key='default_agent'; UPDATE settings SET value='\"ollama-cloud\"' WHERE key='default_api_provider'; UPDATE settings SET value='\"deepseek-v4.1-flash:1214\"' WHERE key='default_model'",
  );
  const complete = vi.spyOn(f.agent, "complete");
  seed("cloud", { closedAt: 10 });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(
    complete.mock.calls.map(([p]) => [p.purpose, p.agent, p.apiProvider, p.selectedModel]),
  ).toEqual([
    ["lesson_extract", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
    ["lesson_consolidate", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
    ["lesson_consolidate", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
  ]);

  setting("default_agent", "codex");
  complete.mockClear();
  seed("codex", { closedAt: 20 });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(
    complete.mock.calls.map(([p]) => [p.purpose, p.agent, p.apiProvider, p.selectedModel]),
  ).toEqual([
    ["lesson_extract", "codex", null, null],
    ["lesson_consolidate", "codex", null, null],
    ["lesson_consolidate", "codex", null, null],
  ]);
});
