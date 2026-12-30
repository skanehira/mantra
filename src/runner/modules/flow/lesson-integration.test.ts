import { completion } from "../../../test/completion";
import { eq } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { flowFixture } from "../../../test/fixture/flow-fixture";
import {
  conversationEvents,
  completionUsage,
  conversations,
  improvementLessons,
  improvementRetryItems,
  improvementRoundEvents,
  improvements,
  lessonCandidates,
  lessonFailures,
  lessons,
  lessonScans,
  settings,
  projects,
} from "../../../shared/db/schema";
import type { CompleteError, CompleteParams, Completion } from "../conversation/domain/agent-port";
import { ScriptedAgent } from "../conversation/adapter/scripted-agent";
import {
  installSessionMock,
  type SessionMock,
  type SessionMockInput,
  type SessionMockReply,
} from "../../../test/session-mock";
import { createHarnessSource } from "../settings/adapter/harness-source";
import { compressEventContent } from "../../../shared/conversation/event-storage";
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
const f = flowFixture({
  rules: [],
  fallback: [{ text: "完了" }, { end: "success" }],
  completions: [
    { purpose: "lesson_extract", match: "hold-one", text: "[]", hold: true },
    { purpose: "lesson_extract", match: "hold-two", text: "[]", hold: true },
    { purpose: "lesson_extract", match: "hold-three", text: "[]", hold: true },
    { purpose: "lesson_extract", match: "hold-four", text: "[]", hold: true },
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
  const { closedAt, ...rest } = options;
  const values =
    rest.kind === "thread"
      ? { ...options }
      : closedAt != null
        ? {
            ...rest,
            closedAt: null,
            stage: "done" as const,
            stageChangedAt: closedAt,
            stageManual: true,
          }
        : { ...options };
  f.db
    .insert(conversations)
    .values({ id, kind: "chat", projectId: "p", cwd: f.home, title: id, lastSeq: 3, ...values })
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
const failures = () =>
  f.db.select().from(lessonFailures).orderBy(lessonFailures.conversationId).all();
const roundEvents = () =>
  f.db
    .select()
    .from(improvementRoundEvents)
    .orderBy(improvementRoundEvents.at, improvementRoundEvents.id)
    .all();
const sortRound = <T extends { step: string; kind: string; refId: string | null }>(list: T[]) =>
  [...list].sort((a, b) =>
    `${a.step}:${a.kind}:${a.refId ?? ""}`.localeCompare(`${b.step}:${b.kind}:${b.refId ?? ""}`),
  );
const roundEventSummary = () =>
  sortRound(
    roundEvents().map(({ step, kind, refId, subject, detail, count, total }) => ({
      step,
      kind,
      refId,
      subject,
      detail,
      count,
      total,
    })),
  );
const reply = (data: unknown) => ok(completion(JSON.stringify(data)));
function nextFour(at: number) {
  const four = new Date(at);
  four.setHours(4, 0, 0, 0);
  if (four.getTime() <= at) four.setDate(four.getDate() + 1);
  return four.getTime();
}
const groupSize = 2;
const fullGroup = <T>(item: T) => Array.from({ length: groupSize }, () => item);
const proposal = {
  title: "設計の規約に索引を足す",
  body: "索引の確認を足す",
  commitType: "fix",
  changeType: "structural",
  loosensVerification: false,
  justification: null,
  edits: [{ path: "docs/rule.md", op: "create", content: "索引を確かめる\n" }],
};

function lessonDefaultReply(input: SessionMockInput): SessionMockReply {
  if (input.purpose === "improvement_group") {
    const ids = [
      ...new Set([...input.prompt.matchAll(/"id":"([^"]+)"/g)].map((match) => match[1]!)),
    ];
    return ok(completion(JSON.stringify(ids.map((id) => ({ op: "create", lessons: [id] })))));
  }
  if (input.purpose === "improvement_edits") return ok(completion(JSON.stringify(proposal)));
  if (input.purpose === "criteria_update") return ok(completion(JSON.stringify({ change: false })));
  return err({ kind: "execution", message: "台本にない呼び出しです。" });
}

let sessions: SessionMock;
beforeEach(() => {
  sessions = installSessionMock(f.agent, lessonDefaultReply);
});

async function close(id: string) {
  const base = "/conversations/" + id + "/release/";
  const reserved = await f.link.forward("POST", base + "reserve");
  expect(reserved.status).toBe(200);
  const kind = f.db
    .select({ kind: conversations.kind })
    .from(conversations)
    .where(eq(conversations.id, id))
    .get()?.kind;
  f.db
    .update(conversations)
    .set(
      kind === "thread"
        ? { closedAt: 1000 }
        : { stage: "done", stageChangedAt: 1000, stageManual: true },
    )
    .where(eq(conversations.id, id))
    .run();
  expect((await f.link.forward("POST", base + "complete", await reserved.json())).status).toBe(200);
  await f.runner.lessons.idle();
}

it("（US-089）閉じるたびに続きだけを読み、範囲内か直後の番の情報と会話の写しを保存する", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  seed("a", {}, "最初の発言");
  await close("a");
  f.db
    .update(conversations)
    .set({ stage: null, stageChangedAt: null, stageManual: false, lastSeq: 6, title: "新しい題名" })
    .run();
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
  expect(roundEvents()).toEqual([]);
});

it("（US-089）会話を閉じたときの教訓の抽出が成功して候補を保存すると、候補が 0 件でも improvement_state の知らせを出し、失敗したときは出さない", async () => {
  const complete = vi
    .spyOn(f.agent, "complete")
    .mockResolvedValueOnce(reply([candidate]))
    .mockResolvedValueOnce(reply([]));
  seed("a", { closedAt: 1 });
  f.notices.length = 0;
  await close("a");
  await f.waitNotice(() => f.notices.some((notice) => notice.kind === "improvement_state"));
  expect({
    notices: f.notices.filter((notice) => notice.kind === "improvement_state"),
    candidates: candidates().length,
  }).toEqual({ notices: [{ kind: "improvement_state" }], candidates: 1 });
  f.notices.length = 0;
  seed("b", { closedAt: 2 });
  await close("b");
  await f.waitNotice(() => f.notices.some((notice) => notice.kind === "improvement_state"));
  expect({
    notices: f.notices.filter((notice) => notice.kind === "improvement_state"),
    candidates: candidates().length,
    state: state(),
  }).toEqual({ notices: [{ kind: "improvement_state" }], candidates: 1, state: undefined });
  f.notices.length = 0;
  seed("c", { closedAt: 3 });
  complete
    .mockResolvedValueOnce(reply([{ ...candidate, seqFrom: 99 }]))
    .mockResolvedValueOnce(reply([{ ...candidate, seqFrom: 99 }]));
  await close("c");
  seed("d", { closedAt: 4 });
  complete.mockResolvedValueOnce(reply([]));
  await close("d");
  await f.waitNotice(() => f.notices.some((notice) => notice.kind === "improvement_state"));
  expect({
    notices: f.notices.filter((notice) => notice.kind === "improvement_state"),
    failures: failures().map((row) => row.conversationId),
  }).toEqual({ notices: [{ kind: "improvement_state" }], failures: ["c"] });
});

it("（US-089）閉じたときに番が動いていて番の終わりを待った会話も、抽出が成功すると improvement_state の知らせを出す", async () => {
  const { runtime, lessons } = f.runner;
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
    await runtime.start({ kind: "chat", projectId: "p", cwd: f.home, title: "質問" })
  )._unsafeUnwrap();
  (await runtime.send(id, { origin: "developer", text: "確認して", images: [] }))._unsafeUnwrap();
  await f.until(() => runtime.store.get(id)?.runState === "waiting_permission");
  const kind = f.db
    .select({ kind: conversations.kind })
    .from(conversations)
    .where(eq(conversations.id, id))
    .get()?.kind;
  f.db
    .update(conversations)
    .set(
      kind === "thread"
        ? { closedAt: 1000 }
        : { stage: "done", stageChangedAt: 1000, stageManual: true },
    )
    .where(eq(conversations.id, id))
    .run();
  f.notices.length = 0;
  lessons.conversationCompleted(id);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const extracts = () =>
    complete.mock.calls.filter(([params]) => params.purpose === "lesson_extract");
  expect(extracts()).toHaveLength(0);
  const request = runtime.store.events(id).find((event) => event.type === "permission_request")!;
  (await runtime.permission(id, request.payload.request_id, { behavior: "allow" }))._unsafeUnwrap();
  await f.until(() => runtime.store.get(id)?.runState === "idle");
  await lessons.idle();
  await f.waitNotice(() => f.notices.some((notice) => notice.kind === "improvement_state"));
  expect({
    calls: extracts().length,
    notices: f.notices.filter((notice) => notice.kind === "improvement_state"),
  }).toEqual({ calls: 1, notices: [{ kind: "improvement_state" }] });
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

it("（US-089）会話の AI が report_review_findings で知らせたレビュー役の指摘は会話の記録に残り、閉じたときの教訓の抽出で精査の問いと 1 件ずつの行が渡り、review_finding の候補になる", async () => {
  const { runtime, lessons } = f.runner;
  const finding = {
    severity: "high",
    category: "code-quality",
    file: "src/a.ts",
    line: 12,
    summary: "同じ形の箇所の走査が漏れている",
    impact: "同じ不具合が別の箇所に残る",
    evidence: "別の箇所に同じ条件が残っていた",
    fix_hint: { approach: "同じ形の箇所を全部確かめる", sites: ["src/b.ts:3"], risks: "ない" },
    origin: "scope",
  };
  runtime.options.agent = new ScriptedAgent({
    rules: [],
    fallback: [
      { tool: "mcp__mantra__report_review_findings", input: { findings: [finding] } },
      { text: "指摘を記録しました" },
      { end: "success" },
    ],
  });
  const expected = {
    ...candidate,
    kind: "review_finding",
    statement: "レビューでは同じ形の箇所を全部確かめる",
    appliesWhen: "同じ形の箇所がある変更をレビューするとき",
    firstFailedStage: "review",
    target: "harness",
    seqFrom: 1,
    seqTo: 5,
    note: "レビューで走査の漏れを指摘された",
  } as const;
  const originalComplete = f.agent.complete.bind(f.agent);
  const complete = vi
    .spyOn(f.agent, "complete")
    .mockImplementation(async (params) =>
      params.purpose === "lesson_extract" ? reply([expected]) : originalComplete(params),
    );
  const { conversationId: id } = (
    await runtime.start({ kind: "chat", projectId: "p", cwd: f.home, title: "レビュー" })
  )._unsafeUnwrap();
  (
    await runtime.send(id, { origin: "developer", text: "レビューして", images: [] })
  )._unsafeUnwrap();
  await f.until(() => runtime.store.events(id).some((event) => event.type === "turn_end"));
  const events = runtime.store.events(id);
  const use = events.find((event) => event.type === "tool_use")!;
  const result = events.find((event) => event.type === "tool_result")!;
  expect({
    name: (use.payload as { name: string }).name,
    input: (use.payload as { input: unknown }).input,
    isError: (result.payload as { is_error: boolean }).is_error,
  }).toEqual({
    name: "mcp__mantra__report_review_findings",
    input: { findings: [finding] },
    isError: false,
  });
  await close(id);
  const prompt = complete.mock.calls.find(([params]) => params.purpose === "lesson_extract")![0]
    .prompt;
  expect(prompt).toContain(
    "review_finding レビュー役の AI が返した指摘 (review_finding の行) のうち、繰り返し起きる原因を示すものはあるか (規約・手順・観点が無い、規約を守らなかった、規約が誤っている)。一度きりの誤りやレビュー役の誤りは拾わない",
  );
  expect(prompt.split("会話の本文\n").at(-1)).toBe(
    [
      "1 user_message レビューして",
      "2 review_finding high code-quality src/a.ts:12 summary: 同じ形の箇所の走査が漏れている — impact: 同じ不具合が別の箇所に残る — evidence: 別の箇所に同じ条件が残っていた — fix: 同じ形の箇所を全部確かめる — origin: scope",
      "4 assistant_text 指摘を記録しました",
    ].join("\n"),
  );
  const agent = (events.find((event) => event.type === "turn_end")!.payload as { agent: unknown })
    .agent;
  expect(candidates()).toEqual([
    {
      ...expected,
      id: expect.any(String),
      conversationId: id,
      projectId: "p",
      conversationTitle: "レビュー",
      conversationStartedAt: 1000000,
      occurredAt: 1000000,
      createdAt: 1000000,
      agent,
      lessonId: null,
      discardReason: null,
    },
  ]);
  await lessons.idle();
});

it("（US-089）本文を content_z に圧縮した失敗したツールの実行結果も教訓を拾う AI に渡る", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  const content = "テストが落ちた";
  f.db
    .insert(conversations)
    .values({
      id: "h",
      kind: "chat",
      projectId: "p",
      cwd: f.home,
      title: "h",
      lastSeq: 4,
    })
    .run();
  f.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: "h",
        seq: 1,
        type: "user_message",
        payload: { text: "レビューして", images: [], origin: "developer" },
        createdAt: 11,
      },
      {
        conversationId: "h",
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
        conversationId: "h",
        seq: 3,
        type: "tool_result",
        payload: {
          tool_use_id: "t1",
          is_error: true,
          lines: 1,
          truncated: false,
          bytes: Buffer.byteLength(content),
        },
        contentZ: compressEventContent(content),
        createdAt: 13,
      },
      {
        conversationId: "h",
        seq: 4,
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
        },
        createdAt: 14,
      },
    ])
    .run();
  await close("h");
  expect(complete.mock.calls.map(([p]) => p.prompt.split("会話の本文\n").at(-1))).toEqual([
    ["1 user_message レビューして", "3 tool_error Bash: テストが落ちた"].join("\n"),
  ]);
});

