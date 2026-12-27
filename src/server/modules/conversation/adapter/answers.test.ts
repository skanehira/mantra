import { ok, type Result } from "neverthrow";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { createConversationRepository } from "./repository";
import type { ConversationDependencies, ConversationError } from "../domain/ports";
import { saveAnswers, sendAnswers } from "../usecase/answers";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture(source?: "ask_developer", questions = 1, secret?: number[]) {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  cleanups.push(() => {
    database.close();
    removeTempHome(home);
  });
  const sqlite = database.sqlite;
  sqlite
    .prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('p','test',?,'main','w')",
    )
    .run(home);
  sqlite
    .prepare(
      "INSERT INTO conversations (id,project_id,kind,title,cwd) VALUES ('c','p','chat','題名',?)",
    )
    .run(home);
  const payload = {
    request_id: "req",
    questions: Array.from({ length: questions }, (_, index) => ({
      question: `質問${index + 1}`,
      header: "",
      options: [],
      multi_select: false,
    })),
    ...(source ? { source } : {}),
    ...(secret ? { secret } : {}),
  };
  sqlite
    .prepare(
      "INSERT INTO conversation_events (conversation_id,seq,type,payload,created_at) VALUES ('c',1,'question',?,0)",
    )
    .run(JSON.stringify(payload));
  for (let index = 0; index < questions; index++)
    sqlite
      .prepare(
        "INSERT INTO questions (id,conversation_id,seq,kind,text,answered) VALUES (?, 'c', 1, 'choice', ?, 0)",
      )
      .run(`c:1:${index}`, `質問${index + 1}`);
  sqlite.prepare("UPDATE conversations SET last_seq=1 WHERE id='c'").run();
  const calls: { method: string; path: string; input: unknown }[] = [];
  let response: { status: number; body: unknown } = { status: 202, body: { result: "answered" } };
  const deps: ConversationDependencies = {
    repository: createConversationRepository(sqlite),
    runner: {
      call: async (
        method: string,
        path: string,
        input?: unknown,
      ): Promise<Result<{ status: number; body: unknown }, ConversationError>> => {
        calls.push({ method, path, input });
        return ok(response);
      },
    },
    images: {
      save: async () => ok({ mediaType: "image/png", bytes: 0 }),
      read: () => ok({ mediaType: "image/png", data: new Uint8Array() }),
    },
    id: () => "id",
    now: () => 1000,
    changed: () => {},
    reopened: () => {},
  };
  return {
    deps,
    calls,
    sqlite,
    setResponse: (next: { status: number; body: unknown }) => {
      response = next;
    },
    pending: () => deps.repository.pendingAnswers("c"),
  };
}

const imageNotAllowed = {
  code: "invalid_input",
  message: "この質問には画像を添えられません",
};

