import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  toolResultContent,
} from "../../../../shared/db/test-helpers";
import { and, asc, eq, sql } from "drizzle-orm";
import { questions } from "../../../../shared/db/schema";
import { awaitingDecision } from "../../../../shared/conversation/sqlite-question";
import { testEnvironment } from "../../../../test/directories";
import { startRunnerApp } from "../../../app";
import { ScriptedAgent } from "../../conversation/adapter/scripted-agent";

const commit = "この変更をコミットしてよいですか? (認証の修正の続きです)";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(rule: unknown) {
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
    rules: [rule as never],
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
  return {
    agent,
    runner,
    database,
    start: async (message: string) =>
      (
        await runner.runtime.start({
          projectId: "p",
          cwd: root,
          kind: "chat",
          title: "会話",
          message,
        })
      )._unsafeUnwrap().conversationId,
    awaiting: (id: string) =>
      database.db
        .select({
          id: questions.id,
          seq: questions.seq,
          kind: questions.kind,
          text: questions.text,
        })
        .from(questions)
        .where(and(eq(questions.conversationId, id), awaitingDecision()))
        .orderBy(asc(questions.seq), sql`${questions}.rowid`)
        .all(),
    allQuestions: (id: string) =>
      database.db
        .select({
          id: questions.id,
          seq: questions.seq,
          kind: questions.kind,
          text: questions.text,
          answered: questions.answered,
        })
        .from(questions)
        .where(eq(questions.conversationId, id))
        .orderBy(asc(questions.seq), sql`${questions}.rowid`)
        .all(),
  };
}

const ask = (questionsInput: unknown[]) => ({
  tool: "mcp__mantra__ask_developer",
  tool_use_id: "ask",
  input: { questions: questionsInput },
});

it("（US-073）AI が質問ツールで選択肢のある質問を渡すと、会話は回答待ちになり、一覧の判断待ちと通知に出る。答えると判断待ちから外れる", async () => {
  const f = await fixture({
    match: "^尋ねて",
    steps: [
      { text: "認証の修正を終えました。" },
      ask([
        {
          text: commit,
          options: [
            { label: "コミットする", description: "変更を保存する", recommended: true },
            { label: "まだしない", description: "変更を残す" },
          ],
        },
        { text: "push してよいですか?" },
      ]),
      { text: "回答を受け取りました。" },
      { end: "success" },
    ],
  });

  const id = await f.start("尋ねて");
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("waiting_answer"));
  const event = f.runner.runtime.store.events(id).find((item) => item.type === "question");
  if (event?.type !== "question") throw new Error("質問の記録がありません");
  expect(event.payload.questions).toEqual([
    {
      question: commit,
      header: "",
      options: [
        { label: "コミットする", description: "変更を保存する", recommended: true },
        { label: "まだしない", description: "変更を残す" },
      ],
      multi_select: false,
    },
    { question: "push してよいですか?", header: "", options: [], multi_select: false },
  ]);
  expect(f.awaiting(id)).toEqual([
    { id: `${id}:${event.seq}:0`, seq: event.seq, kind: "choice", text: commit },
    { id: `${id}:${event.seq}:1`, seq: event.seq, kind: "choice", text: "push してよいですか?" },
  ]);

  const answered = await f.runner.runtime.answer(id, event.payload.request_id, {
    "0": { choices: ["コミットする"], text: null },
  });
  expect(answered.isOk()).toBe(true);
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("idle"));
  expect(f.awaiting(id)).toEqual([]);
  expect(f.allQuestions(id).map((row) => row.answered)).toEqual([true, true]);
  const result = f.runner.runtime.store
    .events(id)
    .find((item) => item.type === "tool_result" && item.payload.tool_use_id === "ask");
  if (result?.type !== "tool_result") throw new Error("結果の記録がありません");
  expect(result.payload).toMatchObject({ is_error: false, question_answer: true });
  expect(toolResultContent(f.database.sqlite, id, result.seq)).toBe(
    "開発者の回答:\nQ: この変更をコミットしてよいですか? (認証の修正の続きです)\nA: コミットする\n\nQ: push してよいですか?\nA: (開発者は答えなかった)",
  );
});

it("（US-016）AI が選択肢の無い質問を渡すと、入力欄だけで答えられ、まとめて送ると回答が 1 通で AI に届く", async () => {
  const f = await fixture({
    match: "^尋ねて",
    steps: [
      ask([{ text: "理由を教えてください。" }]),
      { text: "回答を受け取りました。" },
      { end: "success" },
    ],
  });

  const id = await f.start("尋ねて");
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("waiting_answer"));
  const event = f.runner.runtime.store.events(id).find((item) => item.type === "question");
  if (event?.type !== "question") throw new Error("質問の記録がありません");
  expect(event.payload.questions).toEqual([
    { question: "理由を教えてください。", header: "", options: [], multi_select: false },
  ]);

  const answered = await f.runner.runtime.answer(id, event.payload.request_id, {
    "0": { choices: [], text: "在庫から引くためです" },
  });
  expect(answered.isOk()).toBe(true);
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("idle"));
  const result = f.runner.runtime.store
    .events(id)
    .find((item) => item.type === "tool_result" && item.payload.tool_use_id === "ask");
  if (result?.type !== "tool_result") throw new Error("結果の記録がありません");
  expect(result.payload).toMatchObject({ is_error: false, question_answer: true });
  expect(toolResultContent(f.database.sqlite, id, result.seq)).toBe(
    "開発者の回答:\nQ: 理由を教えてください。\nA: 在庫から引くためです",
  );
});