it("（US-089）mantra が会話に足した指示と、mantra が会話に送った発言が、教訓を拾う AI に渡る", async () => {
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
  expect(added).toContain("mcp__mantra__");
  expect(prompt.split("mantra が足した指示\n").at(-1)).toBe(
    `${added}\n会話の本文\n1 user_message s\n2 assistant_text 確認\n4 mantra_message worktree を作り直しました`,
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
      stage: "done",
      stageChangedAt: 1,
      stageManual: true,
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

it("（US-089）改善を止めているあいだは会話を閉じても列に足さず、拾う会話の件数を指定した手動の回だけが止めていたあいだの会話を拾う", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  setting("improvement_enabled", false);
  seed("closed-while-stopped", {}, "止めているあいだの会話");
  await close("closed-while-stopped");
  expect({ calls: complete.mock.calls.length, scans: scanned() }).toEqual({ calls: 0, scans: [] });
  seed("c2", { closedAt: 2000 }, "c2");
  seed("c3", { closedAt: 3000 }, "c3");
  expect(f.runner.lessons.manual()).toBe(false);
  expect(complete.mock.calls).toEqual([]);
  expect(f.runner.lessons.manual(1)).toBe(true);
  await f.runner.lessons.idle();
  expect(
    complete.mock.calls
      .filter(([params]) => params.purpose === "lesson_extract")
      .map(([params]) => /1 user_message (.+)/.exec(params.prompt)?.[1]),
  ).toEqual(["止めているあいだの会話"]);
  expect(scanned().map((row) => row.conversationId)).toEqual(["closed-while-stopped"]);
});

it("（US-089）手動の回に拾う会話の件数を指定すると、件数に数えた会話の候補だけをまとめ、以前からたまっている候補と改善案の対象の教訓は処理しない", async () => {
  f.git.init(f.home);
  f.db
    .insert(lessons)
    .values({ id: "L", projectId: "p", ...fields, createdAt: 1, updatedAt: 1 })
    .run();
  f.db
    .insert(lessonCandidates)
    .values([
      {
        id: "L-A",
        conversationId: "A",
        projectId: "p",
        conversationStartedAt: 1,
        conversationTitle: "A",
        seqFrom: 1,
        seqTo: 2,
        occurredAt: 10,
        ...fields,
        flagged: false,
        urgency: "normal",
        note: "索引がなかった",
        lessonId: "L",
        discardReason: null,
        createdAt: 10,
      },
      {
        id: "L-B",
        conversationId: "B",
        projectId: "p",
        conversationStartedAt: 1,
        conversationTitle: "B",
        seqFrom: 1,
        seqTo: 2,
        occurredAt: 20,
        ...fields,
        flagged: false,
        urgency: "normal",
        note: "索引がなかった",
        lessonId: "L",
        discardReason: null,
        createdAt: 20,
      },
      {
        id: "old-candidate",
        conversationId: "old",
        projectId: "p",
        conversationStartedAt: 1,
        conversationTitle: "old",
        seqFrom: 1,
        seqTo: 2,
        occurredAt: 5,
        ...fields,
        statement: "以前からたまっている候補",
        flagged: false,
        urgency: "normal",
        note: "以前",
        lessonId: null,
        discardReason: null,
        createdAt: 5,
      },
    ])
    .run();
  for (const [id, at, text] of [
    ["q1", 50, "hold-one"],
    ["q2", 60, "hold-two"],
    ["q3", 70, "hold-three"],
    ["q4", 80, "hold-four"],
    ["c1", 100, "c1"],
    ["c2", 200, "c2"],
  ] as const)
    seed(id, { closedAt: at }, text);
  const extractPrompts: string[] = [];
  const consolidationPrompts: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      extractPrompts.push(params.prompt);
      await complete(params);
      const id = /1 user_message (.+)/.exec(params.prompt)?.[1] ?? "";
      return reply([{ ...candidate, statement: `候補-${id}`, flagged: true }]);
    }
    if (params.purpose === "lesson_consolidate") {
      consolidationPrompts.push(params.prompt);
      const group = JSON.parse(params.prompt.split("\n候補\n")[1]!.split("\n既存の教訓\n")[0]!) as {
        id: string;
        statement: string;
      }[];
      return reply([
        {
          op: "create",
          ...fields,
          statement: group[0]!.statement,
          candidates: group.map((row) => row.id),
        },
      ]);
    }
    return complete(params);
  };
  for (const id of ["q1", "q2", "q3", "q4"]) f.runner.lessons.conversationCompleted(id);
  await vi.waitFor(() => expect(extractPrompts).toHaveLength(3), { interval: 1 });
  expect(f.runner.lessons.manual(1)).toBe(true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  f.runner.lessons.conversationCompleted("c2");
  for (const match of ["hold-one", "hold-two", "hold-three"]) f.agent.releaseCompletion(match);
  await vi.waitFor(
    () => expect(extractPrompts.some((prompt) => prompt.includes("hold-four"))).toBe(true),
    { interval: 1 },
  );
  f.agent.releaseCompletion("hold-four");
  await f.runner.lessons.idle();
  expect(extractPrompts.map((prompt) => /1 user_message (.+)/.exec(prompt)?.[1])).toEqual([
    "hold-one",
    "hold-two",
    "hold-three",
    "hold-four",
    "c1",
    "c2",
  ]);
  expect(
    consolidationPrompts.map((prompt) =>
      (
        JSON.parse(prompt.split("\n候補\n")[1]!.split("\n既存の教訓\n")[0]!) as {
          statement: string;
        }[]
      ).map((row) => row.statement),
    ),
  ).toEqual([["候補-c1"]]);
  const newLesson = f.db
    .select()
    .from(lessons)
    .all()
    .find((row) => row.statement === "候補-c1")!;
  const groupPrompts = sessions.calls
    .filter((call) => call.purpose === "improvement_group")
    .map((call) => call.prompt);
  expect(groupPrompts).toHaveLength(1);
  expect(groupPrompts[0]).toContain(`"id":"${newLesson.id}"`);
  expect(groupPrompts[0]).not.toContain('"id":"L"');
  const created = f.db.select().from(improvements).all();
  expect(created).toHaveLength(1);
  expect([created[0]!.commitType, created[0]!.changeType]).toEqual(["fix", "structural"]);
  expect(f.db.select().from(improvementLessons).all()).toEqual([
    { improvementId: created[0]!.id, lessonId: newLesson.id },
  ]);
  expect(
    candidates()
      .filter((row) => row.lessonId === null)
      .map((row) => row.conversationId)
      .sort(),
  ).toEqual(["c2", "old", "q1", "q2", "q3", "q4"]);
});

it("（US-089）やり直しの回は未読の会話と再試行待ちの会話を拾わず、まとめ残しの候補だけをまとめ、終えるとやり直しの対象を空にする", async () => {
  for (const [id, createdAt] of [
    ["C1", 10],
    ["C2", 20],
  ] as const)
    f.db
      .insert(lessonCandidates)
      .values({
        id,
        conversationId: "old",
        projectId: "p",
        conversationStartedAt: 1,
        conversationTitle: "old",
        seqFrom: 1,
        seqTo: 2,
        occurredAt: createdAt,
        ...fields,
        statement: `候補 ${id}`,
        flagged: false,
        urgency: "normal",
        note: "索引がなかった",
        lessonId: null,
        discardReason: null,
        createdAt,
      })
      .run();
  f.db.insert(improvementRetryItems).values({ kind: "candidate", refId: "C1" }).run();
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: 1000000,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: { candidates: 1, lessons: 0 },
  });
  seed("c1", { closedAt: 100 }, "未読の会話");
  seed("r1", { closedAt: 200 }, "再試行待ち");
  f.db
    .insert(lessonFailures)
    .values({
      conversationId: "r1",
      failures: 1,
      gaveUpAt: null,
      lastKind: "execution",
      lastDetail: "x",
      lastStopReason: null,
      lastOutputTokens: null,
      lastTextLength: null,
      lastAttempts: 1,
      lastDurationMs: 1,
      lastSeq: 3,
      lastFailedAt: 50,
    })
    .run();
  const extractPrompts: string[] = [];
  const consolidatePrompts: string[] = [];
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") extractPrompts.push(params.prompt);
    if (params.purpose === "lesson_consolidate") {
      consolidatePrompts.push(params.prompt);
      return reply([{ op: "discard", candidate: "C1", reason: "一度きり" }]);
    }
    return reply([]);
  };
  expect(f.runner.lessons.retryRound()).toBe("started");
  await f.runner.lessons.idle();
  expect(extractPrompts).toEqual([]);
  expect(scanned()).toEqual([]);
  expect(consolidatePrompts).toHaveLength(1);
  expect(consolidatePrompts[0]).toContain('"id":"C1"');
  expect(consolidatePrompts[0]).not.toContain('"id":"C2"');
  expect(
    candidates()
      .map((row) => [row.id, row.discardReason])
      .sort((a, b) => a[0]!.localeCompare(b[0]!)),
  ).toEqual([
    ["C1", "一度きり"],
    ["C2", null],
  ]);
  expect(f.db.select().from(improvementRetryItems).all()).toEqual([]);
  expect(state()).toEqual({
    lastStartedAt: 1000000,
    lastFinishedAt: 1000000,
    lastKind: "retry",
    lastFullStartedAt: 1000000,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: null,
  });
  expect(f.db.select().from(lessonFailures).all()).toHaveLength(1);
});