describe("回答の保存と送信", () => {
  it("質問の出どころが ask_developer でない回答に画像があれば保存せず 400 invalid_input で断る", () => {
    const f = fixture();
    const result = saveAnswers(
      "c",
      { questionSeq: 1, answers: { "0": { choices: [], text: "文", images: ["img"] } } },
      f.deps,
    );
    expect(result._unsafeUnwrapErr()).toEqual(imageNotAllowed);
    expect(f.pending()).toBeNull();
  });

  it("ask_developer の質問なら画像の識別子を保存する", () => {
    const f = fixture("ask_developer");
    const answers = { "0": { choices: [], text: "文", images: ["img-a", "img-b"] } };
    const result = saveAnswers("c", { questionSeq: 1, answers }, f.deps);
    expect(result._unsafeUnwrap()).toEqual({ pendingAnswers: { questionSeq: 1, answers } });
    expect(f.pending()?.answers).toEqual(answers);
  });

  it("保存済みの回答に画像があっても、ask_developer でない質問の送信は断り、送る前の回答を残す", async () => {
    const f = fixture();
    f.deps.repository.saveAnswers(
      "c",
      { questionSeq: 1, answers: { "0": { choices: [], text: "文", images: ["img"] } } },
      1000,
    );
    const result = await sendAnswers("c", { confirmUnanswered: false }, f.deps);
    expect(result._unsafeUnwrapErr()).toEqual(imageNotAllowed);
    expect(f.calls).toEqual([]);
    expect(f.pending()?.answers).toEqual({
      "0": { choices: [], text: "文", images: ["img"] },
    });
  });

  it("画像だけの回答も答えとして数え、ask_developer の質問では画像を渡して送る", async () => {
    const f = fixture("ask_developer");
    const answers = { "0": { choices: [], text: null, images: ["img-a"] } };
    saveAnswers("c", { questionSeq: 1, answers }, f.deps);
    const result = await sendAnswers("c", { confirmUnanswered: false }, f.deps);
    expect(result._unsafeUnwrap()).toEqual({ status: 202, body: { result: "answered" } });
    expect(f.calls).toEqual([
      {
        method: "POST",
        path: "/conversations/c/answers",
        input: {
          request_id: "req",
          question_seq: 1,
          answers,
        },
      },
    ]);
  });

  it("画像だけの回答をした質問があっても、答えていない質問が残っていれば送らない", async () => {
    const f = fixture("ask_developer", 2);
    saveAnswers(
      "c",
      { questionSeq: 1, answers: { "0": { choices: [], text: null, images: ["img-a"] } } },
      f.deps,
    );
    const result = await sendAnswers("c", { confirmUnanswered: false }, f.deps);
    expect(result._unsafeUnwrapErr()).toEqual({
      code: "unanswered_questions",
      message: "答えていない質問があります。確認してから送ってください。",
    });
    expect(f.calls).toEqual([]);
  });

  it("確認付きの送信で画像の並びが変わっていれば 409 answers_changed を返す", async () => {
    const f = fixture("ask_developer");
    const answers = { "0": { choices: [], text: "文", images: ["img-a", "img-b"] } };
    saveAnswers("c", { questionSeq: 1, answers }, f.deps);
    const result = await sendAnswers(
      "c",
      {
        questionSeq: 1,
        confirmUnanswered: true,
        confirmedAnswers: { "0": { choices: [], text: "文", images: ["img-b", "img-a"] } },
      },
      f.deps,
    );
    expect(result._unsafeUnwrapErr()).toEqual({
      code: "answers_changed",
      message: "回答が変わりました。内容を確認してからもう一度送ってください。",
    });
    expect(f.calls).toEqual([]);
  });

  it("確認付きの送信で質問の出どころが ask_developer でない回答に画像があれば invalid_input で断る", async () => {
    const f = fixture();
    f.deps.repository.saveAnswers(
      "c",
      { questionSeq: 1, answers: { "0": { choices: [], text: "文" } } },
      1000,
    );
    const result = await sendAnswers(
      "c",
      {
        questionSeq: 1,
        confirmUnanswered: true,
        confirmedAnswers: { "0": { choices: [], text: "文", images: ["img"] } },
      },
      f.deps,
    );
    expect(result._unsafeUnwrapErr()).toEqual(imageNotAllowed);
    expect(f.calls).toEqual([]);
  });

  it("同じ回答を 2 回送っても 1 回だけ受け付け、2 回目は conflict を返す", async () => {
    const f = fixture("ask_developer");
    const answers = { "0": { choices: [], text: null, images: ["img-a"] } };
    saveAnswers("c", { questionSeq: 1, answers }, f.deps);
    let received = 0;
    f.deps.runner.call = async () => {
      received += 1;
      f.sqlite
        .prepare("DELETE FROM pending_answers WHERE conversation_id='c' AND question_seq=1")
        .run();
      f.sqlite.prepare("UPDATE questions SET answered=1 WHERE conversation_id='c' AND seq=1").run();
      return ok({ status: 202, body: { result: "answered" } });
    };
    const first = await sendAnswers("c", { confirmUnanswered: false }, f.deps);
    const second = await sendAnswers("c", { confirmUnanswered: false }, f.deps);
    expect({
      first: first._unsafeUnwrap(),
      second: second._unsafeUnwrapErr(),
      received,
      pending: f.pending(),
    }).toEqual({
      first: { status: 202, body: { result: "answered" } },
      second: {
        code: "conflict",
        message: "回答する質問が変わりました。読み直してください。",
      },
      received: 1,
      pending: null,
    });
  });

  it("1 問の質問を確定で送るとき、保存した回答の写しが違えば送らず answers_changed を返し、合えば送る", async () => {
    const f = fixture();
    const saved = { "0": { choices: ["A"], text: null } };
    saveAnswers("c", { questionSeq: 1, answers: saved }, f.deps);
    const changed = await sendAnswers(
      "c",
      {
        questionSeq: 1,
        confirmUnanswered: true,
        confirmedAnswers: { "0": { choices: ["B"], text: null } },
      },
      f.deps,
    );
    expect(changed._unsafeUnwrapErr()).toEqual({
      code: "answers_changed",
      message: "回答が変わりました。内容を確認してからもう一度送ってください。",
    });
    expect(f.calls).toEqual([]);
    expect(f.pending()?.answers).toEqual(saved);
    const sent = await sendAnswers(
      "c",
      { questionSeq: 1, confirmUnanswered: true, confirmedAnswers: saved },
      f.deps,
    );
    expect(sent._unsafeUnwrap()).toEqual({ status: 202, body: { result: "answered" } });
    expect(f.calls).toEqual([
      {
        method: "POST",
        path: "/conversations/c/answers/checked",
        input: { request_id: "req", question_seq: 1, answers: saved },
      },
    ]);
  });

  it("秘密の 1 問の質問で下書きの版が変わっていたら、確定で送らず answers_changed を返す", async () => {
    const f = fixture(undefined, 1, [0]);
    const first = { "0": { choices: [], text: "架空の旧回答" } };
    const latest = { "0": { choices: [], text: "架空の新回答" } };
    saveAnswers("c", { questionSeq: 1, answers: first }, f.deps);
    const before = f.pending()!;
    saveAnswers("c", { questionSeq: 1, answers: latest }, f.deps);
    const changed = await sendAnswers(
      "c",
      { questionSeq: 1, confirmUnanswered: true, confirmedAnswers: first },
      f.deps,
    );
    expect({
      result: changed._unsafeUnwrapErr(),
      calls: f.calls,
      pending: f.pending()?.answers,
      revision: f.pending()?.revision,
    }).toEqual({
      result: {
        code: "answers_changed",
        message: "回答が変わりました。内容を確認してからもう一度送ってください。",
      },
      calls: [],
      pending: latest,
      revision: before.revision + 1,
    });
    const sent = await sendAnswers(
      "c",
      { questionSeq: 1, confirmUnanswered: true, confirmedAnswers: latest },
      f.deps,
    );
    expect(sent._unsafeUnwrap()).toEqual({ status: 202, body: { result: "answered" } });
    expect(f.calls).toEqual([
      {
        method: "POST",
        path: "/conversations/c/answers/checked",
        input: {
          request_id: "req",
          question_seq: 1,
          draft_revision: before.revision + 1,
          answers: latest,
        },
      },
    ]);
  });

  it("ランナーが画像を見つけられず 400 を返したらそのまま返し、送る前の回答を残す", async () => {
    const f = fixture("ask_developer");
    const answers = { "0": { choices: [], text: null, images: ["missing"] } };
    saveAnswers("c", { questionSeq: 1, answers }, f.deps);
    const failure = {
      status: 400,
      body: {
        error: { code: "invalid_input", message: "画像が見つかりません。貼り直してください" },
      },
    };
    f.setResponse(failure);
    const result = await sendAnswers("c", { confirmUnanswered: false }, f.deps);
    expect(result._unsafeUnwrap()).toEqual(failure);
    expect(f.pending()?.answers).toEqual(answers);
  });
});