it("（US-073）質問を渡すツールが断った呼び出しの質問は、質問の一覧に加わらない", async () => {
  const f = await fixture({
    match: "^尋ねて",
    steps: [
      ask(Array.from({ length: 21 }, () => ({ text: "問い" }))),
      { text: "渡せませんでした。" },
      { end: "success" },
    ],
  });

  const id = await f.start("尋ねて");
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("idle"));
  expect(f.allQuestions(id)).toEqual([]);
  expect(f.runner.runtime.store.events(id).some((item) => item.type === "question")).toBe(false);
  const result = f.runner.runtime.store
    .events(id)
    .find((item) => item.type === "tool_result" && item.payload.tool_use_id === "ask");
  if (result?.type !== "tool_result") throw new Error("結果の記録がありません");
  expect(result.payload).toMatchObject({ is_error: true });
  expect(result.payload.question_answer).toBeUndefined();
  expect(toolResultContent(f.database.sqlite, id, result.seq)).toBe(
    "questions には 1〜20 件の質問を入れてください。",
  );
});

it("回答を待っている質問があるあいだの ask_developer の呼び出しは断り、質問は 1 件だけ記録される", async () => {
  const f = await fixture({
    match: "^尋ねて",
    steps: [ask([{ text: commit }]), { text: "回答を受け取りました。" }, { end: "success" }],
  });

  const id = await f.start("尋ねて");
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("waiting_answer"));
  const tool = f.runner.runtime.tools.all("chat").find(({ name }) => name === "ask_developer")!;
  expect(
    await tool.handler(
      { questions: [{ text: "別の質問" }] },
      { conversationId: id, projectId: "p" },
    ),
  ).toEqual({
    text: "回答を待っている質問があります。答えてから渡し直してください",
    isError: true,
  });
  expect(f.allQuestions(id)).toHaveLength(1);

  const event = f.runner.runtime.store.events(id).find((item) => item.type === "question");
  if (event?.type !== "question") throw new Error("質問の記録がありません");
  await f.runner.runtime.answer(id, event.payload.request_id, {
    "0": { choices: [], text: "はい" },
  });
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("idle"));
});

it("（US-073）スレッドの AI が質問ツールで渡した質問は、スレッドの会話に記録され、答えるとスレッドの AI に戻る", async () => {
  const f = await fixture({
    match: "^スレッドで尋ねて",
    steps: [
      ask([
        {
          text: "このまま進めてよいですか?",
          options: [
            { label: "進める", description: "続ける", recommended: true },
            { label: "止める", description: "止まる" },
          ],
        },
      ]),
      { text: "回答を受け取りました。" },
      { end: "success" },
    ],
  });
  const chat = await f.start("相談");
  await vi.waitFor(() => expect(f.runner.runtime.store.get(chat)?.runState).toBe("idle"));
  const thread = (
    await f.runner.runtime.fork(chat, { title: "スレッド", kind: "thread" })
  )._unsafeUnwrap().conversationId;
  (
    await f.runner.runtime.send(thread, {
      text: "スレッドで尋ねて",
      images: [],
      origin: "developer",
    })
  )._unsafeUnwrap();
  await vi.waitFor(() =>
    expect(f.runner.runtime.store.get(thread)?.runState).toBe("waiting_answer"),
  );
  const event = f.runner.runtime.store.events(thread).find((item) => item.type === "question");
  if (event?.type !== "question") throw new Error("質問の記録がありません");
  expect(f.awaiting(thread)).toEqual([
    {
      id: `${thread}:${event.seq}:0`,
      seq: event.seq,
      kind: "choice",
      text: "このまま進めてよいですか?",
    },
  ]);

  const answered = await f.runner.runtime.answer(thread, event.payload.request_id, {
    "0": { choices: ["進める"], text: null },
  });
  expect(answered.isOk()).toBe(true);
  await vi.waitFor(() => expect(f.runner.runtime.store.get(thread)?.runState).toBe("idle"));
  expect(f.awaiting(thread)).toEqual([]);
  const result = f.runner.runtime.store
    .events(thread)
    .find((item) => item.type === "tool_result" && item.payload.tool_use_id === "ask");
  if (result?.type !== "tool_result") throw new Error("結果の記録がありません");
  expect(result.payload).toMatchObject({ is_error: false, question_answer: true });
  expect(toolResultContent(f.database.sqlite, thread, result.seq)).toBe(
    "開発者の回答:\nQ: このまま進めてよいですか?\nA: 進める",
  );
});

it("割り込みで回答待ちの質問を解くと、ask_developer はエラーの結果を返す", async () => {
  const f = await fixture({
    match: "^尋ねて",
    steps: [ask([{ text: commit }]), { text: "続けます。" }, { end: "success" }],
  });

  const id = await f.start("尋ねて");
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("waiting_answer"));
  await f.runner.runtime.stop(id);
  await vi.waitFor(() => expect(f.runner.runtime.store.get(id)?.runState).toBe("stopped"));
  const result = f.runner.runtime.store
    .events(id)
    .find((item) => item.type === "tool_result" && item.payload.tool_use_id === "ask");
  if (result?.type !== "tool_result") throw new Error("結果の記録がありません");
  expect(result.payload).toMatchObject({ is_error: true });
  expect(result.payload.question_answer).toBeUndefined();
  expect(toolResultContent(f.database.sqlite, id, result.seq)).toBe("開発者が割り込んだ");
});