it("（US-089）記録依頼の 5 分後に急ぎの候補をまとめ、途中で増えた high で時計を延ばさない", async () => {
  setting("default_agent", "codex");
  f.git.init(f.home);
  const original = f.agent.complete.bind(f.agent);
  const calls: [string, string][] = [];
  f.agent.complete = async (p) => {
    calls.push([p.purpose, p.agent]);
    if (p.purpose === "lesson_extract") return original(p);
    return reply([{ op: "create", ...fields, candidates: candidates().map((item) => item.id) }]);
  };
  sessions.wrap((params, previous) => {
    calls.push([params.purpose, params.agent]);
    return previous(params);
  });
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
  expect(calls).toEqual([
    ["lesson_extract", "codex"],
    ["lesson_extract", "codex"],
    ["lesson_consolidate", "codex"],
    ["improvement_group", "codex"],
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
    retry: null,
  });
});

it("（US-089）回が手順を進めると、回の状態の進み具合がその手順の全件数と終えた件数で書き替わり、回を終えると消える", async () => {
  await f.restart({ lessonGroupSize: groupSize });
  sessions = installSessionMock(f.agent, lessonDefaultReply);
  f.git.init(f.home);
  const scope = { ...candidate, kind: "scope", flagged: true } as const;
  let proposalIndex = 0;
  const answers: Record<string, (p: { prompt: string }) => unknown> = {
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
  sessions.wrap(
    (params, previous) =>
      new Promise<SessionMockReply>((resolve) => {
        if (params.purpose !== "improvement_group" && params.purpose !== "improvement_edits")
          void Promise.resolve(previous(params)).then(resolve);
        else
          calls.push({
            purpose: params.purpose,
            release: () => resolve(reply(answers[params.purpose]!(params))),
          });
      }),
  );
  const reach = async (count: number, purpose?: string) => {
    await vi.waitFor(
      () => {
        expect(calls.length).toBeGreaterThanOrEqual(count);
        if (purpose) expect(calls[count - 1]!.purpose).toBe(purpose);
      },
      { interval: 1 },
    );
  };
  const progress = () => {
    const value = state() as { running: boolean; progress: unknown };
    return [value.running, value.progress];
  };
  seed("a", { closedAt: 1 });
  seed("b", { closedAt: 2 });
  f.runner.lessons.start();
  await reach(2, "lesson_extract");
  expect(progress()).toEqual([true, { step: "pick", done: 0, total: 2 }]);
  expect(roundEventSummary()).toEqual([
    {
      step: "pick",
      kind: "step_started",
      refId: null,
      subject: null,
      detail: null,
      count: null,
      total: 2,
    },
  ]);
  seed("c", { closedAt: 3 });
  f.runner.lessons.conversationCompleted("c");
  await reach(3, "lesson_extract");
  expect(progress()).toEqual([true, { step: "pick", done: 0, total: 2 }]);
  calls[0]!.release();
  await vi.waitFor(() => expect(scanned().map((row) => row.conversationId)).toContain("a"), {
    interval: 1,
  });
  await f.advanceTo(1005000);
  expect(progress()).toEqual([true, { step: "pick", done: 1, total: 3 }]);
  expect(roundEventSummary()).toEqual(
    sortRound([
      {
        step: "pick",
        kind: "picked",
        refId: "a",
        subject: "a",
        detail: null,
        count: 1,
        total: null,
      },
      {
        step: "pick",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 2,
      },
    ]),
  );
  calls[1]!.release();
  calls[2]!.release();
  await vi.waitFor(() => expect(scanned()).toHaveLength(3), { interval: 1 });
  await reach(4, "lesson_consolidate");
  expect(progress()).toEqual([true, { step: "summarize", done: 0, total: 2 }]);
  expect(roundEventSummary()).toEqual(
    sortRound([
      {
        step: "pick",
        kind: "picked",
        refId: "a",
        subject: "a",
        detail: null,
        count: 1,
        total: null,
      },
      {
        step: "pick",
        kind: "picked",
        refId: "b",
        subject: "b",
        detail: null,
        count: 2,
        total: null,
      },
      {
        step: "pick",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 2,
      },
      {
        step: "pick",
        kind: "step_finished",
        refId: null,
        subject: null,
        detail: null,
        count: 3,
        total: 3,
      },
      {
        step: "summarize",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 2,
      },
    ]),
  );
  seed("d", { closedAt: 4 });
  f.runner.lessons.conversationCompleted("d");
  await vi.waitFor(() => expect(scanned().map((row) => row.conversationId)).toContain("d"), {
    interval: 1,
  });
  calls[3]!.release();
  await reach(5, "lesson_consolidate");
  await f.advanceTo(1010000);
  expect(progress()).toEqual([true, { step: "summarize", done: 1, total: 2 }]);
  expect(
    roundEventSummary()
      .filter((row) => row.kind === "summarized")
      .map(({ step, kind, count, total }) => ({ step, kind, count, total })),
  ).toEqual([{ step: "summarize", kind: "summarized", count: 1, total: 2 }]);
  calls[4]!.release();
  await reach(6, "improvement_group");
  expect(progress()).toEqual([true, { step: "propose", done: 0, total: 2 }]);
  expect(
    roundEventSummary()
      .filter((row) => row.step === "summarize")
      .map(({ kind, count, total }) => ({ kind, count, total })),
  ).toEqual([
    { kind: "step_finished", count: 2, total: 2 },
    { kind: "step_started", count: null, total: 2 },
    { kind: "summarized", count: 1, total: 2 },
    { kind: "summarized", count: 1, total: 1 },
  ]);
  calls[5]!.release();
  await reach(7, "improvement_edits");
  calls[6]!.release();
  await vi.waitFor(
    () => expect(f.db.select().from(improvements).all().length).toBeGreaterThanOrEqual(1),
    { interval: 1 },
  );
  const createdImprovement = f.db.select().from(improvements).all()[0]!;
  await f.advanceTo(1015000);
  expect(progress()).toEqual([true, { step: "propose", done: 1, total: 2 }]);
  expect(
    roundEventSummary()
      .filter((row) => row.kind === "proposal_created")
      .map(({ refId, subject, count }) => ({ refId, subject, count })),
  ).toEqual([{ refId: createdImprovement.id, subject: proposal.title, count: 1 }]);
  await reach(8, "improvement_edits");
  calls[7]!.release();
  await f.runner.lessons.idle();
  expect(progress()).toEqual([false, null]);
  expect(roundEvents()).toEqual([]);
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
  f.db
    .insert(improvementRoundEvents)
    .values({
      id: "e1",
      roundStartedAt: 1,
      at: 2,
      step: "pick",
      kind: "picked",
      refId: "a",
      subject: "a",
      count: 1,
    })
    .run();
  f.runner.lessons.start();
  expect(state()).toEqual({ ...saved, running: false, progress: null, retry: null });
  expect(roundEvents()).toEqual([]);
});

function insertReadyLesson(
  id: string,
  updatedAt: number,
  extra: Partial<typeof lessons.$inferInsert> = {},
) {
  f.db
    .insert(lessons)
    .values({
      id,
      projectId: "p",
      ...fields,
      statement: `教訓 ${id}`,
      createdAt: 1,
      updatedAt,
      ...extra,
    })
    .run();
  for (const [conversation, occurredAt] of [
    ["A", 10],
    ["B", 20],
  ] as const)
    f.db
      .insert(lessonCandidates)
      .values({
        id: `${id}-${conversation}`,
        conversationId: `${id}-${conversation}`,
        projectId: "p",
        conversationStartedAt: 1,
        conversationTitle: conversation,
        seqFrom: 1,
        seqTo: 2,
        occurredAt,
        ...fields,
        statement: `教訓 ${id}`,
        flagged: false,
        urgency: "normal",
        note: "根拠",
        lessonId: id,
        discardReason: null,
        createdAt: occurredAt,
      })
      .run();
}
function insertPendingCandidate(
  id: string,
  createdAt: number,
  extra: Partial<typeof lessonCandidates.$inferInsert> = {},
) {
  f.db
    .insert(lessonCandidates)
    .values({
      id,
      conversationId: "old",
      projectId: "p",
      conversationStartedAt: 1,
      conversationTitle: "old",
      seqFrom: 1,
      seqTo: 2,
      occurredAt: createdAt,
      ...fields,
      statement: `候補 ${id}`,
      flagged: false,
      urgency: "normal",
      note: "根拠",
      lessonId: null,
      discardReason: null,
      createdAt,
      ...extra,
    })
    .run();
}
const retryRows = () =>
  f.db
    .select()
    .from(improvementRetryItems)
    .orderBy(improvementRetryItems.kind, improvementRetryItems.refId)
    .all();

it("（US-089）既存の教訓に候補を寄せたときは教訓の更新時刻を進め、起動時に止まった件数指定の手動の回は lastStartedAt 以降の候補と更新された教訓をやり直しの対象にする", async () => {
  insertReadyLesson("L-attach", 1, { dismissedAt: 30 });
  insertPendingCandidate("C-attach", 5);
  const original = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_consolidate")
      return reply([{ op: "attach", candidate: "C-attach", lesson: "L-attach" }]);
    return original(params);
  };
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(
    f.db
      .select({ updatedAt: lessons.updatedAt })
      .from(lessons)
      .where(eq(lessons.id, "L-attach"))
      .get(),
  ).toEqual({ updatedAt: 1000000 });
  f.db.update(lessons).set({ dismissedAt: null }).where(eq(lessons.id, "L-attach")).run();
  f.db.delete(improvementRetryItems).run();
  insertPendingCandidate("C-old", 1);
  insertPendingCandidate("C-new", 2000000);
  insertReadyLesson("L-old", 1);
  insertReadyLesson("L-new", 1000000);
  setting("improvement_round_pick_limit", true);
  setting("improvement_state", {
    lastStartedAt: 1000000,
    lastFinishedAt: null,
    lastKind: "manual",
    lastFullStartedAt: 1000000,
    running: true,
    lastError: null,
    progress: { step: "propose", done: 0, total: 1 },
    criteriaCheckedAt: null,
    retry: null,
  });
  f.runner.lessons.start();
  expect(retryRows()).toEqual([
    { kind: "candidate", refId: "C-new" },
    { kind: "lesson", refId: "L-attach" },
    { kind: "lesson", refId: "L-new" },
  ]);
  expect(state()).toMatchObject({
    running: false,
    lastKind: "manual",
    progress: null,
    retry: { candidates: 1, lessons: 2 },
  });
  expect(
    f.db.select().from(settings).where(eq(settings.key, "improvement_round_pick_limit")).get(),
  ).toBeUndefined();
});

