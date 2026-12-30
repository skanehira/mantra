import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  toolResultContent,
} from "../../../../shared/db/test-helpers";
import { hashImageBytes } from "../../../../shared/images/store";
import type { AgentScript } from "../../../../shared/agent-script";
import type { AppToolResult } from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import { ScriptedAgent } from "./scripted-agent";
import { SqliteConversationStore } from "./sqlite-conversation-store";
import { createImageStore } from "./image-store";
import { registerAskTool } from "../../recap/adapter/ask-tool";
import { ConversationRuntime } from "../usecase/runtime";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=",
  "base64",
);
const png2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

class TestClock implements Clock {
  time = 1000;
  private timers = new Map<number, { at: number; callback: () => void | Promise<void> }>();
  private seq = 0;
  now = () => this.time;
  setTimeout(callback: () => void | Promise<void>, ms: number): () => void {
    const id = ++this.seq;
    this.timers.set(id, { at: this.time + ms, callback });
    return () => {
      this.timers.delete(id);
    };
  }
}

function fixture(script: AgentScript) {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  const store = new SqliteConversationStore(database.sqlite, database.directories.state);
  const agent = new ScriptedAgent(script);
  const clock = new TestClock();
  const ids = (() => {
    let n = 0;
    return () => `id-${++n}`;
  })();
  const uuids = (() => {
    let n = 0;
    return () => `session-${++n}`;
  })();
  const runtime = new ConversationRuntime({
    store,
    agent,
    images: createImageStore(database.sqlite),
    clock,
    id: ids,
    uuid: uuids,
    log: () => {},
    notice: () => {},
  });
  const askOutputs: AppToolResult[] = [];
  registerAskTool(
    {
      register: (tool, kinds) =>
        runtime.tools.register(
          {
            ...tool,
            handler: async (input, context) => {
              const result = await tool.handler(input, context);
              askOutputs.push(result);
              return result;
            },
          },
          kinds,
        ),
    },
    {
      ask: (conversationId, questions) => runtime.askDeveloper(conversationId, questions),
    },
  );
  cleanups.push(async () => {
    await runtime.shutdown();
    database.close();
    removeTempHome(home);
  });
  const saveImage = (conversationId: string, imageId: string, bytes = png) => {
    const hash = hashImageBytes(bytes);
    database.sqlite
      .prepare(
        "INSERT OR IGNORE INTO image_blobs (hash, media_type, bytes, data) VALUES (?, 'image/png', ?, ?)",
      )
      .run(hash, bytes.length, bytes);
    database.sqlite
      .prepare(
        "INSERT INTO conversation_images (conversation_id, image_id, blob_hash, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(conversationId, imageId, hash, 1000);
  };
  const savePending = (conversationId: string, questionSeq: number, answers: unknown) => {
    database.sqlite
      .prepare(
        "INSERT INTO pending_answers (conversation_id,question_seq,answers,updated_at,revision) VALUES (?,?,?,?,0) ON CONFLICT(conversation_id,question_seq) DO UPDATE SET answers=excluded.answers,updated_at=excluded.updated_at",
      )
      .run(conversationId, questionSeq, JSON.stringify(answers), 1000);
  };
  const start = async (message: string) =>
    (
      await runtime.start({ projectId: "p", kind: "chat", title: "会話", cwd: home, message })
    )._unsafeUnwrap().conversationId;
  const questionOf = (id: string) => {
    const event = runtime.store.events(id).find((item) => item.type === "question");
    if (event?.type !== "question") throw new Error("質問の記録がありません");
    return event;
  };
  const pendingRow = (id: string, questionSeq: number) =>
    database.sqlite
      .prepare("SELECT answers FROM pending_answers WHERE conversation_id=? AND question_seq=?")
      .get(id, questionSeq) as { answers: string } | undefined;
  const answered = (id: string) =>
    database.sqlite
      .prepare("SELECT answered FROM questions WHERE conversation_id=? AND seq=?")
      .get(id, questionOf(id).seq) as { answered: number };
  return {
    database,
    store,
    agent,
    runtime,
    askOutputs,
    saveImage,
    savePending,
    start,
    questionOf,
    pendingRow,
    answered,
  };
}

const askDeveloperRule = {
  match: "^尋ねて",
  steps: [
    {
      tool: "mcp__mantra__ask_developer",
      tool_use_id: "ask",
      input: { questions: [{ text: "画像を見て決めてください" }] },
      images: [{ media_type: "image/png", data: png.toString("base64") }],
    },
    { text: "続けます。" },
    { end: "success" },
  ],
};

describe("回答の画像", () => {
  it("ask_developer の質問は source を持ち、画像だけの回答は (画像 1 枚) として回答の記録とツールの戻りに渡し、ツールの結果の画像は記録しない", async () => {
    const f = fixture({ rules: [askDeveloperRule], fallback: [{ end: "success" }] });
    const id = await f.start("尋ねて");
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("waiting_answer"));
    const question = f.questionOf(id);
    expect(question.payload).toMatchObject({ source: "ask_developer" });

    f.saveImage(id, "img-a");
    const answers = { "0": { choices: [], text: null, images: ["img-a"] } };
    f.savePending(id, question.seq, answers);
    const result = await f.runtime.answer(
      id,
      question.payload.request_id,
      answers,
      undefined,
      question.seq,
    );
    expect(result._unsafeUnwrap()).toEqual({ result: "answered", seq: expect.any(Number) });
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("idle"));

    const events = f.store.events(id);
    const toolResult = events.find(
      (event) => event.type === "tool_result" && event.payload.tool_use_id === "ask",
    );
    if (toolResult?.type !== "tool_result") throw new Error("結果の記録がありません");
    expect({
      answer: events.find((event) => event.type === "answer")?.payload,
      toolResult: toolResult.payload,
      content: toolResultContent(f.database.sqlite, id, toolResult.seq),
      askOutput: f.askOutputs.at(-1),
      pending: f.pendingRow(id, question.seq),
      answered: f.answered(id),
    }).toEqual({
      answer: {
        request_id: question.payload.request_id,
        answers,
        as_message: false,
      },
      toolResult: {
        tool_use_id: "ask",
        is_error: false,
        lines: 3,
        truncated: false,
        question_answer: true,
        bytes: expect.any(Number),
      },
      content: "開発者の回答:\nQ: 画像を見て決めてください\nA: (画像 1 枚)",
      askOutput: {
        text: "開発者の回答:\nQ: 画像を見て決めてください\nA: (画像 1 枚)",
        isError: false,
        content: [
          {
            type: "text",
            text: "開発者の回答:\nQ: 画像を見て決めてください\nA: (画像 1 枚)",
          },
          { type: "image", mediaType: "image/png", data: png },
        ],
      },
      pending: undefined,
      answered: { answered: 1 },
    });
  });

  it("2 問の ask_developer の質問では、それぞれの質問の答えの文の直後にその質問の画像を並べて返す", async () => {
    const f = fixture({
      rules: [
        {
          match: "^尋ねて",
          steps: [
            {
              tool: "mcp__mantra__ask_developer",
              tool_use_id: "ask",
              input: { questions: [{ text: "1 つ目" }, { text: "2 つ目" }] },
            },
            { end: "success" },
          ],
        },
      ],
      fallback: [{ end: "success" }],
    });
    const id = await f.start("尋ねて");
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("waiting_answer"));
    const question = f.questionOf(id);

    f.saveImage(id, "img-a", png);
    f.saveImage(id, "img-b", png2);
    const answers = {
      "0": { choices: [], text: null, images: ["img-a"] },
      "1": { choices: [], text: null, images: ["img-b"] },
    };
    f.savePending(id, question.seq, answers);
    const result = await f.runtime.answer(
      id,
      question.payload.request_id,
      answers,
      undefined,
      question.seq,
    );
    expect(result._unsafeUnwrap()).toEqual({ result: "answered", seq: expect.any(Number) });
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("idle"));

    expect(f.askOutputs.at(-1)).toEqual({
      text: "開発者の回答:\nQ: 1 つ目\nA: (画像 1 枚)\n\nQ: 2 つ目\nA: (画像 1 枚)",
      isError: false,
      content: [
        { type: "text", text: "開発者の回答:\nQ: 1 つ目\nA: (画像 1 枚)" },
        { type: "image", mediaType: "image/png", data: png },
        { type: "text", text: "\nQ: 2 つ目\nA: (画像 1 枚)" },
        { type: "image", mediaType: "image/png", data: png2 },
      ],
    });
  });

  it("質問の出どころが ask_developer でない質問に画像を添えた回答は invalid_input で断り、記録しない", async () => {
    const f = fixture({
      rules: [
        {
          match: "^尋ねて",
          steps: [
            {
              ask: [{ question: "Q", header: "", options: [], multi_select: false }],
            },
            { end: "success" },
          ],
        },
      ],
      fallback: [{ end: "success" }],
    });
    const id = await f.start("尋ねて");
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("waiting_answer"));
    const question = f.questionOf(id);
    expect(question.payload.source).toBeUndefined();
    const answers = { "0": { choices: [], text: null, images: ["img-a"] } };
    f.savePending(id, question.seq, answers);
    const result = await f.runtime.answer(
      id,
      question.payload.request_id,
      answers,
      undefined,
      question.seq,
    );
    expect(result._unsafeUnwrapErr()).toEqual({
      code: "invalid_input",
      message: "この質問には画像を添えられません",
    });
    expect({
      answer: f.store.events(id).some((event) => event.type === "answer"),
      pending: f.pendingRow(id, question.seq)?.answers,
      answered: f.answered(id),
    }).toEqual({ answer: false, pending: JSON.stringify(answers), answered: { answered: 0 } });
  });

  it("回答の画像が見つからないときは送らず invalid_input で断り、送る前の回答と質問を残す", async () => {
    const f = fixture({
      rules: [
        {
          match: "^尋ねて",
          steps: [
            {
              tool: "mcp__mantra__ask_developer",
              tool_use_id: "ask",
              input: { questions: [{ text: "Q" }] },
            },
            { end: "success" },
          ],
        },
      ],
      fallback: [{ end: "success" }],
    });
    const id = await f.start("尋ねて");
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("waiting_answer"));
    const question = f.questionOf(id);
    const missing = { "0": { choices: [], text: null, images: ["missing"] } };
    f.savePending(id, question.seq, missing);
    const failed = await f.runtime.answer(
      id,
      question.payload.request_id,
      missing,
      undefined,
      question.seq,
    );
    expect(failed._unsafeUnwrapErr()).toEqual({
      code: "invalid_input",
      message: "画像が見つかりません。貼り直してください",
    });
    expect({
      pending: f.pendingRow(id, question.seq)?.answers,
      answered: f.answered(id),
      runState: f.store.get(id)?.runState,
      answer: f.store.events(id).some((event) => event.type === "answer"),
    }).toEqual({
      pending: JSON.stringify(missing),
      answered: { answered: 0 },
      runState: "waiting_answer",
      answer: false,
    });

    f.saveImage(id, "img-a");
    const fixed = { "0": { choices: [], text: null, images: ["img-a"] } };
    f.savePending(id, question.seq, fixed);
    expect(
      (
        await f.runtime.answer(id, question.payload.request_id, fixed, undefined, question.seq)
      ).isOk(),
    ).toBe(true);
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("idle"));
  });

  it("待ちが消えた質問への画像付き回答は answer_text の発言に画像を付け、画像だけの回答を文にする", async () => {
    const f = fixture({
      rules: [
        {
          match: "^尋ねて",
          steps: [
            {
              tool: "mcp__mantra__ask_developer",
              tool_use_id: "ask",
              input: { questions: [{ text: "Q" }] },
            },
            { hold: true },
          ],
        },
      ],
      fallback: [{ end: "success" }],
    });
    const id = await f.start("尋ねて");
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("waiting_answer"));
    const question = f.questionOf(id);
    f.saveImage(id, "img-a");
    const answers = { "0": { choices: [], text: null, images: ["img-a"] } };
    f.savePending(id, question.seq, answers);
    await f.runtime.stop(id);
    await vi.waitFor(() => expect(f.store.get(id)?.runState).toBe("stopped"));
    const result = await f.runtime.answer(
      id,
      question.payload.request_id,
      answers,
      undefined,
      question.seq,
    );
    expect(result._unsafeUnwrap()).toEqual({ result: "delivered", seq: expect.any(Number) });
    await vi.waitFor(() =>
      expect(
        f.store
          .events(id)
          .some((event) => event.type === "user_message" && event.payload.origin === "answer_text"),
      ).toBe(true),
    );
    expect({
      answer: f.store.events(id).find((event) => event.type === "answer")?.payload,
      message: f.store
        .events(id)
        .find((event) => event.type === "user_message" && event.payload.origin === "answer_text")
        ?.payload,
      sent: f.agent.sent.at(-1),
    }).toEqual({
      answer: { request_id: question.payload.request_id, answers, as_message: true },
      message: {
        text: "Q: Q\nA: (画像 1 枚)",
        images: [{ path: `images/${id}/img-a.png`, media_type: "image/png" }],
        origin: "answer_text",
        client_ids: [],
        queued_ids: [],
        client_receipts: [],
      },
      sent: { sessionId: expect.any(String), text: "Q: Q\nA: (画像 1 枚)" },
    });
    expect(f.agent.opened.at(-1)?.context.conversationId).toBe(id);
  });
});