it("（US-089）起動時に止まった急ぎの回は、high の未処理の候補と lastStartedAt 以降に更新された教訓と前のやり直しの対象をやり直しの対象にする", () => {
  insertReadyLesson("L-old", 1);
  insertReadyLesson("L-new", 1000000);
  insertPendingCandidate("C-high", 1, { urgency: "high" });
  insertPendingCandidate("C-normal", 2000000);
  insertPendingCandidate("PRIOR", 1);
  f.db
    .insert(improvementRetryItems)
    .values([
      { kind: "candidate", refId: "PRIOR" },
      { kind: "lesson", refId: "L-old" },
    ])
    .run();
  setting("improvement_state", {
    lastStartedAt: 1000000,
    lastFinishedAt: null,
    lastKind: "urgent",
    lastFullStartedAt: 1000000,
    running: true,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: { candidates: 1, lessons: 1 },
  });
  f.runner.lessons.start();
  expect(retryRows()).toEqual([
    { kind: "candidate", refId: "C-high" },
    { kind: "candidate", refId: "PRIOR" },
    { kind: "lesson", refId: "L-new" },
    { kind: "lesson", refId: "L-old" },
  ]);
  expect(state()).toMatchObject({
    running: false,
    lastKind: "urgent",
    retry: { candidates: 2, lessons: 2 },
  });
});

it("（US-089）起動時に止まったやり直しの回は、前のやり直しの対象と lastStartedAt 以降に更新された教訓をやり直しの対象にする", () => {
  insertReadyLesson("L-prior", 1);
  insertReadyLesson("L-new", 1000000);
  insertReadyLesson("L-old", 1);
  insertPendingCandidate("C-prior", 1);
  insertPendingCandidate("C-new", 2000000);
  f.db
    .insert(improvementRetryItems)
    .values([
      { kind: "candidate", refId: "C-prior" },
      { kind: "lesson", refId: "L-prior" },
    ])
    .run();
  setting("improvement_state", {
    lastStartedAt: 1000000,
    lastFinishedAt: null,
    lastKind: "retry",
    lastFullStartedAt: 1000000,
    running: true,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: { candidates: 1, lessons: 1 },
  });
  f.runner.lessons.start();
  expect(retryRows()).toEqual([
    { kind: "candidate", refId: "C-prior" },
    { kind: "lesson", refId: "L-new" },
    { kind: "lesson", refId: "L-prior" },
  ]);
  expect(state()).toMatchObject({
    running: false,
    lastKind: "retry",
    retry: { candidates: 1, lessons: 2 },
  });
});

it("ランナーの起動時に回が動いていなければ、失敗して終わった回のできごとを残す", () => {
  setting("improvement_state", {
    lastStartedAt: 1,
    criteriaCheckedAt: null,
    lastFinishedAt: 2,
    lastKind: "daily",
    lastFullStartedAt: 1,
    running: false,
    lastError: "改善案を作れませんでした。",
    progress: null,
  });
  const row = {
    id: "e1",
    roundStartedAt: 1,
    at: 2,
    step: "propose" as const,
    kind: "proposal_failed" as const,
    refId: null,
    subject: "最初の教訓",
    detail: "改善案を作れませんでした。",
    count: 1,
    total: null,
  };
  f.db.insert(improvementRoundEvents).values(row).run();
  f.runner.lessons.start();
  expect(roundEvents()).toEqual([row]);
});

it("回が失敗して終わると、回のできごとを残す", async () => {
  seed("a", { closedAt: 1 });
  vi.spyOn(f.runner.runtime.options.agent, "complete").mockImplementation(async (p) =>
    p.purpose === "lesson_extract"
      ? reply([candidate])
      : err({ kind: "execution", message: "壊れた" }),
  );
  f.runner.lessons.start();
  await f.runner.lessons.idle();
  expect((state() as { lastError: string | null }).lastError).toBe(
    "エージェントでの実行に失敗しました。",
  );
  expect(roundEvents().every((row) => row.roundStartedAt === 1000000)).toBe(true);
  expect(roundEventSummary()).toEqual(
    sortRound([
      {
        step: "pick",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 1,
      },
      {
        step: "pick",
        kind: "picked",
        refId: "a",
        subject: "a",
        detail: null,
        count: 1,
        total: null,
      },
      {
        step: "pick",
        kind: "step_finished",
        refId: null,
        subject: null,
        detail: null,
        count: 1,
        total: 1,
      },
      {
        step: "summarize",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 1,
      },
      {
        step: "summarize",
        kind: "summarize_failed",
        refId: null,
        subject: null,
        detail: "エージェントでの実行に失敗しました。",
        count: null,
        total: 1,
      },
      {
        step: "summarize",
        kind: "step_finished",
        refId: null,
        subject: null,
        detail: null,
        count: 1,
        total: 1,
      },
      {
        step: "propose",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 0,
      },
      {
        step: "propose",
        kind: "step_finished",
        refId: null,
        subject: null,
        detail: null,
        count: 0,
        total: 0,
      },
    ]),
  );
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
    retry: null,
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

it("抽出の失敗は位置を進めず、利用枠が尽きたら動いている呼び出しだけ終えて残りを飛ばし、次の回で読み直す", async () => {
  for (const id of ["a", "b", "c", "d"]) seed(id, { closedAt: id.charCodeAt(0) });
  const original = f.agent.complete.bind(f.agent);
  const release = deferred();
  const limited = vi.fn(async (params: CompleteParams) => {
    if (params.prompt.includes("1 user_message a")) {
      await release.promise;
      return reply([]);
    }
    if (params.prompt.includes("1 user_message b"))
      return err({ message: "利用枠がありません。\n詳細", kind: "usage_limit" as const });
    if (params.prompt.includes("1 user_message c")) {
      await release.promise;
      return reply([candidate]);
    }
    return reply([]);
  });
  f.runner.runtime.options.agent.complete = limited;
  f.runner.lessons.start();
  await vi.waitFor(() => expect(limited.mock.calls.length).toBe(3), { interval: 1 });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(limited.mock.calls.length).toBe(3);
  release.resolve();
  await f.runner.lessons.idle();
  expect(limited.mock.calls.length).toBe(3);
  expect(scanned().map((row) => row.conversationId)).toEqual(["a", "c"]);
  expect(f.db.select().from(lessonFailures).all()).toEqual([]);
  f.runner.runtime.options.agent.complete = original;
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(scanned().map((row) => row.conversationId)).toEqual(["a", "b", "c", "d"]);
  expect(
    candidates()
      .map((row) => row.conversationId)
      .sort(),
  ).toEqual(["b", "c", "d"]);
});

it("（US-089）利用枠切れで列が止まった後に会話が足されても、実行中の呼び出しが終わると列を捨てて回を終える", async () => {
  seed("a", { closedAt: 1 }, "枠切れ");
  seed("b", { closedAt: 2 }, "実行中");
  const bStarted = deferred();
  const releaseB = deferred();
  const complete = vi
    .spyOn(f.runner.runtime.options.agent, "complete")
    .mockImplementation(async (params) => {
      if (params.purpose !== "lesson_extract") return reply([]);
      if (params.prompt.includes("1 user_message 枠切れ"))
        return err({ message: "利用枠がありません。", kind: "usage_limit" as const });
      if (params.prompt.includes("1 user_message 実行中")) {
        bStarted.resolve();
        await releaseB.promise;
        return reply([candidate]);
      }
      return reply([]);
    });
  f.runner.lessons.manual();
  await bStarted.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  seed("c", { closedAt: 3 }, "あとから");
  f.runner.lessons.conversationCompleted("c");
  releaseB.resolve();
  await f.runner.lessons.idle();
  expect({
    calls: complete.mock.calls.map(([p]) => p.purpose),
    scanned: scanned().map((row) => row.conversationId),
    failures: failures(),
    state: state(),
  }).toEqual({
    calls: ["lesson_extract", "lesson_extract"],
    scanned: ["b"],
    failures: [],
    state: {
      lastKind: "manual",
      lastFullStartedAt: 1000000,
      lastStartedAt: 1000000,
      criteriaCheckedAt: null,
      lastFinishedAt: 1000000,
      lastError: "利用枠切れ",
      progress: null,
      running: false,
      retry: { candidates: 1, lessons: 0 },
    },
  });
});

it("ハーネスの目次はスキルとサブエージェントの説明、規約とプレイブックのパスだけを読む", () => {
  const root = join(f.home, "harness");
  for (const dir of [
    "skills/check",
    "skills/check/references/playbooks",
    "agents",
    "guidelines/core",
  ])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(
    join(root, "skills/check/SKILL.md"),
    "---\nname: 'check'\ndescription: >-\n  設計時に\n  確認する\nargument-hint: 対象\n---\n本文",
  );
  writeFileSync(
    join(root, "agents/watch.md"),
    "---\nname: watch\ndescription: '見張る'\n---\n本文",
  );
  writeFileSync(join(root, "guidelines/core/testing.md"), "本文");
  writeFileSync(join(root, "skills/check/references/playbooks/performance.md"), "本文");
  expect(createHarnessSource(root).readTableOfContents()).toBe(
    "check 設計時に 確認する\nwatch 見張る\nguidelines/core/testing.md\nskills/check/references/playbooks/performance.md",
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

it("進行中の抽出を回で二重に登録せず、形が合わなければ直前の出力と検証エラーだけを渡して 1 回だけ呼び直す", async () => {
  seed("a", { closedAt: 10 });
  const first = deferred();
  const release = deferred();
  const prompts: { prompt: string; purpose: string }[] = [];
  f.agent.complete = async (params) => {
    prompts.push({ prompt: params.prompt, purpose: params.purpose });
    first.resolve();
    await release.promise;
    return reply({ kind: "bad" });
  };
  f.runner.lessons.conversationCompleted("a");
  await first.promise;
  f.runner.lessons.manual();
  release.resolve();
  await f.runner.lessons.idle();
  const extract = prompts.filter((p) => p.purpose === "lesson_extract").map((p) => p.prompt);
  expect({
    count: extract.length,
    firstHasConversation: extract[0]!.includes("1 user_message a"),
    secondHasConversation: extract[1]!.includes("会話の本文"),
    secondHasShape: ["拾う問い", "出力", "直す先の分け方"].every((word) =>
      extract[1]!.includes(word),
    ),
    secondHasPrevious: extract[1]!.includes('直前の出力\n{"kind":"bad"}'),
    secondHasError: extract[1]!.includes("検証エラー\nJSON 配列がありません"),
    scans: scanned(),
    failure: f.db
      .select()
      .from(lessonFailures)
      .all()
      .map(({ conversationId, failures, gaveUpAt, lastKind, lastDetail, lastAttempts }) => ({
        conversationId,
        failures,
        gaveUpAt,
        lastKind,
        lastDetail,
        lastAttempts,
      })),
  }).toEqual({
    count: 2,
    firstHasConversation: true,
    secondHasConversation: false,
    secondHasShape: true,
    secondHasPrevious: true,
    secondHasError: true,
    scans: [],
    failure: [
      {
        conversationId: "a",
        failures: 1,
        gaveUpAt: null,
        lastKind: "parse",
        lastDetail: "JSON 配列がありません",
        lastAttempts: 2,
      },
    ],
  });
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
      retry: { candidates: 1, lessons: 0 },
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

it("抽出は会話 1 本で 15 分、集約は 10 分で中断し、失敗した会話と候補を次回に残す", async () => {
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
  await vi.waitFor(() => expect(scanned()).toHaveLength(1), { interval: 1 });
  await f.advanceTo(1899999);
  expect(times).toEqual([]);
  await f.advanceTo(1900000);
  await second.promise;
  await f.advanceTo(2499999);
  expect(times).toEqual([1900000]);
  await f.advanceTo(2500000);
  await f.runner.lessons.idle();
  expect({ times, scans: scanned(), pending: candidates().map((row) => row.lessonId) }).toEqual({
    times: [1900000, 2500000],
    scans: [{ conversationId: "b", throughSeq: 3, scannedAt: 1000000 }],
    pending: [null],
  });
  expect(state()).toEqual({
    lastStartedAt: 1000000,
    criteriaCheckedAt: null,
    lastFinishedAt: 2500000,
    lastFullStartedAt: 1000000,
    running: false,
    lastKind: "manual",
    lastError: "教訓の処理が 10 分以内に終わりませんでした。",
    progress: null,
    retry: { candidates: 1, lessons: 0 },
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("読み取り中に開き直して発言し、再び閉じても列に重ねて足さず、次の回で続きだけを拾う", async () => {
  seed("again", { closedAt: 1 });
  const started = deferred();
  const resume = deferred();
  const original = f.agent.complete.bind(f.agent);
  const active: string[] = [];
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") active.push(params.prompt.split("会話の本文\n")[1]!);
    started.resolve();
    await resume.promise;
    return original(params);
  };
  f.runner.lessons.conversationCompleted("again");
  await started.promise;
  f.db
    .update(conversations)
    .set({ stage: null, stageChangedAt: null, stageManual: false, lastSeq: 6 })
    .run();
  append("again", 3, "追加分");
  f.db.update(conversations).set({ stage: "done", stageChangedAt: 10, stageManual: true }).run();
  f.runner.lessons.conversationCompleted("again");
  resume.resolve();
  await f.runner.lessons.idle();
  expect({ active: [...active], through: scanned().map((row) => row.throughSeq) }).toEqual({
    active: ["1 user_message again\n2 assistant_text 確認"],
    through: [3],
  });
  f.runner.lessons.manual();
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
      if (event.type === "conversationCompleted") signals.push(event.conversationId);
    });
    const base = "/conversations/busy/release/";
    const reserved = await f.link.forward("POST", base + "reserve");
    const token = await reserved.json();
    f.db
      .update(conversations)
      .set({ stage: "done", stageChangedAt: 1000, stageManual: true })
      .run();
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
  f.db.update(conversations).set({ stage: "done", stageChangedAt: 1000, stageManual: true }).run();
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
    ]),
  ).toEqual([[3, 4, 12, 14, agent]]);
  expect(scanned()).toEqual([{ conversationId: "a", throughSeq: 5, scannedAt: 1000000 }]);
});

const limitReached = err({
  kind: "usage_limit",
  message: "help@example.com の利用枠切れ",
} as const);

it("毎日の回で急ぎの候補を拾った後に抽出の枠が切れたら、5 分後の急ぎの回は未読を拾わず急ぎの候補だけをまとめる", async () => {
  f.git.init(f.home);
  seed("a", { closedAt: 1 });
  seed("b", { closedAt: 2 });
  let limited = false;
  const purposes: string[] = [];
  const complete = vi
    .spyOn(f.runner.runtime.options.agent, "complete")
    .mockImplementation(async (p) => {
      purposes.push(p.purpose);
      if (p.purpose === "lesson_extract") {
        if (p.prompt.includes("1 user_message b") && !limited) {
          limited = true;
          return limitReached;
        }
        return reply([flagged]);
      }
      if (p.purpose === "lesson_consolidate")
        return reply([{ op: "create", ...fields, candidates: [candidates()[0]!.id] }]);
      return reply([]);
    });
  sessions.wrap((params, previous) => {
    purposes.push(params.purpose);
    return previous(params);
  });
  f.runner.lessons.start();
  await f.runner.lessons.idle();
  expect(scanned().map((row) => row.conversationId)).toEqual(["a"]);
  await f.advanceTo(1300000);
  await f.runner.lessons.idle();
  expect(purposes).toEqual([
    "lesson_extract",
    "lesson_extract",
    "lesson_consolidate",
    "improvement_group",
    "improvement_edits",
  ]);
  expect(scanned().map((row) => row.conversationId)).toEqual(["a"]);
  expect(state()).toEqual({
    lastKind: "urgent",
    lastFullStartedAt: 1000000,
    lastStartedAt: 1300000,
    criteriaCheckedAt: null,
    lastFinishedAt: 1300000,
    lastError: null,
    progress: null,
    running: false,
    retry: null,
  });
  complete.mockClear();
  f.db.update(improvements).set({ state: "rejected", rejectReason: "確認" }).run();
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(scanned().map((row) => row.conversationId)).toEqual(["a", "b"]);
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
    f.runner.lessons.conversationCompleted("late");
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
        retry: { candidates: result === "成功" ? 1 : 3, lessons: 0 },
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
    f.runner.lessons.conversationCompleted("a");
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

it("候補に余分な項目があれば、出力の形の指示と直前の出力と項目のパスとコードだけを渡して直させ、修正後の候補だけを保存する", async () => {
  seed("retry");
  const complete = vi
    .spyOn(f.agent, "complete")
    .mockResolvedValueOnce(reply([{ ...candidate, 返してはいけない項目: "本文" }]))
    .mockResolvedValueOnce(reply([flagged]));
  await close("retry");
  const prompts = complete.mock.calls.map(([p]) => p.prompt);
  expect({
    firstHasConversation: prompts[0]!.includes("会話の本文"),
    secondHasConversation: prompts[1]!.includes("会話の本文"),
    secondHasShape: ["拾う問い", "出力", "直す先の分け方"].every((word) =>
      prompts[1]!.includes(word),
    ),
    secondHasPrevious: prompts[1]!.includes("返してはいけない項目"),
    secondHasError: prompts[1]!.includes("検証エラー\n0 unrecognized_keys"),
    scanned: scanned(),
    flags: candidates().map((row) => row.flagged),
  }).toEqual({
    firstHasConversation: true,
    secondHasConversation: false,
    secondHasShape: true,
    secondHasPrevious: true,
    secondHasError: true,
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
      retry: { candidates: 2, lessons: 0 },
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

it("（US-089）会話から教訓を拾う呼び出しが会話 1 本の期限 15 分を過ぎると打ち切られ、失敗として記録されて、次の毎日の回で再試行される", async () => {
  seed("a", { closedAt: 1 });
  let calls = 0;
  let abortedAt: number | undefined;
  const original = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      calls++;
      if (calls === 1)
        return new Promise((resolve) =>
          params.signal!.addEventListener("abort", () => {
            abortedAt = f.runner.runtime.options.clock.now();
            resolve(reply([]));
          }),
        );
      return reply([candidate]);
    }
    if (params.purpose === "lesson_consolidate")
      return reply([{ op: "create", ...fields, candidates: candidates().map((item) => item.id) }]);
    return original(params);
  };
  f.runner.lessons.manual();
  await vi.waitFor(() => expect(calls).toBe(1), { interval: 1 });
  await f.advanceTo(1899999);
  expect(abortedAt).toBeUndefined();
  expect(failures()).toEqual([]);
  await f.advanceTo(1900000);
  await f.runner.lessons.idle();
  expect(abortedAt).toBe(1900000);
  expect(failures()).toEqual([
    {
      conversationId: "a",
      failures: 1,
      gaveUpAt: null,
      lastKind: "timeout",
      lastDetail: "会話 1 本の抽出が 15 分以内に終わりませんでした。",
      lastStopReason: null,
      lastOutputTokens: null,
      lastTextLength: null,
      lastAttempts: 1,
      lastDurationMs: 900000,
      lastSeq: 3,
      lastFailedAt: 1900000,
    },
  ]);
  expect(scanned()).toEqual([]);
  expect(state()).toEqual({
    lastStartedAt: 1000000,
    criteriaCheckedAt: null,
    lastFinishedAt: 1900000,
    lastFullStartedAt: 1000000,
    running: false,
    lastKind: "manual",
    lastError: null,
    progress: null,
    retry: null,
  });
  f.runner.lessons.start();
  const four = nextFour(1900000);
  await f.advanceTo(four);
  await f.runner.lessons.idle();
  expect(calls).toBe(2);
  expect(scanned()).toEqual([{ conversationId: "a", throughSeq: 3, scannedAt: four }]);
  expect(failures()).toEqual([]);
  expect(candidates().map((row) => row.conversationId)).toEqual(["a"]);
});

it("（US-089）会話から教訓を拾う 1 回目の呼び出しが形式に合わないとき、2 回目の呼び出しは 15 分の残りの時間で打ち切られる", async () => {
  seed("a", { closedAt: 1 });
  const bad = [{ ...candidate, kind: "unknown" }];
  let calls = 0;
  let abortAt: number | undefined;
  const firstStarted = deferred();
  const releaseFirst = deferred();
  f.agent.complete = async (params) => {
    if (params.purpose !== "lesson_extract") return reply([]);
    calls++;
    if (calls === 1) {
      firstStarted.resolve();
      await releaseFirst.promise;
      return reply(bad);
    }
    return new Promise((resolve) =>
      params.signal!.addEventListener("abort", () => {
        abortAt = f.runner.runtime.options.clock.now();
        resolve(reply(bad));
      }),
    );
  };
  f.runner.lessons.manual();
  await firstStarted.promise;
  await f.advanceTo(1600000);
  releaseFirst.resolve();
  await vi.waitFor(() => expect(calls).toBe(2), { interval: 1 });
  await f.advanceTo(1899999);
  expect(abortAt).toBeUndefined();
  await f.advanceTo(1900000);
  await f.runner.lessons.idle();
  expect(abortAt).toBe(1900000);
  expect(calls).toBe(2);
  expect(
    failures().map(({ lastKind, lastAttempts, lastStopReason }) => ({
      lastKind,
      lastAttempts,
      lastStopReason,
    })),
  ).toEqual([{ lastKind: "timeout", lastAttempts: 2, lastStopReason: null }]);
});

it("15 分の期限ちょうどに 1 回目の形が崩れた出力が返ったときは 2 回目を呼ばず、1 回目の失敗の種類で記録する", async () => {
  seed("a", { closedAt: 1 });
  let calls = 0;
  let release!: () => void;
  f.agent.complete = async (params) => {
    if (params.purpose !== "lesson_extract") return reply([]);
    calls++;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return reply([{ ...candidate, kind: "unknown" }]);
  };
  f.runner.lessons.manual();
  await vi.waitFor(() => expect(calls).toBe(1), { interval: 1 });
  f.setTime(1900000);
  release();
  await f.runner.lessons.idle();
  expect(calls).toBe(1);
  expect(
    failures().map(({ lastKind, lastAttempts, lastDetail }) => ({
      lastKind,
      lastAttempts,
      lastDetail,
    })),
  ).toEqual([{ lastKind: "schema", lastAttempts: 1, lastDetail: "0.kind invalid_value" }]);
});

it("（US-089）会話から教訓を拾う呼び出しが失敗として記録されたときは、失敗の種類・終了理由・検証に落ちた項目とコード・出力トークン数・試行回数がログと失敗の記録に残り、AI が返した本文と値は残らない", async () => {
  f.git.commit(f.appRepository, "基準を消す", { "docs/improvement-criteria.md": null });
  seed("a", { closedAt: 1 });
  const text = JSON.stringify([
    { ...candidate, kind: "SECRET-KIND-VALUE", note: "SECRET-NOTE-VALUE" },
  ]);
  f.agent.complete = async (params) => {
    if (params.purpose !== "lesson_extract") return reply([]);
    return ok({ ...completion(text, 10, 123), model: "m" });
  };
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(failures()).toEqual([
    {
      conversationId: "a",
      failures: 1,
      gaveUpAt: null,
      lastKind: "schema",
      lastDetail: "0.kind invalid_value",
      lastStopReason: "stop",
      lastOutputTokens: 123,
      lastTextLength: Array.from(text).length,
      lastAttempts: 2,
      lastDurationMs: 0,
      lastSeq: 3,
      lastFailedAt: 1000000,
    },
  ]);
  const entries = f.logs
    .map(
      (line) =>
        JSON.parse(line) as { component: string; message: string; conversation_id?: string },
    )
    .filter((entry) => entry.component === "runner.lessons");
  expect(entries.map((entry) => [entry.conversation_id, entry.message])).toEqual([
    [
      "a",
      `教訓の抽出に失敗しました。kind=schema detail=0.kind invalid_value stopReason=stop outputTokens=123 textLength=${Array.from(text).length} attempts=1 durationMs=0`,
    ],
    [
      "a",
      `教訓の抽出に失敗しました。kind=schema detail=0.kind invalid_value stopReason=stop outputTokens=123 textLength=${Array.from(text).length} attempts=2 durationMs=0`,
    ],
  ]);
  expect(JSON.stringify(failures())).not.toContain("SECRET");
  expect(JSON.stringify(f.logs)).not.toContain("SECRET");
  expect(
    roundEvents()
      .filter((event) => event.kind === "pick_failed")
      .map((event) => event.detail),
  ).toEqual(["教訓の形を読み取れませんでした (0.kind invalid_value)。"]);
});

it("（US-089）拾う AI の出力が途中で切れているときは、同じ会話で 2 回目を呼ばずに失敗として記録し、次の毎日の回で再試行する", async () => {
  seed("a", { closedAt: 1 });
  const cut = '[{"kind":"scope"';
  let calls = 0;
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      calls++;
      if (calls === 1) return ok({ ...completion(cut, 0, 77), finishReason: "length" as const });
      return reply([]);
    }
    return reply([]);
  };
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(calls).toBe(1);
  expect(failures()).toEqual([
    {
      conversationId: "a",
      failures: 1,
      gaveUpAt: null,
      lastKind: "truncated",
      lastDetail: "末尾で切れた",
      lastStopReason: "length",
      lastOutputTokens: 77,
      lastTextLength: Array.from(cut).length,
      lastAttempts: 1,
      lastDurationMs: 0,
      lastSeq: 3,
      lastFailedAt: 1000000,
    },
  ]);
  f.runner.lessons.start();
  const four = nextFour(1000000);
  await f.advanceTo(four);
  await f.runner.lessons.idle();
  expect(calls).toBe(2);
  expect(scanned()).toEqual([{ conversationId: "a", throughSeq: 3, scannedAt: four }]);
  expect(failures()).toEqual([]);
});

it("（US-089）同じ会話から教訓を拾う処理が初回を含めて 3 回失敗すると、その会話は自動で拾わなくなり、失敗の回数と最後の失敗の理由を残す", async () => {
  seed("a", { closedAt: 1 });
  const cut = '[{"kind"';
  let calls = 0;
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      calls++;
      return ok({ ...completion(cut, 0, 5), finishReason: "length" as const });
    }
    return reply([]);
  };
  f.runner.lessons.start();
  await f.runner.lessons.idle();
  const four = nextFour(1000000);
  await f.advanceTo(four);
  await f.runner.lessons.idle();
  await f.advanceTo(four + 86400000);
  await f.runner.lessons.idle();
  expect(calls).toBe(3);
  expect(failures()).toEqual([
    {
      conversationId: "a",
      failures: 3,
      gaveUpAt: four + 86400000,
      lastKind: "truncated",
      lastDetail: "末尾で切れた",
      lastStopReason: "length",
      lastOutputTokens: 5,
      lastTextLength: Array.from(cut).length,
      lastAttempts: 1,
      lastDurationMs: 0,
      lastSeq: 3,
      lastFailedAt: four + 86400000,
    },
  ]);
  await f.advanceTo(four + 2 * 86400000);
  await f.runner.lessons.idle();
  expect(calls).toBe(3);
  expect(scanned()).toEqual([]);
});

it("（US-089）見送りにした会話に新しい記録が足されて閉じると、その会話はもう 1 回だけ拾われる", async () => {
  seed("a", { closedAt: 1 });
  f.db
    .insert(lessonFailures)
    .values({
      conversationId: "a",
      failures: 3,
      gaveUpAt: 1,
      lastKind: "truncated",
      lastDetail: "末尾で切れた",
      lastStopReason: "length",
      lastOutputTokens: 5,
      lastTextLength: 7,
      lastAttempts: 1,
      lastDurationMs: 0,
      lastSeq: 3,
      lastFailedAt: 1,
    })
    .run();
  append("a", 3, "追加分");
  f.db
    .update(conversations)
    .set({ lastSeq: 6, stage: null, stageChangedAt: null, stageManual: false })
    .run();
  const cut = '[{"kind"';
  const complete = vi
    .spyOn(f.agent, "complete")
    .mockResolvedValue(ok({ ...completion(cut, 0, 3), finishReason: "length" as const }));
  await close("a");
  expect(complete.mock.calls.map(([p]) => p.purpose)).toEqual(["lesson_extract"]);
  expect(failures()).toEqual([
    {
      conversationId: "a",
      failures: 4,
      gaveUpAt: 1,
      lastKind: "truncated",
      lastDetail: "末尾で切れた",
      lastStopReason: "length",
      lastOutputTokens: 3,
      lastTextLength: Array.from(cut).length,
      lastAttempts: 1,
      lastDurationMs: 0,
      lastSeq: 6,
      lastFailedAt: 1000000,
    },
  ]);
  f.runner.lessons.conversationCompleted("a");
  await f.runner.lessons.idle();
  expect(complete.mock.calls.map(([p]) => p.purpose)).toEqual(["lesson_extract"]);
});

it("（US-089）再試行待ちの会話は、会話を閉じた直後と急ぎの回と手動の回では拾わず、次の毎日の回に 1 回だけ再試行待ちの列から拾われる", async () => {
  seed("a", { closedAt: 1 });
  const cut = '[{"kind"';
  let aCalls = 0;
  const original = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      if (params.prompt.includes("1 user_message a")) {
        aCalls++;
        if (aCalls === 1) return ok({ ...completion(cut, 0, 1), finishReason: "length" as const });
        return reply([]);
      }
      return reply([{ ...candidate, flagged: true, target: "none" }]);
    }
    if (params.purpose === "lesson_consolidate") {
      const ids = candidates().map((item) => item.id);
      return reply(
        ids.length ? [{ op: "create", ...fields, target: "none", candidates: ids }] : [],
      );
    }
    return original(params);
  };
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(aCalls).toBe(1);
  expect(failures()[0]!.lastKind).toBe("truncated");
  f.runner.lessons.conversationCompleted("a");
  await f.runner.lessons.idle();
  expect(aCalls).toBe(1);
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(aCalls).toBe(1);
  seed("b", {}, "急ぎ");
  await close("b");
  await f.advanceTo(1300000);
  await f.runner.lessons.idle();
  expect(aCalls).toBe(1);
  expect(state()).toEqual({
    lastKind: "urgent",
    lastFullStartedAt: 1000000,
    lastStartedAt: 1300000,
    criteriaCheckedAt: null,
    lastFinishedAt: 1300000,
    lastError: null,
    progress: null,
    running: false,
    retry: null,
  });
  f.runner.lessons.start();
  const four = nextFour(1300000);
  await f.advanceTo(four);
  await f.runner.lessons.idle();
  expect(aCalls).toBe(2);
  expect(scanned().map((row) => row.conversationId)).toEqual(["a", "b"]);
  expect(failures()).toEqual([]);
});

it("（US-089）失敗の記録がある会話に新しい記録が足されたときは、閉じた合図が無くても未読として拾う", async () => {
  seed("a", { closedAt: 1 });
  const prompts: string[] = [];
  let fail = true;
  const cut = '[{"kind"';
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose !== "lesson_extract") return complete(params);
    prompts.push(params.prompt);
    if (fail) return ok({ ...completion(cut, 0, 5), finishReason: "length" as const });
    return reply([{ ...candidate, seqFrom: 4, seqTo: 6 }]);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(failures().map((row) => [row.failures, row.lastSeq])).toEqual([[1, 3]]);
  append("a", 3, "追加分");
  f.db.update(conversations).set({ lastSeq: 6 }).run();
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(prompts).toHaveLength(2);
  expect(prompts[1]!.split("会話の本文\n").at(-1)).toBe(
    "1 user_message a\n2 assistant_text 確認\n4 user_message 追加分\n5 assistant_text 確認",
  );
  expect(failures().map((row) => [row.failures, row.lastSeq])).toEqual([[2, 6]]);
  fail = false;
  f.runner.lessons.start();
  const four = nextFour(1000000);
  await f.advanceTo(four);
  await f.runner.lessons.idle();
  expect(scanned()).toEqual([{ conversationId: "a", throughSeq: 6, scannedAt: four }]);
  expect(failures()).toEqual([]);
});

it("（US-089）急ぎの回は、読んでいない会話の抽出が終わるのを待たずに、急ぎの候補だけをまとめて改善案を作る", async () => {
  f.git.init(f.home);
  seed("slow", { closedAt: 1 });
  seed("fast", { closedAt: 2 });
  const releaseSlow = deferred();
  const original = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      if (params.prompt.includes("1 user_message slow")) {
        await releaseSlow.promise;
        return reply([]);
      }
      return reply([flagged]);
    }
    if (params.purpose === "lesson_consolidate")
      return reply([{ op: "create", ...fields, candidates: candidates().map((item) => item.id) }]);
    return original(params);
  };
  f.runner.lessons.conversationCompleted("slow");
  f.runner.lessons.conversationCompleted("fast");
  await vi.waitFor(() => expect(candidates()).toHaveLength(1), { interval: 1 });
  expect(f.db.select().from(improvements).all()).toEqual([]);
  await f.advanceTo(1300000);
  await vi.waitFor(
    () => {
      expect(f.db.select().from(improvements).all()).toHaveLength(1);
      expect((state() as { lastKind: string; running: boolean }).lastKind).toBe("urgent");
      expect((state() as { running: boolean }).running).toBe(false);
    },
    { interval: 1 },
  );
  releaseSlow.resolve();
  await f.runner.lessons.idle();
  expect(f.db.select().from(improvements).all()).toHaveLength(1);
  expect(failures()).toEqual([]);
});

it("（US-089）未読の会話が 4 件あるとき、教訓を拾う呼び出しは同時に 3 件まで始まり、4 件目は 1 件終わってから始まる", async () => {
  for (const [id, text] of [
    ["a", "hold-one"],
    ["b", "hold-two"],
    ["c", "hold-three"],
    ["d", "hold-four"],
  ] as const)
    seed(id, { closedAt: id.charCodeAt(0) }, text);
  const complete = vi.spyOn(f.agent, "complete");
  f.runner.lessons.manual();
  await vi.waitFor(() => expect(complete.mock.calls.length).toBe(3), { interval: 1 });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(complete.mock.calls.map(([p]) => /1 user_message (hold-\w+)/.exec(p.prompt)?.[1])).toEqual(
    ["hold-one", "hold-two", "hold-three"],
  );
  expect(scanned()).toEqual([]);
  f.agent.releaseCompletion("hold-one");
  await vi.waitFor(() => expect(complete.mock.calls.length).toBe(4), { interval: 1 });
  expect(complete.mock.calls[3]![0].prompt).toContain("1 user_message hold-four");
  expect(scanned().map((row) => row.conversationId)).toEqual(["a"]);
  for (const match of ["hold-two", "hold-three", "hold-four"]) f.agent.releaseCompletion(match);
  await f.runner.lessons.idle();
  expect(
    scanned()
      .map((row) => row.conversationId)
      .sort(),
  ).toEqual(["a", "b", "c", "d"]);
});

it("（US-089）会話から教訓を拾う呼び出しが要求を拒否されたときは、再試行せずに見送りにし、失敗の記録に理由を残す", async () => {
  seed("a", { closedAt: 1 });
  let calls = 0;
  vi.spyOn(f.runner.runtime.options.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "lesson_extract") {
      calls++;
      return err({ message: "要求が拒否されました。", kind: "request_rejected" as const });
    }
    return reply([]);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(calls).toBe(1);
  expect(failures()).toEqual([
    {
      conversationId: "a",
      failures: 1,
      gaveUpAt: 1000000,
      lastKind: "request_rejected",
      lastDetail: "要求が拒否されました。",
      lastStopReason: null,
      lastOutputTokens: null,
      lastTextLength: null,
      lastAttempts: 1,
      lastDurationMs: 0,
      lastSeq: 3,
      lastFailedAt: 1000000,
    },
  ]);
  f.runner.lessons.start();
  await f.advanceTo(nextFour(1000000));
  await f.runner.lessons.idle();
  expect(calls).toBe(1);
});

const pickFailureCases: [string, () => Result<Completion, CompleteError>, string][] = [
  [
    "接続の失敗",
    () => err({ kind: "connection", message: "届かない" }),
    "エージェントに接続できませんでした。",
  ],
  [
    "要求の拒否",
    () => err({ kind: "request_rejected", message: "断られた" }),
    "エージェントが要求を拒否しました。",
  ],
  [
    "実行の失敗",
    () => err({ kind: "execution", message: "壊れた" }),
    "エージェントでの実行に失敗しました。",
  ],
  [
    "出力の形が合わない",
    () => ok(completion("形が違う")),
    "教訓の形を読み取れませんでした (JSON 配列がありません)。",
  ],
];

it.each(pickFailureCases)(
  "会話から教訓を拾えなかったときは、%s の決まった文を回のできごとに残す",
  async (_label, respond, detail) => {
    f.git.commit(f.appRepository, "基準を消す", { "docs/improvement-criteria.md": null });
    seed("a", { closedAt: 1 });
    vi.spyOn(f.runner.runtime.options.agent, "complete").mockImplementation(async () => respond());
    f.runner.lessons.start();
    await f.runner.lessons.idle();
    expect(
      roundEvents()
        .filter((event) => event.kind === "pick_failed")
        .map(({ step, refId, subject, detail: reason, count, total }) => ({
          step,
          refId,
          subject,
          reason,
          count,
          total,
        })),
    ).toEqual([
      { step: "pick", refId: "a", subject: "a", reason: detail, count: null, total: null },
    ]);
  },
);

it("（US-089）会話から教訓を拾えなかったときは、形式に違反した候補の診断の値を回のできごとの detail に残す", async () => {
  f.git.commit(f.appRepository, "基準を消す", { "docs/improvement-criteria.md": null });
  seed("a", { closedAt: 1 });
  const { appliesWhen, ...rest } = candidate;
  const text = JSON.stringify([{ ...rest, applies_when: appliesWhen }]);
  f.agent.complete = async (params) => {
    if (params.purpose !== "lesson_extract") return reply([]);
    return ok(completion(text));
  };
  f.runner.lessons.start();
  await f.runner.lessons.idle();
  expect(
    roundEvents()
      .filter((event) => event.kind === "pick_failed")
      .map((event) => event.detail),
  ).toEqual(["教訓の形を読み取れませんでした (0.appliesWhen invalid_type, 0 unrecognized_keys)。"]);
});
